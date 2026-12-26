import { describe, expect, it } from "vitest";
import { siteLines } from "../go-live.ts";
import { endsItself, lookText, runLiveCheck, type LiveCheckJob } from "../live-check.ts";
import { taskText } from "../start-session.ts";

const CHECK = "-- Go live: check: Every item has a price\ndo $$ begin if exists (select 1 from items where price is null) then raise exception 'x'; end if; end $$;";
const job: LiveCheckJob = {
  repo: "me/bakery", url: "https://github.com/me/bakery/pull/7", live_url: "https://bakery.vercel.app", site: [{ path: "/menu", says: "shows the Easter section" }],
  files: [{ name: "check_prices", sha: "a".repeat(40) }], database_id: "abcdefghijklmnopqrst", same_database: true, title: "Easter menu", spec: "Add it.",
};
/** `pages` is what each path answers, in turn. `supabase` is its error message, or null when it runs the SQL to the end. */
async function run(over: Partial<LiveCheckJob> = {}, { pages = {}, supabase = "ERROR:  P0001: koliseum check passed", sql = CHECK, key = "s" as string | undefined }:
  { pages?: Record<string, (number | "down")[]>; supabase?: string | null; sql?: string; key?: string } = {}) {
  const asked: string[] = [], sent: { query: string }[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    if (url.includes("/git/blobs/")) return new Response(JSON.stringify({ content: Buffer.from(sql).toString("base64") }));
    if (url.startsWith("https://api.supabase.com/")) {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer s");
      sent.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify(supabase === null ? {} : { message: `Failed to run sql query: ${supabase}` }), { status: supabase === null ? 200 : 400 });
    }
    expect(new Headers(init.headers).get("authorization")).toBeNull();
    asked.push(url);
    const path = new URL(url).pathname, answers = pages[path] ?? [200], now = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (now === "down") throw new TypeError("refused");
    return new Response("x", { status: now });
  };
  const results = await runLiveCheck({ ...job, ...over }, {
    githubToken: "g", applyToken: key, applyTokenName: "SB_TOKEN_MAIN_APPLY", fetch: fetch as typeof globalThis.fetch, wait: async () => {},
  });
  return { results, asked, sent };
}
const data = async (...args: Parameters<typeof run>) => (await run(...args)).results.at(-1);

describe("runLiveCheck", () => {
  it("opens the front page and each page the agent named, and runs its check", async () => {
    const r = await run();
    expect(r.asked.sort()).toEqual(["https://bakery.vercel.app/", "https://bakery.vercel.app/menu"]);
    expect(r.results).toEqual([
      { what: "The site opens", ok: true, said: "The front page and /menu answered." }, { what: "The data is right", ok: true, said: "Every item has a price." },
    ]);
  });
  it("asks a page again before calling it down", async () => {
    expect((await run({}, { pages: { "/menu": [502, "down", 200] } })).results[0]!.ok).toBe(true);
    expect((await run({}, { pages: { "/menu": [404], "/": ["down"] } })).results[0]).toEqual({ what: "The site opens", ok: false, said: "The front page did not answer, /menu answered 404." });
  });
  it("takes a page that wants a sign-in as open", async () => {
    expect((await run({}, { pages: { "/menu": [401] } })).results[0]!.ok).toBe(true);
  });
  it("never leaves the site", async () => {
    const r = await run({ site: [{ path: "//evil.example/x", says: "y" }, { path: "/\\evil.example", says: "y" }] });
    expect(r.asked).toEqual(["https://bakery.vercel.app/"]);
    expect(r.results[0]!.ok).toBe(false);
  });
  it("checks only the data when there is no site, and the other way round", async () => {
    expect((await run({ live_url: null })).results.map((r) => r.what)).toEqual(["The data is right"]);
    expect((await run({ files: [], database_id: null })).results.map((r) => r.what)).toEqual(["The site opens"]);
    expect((await run({ site: ["/a", "/b"].map((path) => ({ path, says: "x" })) })).results[0]!.said).toBe("The front page, /a and /b answered.");
  });
  it("sends the check read only, and so that the database takes it back", async () => {
    const [{ query }] = (await run()).sent as [{ query: string }];
    expect(query.startsWith("set local transaction_read_only = on;\n")).toBe(true);
    expect(query).toMatch(/;do \$koliseum\$ begin raise exception 'koliseum check passed'; end \$koliseum\$;$/);
  });
  it("tells wrong data from a check that did not run", async () => {
    expect(await data({}, { supabase: "ERROR:  P0001: 2 items have no price\nCONTEXT:  PL/pgSQL function" })).toEqual({ what: "The data is right", ok: false, said: "2 items have no price" });
    expect(await data({}, { supabase: "ERROR:  P0004: assertion failed" })).toMatchObject({ ok: false });
    expect(await data({}, { supabase: 'ERROR:  42P01: relation "items" does not exist' })).toMatchObject({ ok: null, said: expect.stringMatching(/did not run.*42P01/) });
    // It must never look like a pass when the end was not reached.
    expect(await data({}, { supabase: "ERROR:  42601: unterminated quoted string\nLINE 3: ;do $koliseum$ begin raise exception 'koliseum check passed'" })).toMatchObject({ ok: null });
    expect(await data({}, { supabase: null })).toMatchObject({ ok: null });
  });
  it("says why it could not check the data, and sends nothing", async () => {
    for (const [over, how, words] of [
      [{ same_database: false }, {}, /not the one it was/], [{}, { key: undefined }, /SB_TOKEN_MAIN_APPLY/], [{}, { sql: `${CHECK}\ncommit;` }, /could change/],
    ] as const) {
      const r = "key" in how ? await runLiveCheck({ ...job, live_url: null }, { githubToken: "g", applyTokenName: "SB_TOKEN_MAIN_APPLY" }) : (await run(over, how)).results;
      expect(r.at(-1)).toMatchObject({ ok: null, said: expect.stringMatching(words) });
    }
  });
});

describe("endsItself", () => {
  it.each([
    [CHECK, false], ["do $$ begin perform 1; exception when others then raise; end $$;", false], ["select 'commit;'", true], ["-- commit;\nselect 1", false],
    ["commit; drop table a;", true], ["select 1; COMMIT", true], ["begin; select 1;", true], ["/* x */ rollback;", true], ["set transaction_read_only = off;", true],
    ["do $$ begin commit; end $$;", true], ["end; delete from a;", true], ["select 1; reset all;", true], ["select begin_at, set_name from commits;", false],
  ])("%j: %s", (sql, ends) => expect(endsItself(sql)).toBe(ends));
});

describe("what agents are told", () => {
  it("is read back: what to look for", () => {
    const told = taskText({ repo: "a/b", title: "t", spec: "s", changes: null, pull_url: null }).split("\n").filter((l) => l.startsWith("Live check:"));
    expect(siteLines(told.join("\n"))).toEqual([{ path: "/menu", says: "shows every item with its price" }]);
    expect(siteLines("x\n- **Live check:** `/a?b=1` shows it\r\nlive check: no path\nLive check: /b")).toEqual([{ path: "/a?b=1", says: "shows it" }]);
    expect(siteLines(null)).toEqual([]);
    expect(siteLines("Live check: / is up\n".repeat(9))).toHaveLength(5);
  });
  it("looks, and changes nothing", () => {
    const text = lookText(job);
    expect(text).toMatch(/^Repo: me\/bakery\nTask: Look at the live site: Easter menu\n/);
    expect(text).toContain("- /menu shows the Easter section\n");
    for (const words of ["Make no branch", "Live check: right\nLive check: wrong\nLive check: not done", "Add it."]) expect(text).toContain(words);
  });
});
