/**
 * The morning brief: what needs the owner, the last day's deploys, open pull
 * requests and agent sessions in progress. Posted to #logs and shown on Home.
 *
 * Open pull requests are read live from GitHub (read-only). Stored events only
 * say a pull request was open when it was last seen, so one that closed while
 * nobody was watching would look open for good.
 */

import { GitHubAdapter } from "../../adapters/impl/github.ts";
import type { PullRequestSummary } from "../../adapters/code-hosting.ts";
import type { GateType, Project, Store, TriggerEvent } from "../../types.ts";
import { connectionFlags } from "../../view/home.ts";
import type { ActionContext, ActionResult } from "./actions.ts";
import { groupBy, manila, plural } from "./words.ts";

const DAY_MS = 24 * 60 * 60_000;
const LOOKUP_TIMEOUT_MS = 10_000;
const MAX_EVENTS = 500;
/** Keeps the post well inside Discord's 2,000 characters. */
const MAX_LISTED = 8;
const MAX_TITLE = 70;
const GATE: Record<GateType, string> = { spec: "Spec", prod_merge: "Prod merge", prod_sql: "Prod SQL" };

export async function morningBrief({ store, now, secret }: ActionContext): Promise<ActionResult> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const [projects, connections, approvals, running, ready, failed, pulls] = await Promise.all([
    store.listProjects(), store.listConnections(), store.listPendingApprovals(), store.listRunningSessions(),
    store.listEventsSince("deployment.ready", since, MAX_EVENTS),
    store.listEventsSince("deployment.error", since, MAX_EVENTS),
    openPullRequests(store, secret),
  ]);

  const needsYou = [
    ...approvals.map((a) => `Approve or reject: ${short(a.title)} (${GATE[a.gateType]})`),
    ...projects.filter((p) => p.health === "failing")
      .map((p) => `${p.name} is failing: ${short(p.healthReason ?? "no reason recorded")}`),
    ...connectionFlags(connections, now).flatMap(({ connection: c, healthy, expiringSoon, daysUntilExpiry: days }) => {
      if (expiringSoon) return [`${c.label} token ${days! < 0 ? "has expired" : `expires in ${plural(days!, "day")}`}`];
      return healthy ? [] : [`${c.label} is not syncing (${c.status})`];
    }),
  ];

  const recent = (e: TriggerEvent) => Date.parse(e.occurredAt) >= Date.parse(since);
  const worked = ready.filter(recent);
  const broke = failed.filter(recent);
  const live = worked.filter((e) => e.payload["target"] === "production");
  const deploys = [
    ...broke.map((e) => failedDeploy(e, worked, projects)),
    ...(live.length > 0 ? [`Production: ${tally(live.map((e) => nameOf(e, projects)))}`] : []),
    ...(worked.length > live.length ? [`Previews: ${worked.length - live.length}`] : []),
  ];

  const sessions = groupBy(running, (r) => r.claudeSessionId ?? r.id);
  const inProgress = [...sessions.values()].map((runs) => {
    const repos = runs.map((r) => r.repo?.split("/").at(-1) ?? "unknown repo").sort();
    const started = runs.map((r) => r.startedAt).reduce((a, b) => (Date.parse(a) < Date.parse(b) ? a : b));
    return `${repos.join(", ")}: started ${manila(started)}`;
  });

  const sections: [string, string[], string][] = [
    ["Needs you", needsYou, "Nothing"],
    ["Deploys, last 24 hours", deploys, "None"],
    ["Agent sessions in progress", inProgress, "None"],
    [`Open PRs (${pulls.open.length})`, pulls.open.map(({ repo, pr }) =>
      `${repo.split("/").at(-1)} [#${pr.number}](${pr.url}) ${short(pr.title)}${pr.draft ? " (draft)" : ""}`), "None"],
  ];
  if (pulls.unread.length > 0) {
    sections.push(["Could not be read from GitHub", pulls.unread, ""]);
  }

  return {
    title: `Morning brief: ${manila(now.toISOString()).split(", ").slice(0, 2).join(", ")}`,
    summary: `${needsYou.length === 0 ? "Nothing needs you" : `${plural(needsYou.length, "thing")} ${needsYou.length === 1 ? "needs" : "need"} you`}` +
      ` · ${plural(worked.length + broke.length, "deploy")}, ${broke.length} failed` +
      ` · ${plural(pulls.open.length, "open PR")} · ${plural(sessions.size, "session")} in progress`,
    output: sections.map(([heading, items, none]) => [
      `**${heading}**`,
      ...(items.length > 0 ? items.slice(0, MAX_LISTED) : [none]).map((i) => `• ${i}`),
      ...(items.length > MAX_LISTED ? [`• and ${items.length - MAX_LISTED} more`] : []),
    ].join("\n")).join("\n\n"),
  };
}

/** Open pull requests in every repo Koliseum shows, latest activity first. */
async function openPullRequests(store: Store, secret: ActionContext["secret"]) {
  const open: { repo: string; pr: PullRequestSummary }[] = [];
  const unread: string[] = [];
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const connections = (await store.listConnections()).filter((c) => c.provider === "github");
  await Promise.all(connections.map(async (connection) => {
    const token = secret(connection.secretName);
    const repos = (await store.listResources(connection.id)).filter((r) => !r.hidden && !r.archived);
    await Promise.all(repos.map(async ({ name: repo }) => {
      try {
        if (!token) throw new Error("no token");
        const pulls = await new GitHubAdapter({ token }).listOpenPullRequests(repo, signal);
        open.push(...pulls.map((pr) => ({ repo, pr })));
      } catch {
        unread.push(repo.split("/").at(-1)!);
      }
    }));
  }));
  open.sort((a, b) => b.pr.updatedAt.localeCompare(a.pr.updatedAt));
  return { open, unread: unread.sort() };
}

function failedDeploy(e: TriggerEvent, worked: TriggerEvent[], projects: Project[]): string {
  const { project, target, error } = e.payload;
  const fixed = worked.some((w) => w.payload["project"] === project && w.payload["target"] === target &&
    Date.parse(w.occurredAt) > Date.parse(e.occurredAt));
  return `Failed: ${nameOf(e, projects)} ${String(target)}: ${short(String(error ?? "no reason given"))}` +
    (fixed ? " (a later one worked)" : "");
}

function nameOf(e: TriggerEvent, projects: Project[]): string {
  return projects.find((p) => p.id === e.projectId)?.name ?? String(e.payload["project"] ?? "Unknown");
}

/** "koliseum 4, Board 1", most first. */
function tally(names: string[]): string {
  return [...groupBy(names, (n) => n)]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([name, all]) => `${name} ${all.length}`).join(", ");
}

function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
}
