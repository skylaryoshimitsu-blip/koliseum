/**
 * What the Home screen shows, derived from the rows the dashboard can read.
 *
 * Kept out of the components so the rules — what counts as an open pull
 * request, when a sync is stale, when a token is close to expiring — can be
 * tested directly instead of through a rendered page.
 */

import type {
  Connection, Project, Provider, Resource, Run, SyncState,
} from "../types.ts";
import type { StoredEvent } from "../store/rows.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A sync older than this is shown amber. */
export const STALE_AFTER_MINUTES = 15;
/** A token within this many days of expiry is flagged. */
export const EXPIRY_WARNING_DAYS = 14;
/**
 * Pull requests are counted from events seen in this window.
 *
 * Events are append-only observations, not current state: a pull request that
 * closes simply stops producing them. Within the sync cadence this window is
 * a good proxy for "open now", but it is a proxy, and a repository that has
 * gone quiet enough to drop to the daily cadence can lag by up to a day.
 */
export const OPEN_PR_WINDOW_HOURS = 25;
/** Home shows the projects worked on in the last days; the rest are on their own page. */
export const ACTIVE_DAYS = 7;

export interface ProjectCard {
  project: Project;
  resourceCount: number;
  lastDeployAt: string | null;
  /** The newest work seen in any of its resources. */
  lastWorkAt: string | null;
  openPullRequests: number;
  /** True when the pull-request figure may lag, so the UI can say so. */
  pullRequestCountIsApproximate: boolean;
}

export interface ConnectionFlag {
  connection: Connection;
  /** Whole days until the token expires; null when it never does. */
  daysUntilExpiry: number | null;
  expiringSoon: boolean;
  healthy: boolean;
}

export interface Freshness {
  lastSyncedAt: string | null;
  minutesAgo: number | null;
  stale: boolean;
}

export interface UnassignedGroup {
  provider: Provider;
  resources: Resource[];
}

