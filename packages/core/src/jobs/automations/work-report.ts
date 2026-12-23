/**
 * The session work report: what a finished agent session did, for #reports.
 *
 * One report per session, plus a separate one for each client project it
 * worked on. A client's report may be forwarded, so it only ever holds what
 * happened in that client's own repos.
 */

import { GitHubAdapter } from "../../adapters/impl/github.ts";
import type { PullRequestSummary } from "../../adapters/code-hosting.ts";
import type { Project, Run, Store, TriggerEvent } from "../../types.ts";
import type { ActionContext, ActionResult } from "./actions.ts";
import { reportPdf } from "./report-pdf.ts";

/** The trigger type for a session that has closed. It is read from `runs`, not `events`. */
export const SESSION_FINISHED = "run.finished";

/** A closed session often gets one more message; wait this long before reporting. */
const SETTLE_MS = 10 * 60_000;
/** How far back Run now looks for the latest session. */
const RUN_NOW_MS = 30 * 24 * 60 * 60_000;
const LOOKUP_TIMEOUT_MS = 10_000;
/** agent-kit's first line when a session closed without /report. The rest is per repo. */
const NO_SUMMARY = "Ended without a written summary.";
/** Everything that is not a client's shares one report. */
const OWN = "own";

export interface ReportSection {
  heading: string;
  items: string[];
}

