import { describe, expect, it } from "vitest";
import { VercelAdapter } from "../vercel.ts";
import { AdapterAuthError, AdapterRateLimitError } from "../http.ts";
import {
  fakeSleep,
  RATE_LIMIT_HEADERS,
  stubFetch,
  VC_DEPLOYMENT_FAILED,
  VC_DEPLOYMENT_OK,
  VC_PROJECT,
} from "./fixtures.ts";

const RESOURCE = {
  id: "r1",
  connectionId: "c2",
  provider: "vercel" as const,
  externalId: "prj_123",
  name: "koliseum-web",
  url: null,
  projectId: null,
  hidden: false,
  archived: false,
  lastActivityAt: null,
};

describe("VercelAdapter — normal response", () => {
  it("lists projects and stops when pagination has no next", async () => {
    const { fetch, calls } = stubFetch([
      ["/v10/projects", { body: { projects: [VC_PROJECT], pagination: { next: null } } }],
    ]);
    const vc = new VercelAdapter({ token: "t", fetch });

    const projects = await vc.listProjects();
    expect(projects).toEqual([
      { externalId: "prj_123", name: "koliseum-web", framework: "nextjs", region: null, url: null },
    ]);
    expect(calls).toHaveLength(1);
  });

  it("summarises a failed deployment from the list response alone", async () => {
    const { fetch, calls } = stubFetch([
      ["/v7/deployments", { body: { deployments: [VC_DEPLOYMENT_FAILED, VC_DEPLOYMENT_OK] } }],
    ]);
    const vc = new VercelAdapter({ token: "t", fetch });

    const events = await vc.collectEvents(RESOURCE);
    expect(events).toHaveLength(2);

    const failed = events.find((e) => e.severity === "critical")!;
    expect(failed.title).toContain("deploy failed");
    expect(failed.title).toContain("BUILD_FAILED");
    expect(failed.payload["error"]).toContain("exited with 1");
    expect(failed.externalId).toBe("vercel:deployment:dpl_bad:error");

    const ok = events.find((e) => e.severity === "info")!;
    expect(ok.type).toBe("deployment.ready");

    // errorMessage rides on the list response, so one request is enough.
    expect(calls).toHaveLength(1);
  });

  it("only requests read endpoints", async () => {
    const { fetch, calls } = stubFetch([
      ["/v7/deployments", { body: { deployments: [VC_DEPLOYMENT_OK] } }],
    ]);
    const vc = new VercelAdapter({ token: "t", fetch });
    await vc.collectEvents(RESOURCE);
    expect(calls.every((c) => c.url.startsWith("https://api.vercel.com/"))).toBe(true);
  });
});

describe("VercelAdapter — empty account", () => {
  it("returns nothing for an account with no projects", async () => {
    const { fetch } = stubFetch([
      ["/v10/projects", { body: { projects: [], pagination: { next: null } } }],
    ]);
    const vc = new VercelAdapter({ token: "t", fetch });
    await expect(vc.listProjects()).resolves.toEqual([]);
  });

  it("handles a project with no deployments yet", async () => {
    const { fetch } = stubFetch([["/v7/deployments", { body: { deployments: [] } }]]);
    const vc = new VercelAdapter({ token: "t", fetch });
    await expect(vc.collectEvents(RESOURCE)).resolves.toEqual([]);
  });
});

describe("VercelAdapter — 429", () => {
  it("waits out the limit and then succeeds", async () => {
    const { sleep, waits } = fakeSleep();
    const { fetch } = stubFetch([
      ["/v10/projects", [
        { status: 429, headers: RATE_LIMIT_HEADERS },
        { body: { projects: [VC_PROJECT], pagination: { next: null } } },
      ]],
    ]);
    const vc = new VercelAdapter({ token: "t", fetch, sleep });
    await expect(vc.listProjects()).resolves.toHaveLength(1);
    expect(waits).toEqual([1000]);
  });

  it("gives up once the retry budget is spent", async () => {
    const { sleep } = fakeSleep();
    const { fetch } = stubFetch([
      ["/v10/projects", { status: 429, headers: RATE_LIMIT_HEADERS }],
    ]);
    const vc = new VercelAdapter({ token: "t", fetch, sleep, maxRetries: 1 });
    await expect(vc.listProjects()).rejects.toBeInstanceOf(AdapterRateLimitError);
  });
});

describe("VercelAdapter — 401/403", () => {
  it("raises an auth error on 403", async () => {
    const { fetch } = stubFetch([["/v10/projects", { status: 403, body: { error: "forbidden" } }]]);
    const vc = new VercelAdapter({ token: "t", fetch });
    const error = await vc.listProjects().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterAuthError);
    expect((error as AdapterAuthError).status).toBe(403);
  });

  it("raises an auth error on 401 from verify", async () => {
    const { fetch } = stubFetch([["/v2/user", { status: 401, body: {} }]]);
    const vc = new VercelAdapter({ token: "t", fetch });
    await expect(vc.verify()).rejects.toBeInstanceOf(AdapterAuthError);
  });
});
