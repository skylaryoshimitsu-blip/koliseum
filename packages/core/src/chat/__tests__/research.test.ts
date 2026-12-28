import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { reportParts } from "../report-parts.ts";
import { workOnResearch, type ResearchJob, type ResearchSetup } from "../research.ts";
import { toolsFor } from "../tools.ts";

const REPORT = "# Ovens\n## Short answer\nBuy B.\n## Details\nLong.\n## Couldn't confirm\nC's price.\n## Sources\n- [A](https://a.test)\n- [B](https://b.test)";
const use = (name: string, input: object) => ({ type: "agent.tool_use", name, input });
const says = (text: string) => ({ type: "agent.message", content: [{ type: "text", text }] });
const idle = (type: string) => ({ type: "session.status_idle", stop_reason: { type } });
const LOOKED = [{ type: "user.message", content: [] }, use("web_search", { query: "ovens" }), use("web_fetch", { url: "https://a.test/p" }), use("web_fetch", { url: "https://a.test/p" })];

/** Anthropic, as far as this uses it. */
function world(session: { status?: string; cents?: string; events?: object[]; known?: object[]; refuse?: Record<string, number> } = {}) {
  const sent: { call: string; body: Record<string, unknown> }[] = [];
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call = `${init?.method?.toUpperCase() ?? "GET"} ${url.pathname.replace("/v1/", "")}`;
    sent.push({ call, body: init?.body ? JSON.parse(String(init.body)) : {} });
    const refused = session.refuse?.[call];
    if (refused) return answer({ type: "error", error: { type: "e", message: "Your credit balance is too low" } }, refused);
    const state = { id: "s1", status: session.status ?? "running", usage: { list_cost: { amount: session.cents ?? "124", currency: "USD" } }, metadata: {}, created_at: new Date().toISOString() };
    if (call === "GET sessions") return answer({ data: session.known ?? [], next_page: null });
    if (call === "GET sessions/s1/events") return answer({ data: session.events ?? [], next_page: null });
    if (call === "POST agents") return answer({ id: "a1", version: 1 });
    if (call === "POST environments") return answer({ id: "e1" });
    return answer(state);
  });
  const saved: Record<string, unknown>[] = [], ended: [string | null, string | undefined][] = [];
  let setup: ResearchSetup | null = null;
  const work = (job: Partial<ResearchJob> = {}) => workOnResearch({
    id: "r1", state: "running", title: "Ovens", brief: "Compare ovens.", model: "claude-opus-5-6", limit_usd: 3, session_id: "s1",
    tried: false, stop_asked: false, cut_short: null, minutes: 5, writing_minutes: null, setup, ...job,
  }, {
    client: new Anthropic({ apiKey: "k", maxRetries: 0, fetch }),
    saveSetup: async (made) => { setup = made; },
    save: async (now) => { saved.push({ ...now }); },
    end: async (report, error) => { ended.push([report, error]); },
  });
  return { work, sent, saved, ended, calls: () => sent.map((s) => s.call) };
}
const NEW = { state: "starting", session_id: null, minutes: 0 } as const;

