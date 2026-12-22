/**
 * Layer: models.
 *
 * A text/LLM provider used for summarising events and drafting digests.
 * Interface only — no implementation, no provider SDK, no key handling here.
 */

export interface ModelMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ModelCompletionRequest {
  model: string;
  messages: ModelMessage[];
  maxTokens?: number;
  temperature?: number;
  /** Abort the in-flight request. */
  signal?: AbortSignal;
}

export interface ModelCompletion {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: "end_turn" | "max_tokens" | "stop_sequence" | "refusal";
}

export interface ModelsAdapter {
  readonly id: string;
  /** Model identifiers this adapter will accept in a request. */
  listModels(signal?: AbortSignal): Promise<string[]>;
  complete(request: ModelCompletionRequest): Promise<ModelCompletion>;
  /** Same as `complete`, streamed as text deltas. */
  stream(request: ModelCompletionRequest): AsyncIterable<string>;
}
