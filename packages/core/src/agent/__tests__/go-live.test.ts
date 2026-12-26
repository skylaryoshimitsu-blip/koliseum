import { describe, expect, it, vi } from "vitest";
import { readPlan, runGoLive, samePlan, turnOf, type GoLiveJob, type PlanTarget } from "../go-live.ts";

const REPO = "me/bakery", REF = "abcdefghijklmnopqrst", H = (c: string) => c.repeat(40);
const B = "-- Go live: before the merge\n", A = "-- Go live: after the merge\n";

interface File { path: string; sql: string; status?: string }
interface World {
  files?: File[];
  history?: string[];
  /** What Supabase answers for a file. "lost" runs it, "dropped" does not. */
  apply?: Record<string, number | "lost" | "dropped">;
  mergeToken?: number;
  merge?: number;
  head?: string;
  state?: "open" | "closed";
  merged?: boolean;
  mergeable?: boolean | null;
  body?: string;
  /** The production deploy, by how often it was asked. */
  deploy?: string[];
}
const shaOf = (path: string) => [...path].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(40, "0");

function world(w: World = {}) {
  const files = w.files ?? [], history = new Set(w.history ?? []), did: string[] = [];
  let merged = w.merged ?? false, asked = 0;
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    const auth = new Headers(init.headers).get("authorization"), path = url.replace(/^https:\/\/api\.\w+\.com/, "");
    if (url.startsWith("https://api.supabase.com/")) {
      expect(auth).toBe("Bearer s");
      expect(path).toBe(`/v1/projects/${REF}/database/migrations`);
      if (init.method !== "POST") return json([...history].map((name) => ({ version: "1", name })));
      const body = await new Response(init.body).json() as { name: string }, how = w.apply?.[body.name] ?? 200;
      if (how === 200 || how === "lost") { history.add(body.name); did.push(body.name); }
      if (typeof how === "string") throw new TypeError("connection closed");
      return json(how === 200 ? {} : { message: "relation does not exist" }, how);
    }
    if (url.startsWith("https://api.vercel.com/")) return json({ url: "x.vercel.app", alias: ["bakery.vercel.app"] });
    if (path === `/repos/${REPO}`) { expect(auth).toBe("Bearer m"); return json({}, w.mergeToken ?? 200); }
    if (path.endsWith("/merge")) {
      expect(auth).toBe("Bearer m");
      if (w.merge) return json({ message: "Nope" }, w.merge);
      merged = true; did.push("MERGE");
      return json({ merged: true, sha: H("b") });
    }
    if (path.includes("/files?")) {
      const page = Number(new URL(url).searchParams.get("page"));
      return json(files.map((f) => ({ filename: f.path, status: f.status ?? "added", sha: shaOf(f.path) })).slice((page - 1) * 100, page * 100));
    }
    if (path.includes("/git/blobs/")) return json({ content: Buffer.from(files.find((f) => path.endsWith(shaOf(f.path)))!.sql).toString("base64") });
    if (path.endsWith("/pulls/7")) {
      return json({ number: 7, title: "Bake", body: w.body ?? null, html_url: "u", state: merged ? "closed" : w.state ?? "open", merged, merge_commit_sha: merged ? H("b") : null,
        draft: false, mergeable: w.mergeable === undefined ? true : w.mergeable, changed_files: files.length, additions: 1, deletions: 1,
        head: { sha: w.head ?? H("a") }, base: { ref: "main", repo: { default_branch: "main" } } });
    }
    if (path.includes("/status")) {
      const live = path.includes(H("b")), states = w.deploy ?? ["success"];
      const state = live ? states[Math.min(asked++, states.length - 1)] : "success";
      return json({ statuses: [{ id: 1, context: "Vercel", state, target_url: "https://vercel.com/t/bakery/Dep1", updated_at: "2026-01-01T00:00:00Z" }] });
    }
    return json({ workflow_runs: [], check_runs: [] });
  });
  return { did, history, fetch: fetch as unknown as typeof globalThis.fetch };
}

const target: PlanTarget = { repo: REPO, number: 7, database: { id: REF, key: "SB_TOKEN_MAIN_APPLY" }, applied: [] };
const plan = (w: World, over: Partial<PlanTarget> = {}, keys: { applyToken?: string } = { applyToken: "s" }) =>
  readPlan({ ...target, ...over }, w.files?.length ?? 0, { githubToken: "g", mergeToken: "m", ...keys, fetch: world(w).fetch });

describe("turnOf", () => {
  it.each([
    ["-- Go live: before the merge\nselect 1", "before"], ["--go live: AFTER the merge", "after"], ["\n-- Go live: not run", "never"],
    ["select 1; -- Go live: before the merge", null], ["-- a note\n-- Go live: before the merge", null], ["-- Go live: check: All is well", "check"], ["-- Go live: whenever", null], ["", null],
  ])("%j is %s", (sql, turn) => expect(turnOf(sql)).toBe(turn));
});

