/** Any provider, gateway or local server offering Chat Completions. */

import OpenAI from "openai";
import { readArguments, type ModelEvent, type ModelMessage, type ModelRequest, type ModelsAdapter } from "../../models.ts";
import type { ModelsAdapterOptions } from "./index.ts";

export class OpenAiChatModels implements ModelsAdapter {
  readonly protocol = "openai-chat";
  readonly #client: OpenAI;

  constructor({ baseUrl, apiKey, fetch }: ModelsAdapterOptions) {
    this.#client = new OpenAI({ baseURL: baseUrl, apiKey, ...(fetch ? { fetch } : {}) });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const { tools, rounds = [] } = request;
    const stream = await this.#client.chat.completions.create({
      ...request.options,
      model: request.model,
      messages: [
        { role: "system", content: request.system },
        ...request.messages.map(message),
        ...rounds.flatMap(({ asked, results }): OpenAI.ChatCompletionMessageParam[] => [
          asked as OpenAI.ChatCompletionAssistantMessageParam,
          ...results.map(({ id, output }) => ({ role: "tool" as const, tool_call_id: id, content: output })),
        ]),
      ],
      ...(tools ? {
        tools: tools.map((tool) => ({ type: "function" as const, function: tool })),
        tool_choice: request.toolsClosed ? "none" as const : "auto" as const,
      } : {}),
      max_completion_tokens: request.maxOutputTokens,
      stream: true,
      stream_options: { include_usage: true },
    }, { signal: request.signal });

    let refused = false;
    let said = "";
    // Each call arrives in pieces, told apart by its index.
    const asked: { id: string; type: "function"; function: { name: string; arguments: string } }[] = [];
    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      if (choice?.delta?.refusal) refused = true;
      const text = choice?.delta?.content ?? choice?.delta?.refusal;
      if (text) {
        said += text;
        yield { type: "text", text };
      }
      for (const { index, id, function: part } of choice?.delta?.tool_calls ?? []) {
        const call = asked[index] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
        call.id ||= id ?? "";
        call.function.name ||= part?.name ?? "";
        call.function.arguments += part?.arguments ?? "";
      }
      // Some servers finish with "stop" even when they are asking for a tool.
      if (asked.length > 0 && (choice?.finish_reason === "tool_calls" || choice?.finish_reason === "stop")) {
        const calls = asked.filter(Boolean);
        yield {
          type: "calls",
          calls: calls.map((c) => ({ id: c.id, name: c.function.name, arguments: readArguments(c.function.arguments) })),
          asked: { role: "assistant", content: said || null, tool_calls: calls },
        };
      } else if (choice?.finish_reason) {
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

function message({ role, content, files }: ModelMessage): OpenAI.ChatCompletionMessageParam {
  if (!files || role !== "user") return { role, content };
  return {
    role,
    content: [
      ...files.map(({ kind, name, mediaType, data }): OpenAI.ChatCompletionContentPart => {
        const url = `data:${mediaType};base64,${data}`;
        return kind === "pdf"
          ? { type: "file", file: { filename: name, file_data: url } }
          : { type: "image_url", image_url: { url } };
      }),
      ...(content ? [{ type: "text" as const, text: content }] : []),
    ],
  };
}
