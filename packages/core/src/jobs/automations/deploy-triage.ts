/**
 * Action: failed-deploy triage.
 *
 * Reads why a deploy failed, files it as a task, and posts it with a Start fix
 * button. The button only asks for approval: nothing here, or behind it,
 * starts work or writes to Vercel or GitHub.
 */

import type { DeploymentDetails } from "../../adapters/deploy-hosting.ts";
import { VercelAdapter } from "../../adapters/impl/vercel.ts";
import type { Store, TriggerEvent } from "../../types.ts";
import type { ActionContext, ActionResult } from "./actions.ts";

/** How far back Run now looks for a failure. */
const RUN_NOW_MS = 30 * 24 * 60 * 60_000;
const LOOKUP_TIMEOUT_MS = 20_000;
const MAX_EVENTS = 50;
// Short enough that Discord's 2,000 characters also fit the approval question.
const MAX_LINES = 6;
const MAX_LINE = 160;

export async function deployTriage({ event, store, now, secret }: ActionContext): Promise<ActionResult> {
  const since = new Date(now.getTime() - RUN_NOW_MS).toISOString();
  const failed = event ?? (await store.listEventsSince("deployment.error", since, MAX_EVENTS))
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0];
  if (!failed) return { summary: "No failed deploys in the last 30 days" };

  const { project, target, error } = failed.payload as { project: string; target: string; error?: string };
  const owner = (await store.listProjects()).find((p) => p.id === failed.projectId);
  const isClient = owner?.kind === "client";
  const name = owner?.name ?? project;
  const { details, lines, unread } = await lookUp(failed, isClient, store, secret);
  const reason = redact(details?.errorMessage ?? error ?? "Vercel gave no reason");
  const fixedSince = (await store.listEventsSince("deployment.ready", failed.occurredAt, MAX_EVENTS)).some((e) =>
    e.payload["project"] === project && e.payload["target"] === target &&
    Date.parse(e.occurredAt) > Date.parse(failed.occurredAt));

  const facts = [
    `Cause: ${reason}`,
    ...(details?.branch ? [`Branch: ${details.branch}`] : []),
    ...(details?.commitMessage && !isClient ? [`Commit: ${clip(redact(details.commitMessage.split("\n")[0]!))}`] : []),
    ...(fixedSince ? [`A later ${target} deploy has worked since.`] : []),
    ...(unread ? ["The build log could not be read."] : []),
  ];
  const link = details?.inspectorUrl ?? failed.url;
  const taskId = await store.saveTask({
    sourceKey: `${failed.source}:${failed.externalId}`,
    projectId: failed.projectId,
    title: `Fix the failed ${target} deploy of ${name}`,
    spec: [...facts, ...(lines.length > 0 ? ["From the build log:", ...lines] : []), ...(link ? [link] : [])].join("\n"),
  });
  return {
    title: `Deploy failed: ${name} (${target})`,
    summary: `${name} ${target}: ${clip(reason)}`,
    output: [
      ...facts,
      ...(lines.length > 0 ? [`\`\`\`\n${lines.join("\n").replaceAll("```", "'''")}\n\`\`\``] : []),
      ...(link ? [link] : []),
    ].join("\n"),
    button: { label: "Start fix", id: `fix:${taskId}` },
  };
}

/** Asks Vercel about the deployment. A client's build log is never read. */
async function lookUp(
  failed: TriggerEvent, isClient: boolean, store: Store, secret: ActionContext["secret"],
): Promise<{ details: DeploymentDetails | null; lines: string[]; unread: boolean }> {
  const id = failed.externalId.split(":")[2]!;
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  for (const connection of await store.listConnections()) {
    const token = connection.provider === "vercel" ? secret(connection.secretName) : undefined;
    if (!token) continue;
    const vercel = new VercelAdapter({ token });
    const details = await vercel.getDeployment(id, signal).catch(() => null);
    if (!details) continue;
    if (isClient) return { details, lines: [], unread: false };
    const log = await vercel.getBuildLog(id, signal).catch(() => null);
    return { details, lines: keyLines(log ?? []), unread: log === null };
  }
  return { details: null, lines: [], unread: !isClient };
}

const PROBLEM = /\berr(or)?\b|error:|\bfailed\b|\bcannot\b|could not|not found|\bunable to\b|\bexceeded\b|\bmissing\b|\bunexpected\b/i;
const NOISE = /\b(0|no) errors?\b|^(npm )?warn|\bwarning\b|deprecated/i;

/** The first line that reports a problem, and what follows it. */
export function keyLines(log: string[]): string[] {
  const lines = log
    // deno-lint-ignore no-control-regex
    .flatMap((text) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").split("\n"))
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  const first = lines.findIndex((l) => PROBLEM.test(l) && !NOISE.test(l));
  return first < 0 ? [] : lines.slice(first, first + MAX_LINES).map((l) => clip(redact(l)));
}

/** Builds sometimes print credentials; none may reach a task or Discord. */
export function redact(text: string): string {
  return text
    .replace(/(\/\/[^\s/:@]*:)[^\s/@]+@/g, "$1[hidden]@")
    .replace(/((?:key|token|secret|password|passwd|pwd|auth\w*)["']?\s*[=:]\s*["']?(?:bearer\s+)?)[^\s"',;]{6,}/gi, "$1[hidden]")
    .replace(/\beyJ[\w-]{10,}(?:\.[\w-]+)*/g, "[hidden]")
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b/g, "[hidden]");
}

function clip(text: string): string {
  return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}…` : text;
}
