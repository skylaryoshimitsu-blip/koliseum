/** An in-memory Store, so the jobs can be tested without a database. */

import type {
  Approval, Automation, Connection, DatabaseWarning, Event, Health, NewTask, Project, Resource, Run, Store, SyncState, TriggerEvent,
} from "../../types.ts";

export class FakeStore implements Store {
  settings: Record<string, unknown> = { quiet_after_days: 90 };
  connections: Connection[] = [];
  resources: Resource[] = [];
  projects: Project[] = [];
  syncStates = new Map<string, SyncState>();
  /** What the health check reads back. */
  healthEvents: Event[] = [];
  /** Every event ever offered, including ones rejected as duplicates. */
  offered: Event[] = [];
  insertedKeys = new Set<string>();
  connectionPatches: { id: string; status: string; lastOkAt?: string | null }[] = [];
  healthWrites: { projectId: string; health: Health; reason: string | null }[] = [];
  /** Set to make a given method throw, to prove the job survives it. */
  failOn: string | null = null;

  #maybeFail(name: string) {
    if (this.failOn === name) throw new Error(`${name} exploded`);
  }

  async getSettings() { return this.settings; }
  async listConnections() { return this.connections; }

  async listResources(connectionId: string) {
    this.#maybeFail("listResources");
    return this.resources.filter((r) => r.connectionId === connectionId);
  }

  async upsertResources(rows: Resource[]) {
    this.#maybeFail("upsertResources");
    const out: Resource[] = [];
    for (const row of rows) {
      const existing = this.resources.find(
        (r) => r.connectionId === row.connectionId && r.externalId === row.externalId,
      );
      if (existing) {
        Object.assign(existing, { ...row, id: existing.id, projectId: existing.projectId });
        out.push(existing);
      } else {
        const created = { ...row, id: `res_${this.resources.length + 1}` };
        this.resources.push(created);
        out.push(created);
      }
    }
    return out;
  }

  async findResource(provider: string, externalId: string) {
    return this.resources.find(
      (r) => r.provider === provider && r.externalId === externalId && !r.archived,
    ) ?? null;
  }

  async archiveResources(ids: string[]) {
    let n = 0;
    for (const r of this.resources) {
      if (ids.includes(r.id) && !r.archived) { r.archived = true; n++; }
    }
    return n;
  }

  async insertEvents(events: Event[]) {
    this.#maybeFail("insertEvents");
    let added = 0;
    for (const e of events) {
      this.offered.push(e);
      const key = `${e.source}:${e.externalId}`;
      if (this.insertedKeys.has(key)) continue;   // unique (source, external_id)
      this.insertedKeys.add(key);
      added++;
    }
    return added;
  }

  async saveSyncState(state: SyncState) {
    this.#maybeFail("saveSyncState");
    this.syncStates.set(state.connectionId, state);
  }

  async getSyncState(connectionId: string) {
    return this.syncStates.get(connectionId) ?? null;
  }

  async updateConnection(id: string, patch: { status: string; lastOkAt?: string | null }) {
    this.connectionPatches.push({ id, ...patch });
    const c = this.connections.find((x) => x.id === id);
    if (c) c.status = patch.status as Connection["status"];
  }

  async listProjects() { return this.projects; }
  async listResourcesForProject(projectId: string) {
    return this.resources.filter((r) => r.projectId === projectId);
  }
  async listHealthEventsForProject() { return this.healthEvents; }
  async markStaleRuns() { return 0; }
  async setProjectHealth(projectId: string, health: Health, reason: string | null) {
    this.healthWrites.push({ projectId, health, reason });
    const p = this.projects.find((x) => x.id === projectId);
    if (p) { p.health = health; p.healthReason = reason; }
  }

  automations: Automation[] = [];
  triggerEvents: TriggerEvent[] = [];
  eventsSince: string[] = [];
  runs: (Run & { key: string })[] = [];

  async listAutomations() { return this.automations; }
  async listEventsSince(type: string, since: string) {
    this.eventsSince.push(since);
    return this.triggerEvents.filter((e) => e.type === type);
  }
  async startAutomationRun(automationId: string, key: string, projectId: string | null) {
    this.#maybeFail("startAutomationRun");
    if (this.runs.some((r) => r.automationId === automationId && r.key === key)) return null;
    const run = automationRun({ id: `run_${this.runs.length + 1}`, automationId, projectId, key });
    this.runs.push(run);
    return run;
  }
  sessionRuns: Run[] = [];
  async listFinishedSessions(since: string) {
    const ended = this.sessionRuns.filter((r) => r.finishedAt !== null && r.finishedAt >= since)
      .map((r) => r.claudeSessionId);
    return this.sessionRuns.filter((r) => ended.includes(r.claudeSessionId));
  }
  warnings: DatabaseWarning[] = [];
  async listDatabaseWarnings(resourceId: string) { return this.warnings.filter((w) => w.resourceId === resourceId); }
  async listDatabaseWarningsForProject(projectId: string) {
    const own = this.resources.filter((r) => r.projectId === projectId).map((r) => r.id);
    return this.warnings.filter((w) => own.includes(w.resourceId));
  }
  async replaceDatabaseWarnings(resourceId: string, warnings: DatabaseWarning[]) {
    // As the real upsert: a row that stays keeps its id and the owner's mark.
    const kept = warnings.map((w) => {
      const old = this.warnings.find((o) => o.resourceId === resourceId && o.key === w.key);
      return { ...w, id: old?.id ?? `${resourceId}:${w.key}`, safeAt: old?.safeAt ?? null };
    });
    this.warnings = [...this.warnings.filter((w) => w.resourceId !== resourceId), ...kept];
  }
  tasks: NewTask[] = [];
  async saveTask(task: NewTask) {
    const known = this.tasks.findIndex((t) => t.sourceKey === task.sourceKey);
    if (known >= 0) this.tasks[known] = task; else this.tasks.push(task);
    return `task_${(known >= 0 ? known : this.tasks.length - 1) + 1}`;
  }
  approvals: Approval[] = [];
  async listPendingApprovals() { return this.approvals; }
  async listRunningSessions() { return this.sessionRuns.filter((r) => r.status === "running"); }
  async getRun(id: string) { return this.runs.find((r) => r.id === id) ?? null; }
  async finishRun(id: string, result: Pick<Run, "summary" | "output"> & { status: Run["status"] }) {
    Object.assign(this.runs.find((r) => r.id === id)!, result);
  }
}

