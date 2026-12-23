/** OpenAI, and any provider offering its Responses API. */

import OpenAI from "openai";
import { readArguments, type ModelEvent, type ModelMessage, type ModelRequest, type ModelsAdapter } from "../../models.ts";
import type { ModelsAdapterOptions } from "./index.ts";

export class OpenAiResponsesModels implements ModelsAdapter {
  readonly protocol = "openai-responses";
  readonly #client: OpenAI;

  constructor({ baseUrl, apiKey, fetch }: ModelsAdapterOptions) {
    this.#client = new OpenAI({ baseURL: baseUrl, apiKey, ...(fetch ? { fetch } : {}) });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const { tools, rounds = [] } = request;
    const stream = await this.#client.responses.create({
      ...request.options,
      model: request.model,
      instructions: request.system,
      input: [
        ...request.messages.map(message),
        ...rounds.flatMap(({ asked, results }): OpenAI.Responses.ResponseInputItem[] => [
          ...asked as OpenAI.Responses.ResponseInputItem[],
          ...results.map(({ id, output }) => ({ type: "function_call_output" as const, call_id: id, output })),
        ]),
      ],
      ...(tools ? {
        tools: tools.map((tool) => ({ type: "function" as const, strict: false, ...tool })),
        tool_choice: request.toolsClosed ? "none" as const : "auto" as const,
      } : {}),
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
          const calls = (event.response.output ?? []).filter((item) => item.type === "function_call");
          if (event.type === "response.completed" && !refused && calls.length > 0) {
            yield {
              type: "calls",
              calls: calls.map((c) => ({ id: c.call_id, name: c.name, arguments: readArguments(c.arguments) })),
              asked: event.response.output,
            };
            break;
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

function message({ role, content, files }: ModelMessage): OpenAI.Responses.EasyInputMessage {
  if (!files) return { role, content };
  return {
    role,
    content: [
      ...files.map(({ kind, name, mediaType, data }): OpenAI.Responses.ResponseInputContent => {
        const url = `data:${mediaType};base64,${data}`;
        return kind === "pdf"
          ? { type: "input_file", filename: name, file_data: url }
          : { type: "input_image", detail: "auto", image_url: url };
      }),
      ...(content ? [{ type: "input_text" as const, text: content }] : []),
    ],
  };
}
