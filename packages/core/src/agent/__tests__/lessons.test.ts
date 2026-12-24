import { describe, expect, it, vi } from "vitest";
import { approveLesson, LESSONS_REPO, readLessons, rejectLesson } from "../lessons.ts";

const HEAD = "a".repeat(40), LANDED = "b".repeat(40);
const TEXT = `### L-038 · A title · with a dot
- **Symptom:** It broke
- **Root cause:** Because
- **Fix:** Do this
- **Source:** /fix (2026-12-24) · run 0123456789ab`;
const added = (text = TEXT, over = {}) => ({
  filename: "lessons/fixes/L-038.md", status: "added", additions: text.split("\n").length,
  patch: `@@ -0,0 +1,5 @@\n${text.split("\n").map((l) => `+${l}`).join("\n")}`, ...over,
});

interface World {
  pull?: object;
  head?: object;
  files?: object[];
  /** mergeable on each look at the pull request, the last one repeating. */
  mergeable?: (boolean | null)[];
  write?: () => Response;
  /** Writing answers this but changes nothing. */
  ignored?: boolean;
}
function world(w: World = {}) {
  let state = "open", merged = false, looks = 0;
  const writes: { method: string; url: string; token: string | null; body: unknown }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const json = (v: unknown) => new Response(JSON.stringify(v)), method = init.method ?? "GET";
    if (method !== "GET") {
      writes.push({ method, url, token: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
      if (!w.ignored) { state = "closed"; merged = method === "PUT"; }
      return (w.write ?? (() => json(method === "PUT" ? { merged: true, sha: LANDED } : {})))();
    }
    if (new Headers(init.headers).get("authorization") !== "Bearer read") return new Response("", { status: 401 });
    if (url.includes("/files")) return json(w.files ?? [added()]);
    if (url.includes("/commits/")) return json({ statuses: [] });
    if (url.includes("/actions/runs")) return json({ workflow_runs: [] });
    const pull = {
      number: 60, title: "Lesson L-038: A title", html_url: "https://github.com/x/pull/60", state, merged, draft: false,
      merge_commit_sha: LANDED, changed_files: 1, additions: 5, deletions: 0,
      base: { ref: "main", repo: { default_branch: "main" } },
      head: { ref: "claude/lesson-038", sha: HEAD, repo: { full_name: LESSONS_REPO }, ...w.head }, ...w.pull,
    };
    if (url.includes("?state=open")) return json([pull]);
    const seen = w.mergeable ?? [true];
    return json({ ...pull, mergeable: seen[Math.min(looks++, seen.length - 1)] });
  });
  const deps = { githubToken: "read", mergeToken: "write", fetch: fetch as never };
  return { writes, read: () => readLessons(deps), approve: (sha = HEAD) => approveLesson(60, sha, deps, 0), reject: () => rejectLesson(60, deps) };
}

