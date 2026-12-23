import { describe, expect, it } from "vitest";
import type { ModelEvent, ModelProtocol, ModelRequest } from "../../../models.ts";
import { createModelsAdapter } from "../index.ts";

/** A provider that streams the given events and remembers what it was sent. */
function provider(events: { event?: string; data: unknown }[], status = 200) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    sent.push({
      url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)),
    });
    if (status !== 200) {
      return new Response(JSON.stringify(events[0]?.data), { status, headers: { "content-type": "application/json", "x-should-retry": "false" } });
    }
    const text = events.map(({ event, data }) =>
      `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`).join("");
    return new Response(text, { headers: { "content-type": "text/event-stream" } });
  };
  return { sent, fetch };
}

async function run(
  protocol: ModelProtocol, baseUrl: string, fake: ReturnType<typeof provider>, options?: Record<string, unknown>,
  more: Partial<ModelRequest> = {},
): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  const adapter = createModelsAdapter(protocol, { baseUrl, apiKey: "test-key", fetch: fake.fetch });
  for await (const event of adapter.stream({
    model: "some-model", system: "Be brief.", messages: [{ role: "user", content: "Hi" }], maxOutputTokens: 100, options, ...more,
  })) out.push(event);
  return out;
}

const named = (data: { type: string } & Record<string, unknown>) => ({ event: data.type, data });