describe("readPlan", () => {
  const files: File[] = [
    { path: "sql/2_clean.sql", sql: `${A}delete from old;` }, { path: "sql/1_add.sql", sql: `${B}create table a ();` },
    { path: "sql/check.sql", sql: "-- Go live: not run\nselect 1;" }, { path: "schema.sql", sql: "x", status: "modified" }, { path: "app.ts", sql: "" },
  ];
  it("puts the SQL in its turns, with what it can delete, and says what does not run", async () => {
    const p = await plan({ files });
    expect(p.sql.map((f) => [f.name, f.when, f.deletes, f.applied])).toEqual([["1_add", "before", false, false], ["2_clean", "after", true, false]]);
    expect(p).toMatchObject({ problem: null, ask: null });
    expect(p.left.sort()).toEqual(["schema.sql", "sql/check.sql"]);
  });
  it("puts the checks last, with what they prove and what to look for", async () => {
    const check = { path: "checks/a.sql", sql: "-- Go live: check: Old rows are gone\ndo $$ begin delete from x; end $$;" };
    const p = await plan({ files: [check, ...files], history: ["a"], body: "Bakes.\nLive check: /menu shows bread" });
    expect(p.sql.map((f) => [f.name, f.when, f.deletes, f.applied, f.says])).toEqual([
      ["1_add", "before", false, false, undefined], ["2_clean", "after", true, false, undefined], ["a", "check", false, false, "Old rows are gone"]]);
    expect(p.site).toEqual([{ path: "/menu", says: "shows bread" }]);
    expect(await plan({ files: [{ ...check, sql: `${check.sql}\ncommit;` }] })).toMatchObject({ problem: expect.stringMatching(/could change the database: checks\/a.sql/), ask: expect.any(String) });
  });
  it("needs no database without SQL", async () => {
    expect(await plan({ files: [{ path: "a.ts", sql: "" }] }, { database: { problem: "None." } }, {})).toEqual({ sql: [], site: [], left: [], problem: null, ask: null });
  });
  it("never guesses when SQL runs: an agent is asked", async () => {
    const p = await plan({ files: [{ path: "sql/a.sql", sql: "drop table x;" }] });
    expect(p.problem).toMatch(/did not say when this SQL runs: sql\/a.sql/);
    expect(p.ask).toMatch(/Go live: before the merge/);
    expect(p.sql).toEqual([]);
  });
  it("skips what the database has, and stops when that was changed since", async () => {
    const one = { files: [files[1]!], history: ["1_add"] };
    expect((await plan(one)).sql[0]!.applied).toBe(true);
    expect((await plan(one, { applied: [{ name: "1_add", sha: H("9") }] })).problem).toMatch(/already ran and was changed since/);
  });
  it("sees past the first hundred files", async () => {
    const many = Array.from({ length: 130 }, (_, i) => ({ path: `f${i}.ts`, sql: "" }));
    expect((await plan({ files: [...many, files[1]!] })).sql).toHaveLength(1);
  });
  it.each([
    [{ files: [files[1]!] }, { database: { problem: "Koliseum knows no database." } }, "s", /knows no database/],
    [{ files: [files[1]!] }, {}, undefined, /no key for this database yet. It needs SB_TOKEN_MAIN_APPLY/],
    [{ files, mergeToken: 404 }, {}, "s", /GITHUB_TOKEN_MERGE is not allowed in me\/bakery/],
    [{ files: [files[1]!, { path: "other/1_add.sql", sql: B }] }, {}, "s", /share a name/],
  ])("says what is missing before anything runs (%#)", async (w, over, applyToken, words) => {
    expect((await plan(w, over, { applyToken })).problem).toMatch(words);
  });
  it("is the same plan only with the same files in the same order", async () => {
    const p = await plan({ files }), shown = p.sql.map(({ name, sha }) => ({ name, sha }));
    expect(samePlan(p, shown)).toBe(true);
    expect(samePlan(p, [...shown].reverse())).toBe(false);
    expect(samePlan(p, shown.slice(1))).toBe(false);
    expect(samePlan(p, [{ ...shown[0]!, sha: H("0") }, shown[1]!])).toBe(false);
  });
});

