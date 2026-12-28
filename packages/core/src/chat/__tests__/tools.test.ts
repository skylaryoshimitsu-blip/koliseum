import { afterEach, describe, expect, it, vi } from "vitest";
import { LookupError, lookupLabel, lookUp, MEMORY_LOOKUPS, toolsFor, type LookupContext } from "../tools.ts";

const ID = "00000000-0000-0000-0000-0000000000e1";
const KEY = `abc123${"d4".repeat(20)}`;

function context(rpc: LookupContext["rpc"], level: LookupContext["level"] = "read"): LookupContext {
  return { rpc, message: "m1", level, memory: { left: MEMORY_LOOKUPS }, web: null, secret: (name) => name === "VERCEL_TOKEN_OWN" ? "vercel-token" : undefined, signal: new AbortController().signal };
}
const call = (name: string, args: Record<string, unknown> = {}) => ({ id: "1", name, arguments: args });

afterEach(() => vi.unstubAllGlobals());

describe("lookUp", () => {
  it("only ever calls functions that read, unless it may suggest", async () => {
    const called: string[] = [];
    for (const { name } of toolsFor("act")) {
      await lookUp(call(name, { project: "Bakery", id: ID, words: "ovens" }), context(async (fn) => { called.push(fn); return {}; }));
    }
    expect(called).toHaveLength(toolsFor("read").length);
    expect(called.every((fn) => fn.startsWith("chat_read_"))).toBe(true);
    expect(toolsFor("none")).toEqual([]);
  });

  it("suggests for the reply being written, whatever the model puts in", async () => {
    const rpc = vi.fn(async () => ({ card: "shown" }));
    const act = (name: string, args: Record<string, unknown>) => lookUp(call(name, args), context(rpc, "act"));
    await act("suggest_decision", { id: ID, decision: "approved", message: "another" });
    expect(rpc).toHaveBeenLastCalledWith("chat_suggest_decision", { message: "m1", approval: ID, decision: "approved" }, expect.anything());
    await act("suggest_task", { title: " Fix it ", spec: "Do this", project: "" });
    expect(rpc).toHaveBeenLastCalledWith("chat_suggest_task", { message: "m1", title: "Fix it", spec: "Do this", project: null }, expect.anything());
    await act("suggest_start", { id: ID, repo: "someone/else" });
    expect(rpc).toHaveBeenLastCalledWith("chat_suggest_start", { message: "m1", task: ID }, expect.anything());
    rpc.mockClear();
    expect(await act("suggest_decision", { id: "the first one", decision: "approved" })).toEqual({ output: "Use the id of an approval from approvals.", ok: false });
    expect(await act("confirm_chat_action", { action: ID })).toEqual({ output: "There is no such tool.", ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("tidies what the model asked for before the database sees it", async () => {
    const read = vi.fn(async () => []);
    await lookUp(call("recent_activity", { project: " ", kind: "drop table", days: 9999, failed_only: "yes" }), context(read));
    expect(read).toHaveBeenCalledWith("chat_read_activity", { project: null, kind: null, failed_only: false, days: 90 }, expect.anything());
  });

  it("reads the agents, whatever level the model has", async () => {
    const read = vi.fn(async () => ({ run_in_claude: [], started_from_koliseum: [] }));
    expect((await lookUp(call("agents"), context(read))).ok).toBe(true);
    expect(read).toHaveBeenCalledWith("chat_read_agents", {}, expect.anything());
    expect(lookupLabel(call("agents"))).toBe("Agents");
  });

  it("hides anything like a key, and keeps links and ids", async () => {
    const { output } = await lookUp(call("agent_sessions"), context(async () => [{
      id: ID, summary: `API_KEY=supersecretvalue ${KEY} https://user:hunter2hunter@db.example.com/x https://discord.com/api/webhooks/1/${KEY}`,
      url: `https://github.com/me/bakery/commit/${"a1".repeat(20)}`, site: "https://zenyra-pipeline-bv0ospx0q-lw-group.vercel.app",
    }]));
    expect(output).not.toMatch(new RegExp(`supersecretvalue|hunter2|${KEY}`));
    expect(output).toContain(ID);
    expect(output).toContain(`/commit/${"a1".repeat(20)}`);
    expect(output).toContain("https://zenyra-pipeline-bv0ospx0q-lw-group.vercel.app");
  });

  it("looks through past chats for the reply being written, and reads one", async () => {
    const read = vi.fn(async () => ({}));
    await lookUp(call("past_chats", { words: " vending price ", message: "other" }), context(read));
    await lookUp(call("read_past_chat", { id: ID, title: "T", words: "setup fee", at: 7 }), context(read));
    await lookUp(call("read_past_chat", { id: ID, title: "T", at: "7; drop" }), context(read));
    expect(read.mock.calls.map((c) => (c as unknown[]).slice(0, 2))).toEqual([
      ["chat_read_past_chats", { message: "m1", words: "vending price" }],
      ["chat_read_past_chat", { message: "m1", chat: ID, around: 7, words: "setup fee" }],
      ["chat_read_past_chat", { message: "m1", chat: ID, around: null, words: null }],
    ]);
    expect((await lookUp(call("past_chats", { words: " " }), context(read))).ok).toBe(false);
    expect((await lookUp(call("read_past_chat", { id: "x", title: "T" }), context(read))).ok).toBe(false);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("stops looking back after so many times in one reply, and only that", async () => {
    const read = vi.fn(async () => ({}));
    const reply = context(read);
    for (let i = 0; i < MEMORY_LOOKUPS; i++) {
      expect((await lookUp(call("past_chats", { words: "price" }), { ...reply })).ok).toBe(true);
    }
    const more = await lookUp(call("read_past_chat", { id: ID, title: "T" }), { ...reply });
    expect(more).toEqual({ output: expect.stringContaining("Answer from what you have"), ok: false });
    expect(read).toHaveBeenCalledTimes(MEMORY_LOOKUPS);
    expect((await lookUp(call("tasks"), reply)).ok).toBe(true);
  });

  it("passes the database's own sentence on, and no other error", async () => {
    const failing = (error: Error) => lookUp(call("tasks", { project: "Nope" }), context(async () => { throw error; }));
    expect(await failing(new LookupError("There is no project with that name."))).toEqual({ output: "There is no project with that name.", ok: false });
    expect((await failing(new Error("connect 10.0.0.1 password"))).output).toBe("That could not be read just now.");
    expect((await lookUp(call("delete_everything"), context(async () => ({})))).ok).toBe(false);
  });

  it("reads a build log from Vercel with GET only, and never says which secret it used", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      const body = String(url).includes("/events") ? [{ text: "ok" }, { text: `Error: bad token=${KEY}` }] : { errorMessage: "Build failed", meta: {} };
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
    const { output, ok } = await lookUp(call("build_log", { id: ID }), context(async () => ({
      deployment: "dpl_1", secret_name: "VERCEL_TOKEN_OWN", project: "Bakery", title: "bakery failed", url: null,
    })));
    expect(ok).toBe(true);
    expect(asked.sort()).toEqual(["GET /v13/deployments/dpl_1", "GET /v3/deployments/dpl_1/events"]);
    expect(output).toContain("Error: bad token=[hidden]");
    expect(output).not.toMatch(/VERCEL_TOKEN|vercel-token/);
  });

  it("does not go to Vercel when the database says no", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { ok } = await lookUp(call("build_log", { id: ID }), context(async () => { throw new LookupError("Not your own project."); }));
    expect(ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("labels a lookup in plain words", () => {
  expect(lookupLabel(call("recent_activity", { project: "Bakery" }))).toBe("Recent activity: Bakery");
  expect(lookupLabel(call("made_up"))).toBe("Something unknown");
});