/** Resources nobody has grouped yet, and that have not been hidden. */
export function unassignedByProvider(resources: Resource[]): UnassignedGroup[] {
  const waiting = resources.filter(
    (r) => r.projectId === null && !r.hidden && !r.archived,
  );
  const order: Provider[] = ["github", "vercel", "supabase"];
  return order
    .map((provider) => ({
      provider,
      resources: waiting
        .filter((r) => r.provider === provider)
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter((group) => group.resources.length > 0);
}

/** When each pull request was last seen merged or closed. */
function settledPullRequests(events: StoredEvent[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events) {
    if (e.type !== "pull_request.merged" && e.type !== "pull_request.closed") continue;
    const key = `${String(e.payload["repo"] ?? "")}#${String(e.payload["number"] ?? "")}`;
    out.set(key, Math.max(out.get(key) ?? 0, Date.parse(e.occurredAt)));
  }
  return out;
}

/** One card per project, pinned first, then by name. */
export function projectCards(
  projects: Project[],
  resources: Resource[],
  events: StoredEvent[],
  now: Date,
): ProjectCard[] {
  const byProject = new Map<string, Resource[]>();
  for (const resource of resources) {
    if (resource.projectId === null) continue;
    const list = byProject.get(resource.projectId) ?? [];
    list.push(resource);
    byProject.set(resource.projectId, list);
  }

  const cutoff = now.getTime() - OPEN_PR_WINDOW_HOURS * HOUR_MS;

  return projects
    .map((project) => {
      const own = byProject.get(project.id) ?? [];
      const ids = new Set(own.map((r) => r.id));
      // An event belongs to this project through the resource it was recorded
      // against. Its own project_id is only set for events stored after the
      // resource was grouped, so it cannot be relied on alone.
      const mine = events.filter(
        (e) =>
          (e.resourceId !== null && ids.has(e.resourceId)) ||
          e.projectId === project.id,
      );

      let lastDeployAt: string | null = null;
      const prNumbers = new Set<string>();
      const settledPrs = settledPullRequests(mine);
      let anyQuietSource = false;

      for (const event of mine) {
        if (event.type.startsWith("deployment.")) {
          if (
            lastDeployAt === null ||
            Date.parse(event.occurredAt) > Date.parse(lastDeployAt)
          ) {
            lastDeployAt = event.occurredAt;
          }
        }
        if (event.type === "pull_request.open") {
          const at = Date.parse(event.occurredAt);
          if (at >= cutoff) {
            const repo = String(event.payload["repo"] ?? "");
            const number = String(event.payload["number"] ?? "");
            const key = `${repo}#${number}`;
            // A webhook reports the merge or close at once; a reopen is newer.
            if (number.length > 0 && at > (settledPrs.get(key) ?? 0)) prNumbers.add(key);
          } else {
            anyQuietSource = true;
          }
        }
      }

      return {
        project,
        resourceCount: own.length,
        lastDeployAt,
        lastWorkAt: own.reduce<string | null>(
          (newest, { lastActivityAt: seen }) =>
            seen !== null && (newest === null || Date.parse(seen) > Date.parse(newest)) ? seen : newest,
          null,
        ),
        openPullRequests: prNumbers.size,
        pullRequestCountIsApproximate: anyQuietSource,
      };
    })
    .sort((a, b) => {
      if (a.project.pinned !== b.project.pinned) return a.project.pinned ? -1 : 1;
      return a.project.name.localeCompare(b.project.name);
    });
}

/** What came from no hidden project, by the project it names or its resource is in. */
export function eventsShown(events: StoredEvent[], resources: Resource[], projects: Project[]): StoredEvent[] {
  const hidden = new Set(projects.filter((p) => p.hidden).map((p) => p.id));
  if (hidden.size === 0) return events;
  const away = new Set(resources.filter((r) => r.projectId !== null && hidden.has(r.projectId)).map((r) => r.id));
  return events.filter((e) =>
    !(e.projectId !== null && hidden.has(e.projectId)) && !(e.resourceId !== null && away.has(e.resourceId)));
}

/** Failing projects first, then the ones worked on lately, newest work first. */
export function activeProjects(cards: ProjectCard[], now: Date): ProjectCard[] {
  const since = now.getTime() - ACTIVE_DAYS * DAY_MS;
  const worked = (c: ProjectCard) => (c.lastWorkAt === null ? 0 : Date.parse(c.lastWorkAt));
  const failing = (c: ProjectCard) => c.project.health === "failing";
  return cards
    .filter((c) => failing(c) || worked(c) >= since)
    .sort((a, b) => Number(failing(b)) - Number(failing(a)) || worked(b) - worked(a));
}

export function connectionFlags(
  connections: Connection[],
  now: Date,
): ConnectionFlag[] {
  return connections
    .map((connection) => {
      const daysUntilExpiry =
        connection.expiresAt === null
          ? null
          : Math.floor((Date.parse(connection.expiresAt) - now.getTime()) / DAY_MS);
      return {
        connection,
        daysUntilExpiry,
        expiringSoon:
          daysUntilExpiry !== null && daysUntilExpiry <= EXPIRY_WARNING_DAYS,
        healthy: connection.status === "ok",
      };
    })
    .sort((a, b) => a.connection.label.localeCompare(b.connection.label));
}

/** The newest successful sync across all connections. */
export function freshness(states: SyncState[], now: Date): Freshness {
  const good = states
    .filter((s) => s.lastError === null && s.lastSyncedAt !== null)
    .map((s) => Date.parse(s.lastSyncedAt as string))
    .filter((t) => Number.isFinite(t));

  if (good.length === 0) {
    return { lastSyncedAt: null, minutesAgo: null, stale: true };
  }

  const newest = Math.max(...good);
  const minutesAgo = Math.floor((now.getTime() - newest) / 60_000);
  return {
    lastSyncedAt: new Date(newest).toISOString(),
    minutesAgo,
    stale: minutesAgo > STALE_AFTER_MINUTES,
  };
}

export interface SearchHits {
  projects: Project[];
  resources: Resource[];
  events: StoredEvent[];
  total: number;
}

/** Case-insensitive match across project names, resource names, event titles. */
export function search(
  query: string,
  projects: Project[],
  resources: Resource[],
  events: StoredEvent[],
): SearchHits | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return null;

  const hitProjects = projects.filter((p) =>
    p.name.toLowerCase().includes(needle),
  );
  const hitResources = resources.filter((r) =>
    r.name.toLowerCase().includes(needle),
  );
  const hitEvents = events.filter((e) =>
    e.title.toLowerCase().includes(needle),
  );

  return {
    projects: hitProjects,
    resources: hitResources,
    events: hitEvents,
    total: hitProjects.length + hitResources.length + hitEvents.length,
  };
}

/** A run with the project it belongs to resolved, or null when unfiled. */
export interface RunView {
  run: Run;
  project: Project | null;
}

/**
 * The project a run belongs to, worked out at read time.
 *
 * A run records the repo it ran in, not a project id. We match that repo to a
 * resource (a GitHub repo's resource name is "owner/repo") and read the
 * project that resource is grouped into. So nothing is stored on the run, and
 * grouping a repo later files all of its past runs at once, with no backfill.
 * A run whose repo matches no grouped resource is unfiled (project null).
 */
export function projectForRun(
  run: Run,
  resources: Resource[],
  projectsById: Map<string, Project>,
): Project | null {
  // An automation has no repo; its run carries the project of its event.
  if (run.repo === null) return run.projectId ? projectsById.get(run.projectId) ?? null : null;
  const match = resources.find(
    (r) => r.name === run.repo && r.projectId !== null,
  );
  if (match === undefined || match.projectId === null) return null;
  return projectsById.get(match.projectId) ?? null;
}

function byProjectId(projects: Project[]): Map<string, Project> {
  return new Map(projects.map((p) => [p.id, p]));
}

/** The most recent runs, newest first, each linked to its project. */
export function recentRuns(
  runs: Run[],
  resources: Resource[],
  projects: Project[],
  limit: number,
): RunView[] {
  const index = byProjectId(projects);
  return [...runs]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit)
    .map((run) => ({ run, project: projectForRun(run, resources, index) }));
}

/** Runs that belong to one project, newest first. */
export function runsForProject(
  projectId: string,
  runs: Run[],
  resources: Resource[],
  projects: Project[],
): Run[] {
  const index = byProjectId(projects);
  return runs
    .filter((run) => projectForRun(run, resources, index)?.id === projectId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export type OwnerFilter = "all" | "mine" | "clients";

export function filterProjects(
  cards: ProjectCard[],
  filter: OwnerFilter,
  clientName: string | null,
): ProjectCard[] {
  return cards.filter(({ project }) => {
    if (filter === "mine" && project.kind === "client") return false;
    if (filter === "clients" && project.kind !== "client") return false;
    if (clientName !== null && project.clientName !== clientName) return false;
    return true;
  });
}
