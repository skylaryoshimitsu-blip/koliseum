import { describe, expect, it } from "vitest";
import {
  activeProjects, connectionFlags, eventsShown, filterProjects, freshness, projectCards, projectForRun,
  recentRuns, runsForProject, search,
  unassignedByProvider, EXPIRY_WARNING_DAYS, STALE_AFTER_MINUTES,
} from "../home.ts";
import type { StoredEvent } from "../../store/rows.ts";
import type { Connection, Project, Resource, Run, SyncState } from "../../types.ts";

const NOW = new Date("2026-12-22T16:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const resource = (o: Partial<Resource> = {}): Resource => ({
  id: "r1", connectionId: "c1", provider: "github", externalId: "1",
  name: "owner/repo", url: null, projectId: null, hidden: false,
  archived: false, lastActivityAt: null, ...o,
});

const project = (o: Partial<Project> = {}): Project => ({
  id: "p1", name: "Board", kind: "zenyra", clientName: null,
  health: "healthy", healthReason: null, pinned: false, ...o,
});

const event = (o: Partial<StoredEvent> = {}): StoredEvent => ({
  id: "e1", resourceId: null, projectId: null, source: "github",
  type: "commit.head", severity: "info", title: "t", url: null,
  externalId: "x", occurredAt: NOW.toISOString(), payload: {}, ...o,
});

const connection = (o: Partial<Connection> = {}): Connection => ({
  id: "c1", provider: "github", label: "Golden GitHub", ownerKind: "own",
  clientName: null, owners: null, secretName: "S", status: "ok", expiresAt: null,
  lastOkAt: null, ...o,
});

const run = (o: Partial<Run> = {}): Run => ({
  id: "run1", taskId: null, projectId: null, kind: "agent_session",
  status: "succeeded", source: "agent-kit", claudeSessionId: "s1", automationId: null,
  repo: "owner/repo", branch: "main", headSha: null, commits: 0, pushes: 0,
  pullRequests: [], summary: null, output: null, costUsd: null, agentSeconds: null, handsOnSeconds: null,
  startedAt: NOW.toISOString(), finishedAt: null,
  lastSeenAt: NOW.toISOString(), ...o,
});

describe("unassignedByProvider", () => {
  it("groups ungrouped resources and drops hidden and archived ones", () => {
    const groups = unassignedByProvider([
      resource({ id: "a", provider: "github", name: "b/repo" }),
      resource({ id: "b", provider: "github", name: "a/repo" }),
      resource({ id: "c", provider: "vercel", name: "site" }),
      resource({ id: "d", provider: "vercel", name: "hidden", hidden: true }),
      resource({ id: "e", provider: "supabase", name: "gone", archived: true }),
      resource({ id: "f", provider: "github", name: "taken", projectId: "p1" }),
    ]);

    expect(groups.map((g) => g.provider)).toEqual(["github", "vercel"]);
    expect(groups[0]!.resources.map((r) => r.name)).toEqual(["a/repo", "b/repo"]);
    expect(groups[1]!.resources).toHaveLength(1);
  });

  it("returns nothing when every resource is grouped", () => {
    expect(unassignedByProvider([resource({ projectId: "p1" })])).toEqual([]);
  });
});

