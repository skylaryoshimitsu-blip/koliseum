/**
 * Layer: models.
 *
 * A text/LLM provider behind Chat. Which providers and models exist is data
 * (public.model_providers and public.chat_models), so adding one that speaks a
 * protocol below is a new row plus its key. Only a provider with a protocol of
 * its own needs code: one more adapter in impl/models.
 */

/**
 * How a provider is spoken to.
 *
 *   anthropic          Claude's Messages API
 *   openai-responses   OpenAI's Responses API, also Grok's recommended one
 *   openai-chat        Chat Completions, the format most other providers,
 *                      gateways and local servers offer
 */
export type ModelProtocol = "anthropic" | "openai-responses" | "openai-chat";

export interface ModelMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ModelRequest {
  /** The provider's own name for the model. */
  model: string;
  system: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  /** Provider-specific settings for this model, sent as they are. */
  options?: Record<string, unknown>;
  /** Abort the in-flight request. */
  signal?: AbortSignal;
}

/** The four token counts never overlap, so each is charged at its own price. */
export interface ModelUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  /** Everything generated, thinking included. */
  outputTokens: number;
}

export type ModelStopReason = "complete" | "length" | "refused";

export type ModelEvent =
  | { type: "text"; text: string }
  /** Totals so far; a later one replaces an earlier one. */
  | { type: "usage"; usage: ModelUsage }
  | { type: "stop"; reason: ModelStopReason };

export interface ModelsAdapter {
  readonly protocol: ModelProtocol;
  /** One reply, as it is written. Throws when the provider refuses the call. */
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
}
