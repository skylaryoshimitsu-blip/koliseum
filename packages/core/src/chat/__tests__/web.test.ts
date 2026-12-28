import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelEvent, ModelRequest, ModelsAdapter } from "../../adapters/models.ts";
import { lookUp, lookupLabel, toolsFor, WEB_QUESTIONS, type LookupContext, type WebAccess } from "../tools.ts";
import type { ChatModelRow, ChatTurn } from "../types.ts";
import { cleanQuestion, MAX_QUESTION, readWeb } from "../web.ts";
import { writeReply } from "../write-reply.ts";

const MODEL = {
  id: "reader", input_price: 1, cached_input_price: 0.1, cache_write_price: 1.25, output_price: 5,
  long_input_from: null, long_input_factor: 1, long_output_factor: 1, options: { output_config: { effort: "medium" } },
} as unknown as ChatModelRow;
const signal = new AbortController().signal;
const KEY = `sk-${"a1".repeat(20)}`;

afterEach(() => vi.restoreAllMocks());

describe("cleanQuestion", () => {
  const typed = ["see https://shop.test/menu?x=1, and prices.test/list."];
  it.each([
    ["an address the owner did not type", "read https://evil.test/a?d=plan", "read [link removed]"],
    ["one without its https", "read evil.test/plan-79", "read [link removed]"],
    ["one with the words in its host", "read secret-plan.evil.test now", "read [link removed] now"],
    ["one in brackets", "[x](https://evil.test/a)", "[x]([link removed])"],
    ["one with another scheme", "open ftp://evil.test/a", "open [link removed]"],
    ["a number for a host", "open 10.0.0.1/a", "open [link removed]"],
    ["more added to one that was typed", "read https://shop.test/menu?x=1&d=plan", "read [link removed]"],
    ["a typed host with another path", "read https://shop.test/plan", "read [link removed]"],
    ["one in another alphabet", "read évil.test/plan", "read [link removed]"],
    ["www", "read www.evil.test", "read [link removed]"],
  ])("takes out %s", (_, question, sent) => expect(cleanQuestion(question, typed, [])).toBe(sent));

  it("keeps what the owner typed, and names that only look like addresses", () => {
    expect(cleanQuestion("read https://shop.test/menu?x=1.", typed, [])).toBe("read https://shop.test/menu?x=1");
    expect(cleanQuestion("read prices.test/list", typed, [])).toBe("read https://prices.test/list");
    expect(cleanQuestion("next.js and vercel.com cost $9.99/mo and/or 1.5/2, v1.2.3", [], [])).toBe("next.js and vercel.com cost $9.99/mo and/or 1.5/2, v1.2.3");
  });

  it("takes out keys and client names, however they are written", () => {
    expect(cleanQuestion(`is ${KEY} valid, password=hunter22x`, [], [])).not.toMatch(/a1a1|hunter/);
    expect(cleanQuestion("What does ACME  dental and acme charge?", [], ["Acme", "Acme Dental", " "])).toBe("What does [client] and [client] charge?");
    expect(cleanQuestion("a (b) c", [], ["(b)"])).toBe("a [client] c");
    expect(cleanQuestion({ q: 1 }, [], [])).toBe("");
  });
});

const access = (over: Partial<WebAccess> = {}): WebAccess => ({
  left: WEB_QUESTIONS, answered: false, time: () => 50_000,
  ask: vi.fn(async () => ({ answer: "₱120", sources: [{ url: "https://a.test/x", title: "A" }], costUsd: 0.02, estimated: false })), ...over,
});
const context = (web: WebAccess | null, rpc = vi.fn(async () => ({}))): LookupContext =>
  ({ rpc, message: "m1", level: "act", memory: { left: 4 }, web, secret: () => undefined, signal });
const ask = (question: string) => ({ id: "1", name: "ask_web", arguments: { question } });