describe("projectCards", () => {
  it("links events to a project through the resource, not the payload", () => {
    // The events already in the database were stored before anything was
    // grouped, so their own project_id is null. Only resource_id ties them.
    const cards = projectCards(
      [project()],
      [resource({ id: "r1", projectId: "p1" })],
      [
        event({ resourceId: "r1", projectId: null, type: "deployment.ready",
                occurredAt: "2026-12-22T15:00:00Z" }),
        event({ resourceId: "other", type: "deployment.ready",
                occurredAt: "2026-12-22T15:30:00Z" }),
      ],
      NOW,
    );
    expect(cards[0]!.lastDeployAt).toBe("2026-12-22T15:00:00Z");
  });

  it("takes the newest deploy", () => {
    const cards = projectCards(
      [project()],
      [resource({ id: "r1", projectId: "p1" })],
      [
        event({ resourceId: "r1", type: "deployment.ready", occurredAt: "2026-12-22T10:00:00Z" }),
        event({ resourceId: "r1", type: "deployment.error", occurredAt: "2026-12-22T14:00:00Z" }),
      ],
      NOW,
    );
    expect(cards[0]!.lastDeployAt).toBe("2026-12-22T14:00:00Z");
  });

  it("counts each pull request once however many times it was seen", () => {
    const pr = (at: string, n: number) =>
      event({
        resourceId: "r1", type: "pull_request.open", occurredAt: at,
        payload: { repo: "owner/repo", number: n },
      });
    const cards = projectCards(
      [project()],
      [resource({ id: "r1", projectId: "p1" })],
      [
        pr("2026-12-22T15:00:00Z", 7),
        pr("2026-12-22T15:05:00Z", 7),   // same PR, seen again
        pr("2026-12-22T15:05:00Z", 9),
      ],
      NOW,
    );
    expect(cards[0]!.openPullRequests).toBe(2);
    expect(cards[0]!.pullRequestCountIsApproximate).toBe(false);
  });

  it("drops a pull request once it is merged or closed, and counts it again if reopened", () => {
    const pr = (state: string, at: string, n: number) =>
      event({
        resourceId: "r1", type: `pull_request.${state}`, occurredAt: at,
        payload: { repo: "owner/repo", number: n },
      });
    const cards = projectCards(
      [project()],
      [resource({ id: "r1", projectId: "p1" })],
      [
        pr("open", "2026-12-22T15:00:00Z", 7), pr("merged", "2026-12-22T15:05:00Z", 7),
        pr("closed", "2026-12-22T15:00:00Z", 9), pr("open", "2026-12-22T15:05:00Z", 9),
      ],
      NOW,
    );
    expect(cards[0]!.openPullRequests).toBe(1);
  });

  it("ignores pull requests last seen outside the window, and says it may lag", () => {
    const cards = projectCards(
      [project()],
      [resource({ id: "r1", projectId: "p1" })],
      [
        event({ resourceId: "r1", type: "pull_request.open",
                occurredAt: new Date(NOW.getTime() - 40 * HOUR).toISOString(),
                payload: { repo: "owner/repo", number: 3 } }),
      ],
      NOW,
    );
    expect(cards[0]!.openPullRequests).toBe(0);
    expect(cards[0]!.pullRequestCountIsApproximate).toBe(true);
  });

  it("puts pinned projects first, then sorts by name", () => {
    const cards = projectCards(
      [
        project({ id: "a", name: "Zebra" }),
        project({ id: "b", name: "Apple" }),
        project({ id: "c", name: "Mango", pinned: true }),
      ],
      [], [], NOW,
    );
    expect(cards.map((c) => c.project.name)).toEqual(["Mango", "Apple", "Zebra"]);
  });

  it("is happy with a project that has nothing in it", () => {
    const cards = projectCards([project()], [], [], NOW);
    expect(cards[0]).toMatchObject({
      resourceCount: 0, lastDeployAt: null, openPullRequests: 0,
    });
  });
});

describe("freshness", () => {
  it("uses the newest successful sync", () => {
    const states: SyncState[] = [
      { connectionId: "a", lastSyncedAt: new Date(NOW.getTime() - 20 * MIN).toISOString(), lastError: null, cursor: {} },
      { connectionId: "b", lastSyncedAt: new Date(NOW.getTime() - 3 * MIN).toISOString(), lastError: null, cursor: {} },
    ];
    const f = freshness(states, NOW);
    expect(f.minutesAgo).toBe(3);
    expect(f.stale).toBe(false);
  });

  it("ignores a sync that recorded an error", () => {
    const states: SyncState[] = [
      { connectionId: "a", lastSyncedAt: new Date(NOW.getTime() - 2 * MIN).toISOString(), lastError: "boom", cursor: {} },
      { connectionId: "b", lastSyncedAt: new Date(NOW.getTime() - 30 * MIN).toISOString(), lastError: null, cursor: {} },
    ];
    expect(freshness(states, NOW).minutesAgo).toBe(30);
  });

  it(`is stale past ${STALE_AFTER_MINUTES} minutes`, () => {
    const at = new Date(NOW.getTime() - (STALE_AFTER_MINUTES + 1) * MIN).toISOString();
    expect(freshness([{ connectionId: "a", lastSyncedAt: at, lastError: null, cursor: {} }], NOW).stale).toBe(true);
  });

  it("is stale when nothing has ever synced", () => {
    expect(freshness([], NOW)).toMatchObject({ lastSyncedAt: null, stale: true });
  });
});