/** The reports due for sessions that closed since `since`, oldest first. */
export async function finishedSessions(
  store: Store, since: string, now: Date, settleMs = SETTLE_MS,
): Promise<TriggerEvent[]> {
  const sessions = groupBy(await store.listFinishedSessions(since), (r) => r.claudeSessionId!);
  if (sessions.size === 0) return [];
  const projects = await store.listProjects();

  const events: TriggerEvent[] = [];
  for (const [sessionId, runs] of sessions) {
    const closedAt = Math.max(...runs.map((r) => Date.parse(r.finishedAt ?? "") || 0));
    if (runs.some((r) => r.status === "running") || closedAt > now.getTime() - settleMs) continue;
    for (const [audience, mine] of groupBy(runs, (r) => audienceOf(r, projects))) {
      if (!mine.some(didWork)) continue;
      const ids = new Set(mine.map((r) => r.projectId));
      events.push({
        source: "engine", type: SESSION_FINISHED, severity: "info", title: "Agent session finished",
        url: null, externalId: `session:${sessionId}:${audience}`,
        occurredAt: new Date(closedAt).toISOString(), payload: { sessionId, audience },
        projectId: ids.size === 1 ? [...ids][0]! : null,
      });
    }
  }
  return events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

export async function workReport({ event, store, now, secret }: ActionContext): Promise<ActionResult> {
  // Run now sends the latest session's report again.
  const since = new Date(now.getTime() - RUN_NOW_MS).toISOString();
  const wanted = event ?? (await finishedSessions(store, since, now, 0)).at(-1);
  if (!wanted) throw new Error("no finished session to report");
  const { sessionId, audience } = wanted.payload;

  const [all, projects] = await Promise.all([store.listFinishedSessions(since), store.listProjects()]);
  const session = all.filter((r) => r.claudeSessionId === sessionId);
  const runs = session.filter((r) => audienceOf(r, projects) === audience);
  if (runs.length === 0) throw new Error("the session is no longer closed");
  const mixed = runs.length < session.length;
  const forClient = audience !== OWN;

  const names = [...new Set(runs.map((r) =>
    projects.find((p) => p.id === r.projectId)?.name ?? r.repo?.split("/").at(-1) ?? "Unknown"))];
  const pulls = await pullRequests(runs, store, secret);
  const commits = runs.reduce((n, r) => n + r.commits, 0);

  const start = runs.map((r) => r.startedAt).reduce((a, b) => (Date.parse(a) < Date.parse(b) ? a : b));
  const period = `${manila(start)} to ${manila(wanted.occurredAt)} (Manila time)`;
  const ended = runs.some((r) => r.status === "failed") ? "Ended with a failure"
    : runs.some((r) => r.status === "cancelled") ? "Stopped before it was finished" : null;

  const sections: ReportSection[] = [
    { heading: "Outcome", items: ended ? [ended] : [] },
    { heading: "What was done", items: whatWasDone(runs, forClient && mixed) },
    { heading: "Pull requests", items: pulls },
    { heading: "Commits", items: commits > 0 ? [String(commits)] : [] },
    { heading: "Time", items: timeSpent(runs, mixed, forClient) },
  ].filter((s) => s.items.length > 0);

  const title = `Work Report: ${names.join(", ")}`;
  const day = new Date(Date.parse(wanted.occurredAt) + 8 * 60 * 60_000).toISOString().slice(0, 10);
  return {
    title,
    summary: `${names.join(", ")}: ${plural(pulls.length, "PR")}, ${plural(commits, "commit")}`,
    output: [period, ...sections.map((s) =>
      `\n**${s.heading}**\n${s.items.map((i) => `• ${i}`).join("\n")}`)].join("\n"),
    file: {
      name: `work-report-${names.join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${day}.pdf`,
      type: "application/pdf",
      bytes: await reportPdf(title, period, sections),
    },
  };
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

function audienceOf(run: Run, projects: Project[]): string {
  const project = projects.find((p) => p.id === run.projectId);
  return project?.kind === "client" ? project.id : OWN;
}

const written = (run: Run) => run.summary !== null && !run.summary.startsWith(NO_SUMMARY);

function didWork(run: Run): boolean {
  return run.commits > 0 || run.pullRequests.length > 0 || written(run);
}

/**
 * A written summary covers the whole session and is stored on every repo's
 * run, so a client's report leaves it out when the session did other work too.
 */
function whatWasDone(runs: Run[], hideWritten: boolean): string[] {
  const lines = runs.flatMap((r) => {
    if (r.summary === null || (hideWritten && written(r))) return [];
    return r.summary.split("\n").filter((l) => l.trim() && l !== NO_SUMMARY && !l.startsWith("PRs opened:"));
  });
  return [...new Set(lines)];
}

function timeSpent(runs: Run[], mixed: boolean, forClient: boolean): string[] {
  // Measured per session: a share for one client would be a guess.
  if (mixed && forClient) return ["Not measured separately for this project"];
  const longest = (values: (number | null)[]) => {
    const known = values.filter((v) => v !== null);
    return known.length > 0 ? duration(Math.max(...known)) : "not measured";
  };
  return [
    `Hands-on (Golden): ${longest(runs.map((r) => r.handsOnSeconds))}`,
    `Agent run time: ${longest(runs.map((r) => r.agentSeconds))}`,
    ...(mixed ? ["Both cover the whole session, client work included"] : []),
  ];
}

/** Titles and states straight from GitHub, so the report matches it. */
async function pullRequests(
  runs: Run[], store: Store, secret: ActionContext["secret"],
): Promise<string[]> {
  const links = runs.flatMap((r) => r.pullRequests.map((p) => ({ repo: r.repo ?? "", ...p })))
    .sort((a, b) => a.repo.localeCompare(b.repo) || (a.number ?? 0) - (b.number ?? 0));
  if (links.length === 0) return [];
  const tokens = (await store.listConnections()).filter((c) => c.provider === "github")
    .map((c) => secret(c.secretName)).filter((t) => t !== undefined);
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);

  return await Promise.all(links.map(async ({ repo, number, url }) => {
    let found: PullRequestSummary | null = null;
    for (const token of tokens) {
      if (found || number === undefined) break;
      found = await new GitHubAdapter({ token }).getPullRequest(repo, number, signal).catch(() => null);
    }
    return `#${number ?? "?"} ${found ? `${found.title} (${found.state})` : "(could not be read from GitHub)"}` +
      (url ? `: ${url}` : "");
  }));
}

function manila(at: string): string {
  return new Date(at).toLocaleString("en-US", {
    timeZone: "Asia/Manila", weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit",
  }).replace(/\u202f/g, " ");
}

function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
