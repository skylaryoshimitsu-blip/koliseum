/**
 * Job: run every automation that is due, or one the owner asked for.
 *
 * Called after each sync and each stored webhook. Starting a run records its
 * trigger under a unique key, so two callers at once, or the same event seen
 * again, still run an automation once. Whatever happens ends up on the run.
 */

import type { NotificationsAdapter } from "../../adapters/notifications.ts";
import type { Automation, Run, Store, TriggerEvent } from "../../types.ts";
import { AUTOMATION_ACTIONS, type ActionContext, type ActionResult, type AutomationAction } from "./actions.ts";
import { lastOccurrence } from "./cron.ts";
import { finishedSessions, SESSION_FINISHED } from "./work-report.ts";

const DAY_MS = 24 * 60 * 60_000;
/** The newest events looked at for one automation in one pass. */
const EVENTS_PER_PASS = 50;

export interface RunAutomationsInput {
  store: Store;
  notifier: Pick<NotificationsAdapter, "send">;
  now: Date;
  secret?: ActionContext["secret"];
  actions?: Record<string, AutomationAction>;
}

/** Runs whatever is due. Returns one line per run, for the engine's log. */
export async function runAutomations(input: RunAutomationsInput): Promise<string[]> {
  const { store, now } = input;
  const lines: string[] = [];
  for (const automation of await store.listAutomations()) {
    if (!automation.enabled || automation.enabledAt === null) continue;
    try {
      for (const { key, event } of await due(store, automation, automation.enabledAt, now)) {
        const run = await store.startAutomationRun(automation.id, key, event?.projectId ?? null);
        if (run) lines.push(await execute(input, automation, run, event));
      }
    } catch (error) {
      lines.push(`${automation.name}: could not run: ${messageOf(error)}`);
    }
  }
  return lines;
}

/** Carries out a run the owner started from the dashboard. */
export async function runRequested(input: RunAutomationsInput, runId: string): Promise<string> {
  const run = await input.store.getRun(runId);
  if (run === null || run.status !== "running") return `run ${runId}: nothing to do`;
  const automation = (await input.store.listAutomations()).find((a) => a.id === run.automationId);
  if (!automation) return `run ${runId}: not an automation's run`;
  return await execute(input, automation, run, null);
}

/** True until two weeks after it was first switched on. */
export function onProbation(automation: Pick<Automation, "probationUntil">, now: Date): boolean {
  return automation.probationUntil === null || Date.parse(automation.probationUntil) > now.getTime();
}

async function due(
  store: Store, automation: Automation, enabledAt: string, now: Date,
): Promise<{ key: string; event: TriggerEvent | null }[]> {
  const { trigger } = automation;
  if (trigger.kind === "schedule") {
    // A time missed while the engine was down still runs, once, on its return.
    const at = lastOccurrence(trigger.cron, now);
    if (at === null || at.getTime() < Date.parse(enabledAt)) return [];
    return [{ key: `schedule:${at.toISOString()}`, event: null }];
  }
  if (trigger.kind === "event") {
    const since = new Date(Math.max(Date.parse(enabledAt), now.getTime() - DAY_MS)).toISOString();
    const events = trigger.type === SESSION_FINISHED
      ? await finishedSessions(store, since, now)
      : await store.listEventsSince(trigger.type, since, EVENTS_PER_PASS);
    return events
      .filter((e) => Object.entries(trigger.filters).every(([k, v]) => e.payload[k] === v))
      .reverse()
      .map((event) => ({ key: `event:${event.source}:${event.externalId}`, event }));
  }
  return [];
}

async function execute(
  { store, notifier, now, secret = () => undefined, actions = AUTOMATION_ACTIONS }: RunAutomationsInput,
  automation: Automation,
  run: Run,
  event: TriggerEvent | null,
): Promise<string> {
  const action = Object.hasOwn(actions, automation.action) ? actions[automation.action] : undefined;
  let status: "succeeded" | "failed" = "succeeded";
  let result: ActionResult;
  try {
    if (!action) throw new Error(`no job named ${automation.action}`);
    // Never skip a gate: until an approval step exists, a gated one won't run.
    if (automation.gate !== "none") throw new Error(`its ${automation.gate} gate is not built yet`);
    result = await action.run({ automation, event, store, now, secret });
  } catch (error) {
    status = "failed";
    result = { summary: `Failed: ${messageOf(error)}` };
  }

  const probation = onProbation(automation, now);
  const wanted = status === "failed" || probation || automation.notify !== "home";
  if (wanted && await sentToDiscord(store, status === "failed" ? "alerts" : action?.kind ?? "alerts")) {
    const sent = await notifier.send({
      target: { channel: status === "failed" ? "logs" : action?.channel ?? "logs" },
      severity: status === "failed" ? "critical" : "info",
      title: `${probation ? "PROBATION · " : ""}${result.title ?? automation.name}`,
      body: result.output ?? result.summary,
      url: null,
      ...(result.file ? { file: result.file } : {}),
      ...(result.button ? { button: result.button } : {}),
    });
    if (!sent.delivered) {
      status = "failed";
      result = { ...result, summary: `${result.summary} · Discord post failed: ${sent.error}` };
    }
  }

  await store.finishRun(run.id, {
    status, summary: result.summary, output: result.output ?? null,
  });
  return `${automation.name}: ${status}: ${result.summary}`;
}

/** Whether the owner wants this kind of message in Discord. Yes when that can't be read. */
async function sentToDiscord(store: Store, kind: AutomationAction["kind"]): Promise<boolean> {
  const off = await store.getSettings().then((s) => s["discord_off"], () => null);
  return !(Array.isArray(off) && off.includes(kind));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