describe("connectionFlags", () => {
  it(`flags a token within ${EXPIRY_WARNING_DAYS} days`, () => {
    const soon = new Date(NOW.getTime() + 10 * DAY).toISOString();
    const far = new Date(NOW.getTime() + 60 * DAY).toISOString();
    const flags = connectionFlags(
      [
        connection({ id: "1", label: "A", expiresAt: soon }),
        connection({ id: "2", label: "B", expiresAt: far }),
        connection({ id: "3", label: "C", expiresAt: null }),
      ],
      NOW,
    );
    expect(flags.map((f) => f.expiringSoon)).toEqual([true, false, false]);
    expect(flags[0]!.daysUntilExpiry).toBe(10);
    expect(flags[2]!.daysUntilExpiry).toBeNull();
  });

  it("flags one that has already expired", () => {
    const past = new Date(NOW.getTime() - 2 * DAY).toISOString();
    const [flag] = connectionFlags([connection({ expiresAt: past })], NOW);
    expect(flag!.expiringSoon).toBe(true);
    expect(flag!.daysUntilExpiry).toBeLessThan(0);
  });

  it("reports a failing connection as unhealthy", () => {
    const [flag] = connectionFlags([connection({ status: "failing" })], NOW);
    expect(flag!.healthy).toBe(false);
  });
});

describe("search", () => {
  const projects = [project({ name: "Zenyra Board" })];
  const resources = [resource({ name: "skylar/koliseum" })];
  const events = [event({ title: "Deploy failed on board" })];

  it("returns null for an empty query so the page shows its normal view", () => {
    expect(search("   ", projects, resources, events)).toBeNull();
  });

  it("matches across all three, case-insensitively", () => {
    const hits = search("board", projects, resources, events)!;
    expect(hits.projects).toHaveLength(1);
    expect(hits.events).toHaveLength(1);
    expect(hits.resources).toHaveLength(0);
    expect(hits.total).toBe(2);
  });

  it("matches a resource name", () => {
    expect(search("KOLISEUM", projects, resources, events)!.resources).toHaveLength(1);
  });
});

describe("filterProjects", () => {
  const cards = projectCards(
    [
      project({ id: "a", name: "Mine", kind: "zenyra" }),
      project({ id: "b", name: "Personal", kind: "personal" }),
      project({ id: "c", name: "Acme", kind: "client", clientName: "Acme" }),
      project({ id: "d", name: "Globex", kind: "client", clientName: "Globex" }),
    ],
    [], [], NOW,
  );

  it("all keeps everything", () => {
    expect(filterProjects(cards, "all", null)).toHaveLength(4);
  });

  it("mine excludes client projects", () => {
    expect(filterProjects(cards, "mine", null).map((c) => c.project.name))
      .toEqual(["Mine", "Personal"]);
  });

  it("clients keeps only client projects", () => {
    expect(filterProjects(cards, "clients", null).map((c) => c.project.name))
      .toEqual(["Acme", "Globex"]);
  });

  it("narrows to one client", () => {
    expect(filterProjects(cards, "clients", "Acme").map((c) => c.project.name))
      .toEqual(["Acme"]);
  });
});

describe("projectForRun (read-time linking)", () => {
  const index = (ps: Project[]) => new Map(ps.map((p) => [p.id, p]));

  it("links a run to the project its repo is grouped into", () => {
    const p = project({ id: "p1", name: "Koliseum" });
    const r = resource({ name: "owner/repo", projectId: "p1" });
    expect(projectForRun(run({ repo: "owner/repo" }), [r], index([p]))?.id).toBe("p1");
  });

  it("leaves a run unfiled when its repo matches no grouped resource", () => {
    // The resource exists but hasn't been grouped yet: still unfiled.
    const ungrouped = resource({ name: "owner/repo", projectId: null });
    expect(projectForRun(run({ repo: "owner/repo" }), [ungrouped], index([]))).toBeNull();
    // No such resource at all: also unfiled.
    expect(projectForRun(run({ repo: "who/what" }), [], index([]))).toBeNull();
  });

  it("files a run the moment its repo is grouped, with no change to the run", () => {
    const p = project({ id: "p1" });
    const theRun = run({ repo: "owner/repo" });
    // Before grouping: unfiled.
    expect(projectForRun(theRun, [resource({ name: "owner/repo", projectId: null })], index([p]))).toBeNull();
    // After grouping the very same resource: the same run now files.
    expect(projectForRun(theRun, [resource({ name: "owner/repo", projectId: "p1" })], index([p]))?.id).toBe("p1");
  });

  it("treats a run with no repo as unfiled", () => {
    expect(projectForRun(run({ repo: null }), [resource({ projectId: "p1" })], index([project()]))).toBeNull();
  });
});

