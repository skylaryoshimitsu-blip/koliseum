import { describe, expect, it, vi } from "vitest";
import { mergePull, readPull } from "../pull-request.ts";

const REPO = "me/app", HEAD = "a".repeat(40), LANDED = "b".repeat(40);
const PULL = {
  number: 7, title: "Fix it", html_url: "https://github.com/me/app/pull/7", state: "open", merged: false,
  merge_commit_sha: "c".repeat(40), draft: false, mergeable: true, changed_files: 2, additions: 10, deletions: 3,
  head: { sha: HEAD }, base: { ref: "main", repo: { default_branch: "main" } },
};
const vercel = (state: string, id = "Prev1") =>
  ({ id: 1, context: "Vercel", state, target_url: `https://vercel.com/team/app/${id}`, updated_at: "2026-12-24T00:00:00Z" });
const run = (conclusion: string | null) =>
  ({ id: 5, name: "Tests", status: conclusion ? "completed" : "in_progress", conclusion, html_url: "https://github.com/x", updated_at: "2026-12-24T00:00:00Z" });

interface World {
  pull?: object;
  /** What the pull request looks like once a merge was asked for. */
  after?: object;
  statuses?: Record<string, object[]>;
  runs?: object[];
  merge?: () => Response;
}

function world(w: World = {}) {
  let asked = false;
  const calls: { url: string; method: string; token: string | null; body: unknown }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, token: new Headers(init.headers).get("authorization"), body: init.body && JSON.parse(String(init.body)) });
    const json = (v: unknown) => new Response(JSON.stringify(v));
    if (method === "PUT") { asked = true; return (w.merge ?? (() => json({ merged: true, sha: LANDED })))(); }
    if (url.startsWith("https://api.vercel.com/")) {
      return json({ url: `app-${url.split("dpl_")[1]}.vercel.app`, alias: ["app-git-main-team.vercel.app", "app.com"] });
    }
    if (url.includes("/actions/runs")) return json({ workflow_runs: url.includes(HEAD) ? w.runs ?? [] : [] });
    const sha = url.match(/commits\/(\w+)\/status/)?.[1];
    if (sha) return json({ statuses: w.statuses?.[sha] ?? [] });
    return json({ ...PULL, ...w.pull, ...(asked ? w.after : {}) });
  });
  const deps = { githubToken: "read", mergeToken: "write", vercelToken: "vercel", fetch: fetch as never };
  return { calls, puts: () => calls.filter((c) => c.method === "PUT"), read: () => readPull(REPO, 7, deps), merge: (sha = HEAD) => mergePull(REPO, 7, sha, deps) };
}

describe("readPull", () => {
  it("shows a passing pull request with its preview", async () => {
    const pull = await world({ statuses: { [HEAD]: [vercel("success")] }, runs: [run("success")] }).read();
    expect(pull).toMatchObject({ state: "open", headSha: HEAD, base: "main", changedFiles: 2, waiting: null, blocked: null, live: null });
    expect(pull.checks.map((c) => [c.name, c.conclusion])).toEqual([["Tests", "success"], ["Vercel", "success"]]);
    expect(pull.previews).toEqual(["https://app-Prev1.vercel.app"]);
  });

  it.each([
    ["a draft", { pull: { draft: true } }, /draft/],
    ["another base", { pull: { base: { ref: "next", repo: { default_branch: "main" } } } }, /into next, not main/],
    ["a conflict", { pull: { mergeable: false } }, /conflicts/],
    ["a failed test", { runs: [run("failure")] }, /Tests/],
    ["a failed deploy", { statuses: { [HEAD]: [vercel("failure")] } }, /Vercel/],
    ["a cancelled test", { runs: [run("cancelled")] }, /Tests/],
  ])("blocks %s", async (_, w, why) => {
    expect((await world(w).read()).blocked).toMatch(why);
  });

  it.each([
    ["a running check", { runs: [run(null)] }],
    ["a mergeability not worked out yet", { pull: { mergeable: null } }],
  ])("waits for %s", async (_, w) => {
    const pull = await world(w).read();
    expect(pull.waiting).not.toBeNull();
    expect(pull.blocked).toBeNull();
  });

  it.each([
    ["building until the deploy reports", [], "building", null],
    ["building while it runs", [vercel("pending")], "building", null],
    ["live once it is ready", [vercel("success")], "live", "https://app.com"],
    ["failed when it fails", [vercel("failure")], "failed", null],
  ])("is %s after a merge", async (_, after, state, url) => {
    const pull = await world({
      pull: { state: "closed", merged: true, merge_commit_sha: LANDED, mergeable: null },
      statuses: { [HEAD]: [vercel("success")], [LANDED]: after },
    }).read();
    expect(pull).toMatchObject({ state: "merged", live: { state, url }, waiting: null, blocked: null });
  });

  it("promises no deploy for a repo that has none", async () => {
    expect((await world({ pull: { state: "closed", merged: true, merge_commit_sha: LANDED } }).read()).live).toBeNull();
  });
});

describe("mergePull", () => {
  it("merges exactly the commit shown, using the write token for that request only", async () => {
    const w = world();
    expect(await w.merge()).toEqual({ state: "merged", mergeSha: LANDED });
    expect(w.puts()).toEqual([{
      url: "https://api.github.com/repos/me/app/pulls/7/merge", method: "PUT", token: "Bearer write",
      body: { sha: HEAD, merge_method: "squash" },
    }]);
    expect(w.calls.filter((c) => c.method === "GET").some((c) => c.token === "Bearer write")).toBe(false);
  });

  it.each([
    ["the branch moved", {}, "d".repeat(40), /New commits/],
    ["a check failed", { runs: [run("failure")] }, HEAD, /Tests/],
    ["a check is running", { runs: [run(null)] }, HEAD, /still running/],
    ["it was closed", { pull: { state: "closed" } }, HEAD, /closed/],
  ])("asks for nothing when %s", async (_, w, sha, why) => {
    const x = world(w);
    expect(await x.merge(sha)).toMatchObject({ state: "refused", error: expect.stringMatching(why) });
    expect(x.puts()).toHaveLength(0);
  });

  it.each([
    [401, /expired/], [403, /not allowed/], [404, /not allowed/], [405, /refused/], [409, /New commits/],
  ])("explains a %i", async (status, why) => {
    const w = world({ merge: () => new Response(JSON.stringify({ message: "no" }), { status }) });
    expect(await w.merge()).toMatchObject({ state: "refused", error: expect.stringMatching(why) });
  });

  const lost = () => { throw new TypeError("connection dropped"); };
  it("finds out for itself when the answer is lost", async () => {
    const merged = { state: "closed", merged: true, merge_commit_sha: LANDED };
    expect(await world({ merge: lost, after: merged }).merge()).toEqual({ state: "merged", mergeSha: LANDED });
    expect(await world({ merge: lost }).merge()).toMatchObject({ state: "unclear" });
  });

  it("counts a second tap as the same merge", async () => {
    const w = world({ pull: { state: "closed", merged: true, merge_commit_sha: LANDED } });
    expect(await w.merge()).toEqual({ state: "merged", mergeSha: LANDED });
    expect(w.puts()).toHaveLength(0);
  });
});