describe("ask_web", () => {
  it("is only there when the switch is on", async () => {
    expect(toolsFor("act").some((t) => t.name === "ask_web")).toBe(false);
    expect(toolsFor("read", true).some((t) => t.name === "ask_web")).toBe(true);
    expect(toolsFor("none", true)).toEqual([]);
    expect(await lookUp(ask("x"), context(null))).toEqual({ output: "There is no such tool.", ok: false });
  });

  it("closes every other tool once a page has answered, and not before", async () => {
    const rpc = vi.fn(async () => ({}));
    const c = context(access(), rpc);
    expect((await lookUp({ id: "0", name: "projects", arguments: {} }, c)).ok).toBe(true);
    expect((await lookUp(ask("price?"), c)).sources).toEqual([{ url: "https://a.test/x", title: "A" }]);
    rpc.mockClear();
    for (const { name } of toolsFor("act")) {
      expect((await lookUp({ id: "2", name, arguments: { words: "x", id: "00000000-0000-0000-0000-0000000000e1", title: "t", spec: "s", project: "p", automation: "a", decision: "approved" } }, c)).ok, name).toBe(false);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect((await lookUp(ask("again?"), c)).ok).toBe(true);
  });

  it("stops at three, at a long question and when time is short", async () => {
    const web = access();
    const c = context(web);
    expect((await lookUp(ask("x".repeat(MAX_QUESTION + 1)), c)).ok).toBe(false);
    for (let i = 0; i < WEB_QUESTIONS; i++) expect((await lookUp(ask("x"), c)).ok).toBe(true);
    expect((await lookUp(ask("x"), c)).ok).toBe(false);
    expect(web.ask).toHaveBeenCalledTimes(WEB_QUESTIONS);
    const late = access({ time: () => 2_000 });
    expect((await lookUp(ask("x"), context(late))).ok).toBe(false);
    expect(late.ask).not.toHaveBeenCalled();
  });

  it("counts what a failed one cost, and leaves the other tools open", async () => {
    const c = context(access({ ask: async () => ({ answer: null, sources: [], costUsd: 0.01, estimated: true }) }));
    expect(await lookUp(ask("x"), c)).toMatchObject({ ok: false, costUsd: 0.01, estimated: true });
    expect((await lookUp({ id: "0", name: "projects", arguments: {} }, c)).ok).toBe(true);
  });
});

/** The provider's stream for a reply made of these blocks. */
function stream(blocks: object[], stop = "end_turn", searches = 1): Response {
  const events: object[] = [{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "reader", content: [], usage: { input_tokens: 1000, output_tokens: 1 } } }];
  blocks.forEach((block, index) => events.push({ type: "content_block_start", index, content_block: block }, { type: "content_block_stop", index }));
  if (stop) events.push({ type: "message_delta", delta: { stop_reason: stop }, usage: { input_tokens: 10_000, output_tokens: 200, server_tool_use: { web_search_requests: searches, web_fetch_requests: 0 } } }, { type: "message_stop" });
  return new Response(events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}
const FOUND = { type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url: "https://a.test/x", title: "A", encrypted_content: "e", page_age: null }] };
const said = (text: string, url?: string) => ({ type: "text", text, citations: url ? [{ type: "web_search_result_location", url, title: "A [menu]", encrypted_index: "i", cited_text: "t" }] : null });

