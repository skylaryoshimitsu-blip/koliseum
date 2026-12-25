import { describe, expect, it, vi } from "vitest";
import { applyChanges, deletes, readChanges, type DatabaseChange } from "../database-changes.ts";

const REPO = "skylaryoshimitsu-blip/bake-shop", REF = "abcdefghijklmnopqrst";
const TARGET = { repo: REPO, database_id: REF, applied: [] as { name: string; sha: string }[] };
const sha = (c: string) => c.repeat(40);
const FILES = { "20261225_cakes": { sha: sha("a"), sql: "create table cakes (id int);" }, "20261226_pies": { sha: sha("b"), sql: "create table pies (naam text default 'crème');" } };

interface World {
  files?: Record<string, { sha: string; sql: string }> | null;
  history?: { version: string; name?: string }[];
  /** What applying each change answers. "lost" applies it and drops the connection, "dropped" does not apply it. */
  apply?: Record<string, number | "lost" | "dropped">;
  github?: number; list?: number;
}
function world(w: World = {}) {
  const files = w.files === undefined ? FILES : w.files, history = [...(w.history ?? [])];
  const posts: { url: string; auth: string | null; key: string | null; body: { query: string; name: string } }[] = [], tokens = new Set<string>();
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status }), h = new Headers(init.headers);
    tokens.add(`${new URL(url).host} ${h.get("authorization")}`);
    if (url.startsWith("https://api.github.com/")) {
      if (w.github) return json({}, w.github);
      if (url.endsWith("/contents/supabase/migrations")) {
        if (!files) return json({}, 404);
        return json([...Object.entries(files).map(([name, f]) => ({ type: "file", name: `${name}.sql`, sha: f.sha })).reverse(),
          { type: "file", name: "README.md", sha: sha("f") }, { type: "dir", name: "old.sql", sha: sha("e") }]);
      }
      const f = Object.values(files ?? {}).find((x) => url.endsWith(`/git/blobs/${x.sha}`))!;
      return json({ content: Buffer.from(f.sql).toString("base64").replace(/(.{20})/g, "$1\n") });
    }
    if (init.method !== "POST") return w.list ? json({}, w.list) : json(history);
    const body = await new Response(init.body).json(), how = w.apply?.[body.name] ?? 200;
    posts.push({ url, auth: h.get("authorization"), key: h.get("idempotency-key"), body });
    if (how === 200 || how === "lost") history.push({ version: `9${posts.length}`, name: body.name });
    if (typeof how === "string") throw new TypeError("connection closed");
    return json(how === 200 ? {} : { message: "syntax error at or near \"tabel\"" }, how);
  });
  const begin = vi.fn(async (c: DatabaseChange) => `id-${c.name}`), settle = vi.fn(async () => {});
  return { posts, tokens, begin, settle, history, deps: { githubToken: "g", applyToken: "s", fetch: fetch as unknown as typeof globalThis.fetch, begin, settle } };
}
const SHOWN = Object.entries(FILES).map(([name, f]) => ({ name, sha: f.sha }));

describe("readChanges", () => {
  it("lists what the database does not have, in order, with the exact SQL", async () => {
    const w = world(), view = await readChanges(TARGET, w.deps);
    expect(view.waiting.map((c) => c.name)).toEqual(["20261225_cakes", "20261226_pies"]);
    expect(view.waiting[1]!.sql).toBe(FILES["20261226_pies"].sql);
    expect(w.posts).toEqual([]);
    expect([...w.tokens].sort()).toEqual(["api.github.com Bearer g", "api.supabase.com Bearer s"]);
  });
  it("knows an applied one by the name it was given, or by version and name", async () => {
    for (const m of [{ version: "1", name: "20261225_cakes" }, { version: "20261225", name: "cakes" }]) {
      const view = await readChanges(TARGET, world({ history: [m] }).deps);
      expect(view.applied).toEqual(["20261225_cakes"]);
      expect(view.waiting.map((c) => c.name)).toEqual(["20261226_pies"]);
    }
  });
  it("says when an applied file was edited afterwards", async () => {
    const target = { ...TARGET, applied: [{ name: "20261225_cakes", sha: sha("9") }] };
    const view = await readChanges(target, world({ history: [{ version: "1", name: "20261225_cakes" }] }).deps);
    expect(view.edited).toEqual(["20261225_cakes"]);
  });
  it("is empty without a migrations folder", async () => {
    expect(await readChanges(TARGET, world({ files: null }).deps)).toEqual({ waiting: [], applied: [], edited: [] });
  });
  it.each([
    [{ github: 500 }, /GitHub could not be read/], [{ list: 401 }, /did not accept SB_TOKEN_APPLY/],
    [{ list: 403 }, /SB_TOKEN_APPLY may not change this database/], [{ list: 500 }, /may be paused/],
  ])("says what is wrong: %o", async (w, words) => {
    await expect(readChanges(TARGET, world(w).deps)).rejects.toThrow(words);
  });
});

