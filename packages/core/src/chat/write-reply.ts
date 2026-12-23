/**
 * Writes one reply: passes the text on as it arrives, keeps the saved copy
 * current, and settles the row with its token counts and cost however it ends.
 */

import type { ModelsAdapter, ModelStopReason, ModelUsage } from "../adapters/models.ts";
import { costUsd, estimateUsage } from "./cost.ts";
import type { ChatTurn, MessageStatus, ReplyResult } from "./types.ts";

export interface WriteReplyDeps {
  turn: ChatTurn;
  adapter: ModelsAdapter;
  system: string;
  onText: (text: string) => void;
  /** Saves the text so far. False means the reply was stopped. */
  save: (content: string) => Promise<boolean>;
  /** Stop here, before the host does and the counts are lost. */
  timeLimitMs: number;
  saveEveryMs?: number;
}

const STATUS: Record<ModelStopReason, MessageStatus> = {
  complete: "complete", length: "cut_off", refused: "refused",
};

export async function writeReply(deps: WriteReplyDeps): Promise<ReplyResult> {
  const { turn, adapter, system, onText, save, timeLimitMs, saveEveryMs = 1_500 } = deps;
  const { model, provider, history } = turn;

  const abort = new AbortController();
  let content = "";
  let reported: ModelUsage | null = null;
  let stop: ModelStopReason | null = null;
  let status: MessageStatus | null = null;
  let error: string | null = null;

  const end = (as: MessageStatus) => {
    status ??= as;
    abort.abort();
  };
  const limit = setTimeout(() => end("cut_off"), timeLimitMs);
  let saving = false;
  // On a timer, not per chunk, so Stop also works while the model is thinking.
  const saver = setInterval(async () => {
    if (saving) return;
    saving = true;
    try {
      if (!(await save(content))) end("stopped");
    } catch {
      // The next save, or the final one, carries the same text.
    } finally {
      saving = false;
    }
  }, saveEveryMs);

  try {
    const events = adapter.stream({
      model: model.id,
      system,
      messages: history,
      maxOutputTokens: model.max_output_tokens,
      options: model.options,
      signal: abort.signal,
    });
    for await (const event of events) {
      if (status) break;
      if (event.type === "text") {
        content += event.text;
        onText(event.text);
      } else if (event.type === "usage") {
        reported = event.usage;
      } else {
        stop = event.reason;
      }
    }
    // The connection closed without the provider saying it was done.
    if (!status && !stop) {
      status = "failed";
      error = `${provider.label} closed the connection before the reply finished.`;
    }
  } catch (cause) {
    if (!status) {
      status = "failed";
      error = explain(cause, provider.label, provider.secret_name);
    }
  } finally {
    clearTimeout(limit);
    clearInterval(saver);
  }

  const settled = status ?? STATUS[stop ?? "complete"];
  // A call the provider turned away outright cost nothing.
  const nothingRan = settled === "failed" && !reported && content === "";
  const complete = stop !== null && reported !== null;
  const usage = nothingRan ? null
    : complete ? reported
    : estimateUsage(reported, system, history, content);

  return {
    content,
    status: settled,
    error: settled === "refused" ? "The model declined to answer this. Try rewording it or picking another model." : error,
    input_tokens: usage?.inputTokens ?? null,
    cached_input_tokens: usage?.cachedInputTokens ?? null,
    cache_write_tokens: usage?.cacheWriteTokens ?? null,
    output_tokens: usage?.outputTokens ?? null,
    cost_usd: usage ? costUsd(usage, model) : 0,
    cost_estimated: usage !== null && !complete,
  };
}

/** Plain words for the usual failures. Never repeats a key: providers quote part of a bad one. */
export function explain(cause: unknown, provider: string, secretName: string): string {
  const status = (cause as { status?: unknown } | null)?.status;
  if (status === 401 || status === 403) {
    return `${provider} did not accept the key saved as ${secretName}.`;
  }
  if (status === 429) {
    return `${provider} is refusing more requests: the account is out of credit or over its rate limit.`;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return `${provider}: ${message.replace(/\b(sk|xai|key)-[\w*.-]+/gi, "[key]").slice(0, 300)}`;
}
