/**
 * Writes one reply: passes the text on as it arrives, runs what the model asks
 * to look up along the way, keeps the saved copy current, and settles the row
 * with its token counts and cost however it ends.
 */

import type {
  ModelMessage, ModelsAdapter, ModelStopReason, ModelTool, ModelToolCall, ModelToolRound, ModelUsage,
} from "../adapters/models.ts";
import { costUsd, estimateUsage } from "./cost.ts";
import type { LookupResult } from "./tools.ts";
import type { ChatTurn, Lookup, MessageStatus, ReplyResult, WebSource } from "./types.ts";

export interface WriteReplyDeps {
  turn: ChatTurn;
  /** The turn's history, with its files read in. */
  messages: ModelMessage[];
  adapter: ModelsAdapter;
  system: string;
  onText: (text: string) => void;
  /** Saves the reply so far. False means it was stopped. */
  save: (soFar: Pick<ReplyResult, "content" | "lookups">) => Promise<boolean>;
  /** Stop here, before the host does and the counts are lost. */
  timeLimitMs: number;
  saveEveryMs?: number;
  /** What the model may look up. Left out, it can only write. */
  lookups?: LookupDeps;
}

export interface LookupDeps {
  tools: ModelTool[];
  /** Tidies a call before anything is kept, shown or run from it. */
  prepare?: (call: ModelToolCall) => ModelToolCall;
  label: (call: ModelToolCall) => string;
  run: (call: ModelToolCall, signal: AbortSignal) => Promise<LookupResult>;
  onLookup: (label: string) => void;
  /** What was left of the month's limit when the reply began. */
  budgetUsd: number;
}

const STATUS: Record<ModelStopReason, MessageStatus> = {
  complete: "complete", length: "cut_off", refused: "refused",
};
/** After this many rounds of lookups, or this near the time limit, the model must answer. */
const MAX_ROUNDS = 6;
const MAX_CALLS = 6;
const ANSWER_MS = 45_000;

export async function writeReply(deps: WriteReplyDeps): Promise<ReplyResult> {
  const { turn, messages, adapter, system, onText, save, timeLimitMs, saveEveryMs = 1_500, lookups: looking } = deps;
  const { model, provider } = turn;

  const abort = new AbortController();
  const deadline = Date.now() + timeLimitMs;
  const rounds: ModelToolRound[] = [];
  const lookups: Lookup[] = [];
  const sources: WebSource[] = [];
  const total: ModelUsage = { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
  let ran = false;
  let cost = 0;
  let web = 0;
  let estimated = false;
  let content = "";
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
      if (!(await save({ content, lookups }))) end("stopped");
    } catch {
      // The next save, or the final one, carries the same text.
    } finally {
      saving = false;
    }
  }, saveEveryMs);

  /** One call to the model. Returns what it wants looked up, if it is not finished. */
  const callModel = async (): Promise<{ calls: ModelToolCall[]; asked: unknown } | null> => {
    const toolsClosed = rounds.length >= MAX_ROUNDS || deadline - Date.now() < ANSWER_MS;
    let reported: ModelUsage | null = null;
    let wants: { calls: ModelToolCall[]; asked: unknown } | null = null;
    let written = "";
    try {
      const events = adapter.stream({
        model: model.id,
        system,
        messages,
        maxOutputTokens: model.max_output_tokens,
        ...(looking ? { tools: looking.tools, rounds, toolsClosed } : {}),
        options: model.options,
        signal: abort.signal,
      });
      for await (const event of events) {
        if (status) break;
        if (event.type === "text") {
          // What it wrote before a lookup and after it are separate paragraphs.
          const text = written === "" && content !== "" ? `\n\n${event.text}` : event.text;
          written += event.text;
          content += text;
          onText(text);
        } else if (event.type === "usage") {
          reported = event.usage;
        } else if (event.type === "calls") {
          wants = event;
        } else {
          stop = event.reason;
        }
      }
      // The connection closed without the provider saying it was done.
      if (!status && !stop && !wants) {
        status = "failed";
        error = `${provider.label} closed the connection before the reply finished.`;
      }
    } catch (cause) {
      if (!status) {
        status = "failed";
        error = explain(cause, provider.label, provider.secret_name);
      }
    }

    // A call the provider turned away outright cost nothing.
    if (status === "failed" && !reported && written === "") return null;
    const exact = reported !== null && (stop !== null || wants !== null);
    const usage: ModelUsage = exact ? reported! : estimateUsage(
      reported, [system, ...messages.map((m) => m.content), ...(looking ? [JSON.stringify([looking.tools, rounds])] : [])], written,
      messages.flatMap((m) => m.files ?? []).reduce((sum, f) => sum + f.tokens, 0),
    );
    for (const key of Object.keys(total) as (keyof ModelUsage)[]) total[key] += usage[key];
    // Priced a call at a time: a long input costs more, and each call has its own.
    cost += costUsd(usage, model);
    estimated ||= !exact;
    ran = true;
    return wants;
  };

  const lookUpAll = (calls: ModelToolCall[], { prepare, run, label, onLookup }: LookupDeps) =>
    Promise.all(calls.map(async (asked, i) => {
      const call = prepare?.(asked) ?? asked;
      if (i >= MAX_CALLS) return { id: call.id, output: `Ask for at most ${MAX_CALLS} lookups at a time.`, ok: false };
      const lookup: Lookup = {
        tool: call.name.slice(0, 60), args: call.arguments, label: label(call), ok: null, at: new Date().toISOString(),
      };
      lookups.push(lookup);
      onLookup(lookup.label);
      const { output, ok, ...more } = await run(call, abort.signal);
      // Only the web charges for a look-up.
      cost += more.costUsd ?? 0;
      web += more.costUsd ?? 0;
      estimated ||= more.estimated ?? false;
      sources.push(...more.sources ?? []);
      if (!status) lookup.ok = ok;
      return { id: call.id, output, ok };
    }));

  try {
    for (;;) {
      const wants = await callModel();
      if (status || !wants) break;
      // Not offered any, or told to stop: what it has written is the reply.
      if (!looking || rounds.length >= MAX_ROUNDS) {
        stop = "complete";
        break;
      }
      if (cost >= looking.budgetUsd) {
        status = "cut_off";
        error = "Stopped here: this month's chat limit is used up.";
        break;
      }
      rounds.push({ asked: wants.asked, results: await lookUpAll(wants.calls, looking) });
      if (status) break;
    }
    // The pages an answer came from are always linked, also when the model left them out.
    if (!status && stop === "complete" && content && sources.length > 0 && !sources.some((s) => content.includes(s.url))) {
      const links = `\n\nSources: ${sources.map((s) => `[${s.title}](${s.url})`).join(" · ")}`;
      content += links;
      onText(links);
    }
  } finally {
    clearTimeout(limit);
    clearInterval(saver);
  }

  const settled = status ?? STATUS[stop ?? "complete"];
  return {
    content,
    status: settled,
    error: settled === "refused" ? "The model declined to answer this. Try rewording it or picking another model." : error,
    input_tokens: ran ? total.inputTokens : null,
    cached_input_tokens: ran ? total.cachedInputTokens : null,
    cache_write_tokens: ran ? total.cacheWriteTokens : null,
    output_tokens: ran ? total.outputTokens : null,
    cost_usd: cost,
    web_usd: web,
    cost_estimated: estimated,
    lookups,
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
