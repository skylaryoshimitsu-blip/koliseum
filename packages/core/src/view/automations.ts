/** What the Automations screen shows, worked out from the stored rows. */

import { AUTOMATION_ACTIONS } from "../jobs/automations/actions.ts";
import { onProbation } from "../jobs/automations/run-automations.ts";
import type { Automation, AutomationTrigger, Run } from "../types.ts";

/** A row of `public.automation_stats`. */
export interface AutomationStatsRow {
  automation_id: string;
  finished: number;
  clean: number;
  last_day: number;
}

export interface AutomationView {
  automation: Automation;
  description: string;
  trigger: string;
  gate: string;
  lastRun: Run | null;
  /** "9 of 10 clean", or null before the first finished run. */
  record: string | null;
  probation: boolean;
}

const GATE_LABEL: Record<Automation["gate"], string> = {
  none: "None",
  before_send: "Before sending",
  prod_merge: "Prod merge",
  prod_sql: "Prod SQL",
};

const EVENT_LABEL: Record<string, string> = {
  "deployment.error": "Vercel deploy failed",
  "pull_request.merged": "PR merged",
  "run.finished": "Agent session finished",
};

export function describeTrigger(trigger: AutomationTrigger): string {
  if (trigger.kind === "manual") return "Only when you run it";
  if (trigger.kind === "event") return EVENT_LABEL[trigger.type] ?? trigger.type;
  const daily = /^(\d+) (\d+) \* \* \*$/.exec(trigger.cron);
  if (!daily) return `${trigger.cron} (Manila)`;
  const hour = Number(daily[2]);
  return `Daily, ${hour % 12 || 12}:${daily[1]!.padStart(2, "0")} ${hour < 12 ? "AM" : "PM"} Manila`;
}

export function automationViews(
  automations: Automation[], stats: AutomationStatsRow[], lastRuns: Run[], now: Date,
): AutomationView[] {
  return automations.map((automation) => {
    const s = stats.find((x) => x.automation_id === automation.id);
    return {
      automation,
      description: AUTOMATION_ACTIONS[automation.action]?.description ?? "Its job is missing from the code",
      trigger: describeTrigger(automation.trigger),
      gate: GATE_LABEL[automation.gate],
      lastRun: lastRuns.find((r) => r.automationId === automation.id) ?? null,
      record: s && s.finished > 0 ? `${s.clean} of ${s.finished} clean` : null,
      probation: onProbation(automation, now),
    };
  });
}
