/** Rows and messages of Chat, shared by the function that writes and the page that reads. */

import type { ModelMessage, ModelProtocol } from "../adapters/models.ts";
import type { Timestamp } from "../types.ts";

export interface ModelProviderRow {
  id: string;
  label: string;
  protocol: ModelProtocol;
  base_url: string;
  secret_name: string;
}

export interface ChatModelRow {
  id: string;
  provider_id: string;
  label: string;
  hint: string;
  input_price: number;
  cached_input_price: number;
  cache_write_price: number;
  output_price: number;
  long_input_from: number | null;
  long_input_factor: number;
  long_output_factor: number;
  max_output_tokens: number;
  options: Record<string, unknown>;
  enabled: boolean;
  sort: number;
}

export type MessageStatus = "streaming" | "complete" | "cut_off" | "stopped" | "refused" | "failed";

export interface ConversationRow {
  id: string;
  title: string;
  model_id: string | null;
  updated_at: Timestamp;
}

export interface MessageRow {
  id: string;
  seq: number;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  status: MessageStatus;
  error: string | null;
  input_tokens: number | null;
  cached_input_tokens: number | null;
  cache_write_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  cost_estimated: boolean;
  created_at: Timestamp;
}

/** What begin_chat_turn returns. */
export interface ChatTurn {
  conversation_id: string;
  message_id: string;
  model: ChatModelRow;
  provider: ModelProviderRow;
  history: ModelMessage[];
}

/** The columns a finished reply fills in. */
export type ReplyResult = Pick<MessageRow,
  | "content" | "status" | "error" | "input_tokens" | "cached_input_tokens"
  | "cache_write_tokens" | "output_tokens" | "cost_usd" | "cost_estimated">;

/** One line of the function's answer: newline-delimited JSON. */
export type ChatLine =
  | { type: "start"; conversationId: string; messageId: string }
  | { type: "text"; text: string }
  | { type: "end"; result: ReplyResult };