describe("applyChanges", () => {
  it("applies what was shown, in order, each recorded first", async () => {
    const w = world();
    expect(await applyChanges(TARGET, SHOWN, w.deps)).toEqual({ applied: SHOWN.map((s) => s.name) });
    expect(w.posts.map((p) => p.body)).toEqual(Object.entries(FILES).map(([name, f]) => ({ query: f.sql, name })));
    expect(w.posts[0]).toMatchObject({ url: `https://api.supabase.com/v1/projects/${REF}/database/migrations`, auth: "Bearer s", key: "id-20261225_cakes" });
    expect(w.settle.mock.calls).toEqual(SHOWN.map((s) => [`id-${s.name}`, "applied", undefined]));
  });
  it.each([
    ["an edited file", [SHOWN[0]!, { name: SHOWN[1]!.name, sha: sha("0") }]], ["a new file", [SHOWN[0]!]],
    ["another order", [...SHOWN].reverse()],
  ])("applies nothing after %s", async (_, shown) => {
    const w = world(), r = await applyChanges(TARGET, shown, w.deps);
    expect(r.applied).toEqual([]);
    expect(r.error).toMatch(/not the ones you were shown/);
    expect(w.posts).toEqual([]);
    expect(w.begin).not.toHaveBeenCalled();
  });
  it("stops at the first that fails, with Supabase's words", async () => {
    const w = world({ apply: { "20261225_cakes": 500 } }), r = await applyChanges(TARGET, SHOWN, w.deps);
    expect(r.applied).toEqual([]);
    expect(r.error).toMatch(/20261225_cakes was not applied. Supabase said: syntax error/);
    expect(w.posts).toHaveLength(1);
    expect(w.settle).toHaveBeenCalledWith("id-20261225_cakes", "refused", expect.any(String));
  });
  it("keeps the ones before it", async () => {
    const r = await applyChanges(TARGET, SHOWN, world({ apply: { "20261226_pies": 400 } }).deps);
    expect(r).toMatchObject({ applied: ["20261225_cakes"], error: expect.stringContaining("20261226_pies") });
  });
  it("finds out from the database when the answer is lost, and never sends it twice", async () => {
    const lost = world({ apply: { "20261225_cakes": "lost" } });
    expect((await applyChanges(TARGET, SHOWN, lost.deps)).applied).toHaveLength(2);
    expect(lost.posts).toHaveLength(2);
    const dropped = world({ apply: { "20261225_cakes": "dropped" } }), r = await applyChanges(TARGET, SHOWN, dropped.deps);
    expect(r.error).toMatch(/did not confirm/);
    expect(dropped.posts).toHaveLength(1);
    expect(dropped.settle).toHaveBeenCalledWith("id-20261225_cakes", "unclear", expect.any(String));
  });
  it("names the key when it is refused", async () => {
    expect((await applyChanges(TARGET, SHOWN, world({ apply: { "20261225_cakes": 403 } }).deps)).error).toMatch(/SB_TOKEN_APPLY/);
  });
});

describe("deletes", () => {
  it.each(["drop table cakes;", "alter table cakes drop column price;", "ALTER TABLE cakes\n DROP price;", "truncate cakes;", "delete from cakes;", "drop schema x cascade;"])("warns about %s", (sql) => {
    expect(deletes(sql)).toBe(true);
  });
  it.each(["create table cakes (id int);", "drop policy if exists p on cakes;", "alter table cakes drop constraint c;", "alter table cakes alter column a drop not null;", "-- drop table cakes\nselect 1;", "/* truncate */ select 1;", "drop index i;", "create table c (id int references p on delete cascade);"])("does not warn about %s", (sql) => {
    expect(deletes(sql)).toBe(false);
  });
});