describe("recentRuns", () => {
  it("returns newest first, capped at the limit, each with its project", () => {
    const p = project({ id: "p1", name: "Koliseum" });
    const resources = [resource({ name: "owner/repo", projectId: "p1" })];
    const runs = [
      run({ id: "old", repo: "owner/repo", startedAt: "2026-12-22T10:00:00Z" }),
      run({ id: "new", repo: "owner/repo", startedAt: "2026-12-22T15:00:00Z" }),
      run({ id: "mid", repo: "unfiled/repo", startedAt: "2026-12-22T12:00:00Z" }),
    ];
    const views = recentRuns(runs, resources, [p], 2);
    expect(views.map((v) => v.run.id)).toEqual(["new", "mid"]);
    expect(views[0]!.project?.id).toBe("p1");
    expect(views[1]!.project).toBeNull();
  });

  it("keeps unfiled runs rather than dropping them", () => {
    const views = recentRuns([run({ repo: "who/what" })], [], [], 10);
    expect(views).toHaveLength(1);
    expect(views[0]!.project).toBeNull();
  });
});

describe("runsForProject", () => {
  it("returns only the runs whose repo is grouped into that project, newest first", () => {
    const p1 = project({ id: "p1" });
    const p2 = project({ id: "p2" });
    const resources = [
      resource({ id: "ra", name: "owner/a", projectId: "p1" }),
      resource({ id: "rb", name: "owner/b", projectId: "p2" }),
    ];
    const runs = [
      run({ id: "a1", repo: "owner/a", startedAt: "2026-12-22T10:00:00Z" }),
      run({ id: "a2", repo: "owner/a", startedAt: "2026-12-22T14:00:00Z" }),
      run({ id: "b1", repo: "owner/b", startedAt: "2026-12-22T11:00:00Z" }),
      run({ id: "u1", repo: "owner/ungrouped", startedAt: "2026-12-22T13:00:00Z" }),
    ];
    expect(runsForProject("p1", runs, resources, [p1, p2]).map((r) => r.id)).toEqual(["a2", "a1"]);
  });
});

describe("activeProjects", () => {
  const days = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
  const named = (id: string, health: "healthy" | "warning" | "failing", ...seen: (string | null)[]) => ({
    project: project({ id, name: id, health }),
    resources: seen.map((lastActivityAt, i) => resource({ id: `${id}-${i}`, projectId: id, lastActivityAt })),
  });
  const show = (...all: ReturnType<typeof named>[]) =>
    activeProjects(projectCards(all.map((a) => a.project), all.flatMap((a) => a.resources), [], NOW), NOW)
      .map((c) => c.project.id);

  it("shows what was worked on in the last days, newest work first", () => {
    expect(show(
      named("older", "healthy", days(5)), named("newest", "healthy", days(30), days(1)), named("quiet", "warning", days(8)),
      named("never", "healthy", null), named("empty", "healthy"),
    )).toEqual(["newest", "older"]);
  });

  it("puts failing projects first, however long ago they were worked on", () => {
    expect(show(named("today", "healthy", days(0)), named("broken", "failing", days(90)), named("unknown", "failing")))
      .toEqual(["broken", "unknown", "today"]);
  });

  it("counts exactly seven days as recent", () => {
    expect(show(named("edge", "healthy", days(7)))).toEqual(["edge"]);
  });
});

describe("eventsShown", () => {
  const resources = [resource({ id: "r1", projectId: "p1" }), resource({ id: "r2", projectId: "p2" }), resource({ id: "r3" })];
  const events = [
    event({ id: "in-hidden", resourceId: "r1" }), event({ id: "of-hidden", projectId: "p1" }),
    event({ id: "other", resourceId: "r2" }), event({ id: "loose", resourceId: "r3" }), event({ id: "bare" }),
  ];
  const ids = (hidden: boolean) =>
    eventsShown(events, resources, [project({ hidden }), project({ id: "p2" })]).map((e) => e.id);

  it("leaves out a hidden project's, by its resources or by name", () => {
    expect(ids(true)).toEqual(["other", "loose", "bare"]);
  });

  it("keeps everything while nothing is hidden", () => {
    expect(ids(false)).toHaveLength(5);
  });
});
