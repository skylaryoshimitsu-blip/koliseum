import { describe, expect, it } from "vitest";
import { GitHubAdapter } from "../github.ts";
import { AdapterAuthError, AdapterRateLimitError } from "../http.ts";
import {
  fakeSleep,
  GH_COMMIT,
  GH_PULL,
  GH_REPO,
  GITHUB_PRIMARY_LIMIT_HEADERS,
  RATE_LIMIT_HEADERS,
  stubFetch,
} from "./fixtures.ts";

const RESOURCE = {
  id: "r1",
  connectionId: "c1",
  provider: "github" as const,
  externalId: "12345",
  name: "skylaryoshimitsu-blip/koliseum",
  url: "https://github.com/skylaryoshimitsu-blip/koliseum",
  projectId: null,
  hidden: false,
  archived: false,
  lastActivityAt: null,
};

describe("GitHubAdapter — normal response", () => {
  it("lists repositories and maps them to resources", async () => {
    const { fetch } = stubFetch([["/user/repos", { body: [GH_REPO] }]]);
    const gh = new GitHubAdapter({ token: "t", fetch });

    const repos = await gh.listRepositories();
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({
      externalId: "12345",
      fullName: "skylaryoshimitsu-blip/koliseum",
      defaultBranch: "main",
      archived: false,
    });

    const resources = gh.toResources(repos, "c1");
    expect(resources[0]).toMatchObject({
      connectionId: "c1",
      provider: "github",
      externalId: "12345",
      projectId: null,
    });
  });

  it("builds PR, commit and CI events with stable external ids", async () => {
    const { fetch, calls } = stubFetch([
      ["/pulls?state=open", { body: [GH_PULL] }],
      ["/commits/HEAD", { body: GH_COMMIT }],
      ["/actions/runs", {
        body: {
          workflow_runs: [{
            id: 99, name: "CI", head_sha: "abc1234def", status: "completed",
            conclusion: "failure", html_url: "https://github.com/x/actions/runs/99",
            updated_at: "2026-12-22T03:40:00Z",
          }],
        },
      }],
      ["/status", { body: { state: "success", statuses: [] } }],
    ]);
    const gh = new GitHubAdapter({ token: "t", fetch });

    const events = await gh.collectEvents(RESOURCE);
    const types = events.map((e) => e.type);
    expect(types).toContain("pull_request.open");
    expect(types).toContain("commit.head");
    expect(types).toContain("ci.result");

    const ci = events.find((e) => e.type === "ci.result")!;
    expect(ci.severity).toBe("critical");
    expect(ci.externalId).toBe("github:ci:12345:abc1234def:CI:run-99-1");

    // The Checks API must never be called — fine-grained tokens cannot use it.
    expect(calls.some((c) => c.url.includes("/check-runs") || c.url.includes("/check-suites")))
      .toBe(false);
  });
});

describe("GitHubAdapter — a client's connection", () => {
  it("lists only the owners it covers, whatever the case", async () => {
    const { fetch } = stubFetch([["/user/repos", {
      body: [GH_REPO, { ...GH_REPO, id: 2, full_name: "Client-Org/shop" }, { ...GH_REPO, id: 3, full_name: "client-org-2/other" }],
    }]]);
    const repos = await new GitHubAdapter({ token: "t", fetch, owners: ["client-org"] }).listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual(["Client-Org/shop"]);
  });

  it("records closed and merged pull requests once, dated by the closing", async () => {
    const at = async (updated_at: string) => {
      const { fetch } = stubFetch([
        ["/pulls?state=open", { body: [] }],
        ["/pulls?state=closed", { body: [
          { ...GH_PULL, number: 7, state: "closed", merged_at: "2026-12-20T01:00:00Z", closed_at: "2026-12-20T01:00:00Z", updated_at },
          { ...GH_PULL, number: 8, state: "closed", merged_at: null, closed_at: "2026-12-21T01:00:00Z", updated_at },
        ] }],
        ["/commits/HEAD", { body: GH_COMMIT }],
        ["/actions/runs", { body: { workflow_runs: [] } }],
        ["/status", { body: { state: "success", statuses: [] } }],
      ]);
      const events = await new GitHubAdapter({ token: "t", fetch, closedPulls: true }).collectEvents(RESOURCE);
      return events.filter((e) => e.type.startsWith("pull_request")).map((e) => [e.type, e.occurredAt, e.externalId]);
    };
    const first = await at("2026-12-21T02:00:00Z");
    expect(first).toEqual([
      ["pull_request.merged", "2026-12-20T01:00:00Z", "github:pr:12345:7:2026-12-20T01:00:00Z:merged"],
      ["pull_request.closed", "2026-12-21T01:00:00Z", "github:pr:12345:8:2026-12-21T01:00:00Z:closed"],
    ]);
    expect(await at("2026-12-23T09:00:00Z")).toEqual(first);
  });

  it("does not ask for closed pull requests anywhere else", async () => {
    const { fetch, calls } = stubFetch([
      ["/pulls?state=open", { body: [] }],
      ["/commits/HEAD", { body: GH_COMMIT }],
      ["/actions/runs", { body: { workflow_runs: [] } }],
      ["/status", { body: { state: "success", statuses: [] } }],
    ]);
    await new GitHubAdapter({ token: "t", fetch }).collectEvents(RESOURCE);
    expect(JSON.stringify(calls)).not.toContain("state=closed");
  });
});

