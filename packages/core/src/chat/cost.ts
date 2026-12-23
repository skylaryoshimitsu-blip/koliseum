/** What a reply cost, from its token counts and the model's price row. */

import type { ModelUsage } from "../adapters/models.ts";
import type { ChatModelRow } from "./types.ts";

type Prices = Pick<ChatModelRow,
  | "input_price" | "cached_input_price" | "cache_write_price" | "output_price"
  | "long_input_from" | "long_input_factor" | "long_output_factor">;

export function costUsd(usage: ModelUsage, prices: Prices): number {
  const sent = usage.inputTokens + usage.cachedInputTokens + usage.cacheWriteTokens;
  const long = prices.long_input_from !== null && sent >= prices.long_input_from;
  const input = usage.inputTokens * prices.input_price +
    usage.cachedInputTokens * prices.cached_input_price +
    usage.cacheWriteTokens * prices.cache_write_price;
  const output = usage.outputTokens * prices.output_price;
  return (input * (long ? prices.long_input_factor : 1) +
    output * (long ? prices.long_output_factor : 1)) / 1_000_000;
}

/** Roughly four characters to a token, rounded up so the cap errs on the safe side. */
const tokens = (text: string) => Math.ceil(text.length / 3.5);

/**
 * Counts for a call that ended before the provider gave its own. Whatever the
 * provider did report is kept; written text it had not counted yet is added.
 */
export function estimateUsage(
  reported: ModelUsage | null, sent: string[], written: string,
  /** Tokens in the files sent along. */
  attached = 0,
): ModelUsage {
  const base = reported ?? {
    inputTokens: sent.reduce((sum, text) => sum + tokens(text), attached),
    cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
  };
  return { ...base, outputTokens: Math.max(base.outputTokens, tokens(written)) };
}