describe("starting research", () => {
  it("sends the brief alone, with only web tools and part of the limit", async () => {
    const w = world();
    await w.work(NEW);
    expect(w.calls().sort()).toEqual(["POST agents", "POST environments", "POST sessions"]);
    const [tools] = w.sent.find((s) => s.call === "POST agents")!.body["tools"] as { default_config: object; configs: { name: string }[] }[];
    expect(tools!.default_config).toEqual({ enabled: false });
    expect(tools!.configs.map((c) => c.name)).toEqual(["web_search", "web_fetch"]);
    const { body } = w.sent.at(-1)!;
    expect(body["budget"]).toEqual({ type: "limit", max_list_cost: { amount: "240", currency: "USD" } });
    expect(body["agent"]).toMatchObject({ id: "a1", model: { id: "claude-opus-5-6" } });
    expect(JSON.stringify(body["initial_events"])).toMatch(/^\[\{"type":"user.message","content":\[\{"type":"text","text":"Today is [\d-]+\.\\n\\n<brief>\\nCompare ovens\.\\n<\/brief>"\}\]\}\]$/);
    expect(w.saved).toEqual([{ session_id: "s1", state: "running" }]);
    // The next one uses the same researcher.
    await w.work({ ...NEW, id: "r2" });
    expect(w.calls().filter((c) => c === "POST agents")).toHaveLength(1);
  });

  it("finds one whose start was lost instead of paying twice", async () => {
    const w = world({ known: [{ id: "s0", metadata: { research: "other" }, created_at: new Date().toISOString() }, { id: "s1", metadata: { research: "r1" }, created_at: new Date().toISOString() }] });
    await w.work({ ...NEW, tried: true });
    expect(w.calls()).not.toContain("POST sessions");
    expect(w.saved).toEqual([{ session_id: "s1", state: "running" }]);
  });

  it("says why it was refused, and tries again when Anthropic is only busy", async () => {
    const no = world({ refuse: { "POST sessions": 400 } });
    await no.work(NEW);
    expect(no.ended).toEqual([[null, "Anthropic would not start it: Your credit balance is too low"]]);
    const busy = world({ refuse: { "POST sessions": 529 } });
    await expect(busy.work(NEW)).rejects.toThrow();
    expect(busy.ended).toEqual([]);
    await busy.work({ ...NEW, minutes: 11 });
    expect(busy.ended).toHaveLength(1);
  });

  it("starts nothing once it was stopped", async () => {
    const w = world();
    await w.work({ ...NEW, stop_asked: true });
    expect(w.calls()).not.toContain("POST sessions");
    expect(w.ended).toHaveLength(1);
  });
});

describe("while it goes", () => {
  it("shows what it did and spent", async () => {
    const w = world({ events: LOOKED });
    await w.work();
    expect(w.saved).toEqual([{ state: "running", searches: 1, pages: 1, cost_usd: 1.24, lately: [
      { kind: "page", text: "https://a.test/p" }, { kind: "page", text: "https://a.test/p" }, { kind: "search", text: "ovens" }] }]);
    expect(w.ended).toEqual([]);
  });

  it.each([
    ["at the limit", { status: "idle", cents: "243", events: [...LOOKED, idle("budget_reached")] }, {}, "limit", "343"],
    ["past all of it", { status: "idle", cents: "310", events: [...LOOKED, idle("budget_reached")] }, {}, "limit", "410"],
    ["when stopped", { events: LOOKED }, { stop_asked: true }, "stopped", "300"],
    ["after too long", { events: LOOKED }, { minutes: 41 }, "time", "300"],
    ["when it ends with nothing", { status: "idle", events: [...LOOKED, idle("retries_exhausted")] }, {}, "time", "300"],
  ])("has it write up %s", async (_, session, job, cut_short, amount) => {
    const w = world(session);
    await w.work(job);
    const [budget, events] = w.sent.slice(-2);
    expect(budget!.body["budget"]).toEqual({ type: "limit", max_list_cost: { amount, currency: "USD" } });
    expect((events!.body["events"] as { type: string }[]).map((e) => e.type)).toEqual(["user.interrupt", "user.message"]);
    expect(w.saved.at(-1)).toMatchObject({ state: "writing", cut_short });
    expect(w.ended).toEqual([]);
  });
});

