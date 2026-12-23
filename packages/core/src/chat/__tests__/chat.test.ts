import { describe, expect, it } from "vitest";
import type { ModelEvent, ModelRequest, ModelsAdapter } from "../../adapters/models.ts";
import { costUsd, explain, writeReply, type ChatModelRow, type ChatTurn, type LookupDeps } from "../index.ts";

const MODEL: ChatModelRow = {
  id: "m", provider_id: "p", label: "M", hint: "", input_price: 4, cached_input_price: 0.2,
  cache_write_price: 5, output_price: 20, long_input_from: null, long_input_factor: 1,
  long_output_factor: 1, max_output_tokens: 1000, options: {}, enabled: true, sort: 1, tools: "read", files: ["image"],
};
const TURN: ChatTurn = {
  conversation_id: "c", message_id: "r", model: MODEL,
  provider: { id: "p", label: "Provider", protocol: "openai-chat", base_url: "https://x", secret_name: "X_API_KEY" },
  context: null, history: [{ role: "user", content: "Hi there" }],
};
const USAGE = { inputTokens: 1000, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 500 };

function adapter(stream: (r: ModelRequest) => AsyncIterable<ModelEvent>): ModelsAdapter {
  return { protocol: "openai-chat", stream };
}
/** Writes "partial", then waits until it is aborted, like a model that keeps going. */
const endless = adapter(async function* ({ signal }) {
  yield { type: "text", text: "partial" };
  await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
});

function reply(model: ModelsAdapter, over: Partial<Parameters<typeof writeReply>[0]> = {}) {
  return writeReply({
    turn: TURN, messages: [{ role: "user", content: "Hi there" }], adapter: model, system: "s", onText: () => {}, save: async () => true,
    timeLimitMs: 5_000, saveEveryMs: 5, ...over,
  });
}

describe("costUsd", () => {
  it("charges each kind of token at its own price", () => {
    expect(costUsd({ inputTokens: 1e6, cachedInputTokens: 1e6, cacheWriteTokens: 1e6, outputTokens: 1e6 }, MODEL))
      .toBeCloseTo(4 + 0.2 + 5 + 20);
  });

  it("applies the long-input rates from the threshold, counting cached input", () => {
    const long = { ...MODEL, long_input_from: 1000, long_input_factor: 2, long_output_factor: 1.5 };
    const usage = { inputTokens: 100, cachedInputTokens: 899, cacheWriteTokens: 0, outputTokens: 10 };
    expect(costUsd(usage, long)).toBeCloseTo(costUsd(usage, MODEL), 10);
    const over = { ...usage, cachedInputTokens: 900 };
    expect(costUsd(over, long)).toBeCloseTo((2 * (100 * 4 + 900 * 0.2) + 1.5 * 10 * 20) / 1e6, 10);
  });
});

describe("writeReply", () => {
  it("passes text on and records the provider's own counts", async () => {
    const seen: string[] = [];
    const result = await reply(adapter(async function* () {
      yield { type: "text", text: "Hel" };
      yield { type: "text", text: "lo" };
      yield { type: "stop", reason: "complete" };
      yield { type: "usage", usage: USAGE }; // some providers send the counts last
    }), { onText: (t) => seen.push(t) });
    expect(seen).toEqual(["Hel", "lo"]);
    expect(result).toMatchObject({ content: "Hello", status: "complete", error: null, input_tokens: 1000, cost_estimated: false });
    expect(result.cost_usd).toBeCloseTo(0.014);
  });

  it("stops when the saved row says so, keeping the text and an estimated cost", async () => {
    const saves: string[] = [];
    const result = await reply(endless, { save: async ({ content }) => { saves.push(content); return saves.length < 3; } });
    expect(result).toMatchObject({ content: "partial", status: "stopped", error: null, cost_estimated: true });
    expect(result.cost_usd).toBeGreaterThan(0);
    expect(saves).toContain("partial");
  });

  it("settles as cut off at the time limit", async () => {
    expect(await reply(endless, { timeLimitMs: 20 })).toMatchObject({ content: "partial", status: "cut_off", cost_estimated: true });
  });

  it("keeps going when a save fails", async () => {
    const result = await reply(adapter(async function* () {
      await new Promise((r) => setTimeout(r, 25));
      yield { type: "text", text: "ok" };
      yield { type: "usage", usage: USAGE };
      yield { type: "stop", reason: "complete" };
    }), { save: async () => { throw new Error("database busy"); } });
    expect(result).toMatchObject({ content: "ok", status: "complete" });
  });

  it("costs nothing when the provider turned the call away", async () => {
    const result = await reply(adapter(async function* () {
      throw Object.assign(new Error("Incorrect API key provided: sk-ab****yz"), { status: 401 });
    }));
    expect(result).toMatchObject({
      status: "failed", cost_usd: 0, output_tokens: null, error: "Provider did not accept the key saved as X_API_KEY.",
    });
  });

  it("does not call a dropped connection complete", async () => {
    const result = await reply(adapter(async function* () { yield { type: "text", text: "half" }; }));
    expect(result).toMatchObject({ status: "failed", content: "half", cost_estimated: true });
  });

  it("says when the model declined", async () => {
    const result = await reply(adapter(async function* () {
      yield { type: "usage", usage: USAGE };
      yield { type: "stop", reason: "refused" };
    }));
    expect(result.status).toBe("refused");
    expect(result.error).toMatch(/declined/);
  });
});

