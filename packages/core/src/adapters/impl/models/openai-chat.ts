/** Any provider, gateway or local server offering Chat Completions. */

import OpenAI from "openai";
import type { ModelEvent, ModelRequest, ModelsAdapter } from "../../models.ts";
import type { ModelsAdapterOptions } from "./index.ts";

export class OpenAiChatModels implements ModelsAdapter {
  readonly protocol = "openai-chat";
  readonly #client: OpenAI;

  constructor({ baseUrl, apiKey, fetch }: ModelsAdapterOptions) {
    this.#client = new OpenAI({ baseURL: baseUrl, apiKey, ...(fetch ? { fetch } : {}) });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const stream = await this.#client.chat.completions.create({
      ...request.options,
      model: request.model,
      messages: [{ role: "system", content: request.system }, ...request.messages],
      max_completion_tokens: request.maxOutputTokens,
      stream: true,
      stream_options: { include_usage: true },
    }, { signal: request.signal });

    let refused = false;
    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      if (choice?.delta?.refusal) refused = true;
      const text = choice?.delta?.content ?? choice?.delta?.refusal;
      if (text) yield { type: "text", text };
      if (choice?.finish_reason) {
        yield {
          type: "stop",
          reason: refused || choice.finish_reason === "content_filter" ? "refused"
            : choice.finish_reason === "length" ? "length"
            : "complete",
        };
      }
      if (chunk.usage) {
        const { prompt_tokens, completion_tokens, total_tokens, prompt_tokens_details } = chunk.usage;
        const cached = prompt_tokens_details?.cached_tokens ?? 0;
        const written = prompt_tokens_details?.cache_write_tokens ?? 0;
        yield {
          type: "usage",
          usage: {
            inputTokens: prompt_tokens - cached - written,
            cachedInputTokens: cached,
            cacheWriteTokens: written,
            // total - prompt, because some providers leave thinking out of completion_tokens.
            outputTokens: Math.max(completion_tokens, (total_tokens ?? 0) - prompt_tokens),
          },
        };
      }
    }
  }
}