describe("GitHubAdapter — empty account", () => {
  it("returns no repositories and no events, without throwing", async () => {
    const { fetch } = stubFetch([["/user/repos", { body: [] }]]);
    const gh = new GitHubAdapter({ token: "t", fetch });
    await expect(gh.listRepositories()).resolves.toEqual([]);
    expect(gh.toResources([], "c1")).toEqual([]);
  });
});

describe("GitHubAdapter — 429", () => {
  it("waits out the limit and then succeeds", async () => {
    const { sleep, waits } = fakeSleep();
    const { fetch } = stubFetch([
      ["/user/repos", [
        { status: 429, headers: RATE_LIMIT_HEADERS },
        { body: [GH_REPO] },
      ]],
    ]);
    const gh = new GitHubAdapter({ token: "t", fetch, sleep });

    await expect(gh.listRepositories()).resolves.toHaveLength(1);
    expect(waits).toEqual([1000]);
  });

  it("gives up with a rate-limit error once the retry budget is spent", async () => {
    const { sleep } = fakeSleep();
    const { fetch } = stubFetch([
      ["/user/repos", { status: 429, headers: RATE_LIMIT_HEADERS }],
    ]);
    const gh = new GitHubAdapter({ token: "t", fetch, sleep, maxRetries: 1 });

    await expect(gh.listRepositories()).rejects.toBeInstanceOf(AdapterRateLimitError);
  });

  it("treats GitHub's 403 primary limit as a rate limit, not a bad token", async () => {
    const { sleep } = fakeSleep();
    const { fetch } = stubFetch([
      ["/user/repos", [
        { status: 403, headers: GITHUB_PRIMARY_LIMIT_HEADERS },
        { body: [GH_REPO] },
      ]],
    ]);
    const gh = new GitHubAdapter({ token: "t", fetch, sleep });

    // Wrong handling here would mark a healthy connection expired.
    await expect(gh.listRepositories()).resolves.toHaveLength(1);
  });
});

describe("GitHubAdapter — 401/403", () => {
  it("raises an auth error on 401 rather than crashing the run", async () => {
    const { fetch } = stubFetch([["/user", { status: 401, body: { message: "Bad credentials" } }]]);
    const gh = new GitHubAdapter({ token: "t", fetch });
    await expect(gh.verify()).rejects.toBeInstanceOf(AdapterAuthError);
  });

  it("raises an auth error on a 403 that is not a rate limit", async () => {
    const { fetch } = stubFetch([["/user/repos", { status: 403, body: { message: "Forbidden" } }]]);
    const gh = new GitHubAdapter({ token: "t", fetch });
    const error = await gh.listRepositories().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterAuthError);
    expect((error as AdapterAuthError).status).toBe(403);
  });

  it("never puts the token in the error message", async () => {
    const { fetch } = stubFetch([["/user/repos", { status: 401, body: {} }]]);
    const gh = new GitHubAdapter({ token: "ghp_supersecrettokenvalue", fetch });
    const error = await gh.listRepositories().catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain("ghp_");
  });
});