describe("the end", () => {
  it("takes the report, not what it said on the way", async () => {
    const w = world({ status: "idle", events: [says("Let me look."), ...LOOKED, says(REPORT), idle("end_turn")] });
    await w.work();
    expect(w.ended).toEqual([[REPORT, undefined]]);
  });

  it("waits for the write-up, then takes what there is", async () => {
    const asked = [...LOOKED, says("old"), idle("budget_reached"), { type: "user.message", content: [] }];
    const early = world({ status: "idle", events: asked });
    await early.work({ state: "writing", writing_minutes: 1 });
    expect(early.ended).toEqual([]);
    const done = world({ status: "idle", events: [...asked, says(REPORT), idle("end_turn")] });
    await done.work({ state: "writing", writing_minutes: 1 });
    expect(done.ended[0]![0]).toBe(REPORT);
    expect(done.saved.at(-1)).toMatchObject({ state: "writing" });
  });

  it("gives a report more money rather than lose what was read", async () => {
    const asked = [...LOOKED, idle("budget_reached"), { type: "user.message", content: [] }];
    const out = [...asked, says("# Ovens\n## Short answer\nBuy"), idle("budget_reached")];
    const broke = world({ status: "idle", cents: "345", events: out });
    await broke.work({ state: "writing", writing_minutes: 2 });
    expect(broke.sent.at(-1)).toEqual({ call: "POST sessions/s1", body: { budget: { type: "limit", max_list_cost: { amount: "445", currency: "USD" } } } });
    expect(broke.saved.at(-1)).toMatchObject({ state: "writing", cost_usd: 3.45 });
    expect(broke.ended).toEqual([]);
    // Not without end: then what there is counts.
    const spent = world({ status: "idle", cents: "450", events: out });
    await spent.work({ state: "writing", writing_minutes: 2 });
    expect(spent.calls()).not.toContain("POST sessions/s1");
    expect(spent.ended[0]![0]).toMatch(/^# Ovens/);
  });

  it.each(["running", "writing"] as const)("takes a report that was finished just as the money ran out, while %s", async (state) => {
    const w = world({ status: "idle", cents: "345", events: [...LOOKED, says(REPORT), idle("budget_reached")] });
    await w.work({ state, writing_minutes: state === "writing" ? 1 : null });
    expect(w.ended).toEqual([[REPORT, undefined]]);
    expect(w.calls()).not.toContain("POST sessions/s1");
  });

  it("asks again when it paused without a report, for ten minutes", async () => {
    const w = world({ status: "idle", cents: "290", events: [...LOOKED, { type: "user.message", content: [] }, idle("end_turn")] });
    await w.work({ state: "writing", writing_minutes: 4 });
    expect(w.calls().slice(-2)).toEqual(["POST sessions/s1", "POST sessions/s1/events"]);
    expect(w.ended).toEqual([]);
    await w.work({ state: "writing", writing_minutes: 11 });
    expect(w.ended).toEqual([[null, "It was stopped before it had anything to write up."]]);
  });

  it("says so when Claude declines or the session is gone", async () => {
    const declined = world({ status: "idle", events: [idle("refusal")] });
    await declined.work();
    expect(declined.ended).toEqual([[null, "Claude declined to research this."]]);
    const gone = world({ refuse: { "GET sessions/s1": 404 } });
    await gone.work();
    expect(gone.saved).toEqual([{ session_id: null }]);
    expect(gone.ended[0]![0]).toBeNull();
  });

  it("deletes Anthropic's copy, with the last cost noted", async () => {
    const w = world({ status: "idle", cents: "210" });
    await w.work({ state: "done" });
    expect(w.calls().at(-1)).toBe("DELETE sessions/s1");
    expect(w.saved).toEqual([{ cost_usd: 2.1, session_id: null }]);
    const going = world();
    await going.work({ state: "failed" });
    expect(going.calls().at(-1)).toBe("POST sessions/s1/events");
  });
});

describe("reportParts", () => {
  it("leaves the details to the report's page and the sources apart", () => {
    expect(reportParts(REPORT)).toEqual({
      title: "Ovens", short: "## Short answer\nBuy B.\n## Couldn't confirm\nC's price.", sources: "- [A](https://a.test)\n- [B](https://b.test)", sourceCount: 2,
    });
  });
  it("shows one without the usual headings whole", () => {
    expect(reportParts("Just text.\n## Details\nx")).toEqual({ title: null, short: "Just text.\n## Details\nx", sources: null, sourceCount: 0 });
  });
});

it("only a model that may suggest can offer research", () => {
  expect(toolsFor("act").some((t) => t.name === "suggest_research")).toBe(true);
  expect(toolsFor("read", true).some((t) => t.name === "suggest_research")).toBe(false);
});
