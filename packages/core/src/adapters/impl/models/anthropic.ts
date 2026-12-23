/** Claude, through the Messages API. */

import Anthropic from "@anthropic-ai/sdk";
import type { ModelEvent, ModelMessage, ModelRequest, ModelsAdapter } from "../../models.ts";
import type { ModelsAdapterOptions } from "./index.ts";

export class AnthropicModels implements ModelsAdapter {
  readonly protocol = "anthropic";
  readonly #client: Anthropic;

  constructor({ baseUrl, apiKey, fetch }: ModelsAdapterOptions) {
    this.#client = new Anthropic({ baseURL: baseUrl, apiKey, ...(fetch ? { fetch } : {}) });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const { tools, rounds = [] } = request;
    const stream = this.#client.messages.stream({
      ...request.options,
      model: request.model,
      max_tokens: request.maxOutputTokens,
      system: request.system,
      messages: [
        ...request.messages.map(message),
        ...rounds.flatMap(({ asked, results }): Anthropic.MessageParam[] => [
          { role: "assistant", content: asked as Anthropic.ContentBlockParam[] },
          {
            role: "user",
            content: results.map(({ id, output, ok }) => ({
              type: "tool_result", tool_use_id: id, content: output, is_error: !ok,
            })),
          },
        ]),
      ],
      ...(tools ? {
        tools: tools.map(({ name, description, parameters }) => ({
          name, description, input_schema: parameters as Anthropic.Tool.InputSchema,
        })),
        tool_choice: { type: request.toolsClosed ? "none" : "auto" },
      } : {}),
      // Each turn resends the whole chat; this bills the repeated part at the cached price.
      cache_control: { type: "ephemeral" },
    }, { signal: request.signal });

    const usage = { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield { type: "text", text: event.delta.text };
      } else if (event.type === "message_start" || event.type === "message_delta") {
        const counts = event.type === "message_start" ? event.message.usage : event.usage;
        usage.inputTokens = counts.input_tokens ?? usage.inputTokens;
        usage.cachedInputTokens = counts.cache_read_input_tokens ?? usage.cachedInputTokens;
        usage.cacheWriteTokens = counts.cache_creation_input_tokens ?? usage.cacheWriteTokens;
        usage.outputTokens = counts.output_tokens;
        yield { type: "usage", usage: { ...usage } };
        if (event.type === "message_delta" && event.delta.stop_reason) {
          const reason = event.delta.stop_reason;
          if (reason === "tool_use") continue;
          yield {
            type: "stop",
            reason: reason === "refusal" ? "refused"
              : reason === "max_tokens" || reason === "model_context_window_exceeded" ? "length"
              : "complete",
          };
        }
      }
    }

    const { stop_reason: ended, content } = await stream.finalMessage();
    if (ended !== "tool_use") return;
    yield {
      type: "calls",
      calls: content.flatMap((block) => block.type === "tool_use"
        ? [{ id: block.id, name: block.name, arguments: block.input as Record<string, unknown> }]
        : []),
      asked: content,
    };
  }
}

function message({ role, content, files }: ModelMessage): Anthropic.MessageParam {
  if (!files) return { role, content };
  return {
    role,
    content: [
      ...files.map(({ name, mediaType, data }): Anthropic.ContentBlockParam => mediaType === "application/pdf"
        ? { type: "document", title: name, source: { type: "base64", media_type: mediaType, data } }
        : { type: "image", source: { type: "base64", media_type: mediaType, data } }),
      ...(content ? [{ type: "text" as const, text: content }] : []),
    ],
  };
}