export function automationRun(over: Partial<Run & { key: string }> = {}): Run & { key: string } {
  return {
    id: "run_1", taskId: null, projectId: null, kind: "automation", status: "running",
    source: "engine", claudeSessionId: null, automationId: "a1", repo: null, branch: null,
    headSha: null, commits: 0, pushes: 0, pullRequests: [], summary: null, output: null,
    costUsd: null, agentSeconds: null, handsOnSeconds: null, startedAt: "", finishedAt: null, lastSeenAt: "", key: "manual:1", ...over,
  };
}

export function connection(over: Partial<Connection> = {}): Connection {
  return {
    id: "c1", provider: "github", label: "Golden GitHub", ownerKind: "own",
    clientName: null, owners: null, secretName: "GITHUB_TOKEN_OWN", status: "pending",
    expiresAt: null, lastOkAt: null, ...over,
  };
}

export function resource(over: Partial<Resource> = {}): Resource {
  return {
    id: "res_1", connectionId: "c1", provider: "github", externalId: "1",
    name: "owner/repo", url: null, projectId: null, hidden: false,
    archived: false, lastActivityAt: new Date().toISOString(), ...over,
  };
}

export function event(over: Partial<Event> = {}): Event {
  return {
    source: "github", type: "commit.head", severity: "info", title: "t",
    url: null, externalId: "e1", occurredAt: new Date().toISOString(),
    payload: {}, ...over,
  };
}
