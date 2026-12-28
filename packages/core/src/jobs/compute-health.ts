/**
 * Job: computeHealth — roll a project's recent events and the state of the
 * connections feeding it into one health value plus a readable reason.
 *
 * Runtime contract: standard web APIs only, nothing host-specific.
 *
 * Rules (Task 2, item 8):
 *   failing  — the latest production deploy failed, or default-branch CI failed
 *   warning  — an open database warning, or a failing connection
 *   healthy  — otherwise
 *
 * A resource with no project is not this job's business; the caller passes
 * only the resources assigned to the project.
 */

import type {
  Connection,
  DatabaseWarning,
  Event,
  Health,
  Project,
  Resource,
  Store,
} from "../types.ts";

export interface ComputeHealthInput {
  project: Project;
  /** Resources assigned to this project. Unassigned ones are never passed. */
  resources: Resource[];
  /** Recent events for the project, newest first. */
  events: Event[];
  /** The connections those resources belong to. */
  connections: Connection[];
  /** Open warnings on the project's databases, critical ones first. */
  warnings?: DatabaseWarning[];
  store?: Store;
  now: Date;
}

export interface ComputeHealthResult {
  projectId: string;
  health: Health;
  reason: string | null;
  /** True when this differs from what the project already carried. */
  changed: boolean;
}

export async function computeHealth(
  input: ComputeHealthInput,
): Promise<ComputeHealthResult> {
  const { project, resources, events, connections, warnings, store } = input;
  const verdict = decide(resources, events, connections, warnings);

  const changed =
    verdict.health !== project.health || verdict.reason !== project.healthReason;

  if (changed && store) {
    await store.setProjectHealth(project.id, verdict.health, verdict.reason);
  }

  return {
    projectId: project.id,
    health: verdict.health,
    reason: verdict.reason,
    changed,
  };
}

/** A deploy still running says nothing yet; the last finished one stands. */
const IN_PROGRESS = new Set([
  "deployment.queued", "deployment.initializing", "deployment.building",
]);

/** Pure decision, exported so the rules can be tested without a store. */
export function decide(
  resources: Resource[],
  events: Event[],
  connections: Connection[],
  warnings: DatabaseWarning[] = [],
): { health: Health; reason: string | null } {
  const ids = new Set(resources.map((r) => r.id));

  // Newest first; the first deployment event per resource is its latest.
  const ordered = [...events].sort(
    (a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
  );

  const latestDeployByResource = new Map<string, Event>();
  for (const event of ordered) {
    if (!event.type.startsWith("deployment.") || IN_PROGRESS.has(event.type)) continue;
    // A preview says nothing about the live site, good or bad.
    if (event.payload["target"] === "preview") continue;
    const key = String(event.payload["project"] ?? event.type);
    if (!latestDeployByResource.has(key)) latestDeployByResource.set(key, event);
  }

  for (const [, event] of latestDeployByResource) {
    if (event.type === "deployment.error") {
      const detail = event.payload["error"];
      return {
        health: "failing",
        reason: typeof detail === "string" && detail.length > 0
          ? `Latest deploy failed: ${detail}`
          : "Latest deploy failed",
      };
    }
  }

  // CI counts only on each repo's latest commit, the same way deploys count
  // only the latest deploy. A critical check on an older commit — or one left
  // behind by a check context that no longer runs — must not hold a project
  // red after the current commit is green. `ordered` is newest first, so the
  // first event carrying a sha for a repo is that repo's current HEAD.
  const latestShaByRepo = new Map<string, string>();
  for (const event of ordered) {
    if (event.type !== "commit.head" && event.type !== "ci.result") continue;
    const repo = String(event.payload["repo"] ?? "");
    const sha = event.payload["sha"];
    if (repo.length > 0 && typeof sha === "string" && sha.length > 0 && !latestShaByRepo.has(repo)) {
      latestShaByRepo.set(repo, sha);
    }
  }
  // Only the newest result of each check counts, so a re-run that passes clears
  // the failure before it. The title without its result names the check.
  const seenChecks = new Set<string>();
  const ciFailure = ordered.find((e) => {
    if (e.type !== "ci.result") return false;
    if (e.payload["sha"] !== latestShaByRepo.get(String(e.payload["repo"] ?? ""))) return false;
    const suffix = ` ${String(e.payload["conclusion"] ?? "")}`;
    const check = e.title.endsWith(suffix) ? e.title.slice(0, -suffix.length) : e.title;
    if (seenChecks.has(check)) return false;
    seenChecks.add(check);
    return e.severity === "critical";
  });
  if (ciFailure) {
    return { health: "failing", reason: `CI failed: ${ciFailure.title}` };
  }

  // One the owner marked safe doesn't count.
  const open = warnings.filter((w) => !w.safeAt);
  const [worst] = open;
  if (worst) {
    return {
      health: "warning",
      reason: open.length === 1
        ? `Database warning: ${worst.title}`
        : `${open.length} database warnings, including ${worst.title}`,
    };
  }

  const broken = connections.filter(
    (c) => c.status === "failing" || c.status === "expired",
  );
  if (broken.length > 0) {
    const names = broken.map((c) => `${c.label} (${c.status})`).join(", ");
    return { health: "warning", reason: `Connection not syncing: ${names}` };
  }

  // Referenced so an empty project is explicitly healthy rather than accidental.
  void ids;
  return { health: "healthy", reason: null };
}