describe("anthropic", () => {
  const events = (stop: string) => [
    named({ type: "message_start", message: { content: [], usage: { input_tokens: 5, cache_read_input_tokens: 40, cache_creation_input_tokens: 7, output_tokens: 1 } } }),
    named({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
    named({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hidden" } }),
    named({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
    named({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hel" } }),
    named({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "lo" } }),
    named({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 12 } }),
    named({ type: "message_stop" }),
  ];

  it("streams text, never thinking, and ends with the totals", async () => {
    const fake = provider(events("end_turn"));
    const out = await run("anthropic", "https://api.anthropic.com", fake, { output_config: { effort: "low" } });
    expect(out.filter((e) => e.type === "text").map((e) => e.text).join("")).toBe("Hello");
    expect(out.filter((e) => e.type === "usage").at(-1)?.usage).toEqual({
      inputTokens: 5, cachedInputTokens: 40, cacheWriteTokens: 7, outputTokens: 12,
    });
    expect(out.at(-1)).toEqual({ type: "stop", reason: "complete" });
    expect(fake.sent[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(fake.sent[0]?.headers.get("authorization")).toBe("Bearer test-key");
    expect(fake.sent[0]?.body).toMatchObject({
      model: "some-model", system: "Be brief.", max_tokens: 100, output_config: { effort: "low" },
    });
  });

  it.each([["max_tokens", "length"], ["refusal", "refused"]])("reads %s as %s", async (stop, reason) => {
    const out = await run("anthropic", "https://api.anthropic.com", provider(events(stop)));
    expect(out.at(-1)).toEqual({ type: "stop", reason });
  });
});

describe("openai-responses", () => {
  const finish = (type: string, response: Record<string, unknown>) => [
    named({ type: "response.output_text.delta", delta: "Hello" }),
    named({ type, response }),
  ];

  it("splits cached tokens out and does not ask the provider to store the chat", async () => {
    const fake = provider(finish("response.completed", {
      incomplete_details: null,
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, output_tokens: 20, total_tokens: 120 },
    }));
    const out = await run("openai-responses", "https://api.openai.com/v1", fake);
    expect(out).toEqual([
      { type: "text", text: "Hello" },
      { type: "usage", usage: { inputTokens: 30, cachedInputTokens: 60, cacheWriteTokens: 10, outputTokens: 20 } },
      { type: "stop", reason: "complete" },
    ]);
    expect(fake.sent[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(fake.sent[0]?.headers.get("authorization")).toBe("Bearer test-key");
    expect(fake.sent[0]?.body).toMatchObject({ store: false, instructions: "Be brief.", max_output_tokens: 100 });
  });

  it("counts thinking a provider leaves out of its output total", async () => {
    const out = await run("openai-responses", "https://api.example.com/v1", provider(finish("response.incomplete", {
      incomplete_details: { reason: "max_output_tokens" },
      usage: { input_tokens: 32, output_tokens: 9, total_tokens: 135 },
    })));
    expect(out[1]).toMatchObject({ usage: { inputTokens: 32, outputTokens: 103 } });
    expect(out[2]).toEqual({ type: "stop", reason: "length" });
  });

  it("throws what the provider says went wrong", async () => {
    const fake = provider([named({ type: "response.failed", response: { error: { message: "overloaded" } } })]);
    await expect(run("openai-responses", "https://api.openai.com/v1", fake)).rejects.toThrow("overloaded");
  });
});

describe("openai-chat", () => {
  it("works for any provider offering chat completions", async () => {
    const fake = provider([
      { data: { choices: [{ index: 0, delta: { role: "assistant", content: "" } }] } },
      { data: { choices: [{ index: 0, delta: { content: "Hello" } }] } },
      { data: { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] } },
      { data: { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, prompt_tokens_details: { cached_tokens: 3 } } } },
      { data: "[DONE]" },
    ]);
    const out = await run("openai-chat", "https://models.example.com/v1", fake);
    expect(out).toEqual([
      { type: "text", text: "Hello" },
      { type: "stop", reason: "complete" },
      { type: "usage", usage: { inputTokens: 7, cachedInputTokens: 3, cacheWriteTokens: 0, outputTokens: 4 } },
    ]);
    expect(fake.sent[0]?.url).toBe("https://models.example.com/v1/chat/completions");
  });

  it("passes the status of a refused call on", async () => {
    const fake = provider([{ data: { error: { message: "bad key" } } }], 401);
    await expect(run("openai-chat", "https://models.example.com/v1", fake)).rejects.toMatchObject({ status: 401 });
  });
});

describe("tools", () => {
  const tools = [{ name: "tasks", description: "Open tasks.", parameters: { type: "object", properties: {} } }];
  const call = { id: "c1", name: "tasks", arguments: { project: "Bakery" } };
  const results = [{ id: "c1", output: "[]", ok: true }];
  const usage = { input_tokens: 5, output_tokens: 3, total_tokens: 8 };

  /** Asks for a tool, then returns what the second request sent back. */
  async function twoRounds(protocol: ModelProtocol, events: Parameters<typeof provider>[0]) {
    const fake = provider(events);
    const out = await run(protocol, "https://x.example", fake, undefined, { tools });
    const last = out.find((e) => e.type === "calls");
    if (last?.type !== "calls") throw new Error("no calls");
    expect(last.calls).toEqual([call]);
    expect(out.some((e) => e.type === "stop")).toBe(false);
    await run(protocol, "https://x.example", fake, undefined, { tools, rounds: [{ asked: last.asked, results }], toolsClosed: true });
    return fake.sent.map((s) => s.body);
  }

  it("anthropic: sends the round back as it came, thinking included", async () => {
    const [first, second] = await twoRounds("anthropic", [
      named({ type: "message_start", message: { content: [], usage: { input_tokens: 5, output_tokens: 1 } } }),
      named({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
      named({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } }),
      named({ type: "content_block_stop", index: 0 }),
      named({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      named({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Looking." } }),
      named({ type: "content_block_stop", index: 1 }),
      named({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "c1", name: "tasks", input: {} } }),
      named({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"project":' } }),
      named({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"Bakery"}' } }),
      named({ type: "content_block_stop", index: 2 }),
      named({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } }),
      named({ type: "message_stop" }),
    ]);
    expect(first).toMatchObject({ tools: [{ name: "tasks", input_schema: { type: "object" } }], tool_choice: { type: "auto" } });
    expect(second).toMatchObject({ tool_choice: { type: "none" } });
    expect((second!["messages"] as unknown[]).slice(1)).toEqual([
      { role: "assistant", content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: "Looking." },
        { type: "tool_use", id: "c1", name: "tasks", input: { project: "Bakery" } },
      ] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "[]", is_error: false }] },
    ]);
  });

  it("openai-responses: sends every output item back, reasoning included", async () => {
    const output = [
      { type: "reasoning", id: "r1", summary: [], encrypted_content: "xyz" },
      { type: "function_call", id: "f1", call_id: "c1", name: "tasks", arguments: '{"project":"Bakery"}' },
    ];
    const [first, second] = await twoRounds("openai-responses", [
      named({ type: "response.completed", response: { incomplete_details: null, output, usage } }),
    ]);
    expect(first).toMatchObject({ tools: [{ type: "function", name: "tasks", strict: false }], tool_choice: "auto" });
    expect(second).toMatchObject({ tool_choice: "none" });
    expect((second!["input"] as unknown[]).slice(1)).toEqual([...output, { type: "function_call_output", call_id: "c1", output: "[]" }]);
  });

  it("openai-chat: puts a call together from its pieces", async () => {
    const piece = (part: unknown) => ({ data: { choices: [{ index: 0, delta: { tool_calls: [part] } }] } });
    const [first, second] = await twoRounds("openai-chat", [
      piece({ index: 0, id: "c1", type: "function", function: { name: "tasks", arguments: "" } }),
      piece({ index: 0, function: { arguments: '{"project":' } }),
      piece({ index: 0, function: { arguments: '"Bakery"}' } }),
      { data: { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] } },
      { data: "[DONE]" },
    ]);
    expect(first).toMatchObject({ tools: [{ type: "function", function: { name: "tasks" } }], tool_choice: "auto" });
    expect((second!["messages"] as unknown[]).slice(2)).toEqual([
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "tasks", arguments: '{"project":"Bakery"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "[]" },
    ]);
  });
});

describe("attached files", () => {
  const files: ModelRequest["messages"][number]["files"] = [
    { kind: "image", name: "a.png", mediaType: "image/png", data: "QUJD", tokens: 1 },
    { kind: "pdf", name: "b.pdf", mediaType: "application/pdf", data: "REVG", tokens: 1 },
  ];
  const messages: ModelRequest["messages"] = [
    { role: "user", content: "Look", files }, { role: "assistant", content: "Seen" }, { role: "user", content: "", files: files.slice(0, 1) },
  ];
  const png = "data:image/png;base64,QUJD", pdf = "data:application/pdf;base64,REVG";
  const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } };

  it.each<[ModelProtocol, string, unknown[]]>([
    ["anthropic", "messages", [
      { role: "user", content: [
        picture, { type: "document", title: "b.pdf", source: { type: "base64", media_type: "application/pdf", data: "REVG" } },
        { type: "text", text: "Look" },
      ] },
      { role: "assistant", content: "Seen" },
      { role: "user", content: [picture] },
    ]],
    ["openai-responses", "input", [
      { role: "user", content: [
        { type: "input_image", detail: "auto", image_url: png }, { type: "input_file", filename: "b.pdf", file_data: pdf },
        { type: "input_text", text: "Look" },
      ] },
      { role: "assistant", content: "Seen" },
      { role: "user", content: [{ type: "input_image", detail: "auto", image_url: png }] },
    ]],
    ["openai-chat", "messages", [
      { role: "system", content: "Be brief." },
      { role: "user", content: [
        { type: "image_url", image_url: { url: png } }, { type: "file", file: { filename: "b.pdf", file_data: pdf } },
        { type: "text", text: "Look" },
      ] },
      { role: "assistant", content: "Seen" },
      { role: "user", content: [{ type: "image_url", image_url: { url: png } }] },
    ]],
  ])("go to %s in its own form, before the text", async (protocol, key, expected) => {
    const fake = provider([]);
    await run(protocol, "https://x.test/v1", fake, undefined, { messages }).catch(() => {});
    expect(fake.sent[0]?.body[key]).toEqual(expected);
  });
});
