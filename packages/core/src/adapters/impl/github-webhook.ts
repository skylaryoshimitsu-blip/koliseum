/**
 * Turns a GitHub webhook delivery into the event the sync would have stored.
 *
 * Work on a branch gets its own event types ("commit.branch", "ci.branch"), so
 * it shows in the feed without affecting project health, which is about the
 * default branch only.
 */

import type { Event, Resource } from "../../types.ts";
import {
  checkEvent, firstLine, headCommitEvent, pullRequestEvent, runToCheck,
  statusToCheck, toPullRequest,
  type GhPull, type GhStatus, type GhWorkflowRun,
} from "./github.ts";

interface GhRepository { id: number; default_branch: string }

interface GhDelivery {
  action?: string;
  repository?: GhRepository;
  // push
  ref?: string;
  deleted?: boolean;
  head_commit?: { id: string; message: string; url: string; timestamp: string } | null;
  // pull_request
  pull_request?: GhPull;
  // workflow_run
  workflow_run?: GhWorkflowRun & {
    head_branch: string | null;
    head_repository: { id: number } | null;
  };
}

/** `status` deliveries carry the status's own fields at the top level. */
type GhStatusDelivery = GhStatus & { sha: string; branches?: { name: string }[] };

/** The provider id of the repo a delivery is about, or null. */
export function githubRepoId(delivery: unknown): string | null {
  const id = (delivery as GhDelivery | null)?.repository?.id;
  return typeof id === "number" ? String(id) : null;
}

export function githubWebhookEvent(kind: string, delivery: unknown, repo: Resource): Event | null {
  const d = delivery as GhDelivery;
  const main = d.repository?.default_branch;

  switch (kind) {
    case "push": {
      const c = d.head_commit;
      const branch = d.ref?.startsWith("refs/heads/") ? d.ref.slice("refs/heads/".length) : null;
      if (d.deleted || !c || branch === null) return null;
      const event = headCommitEvent(repo, {
        sha: c.id, message: c.message, url: c.url, at: toIso(c.timestamp),
      });
      if (branch === main) return event;
      return {
        ...event,
        type: "commit.branch",
        title: `${repo.name} (${branch}): ${firstLine(c.message)}`,
        externalId: `github:branch:${repo.externalId}:${branch}:${c.id}`,
        payload: { ...event.payload, branch },
      };
    }

    case "pull_request":
      return d.pull_request ? pullRequestEvent(repo, toPullRequest(d.pull_request)) : null;

    case "workflow_run": {
      const run = d.workflow_run;
      if (!run) return null;
      // A fork's branch can share the default branch's name.
      const onMain = run.head_branch === main && run.head_repository?.id === d.repository?.id;
      return finished(repo, run.head_sha, runToCheck(run), onMain);
    }

    case "status": {
      const s = delivery as GhStatusDelivery;
      const onMain = (s.branches ?? []).some((b) => b.name === main);
      return finished(repo, s.sha, statusToCheck({ ...s, updated_at: toIso(s.updated_at) }), onMain);
    }

    default:
      return null;
  }
}

function finished(
  repo: Resource,
  sha: string,
  check: ReturnType<typeof runToCheck>,
  onMain: boolean,
): Event | null {
  if (check.conclusion === "pending") return null;
  const event = checkEvent(repo, sha, check);
  if (onMain) return event;
  return {
    ...event,
    type: "ci.branch",
    severity: event.severity === "critical" ? "warning" : "info",
    // Its own id: once merged, the sync must still be able to store the result.
    externalId: event.externalId.replace("github:ci:", "github:ci-branch:"),
  };
}

function toIso(at: string): string {
  const time = Date.parse(at);
  return Number.isFinite(time) ? new Date(time).toISOString() : new Date().toISOString();
}