describe("runGoLive", () => {
  const files: World["files"] = [{ path: "1_add.sql", sql: `${B}create table a ();` }, { path: "2_fill.sql", sql: `${A}insert into a default values;` }];
  const job: GoLiveJob = {
    repo: REPO, number: 7, head_sha: H("a"), database_id: REF, step: "before", step_at: new Date(0).toISOString(), busy: false, same_database: true, changes: [],
    files: [{ name: "1_add", sha: shaOf("1_add.sql"), when: "before" }, { name: "2_fill", sha: shaOf("2_fill.sql"), when: "after" }],
  };
  async function go(w: World, over: Partial<GoLiveJob> = {}, applyToken: string | undefined = "s") {
    const it = world({ files, ...w }), saved: Record<string, unknown>[] = [], settled: unknown[] = [];
    let clock = 0;
    await runGoLive({ ...job, ...over }, {
      githubToken: "g", vercelToken: "v", mergeToken: "m", applyToken, applyTokenName: "SB_TOKEN_MAIN_APPLY", fetch: it.fetch,
      save: async (s) => void saved.push(s), beginChange: async (name) => `id-${name}`, settleChange: async (...a) => void settled.push(a),
      beginMerge: async () => "merge", settleMerge: async (_, r) => void settled.push(r.state), now: () => clock, wait: async (ms) => void (clock += ms),
    });
    return { did: it.did, last: saved.at(-1)!, steps: saved.map((s) => s.step).filter(Boolean), settled };
  }
  it("runs the first SQL, merges, waits for the deploy, and runs the rest", async () => {
    const r = await go({ deploy: ["pending", "pending", "success"] });
    expect(r.did).toEqual(["1_add", "MERGE", "2_fill"]);
    expect(r.steps).toEqual(["merge", "deploy", "after"]);
    expect(r.last).toEqual({ state: "live", live_url: "https://bakery.vercel.app" });
  });
  it("merges nothing when the first SQL fails", async () => {
    const r = await go({ apply: { "1_add": 400 } });
    expect(r.did).toEqual([]);
    expect(r.last).toEqual({ state: "stopped", error: "1_add was not applied. Supabase said: relation does not exist" });
  });
  it.each([
    ["the code changed", { head: H("c") }, {}, /code changed after you tapped/], ["it was closed", { state: "closed" as const }, {}, /was closed/],
    ["it conflicts", { mergeable: false }, {}, /conflicts/], ["an agent is at it", {}, { busy: true }, /agent is working on this again/],
    ["the database is another one", {}, { same_database: false }, /not the one it was/],
  ])("does nothing when %s", async (_, w, over, words) => {
    const r = await go(w, over);
    expect(r.did).toEqual([]);
    expect(r.last).toMatchObject({ state: "stopped", error: expect.stringMatching(words) });
  });
  it("stops after the merge when the deploy fails, and runs no more SQL", async () => {
    const r = await go({ deploy: ["failure"] });
    expect(r.did).toEqual(["1_add", "MERGE"]);
    expect(r.last).toMatchObject({ state: "stopped", error: expect.stringMatching(/deploy failed/) });
  });
  it("stops when GitHub refuses the merge", async () => {
    expect((await go({ merge: 405 })).last).toMatchObject({ state: "stopped", error: "GitHub refused: Nope" });
  });
  it("leaves a slow deploy to a later call, which carries on without repeating anything", async () => {
    const r = await go({ deploy: ["pending"] });
    expect(r.last).toEqual({ again: 0 });
    const next = await go({ merged: true, history: ["1_add"] }, { step: "deploy" });
    expect(next.did).toEqual(["2_fill"]);
    expect(next.last).toMatchObject({ state: "live" });
  });
  it("gives up on a deploy that never ends", async () => {
    const r = await go({ merged: true, deploy: ["pending"] }, { step: "deploy", step_at: new Date(-41 * 60_000).toISOString() });
    expect(r.last).toMatchObject({ state: "stopped", error: expect.stringMatching(/has not finished/) });
  });
  it("carries on when it was merged on GitHub meanwhile, but only that same commit", async () => {
    expect((await go({ merged: true })).did).toEqual(["1_add", "2_fill"]);
    expect((await go({ merged: true, head: H("c") })).did).toEqual([]);
  });
  it("waits for checks before it touches anything", async () => {
    const r = await go({ mergeable: null });
    expect(r.did).toEqual([]);
    expect(r.last).toEqual({ again: 30 });
  });
  it("never sends SQL again that may have run", async () => {
    const applying = { changes: [{ id: "c1", name: "1_add", state: "applying" }] };
    const lost = await go({}, applying);
    expect(lost.did).toEqual([]);
    expect(lost.last).toMatchObject({ state: "stopped", error: expect.stringMatching(/lost touch while 1_add/) });
    const ran = await go({ history: ["1_add"] }, applying);
    expect(ran.did).toEqual(["MERGE", "2_fill"]);
    expect(ran.settled[0]).toEqual(["c1", "applied"]);
    expect((await go({ apply: { "1_add": "dropped" } })).last).toMatchObject({ state: "stopped", error: expect.stringMatching(/did not confirm/) });
    expect((await go({ apply: { "1_add": "lost" } })).did).toEqual(["1_add", "MERGE", "2_fill"]);
  });
  it("leaves check SQL for afterwards", async () => {
    const check = { name: "a", sha: H("d"), when: "check" as const };
    expect((await go({}, { files: [...job.files, check] })).did).toEqual(["1_add", "MERGE", "2_fill"]);
  });
  it("needs no database when there is no SQL", async () => {
    expect((await go({ files: [] }, { files: [], database_id: null }, undefined)).did).toEqual(["MERGE"]);
  });
  it("names the key when it is refused", async () => {
    expect((await go({ apply: { "1_add": 403 } })).last).toMatchObject({ error: expect.stringMatching(/SB_TOKEN_MAIN_APPLY may not change/) });
  });
});
