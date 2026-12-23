/** OpenAI, and any provider offering its Responses API. */

import OpenAI from "openai";
import type { ModelEvent, ModelRequest, ModelsAdapter } from "../../models.ts";
import type { ModelsAdapterOptions } from "./index.ts";

export class OpenAiResponsesModels implements ModelsAdapter {
  readonly protocol = "openai-responses";
  readonly #client: OpenAI;

  constructor({ baseUrl, apiKey, fetch }: ModelsAdapterOptions) {
    this.#client = new OpenAI({ baseURL: baseUrl, apiKey, ...(fetch ? { fetch } : {}) });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const stream = await this.#client.responses.create({
      ...request.options,
      model: request.model,
      instructions: request.system,
      input: request.messages,
      max_output_tokens: request.maxOutputTokens,
      // Koliseum keeps the conversation; the provider need not.
      store: false,
      stream: true,
    }, { signal: request.signal });

    let refused = false;
    for await (const event of stream) {
      switch (event.type) {
        case "response.output_text.delta":
          yield { type: "text", text: event.delta };
          break;
        case "response.refusal.delta":
          refused = true;
          yield { type: "text", text: event.delta };
          break;
        case "error":
          throw new Error(event.message);
        case "response.failed":
          throw new Error(event.response.error?.message ?? "the provider could not finish the reply");
        case "response.completed":
        case "response.incomplete": {
          const { usage, incomplete_details: incomplete } = event.response;
          if (usage) {
            const cached = usage.input_tokens_details?.cached_tokens ?? 0;
            const written = usage.input_tokens_details?.cache_write_tokens ?? 0;
            yield {
              type: "usage",
              usage: {
                inputTokens: usage.input_tokens - cached - written,
                cachedInputTokens: cached,
                cacheWriteTokens: written,
                // total - input, because some providers leave thinking out of output_tokens.
                outputTokens: Math.max(usage.output_tokens, usage.total_tokens - usage.input_tokens),
              },
            };
          }
          yield {
            type: "stop",
            reason: refused || incomplete?.reason === "content_filter" ? "refused"
              : event.type === "response.incomplete" ? "length"
              : "complete",
          };
        }
      }
    }
  }
}