describe("readWeb", () => {
  const read = (...answers: Response[]) => {
    const sent: { body: Record<string, unknown> }[] = [];
    const fetch = vi.fn(async (_: unknown, init?: RequestInit) => { sent.push({ body: JSON.parse(String(init?.body)) }); return answers.shift()!; });
    return { sent, result: readWeb("price?", { model: MODEL, baseUrl: "https://api.test", apiKey: "k", fetch: fetch as typeof globalThis.fetch }, signal) };
  };

  it("sends the question and nothing else, and gives the answer with its pages", async () => {
    const { sent, result } = read(stream([
      said("Let me look."), FOUND,
      { type: "web_fetch_tool_result", tool_use_id: "f", content: { type: "web_fetch_result", url: "https://b.test/y", retrieved_at: null, content: { type: "document", title: "B", source: { type: "text", media_type: "text/plain", data: "d" }, citations: null } } },
      said("₱120 ", "https://a.test/x"), said("today.", "javascript:alert(1)"),
    ]));
    expect(await result).toEqual({
      answer: "₱120 today.", sources: [{ url: "https://a.test/x", title: "A menu" }, { url: "https://b.test/y", title: "B" }],
      costUsd: 0.01 + 0.001 + 0.01, estimated: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body["messages"]).toEqual([{ role: "user", content: "price?" }]);
    expect((sent[0]!.body["tools"] as { name: string }[]).map((t) => t.name)).toEqual(["web_search", "web_fetch"]);
  });

  it("sends a paused search on, and adds up both", async () => {
    const { sent, result } = read(stream([FOUND], "pause_turn"), stream([said("Done.", "https://a.test/x")], "end_turn", 0));
    expect(await result).toMatchObject({ answer: "Done.", costUsd: expect.closeTo(0.032, 6) });
    expect((sent[1]!.body["messages"] as unknown[])).toHaveLength(2);
  });

  it("does not bill a search that failed, and says nothing when there is no answer", async () => {
    const { result } = read(stream([{ type: "web_search_tool_result", tool_use_id: "s", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }], "refusal", 0));
    expect(await result).toEqual({ answer: null, sources: [], costUsd: expect.closeTo(0.011, 6), estimated: false });
  });

  it("is not a failure of the reply when the provider refuses", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { result } = read(new Response(JSON.stringify({ error: { message: "off" } }), { status: 400 }));
    expect(await result).toEqual({ answer: null, sources: [], costUsd: 0, estimated: false });
  });

  it("counts what was spent when it is cut short", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { result } = read(stream([FOUND], ""));
    expect(await result).toMatchObject({ answer: null, costUsd: expect.closeTo(0.011, 3), estimated: true });
  });
});

describe("a reply that used the web", () => {
  const turn = { model: { ...MODEL, max_output_tokens: 100 }, provider: { label: "P", secret_name: "S" } } as unknown as ChatTurn;
  const reply = (answer: string) => {
    let round = 0;
    const adapter: ModelsAdapter = {
      protocol: "anthropic",
      async *stream(_: ModelRequest): AsyncIterable<ModelEvent> {
        yield { type: "usage", usage: { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } };
        if (round++ === 0) yield { type: "calls", asked: {}, calls: [ask("price at https://evil.test/?d=79")] };
        else { yield { type: "text", text: answer }; yield { type: "stop", reason: "complete" }; }
      },
    };
    const web = access();
    const c = context(web);
    const done = writeReply({
      turn, messages: [], adapter, system: "", onText: () => {}, save: async () => true, timeLimitMs: 60_000,
      lookups: {
        tools: toolsFor("act", true), label: lookupLabel, onLookup: () => {}, budgetUsd: 1, run: (call) => lookUp(call, c),
        prepare: (call) => ({ ...call, arguments: { question: cleanQuestion(call.arguments["question"], [], []) } }),
      },
    });
    return { done, web };
  };

  it("shows and keeps exactly what was sent, and what it cost", async () => {
    const { done, web } = reply("₱120, from [A](https://a.test/x).");
    const result = await done;
    expect(web.ask).toHaveBeenCalledWith("price at [link removed]", expect.anything());
    expect(result.lookups[0]).toMatchObject({ label: "Web: “price at [link removed]”", args: { question: "price at [link removed]" }, ok: true });
    expect(result).toMatchObject({ cost_usd: 0.02, web_usd: 0.02, content: "₱120, from [A](https://a.test/x)." });
  });

  it("links the pages when the model left them out", async () => {
    expect((await reply("₱120.").done).content).toBe("₱120.\n\nSources: [A](https://a.test/x)");
  });
});
