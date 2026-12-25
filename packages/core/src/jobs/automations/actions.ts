/**
 * The named jobs an automation can run.
 *
 * Read-only towards every provider: an action reports, it never writes to
 * GitHub, Vercel or another Supabase project.
 */

import type { NotificationButton, NotificationFile } from "../../adapters/notifications.ts";
import type { Automation, Store, TriggerEvent } from "../../types.ts";
import { databaseCheck } from "./database-check.ts";
import { deployTriage } from "./deploy-triage.ts";
import { morningBrief } from "./morning-brief.ts";
import { workReport } from "./work-report.ts";

export interface ActionContext {
  automation: Automation;
  /** The event that set it off, or null on a schedule or Run now. */
  event: TriggerEvent | null;
  store: Store;
  now: Date;
  /** Reads a provider token by its secret name. Never put one in a result. */
  secret: (name: string) => string | undefined;
}

export interface ActionResult {
  /** One line, for the run lists. */
  summary: string;
  /** The full text to post. Defaults to the summary. */
  output?: string;
  /** Heads the post, in place of the automation's name. */
  title?: string;
  file?: NotificationFile;
  /** Posts as the bot, in #approvals. */
  button?: NotificationButton;
}

export interface AutomationAction {
  /** Shown under the automation's name. */
  description: string;
  /** The Discord channel its output goes to. */
  channel: "logs" | "reports";
  /** Which switch in Settings covers it. */
  kind: "reports" | "alerts";
  run(context: ActionContext): Promise<ActionResult>;
}

export const AUTOMATION_ACTIONS: Record<string, AutomationAction> = {
  "engine.check": {
    description: "Connections syncing and projects failing",
    channel: "logs",
    kind: "alerts",
    run: engineCheck,
  },
  "work.report": {
    description: "What a session did, its PRs and time, with a PDF",
    channel: "reports",
    kind: "reports",
    run: workReport,
  },
  "morning.brief": {
    description: "What needs you, deploys, open PRs and sessions in progress",
    channel: "logs",
    kind: "reports",
    run: morningBrief,
  },
  "database.check": {
    description: "New and cleared security and performance warnings",
    channel: "logs",
    kind: "alerts",
    run: databaseCheck,
  },
  "deploy.triage": {
    description: "Why a deploy failed, with a Start fix button",
    channel: "logs",
    kind: "alerts",
    run: deployTriage,
  },
};

async function engineCheck({ store }: ActionContext): Promise<ActionResult> {
  const [connections, projects] = await Promise.all([store.listConnections(), store.listProjects()]);
  const down = connections.filter((c) => c.status !== "ok").map((c) => c.label);
  const failing = projects.filter((p) => p.health === "failing").map((p) => p.name);
  const named = (names: string[]) => (names.length > 0 ? ` (${names.join(", ")})` : "");
  return {
    summary:
      `${connections.length - down.length} of ${connections.length} connections syncing` +
      (down.length > 0 ? `, not syncing: ${down.join(", ")}` : "") +
      ` · ${failing.length} of ${projects.length} projects failing${named(failing)}`,
  };
}
