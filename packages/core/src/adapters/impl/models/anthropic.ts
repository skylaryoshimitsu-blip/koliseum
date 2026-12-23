/** Claude, through the Messages API. */

import Anthropic from "@anthropic-ai/sdk";
import type { ModelEvent, ModelRequest, ModelsAdapter } from "../../models.ts";
import type { ModelsAdapterOptions } from "./index.ts";

export class AnthropicModels implements ModelsAdapter {
  readonly protocol = "anthropic";
  readonly #client: Anthropic;

  constructor({ baseUrl, apiKey, fetch }: ModelsAdapterOptions) {
    this.#client = new Anthropic({ baseURL: baseUrl, apiKey, ...(fetch ? { fetch } : {}) });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const stream = await this.#client.messages.create({
      ...request.options,
      model: request.model,
      max_tokens: request.maxOutputTokens,
      system: request.system,
      messages: request.messages,
      // Each turn resends the whole chat; this bills the repeated part at the cached price.
      cache_control: { type: "ephemeral" },
      stream: true,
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
          yield {
            type: "stop",
            reason: reason === "refusal" ? "refused"
              : reason === "max_tokens" || reason === "model_context_window_exceeded" ? "length"
              : "complete",
          };
        }
      }
    }
  }
}