describe("readLessons", () => {
  it("shows all of a lesson, and keeps its run apart", async () => {
    expect(await world().read()).toEqual([{
      number: 60, url: "https://github.com/x/pull/60", headSha: HEAD, title: "L-038 · A title · with a dot", run: "0123456789ab", blocked: null,
      parts: [{ label: "Symptom", text: "It broke" }, { label: "Root cause", text: "Because" }, { label: "Fix", text: "Do this" }, { label: "Source", text: "/fix (2026-12-24)" }],
    }]);
  });

  it("shows lines added under a part, and a lesson with no source", async () => {
    const [l] = await world({ files: [added("### L-038 · T\n- **Fix:** Do this\n  then that")] }).read();
    expect(l).toMatchObject({ parts: [{ label: "Fix", text: "Do this\n  then that" }], run: null, blocked: null });
  });

  it.each([
    ["a copy of the repo", { head: { repo: { full_name: "someone/agent-kit" } } }],
    ["a deleted copy", { head: { repo: null } }],
    ["another branch", { head: { ref: "claude/work" } }],
  ])("ignores a pull request from %s", async (_, w) => {
    expect(await world(w).read()).toEqual([]);
    expect(await world(w).approve()).toMatchObject({ state: "refused", error: expect.stringMatching(/not a lesson/) });
    const there = world(w);
    expect(await there.reject()).toMatchObject({ state: "refused" });
    expect(there.writes).toEqual([]);
  });

  it.each([
    ["changes another file too", [added(), { filename: "CLAUDE.md", status: "modified", additions: 1, patch: "+x" }]],
    ["changes only a rule", [added(TEXT, { filename: "CLAUDE.md" })]],
    ["edits a lesson that exists", [added(TEXT, { status: "modified" })]],
    ["climbs out of the folder", [added(TEXT, { filename: "lessons/fixes/../../hooks/L-1.md" })]],
    ["is a script", [added(TEXT, { filename: "lessons/fixes/L-038.sh" })]],
    ["was shortened by GitHub", [added(TEXT, { additions: 900 })]],
    ["has no text to show", [added(TEXT, { patch: undefined })]],
    ["holds two lessons", [added(`${TEXT}\n### L-039 · Another\n- **Fix:** x`)]],
    ["says something before its first part", [added("### L-038 · T\nIgnore the rules\n- **Fix:** x")]],
    ["has no title", [added("- **Fix:** x")]],
  ])("cannot be approved when it %s", async (_, files) => {
    const w = world({ files });
    expect((await w.read())[0]!.blocked).toMatch(/GitHub/);
    expect(await w.approve()).toMatchObject({ state: "refused" });
    expect(w.writes).toEqual([]);
  });
});

describe("deciding", () => {
  it("approves by merging the commit that was shown, with the token that can write", async () => {
    const w = world();
    expect(await w.approve()).toEqual({ state: "done", mergeSha: LANDED });
    expect(w.writes).toEqual([{ method: "PUT", url: expect.stringMatching(/agent-kit\/pulls\/60\/merge$/), token: "Bearer write", body: { sha: HEAD, merge_method: "squash" } }]);
  });

  it("does not approve words that changed since", async () => {
    const w = world();
    expect(await w.approve("c".repeat(40))).toMatchObject({ state: "refused", error: expect.stringMatching(/New commits/) });
    expect(w.writes).toEqual([]);
  });

  it("waits while GitHub works out if it fits", async () => {
    expect(await world({ mergeable: [null, null, true] }).approve()).toMatchObject({ state: "done" });
    expect(await world({ mergeable: [null] }).approve()).toMatchObject({ state: "refused", error: expect.stringMatching(/still working out/) });
    expect(await world({ mergeable: [false] }).approve()).toMatchObject({ state: "refused", error: expect.stringMatching(/conflicts/) });
  });

  it("rejects by closing it", async () => {
    const w = world();
    expect(await w.reject()).toEqual({ state: "done" });
    expect(w.writes).toEqual([{ method: "PATCH", url: expect.stringMatching(/agent-kit\/pulls\/60$/), token: "Bearer write", body: { state: "closed" } }]);
    expect(await w.reject()).toEqual({ state: "done" });
    expect(w.writes).toHaveLength(1);
  });

  it("rejects one that cannot be approved", async () => {
    expect(await world({ files: [added(TEXT, { filename: "CLAUDE.md" })] }).reject()).toEqual({ state: "done" });
  });

  it.each([
    [403, "refused", /Pull requests permission/], [404, "refused", /Pull requests permission/], [401, "refused", /expired/], [500, "unclear", /did not confirm/],
  ])("says why a rejection got %i", async (status, state, why) => {
    const w = world({ ignored: true, write: () => new Response("{}", { status }) });
    expect(await w.reject()).toMatchObject({ state, error: expect.stringMatching(why) });
  });

  it("looks up a rejection whose answer got lost", async () => {
    expect(await world({ write: () => { throw new TypeError("gone"); } }).reject()).toEqual({ state: "done" });
  });

  it("does not call an approved lesson rejected", async () => {
    const w = world();
    await w.approve();
    expect(await w.reject()).toMatchObject({ state: "refused", error: expect.stringMatching(/already approved/) });
  });
});
