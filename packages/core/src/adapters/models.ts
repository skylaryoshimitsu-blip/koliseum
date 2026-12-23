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
  /** Can be empty when there are files. */
  content: string;
  files?: ModelFile[];
}

/** An image or PDF sent with a message. */
export interface ModelFile {
  kind: "image" | "pdf";
  name: string;
  mediaType: "image/png" | "image/jpeg" | "application/pdf";
  /** Base64. */
  data: string;
  /** About what it costs to read, for when the provider does not say. */
  tokens: number;
}

/** Something the model may ask Koliseum to do. Parameters are a JSON schema. */
export interface ModelTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** One round of tool use inside a reply: what the model asked for, and what it got. */
export interface ModelToolRound {
  /** The provider's own record of the round. It has to go back exactly as it came. */
  asked: unknown;
  results: { id: string; output: string; ok: boolean }[];
}

export interface ModelRequest {
  /** The provider's own name for the model. */
  model: string;
  system: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  tools?: ModelTool[];
  /** The rounds so far in the reply being written. */
  rounds?: ModelToolRound[];
  /** True once the model must answer with what it has. */
  toolsClosed?: boolean;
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
  | { type: "stop"; reason: ModelStopReason }
  /** Ends a round in place of stop: the model is waiting for these. */
  | { type: "calls"; calls: ModelToolCall[]; asked: unknown };

export interface ModelsAdapter {
  readonly protocol: ModelProtocol;
  /** One reply, as it is written. Throws when the provider refuses the call. */
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
}

/** Arguments arrive as text the model wrote, so they can be anything. */
export function readArguments(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