describe("writeReply with lookups", () => {
  const CALLS: ModelEvent[] = [
    { type: "usage", usage: USAGE },
    { type: "calls", calls: [{ id: "1", name: "projects", arguments: {} }], asked: "as it came" },
  ];
  const looking = (over: Partial<LookupDeps> = {}): LookupDeps => ({
    tools: [{ name: "projects", description: "", parameters: {} }], label: () => "Projects", onLookup: () => {},
    run: async () => ({ output: "{}", ok: true }), budgetUsd: 20, ...over,
  });

  it("looks up, answers, and adds up what every call cost", async () => {
    const sent: ModelRequest[] = [], live: string[] = [];
    const result = await reply(adapter(async function* (request) {
      sent.push(structuredClone({ ...request, signal: undefined }));
      if (sent.length === 1) {
        yield { type: "text", text: "Checking." };
        yield* CALLS;
      } else {
        yield { type: "text", text: "All fine." };
        yield { type: "usage", usage: USAGE };
        yield { type: "stop", reason: "complete" };
      }
    }), { lookups: looking({ onLookup: (l) => live.push(l) }) });
    expect(sent[1]?.rounds).toEqual([{ asked: "as it came", results: [{ id: "1", output: "{}", ok: true }] }]);
    expect(live).toEqual(["Projects"]);
    expect(result).toMatchObject({
      content: "Checking.\n\nAll fine.", status: "complete", input_tokens: 2000, output_tokens: 1000, cost_estimated: false,
      lookups: [{ tool: "projects", label: "Projects", ok: true }],
    });
    expect(result.cost_usd).toBeCloseTo(0.028);
  });

  it("stops between lookups once the month's limit is used up", async () => {
    const result = await reply(adapter(async function* () { yield* CALLS; }), { lookups: looking({ budgetUsd: 0.01 }) });
    expect(result).toMatchObject({ status: "cut_off", lookups: [], cost_usd: 0.014 });
    expect(result.error).toMatch(/limit is used up/);
  });

  it("does not let a model look things up for ever", async () => {
    const closed: unknown[] = [];
    const result = await reply(adapter(async function* ({ toolsClosed }) {
      closed.push(toolsClosed);
      yield* CALLS;
    }), { lookups: looking(), timeLimitMs: 120_000 });
    expect(closed).toEqual([false, false, false, false, false, false, true]);
    expect(result.lookups).toHaveLength(6);
  });

  it("can be stopped during a lookup, and the record says it did not finish", async () => {
    const result = await reply(adapter(async function* () { yield* CALLS; }), {
      timeLimitMs: 20,
      lookups: looking({
        run: (_, signal) => new Promise((done) => signal.addEventListener("abort", () => done({ output: "", ok: false }))),
      }),
    });
    expect(result).toMatchObject({ status: "cut_off", lookups: [{ ok: null }], cost_usd: 0.014 });
  });

  it("offers nothing to a model without tools", async () => {
    let sent: ModelRequest | undefined;
    await reply(adapter(async function* (request) { sent = request; yield { type: "stop", reason: "complete" }; }));
    expect(sent).not.toHaveProperty("tools");
  });
});

describe("explain", () => {
  it("never repeats a key", () => {
    expect(explain(new Error("rejected sk-proj-abc123 today"), "P", "P_API_KEY")).toBe("P: rejected [key] today");
  });
});
