/**
 * A `Store` backed by PostgREST, using fetch only.
 *
 * Lives in core rather than in the runner because it is host-agnostic: the
 * scheduled function and a VPS runner can both use it unchanged.
 *
 * It writes with the service role, which bypasses row level security — that is
 * how the engine is meant to write, per the build spec's Step 4.
 */

import type {
  Approval, Automation, Connection, ConnectionStatus, DatabaseWarning, Event, Health, Project, Provider,
  NewTask, Resource, Run,
  Store, SyncState, Timestamp, TriggerEvent,
} from "../types.ts";
import type { FetchLike } from "../adapters/impl/http.ts";
import {
  toApproval, toAutomation, toConnection, toDatabaseWarning, toEvent, toProject, toResource, toRun,
  type ApprovalRow, type AutomationRow, type ConnectionRow, type DatabaseWarningRow, type EventRow, type ProjectRow,
  type ResourceRow, type RunRow, type SyncStateRow,
} from "./rows.ts";

/** What computeHealth looks at, besides open database warnings. */
const HEALTH_EVENT_TYPES = [
  "commit.head", "ci.result",
  "deployment.ready", "deployment.error", "deployment.canceled",
  "deployment.blocked", "deployment.deleted",
];

export interface PostgrestStoreOptions {
  /** Project URL, e.g. https://<ref>.supabase.co */
  url: string;
  /** Service role key. Never logged. */
  serviceKey: string;
  fetch?: FetchLike;
}

export class PostgrestStore implements Store {
  readonly #base: string;
  readonly #key: string;
  readonly #fetch: FetchLike;

  constructor(options: PostgrestStoreOptions) {
    this.#base = `${options.url.replace(/\/$/, "")}/rest/v1`;
    this.#key = options.serviceKey;
    this.#fetch = options.fetch ?? ((i, init) => globalThis.fetch(i, init));
  }

  async #request<T>(
    path: string,
    init: RequestInit & { prefer?: string } = {},
  ): Promise<{ rows: T[]; countHeader: string | null }> {
    const { prefer, ...rest } = init;
    const response = await this.#fetch(`${this.#base}${path}`, {
      ...rest,
      headers: {
        apikey: this.#key,
        authorization: `Bearer ${this.#key}`,
        "content-type": "application/json",
        ...(prefer ? { prefer } : {}),
        ...(rest.headers as Record<string, string> | undefined),
      },
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `postgrest ${response.status} on ${path.split("?")[0]}: ${body.slice(0, 200)}`,
      );
    }
    const countHeader = response.headers.get("content-range");
    const text = await response.text();
    const rows = text.length === 0 ? [] : (JSON.parse(text) as T[]);
    return { rows: Array.isArray(rows) ? rows : [rows], countHeader };
  }

  async getSettings(): Promise<Record<string, unknown>> {
    const { rows } = await this.#request<{ key: string; value: unknown }>(
      "/settings?select=key,value",
    );
    const out: Record<string, unknown> = {};
    for (const row of rows) out[row.key] = row.value;
    return out;
  }

  async listConnections(): Promise<Connection[]> {
    const { rows } = await this.#request<ConnectionRow>("/connections?select=*");
    return rows.map(toConnection);
  }

  async listResources(connectionId: string): Promise<Resource[]> {
    const { rows } = await this.#request<ResourceRow>(
      `/resources?select=*&connection_id=eq.${encodeURIComponent(connectionId)}`,
    );
    return rows.map(toResource);
  }

  async upsertResources(rows: Resource[]): Promise<Resource[]> {
    if (rows.length === 0) return [];
    // `hidden` is the owner's choice, so it is never sent: a sync would undo it.
    const body = rows.map((r) => ({
      connection_id: r.connectionId,
      provider: r.provider,
      external_id: r.externalId,
      name: r.name,
      url: r.url,
      archived: r.archived,
      last_activity_at: r.lastActivityAt,
    }));
    const { rows: out } = await this.#request<ResourceRow>(
      "/resources?on_conflict=connection_id,external_id",
      {
        method: "POST",
        body: JSON.stringify(body),
        prefer: "resolution=merge-duplicates,return=representation",
      },
    );
    return out.map(toResource);
  }

  async findResource(provider: Provider, externalId: string): Promise<Resource | null> {
    const { rows } = await this.#request<ResourceRow>(
      `/resources?select=*&provider=eq.${provider}&external_id=eq.${encodeURIComponent(externalId)}&archived=is.false&limit=1`,
    );
    return rows[0] ? toResource(rows[0]) : null;
  }

  async archiveResources(resourceIds: string[]): Promise<number> {
    if (resourceIds.length === 0) return 0;
    const list = resourceIds.map((id) => `"${id}"`).join(",");
    const { rows } = await this.#request<{ id: string }>(
      `/resources?id=in.(${list})&select=id`,
      {
        method: "PATCH",
        body: JSON.stringify({ archived: true }),
        prefer: "return=representation",
      },
    );
    return rows.length;
  }

  /**
   * Inserts, ignoring anything that collides on (source, external_id).
   * Returns how many rows were actually added, so a repeat poll reports zero.
   */
  async insertEvents(events: Event[], resourceId: string | null): Promise<number> {
    if (events.length === 0) return 0;
    const body = events.map((e) => ({
      resource_id: resourceId,
      project_id: (e.payload["projectId"] as string | undefined) ?? null,
      source: e.source,
      type: e.type,
      severity: e.severity,
      title: e.title,
      url: e.url,
      payload: e.payload,
      external_id: e.externalId,
      occurred_at: e.occurredAt,
    }));
    const { rows } = await this.#request<{ id: string }>(
      "/events?on_conflict=source,external_id&select=id",
      {
        method: "POST",
        body: JSON.stringify(body),
        prefer: "resolution=ignore-duplicates,return=representation",
      },
    );
    return rows.length;
  }

  async saveSyncState(state: SyncState): Promise<void> {
    await this.#request("/sync_state?on_conflict=connection_id", {
      method: "POST",
      body: JSON.stringify({
        connection_id: state.connectionId,
        last_synced_at: state.lastSyncedAt,
        last_error: state.lastError,
        cursor: state.cursor,
      }),
      prefer: "resolution=merge-duplicates,return=minimal",
    });
  }

  async getSyncState(connectionId: string): Promise<SyncState | null> {
    const { rows } = await this.#request<SyncStateRow>(
      `/sync_state?select=*&connection_id=eq.${encodeURIComponent(connectionId)}`,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      connectionId: row.connection_id,
      lastSyncedAt: row.last_synced_at,
      lastError: row.last_error,
      cursor: row.cursor ?? {},
    };
  }

  async updateConnection(
    id: string,
    patch: { status: ConnectionStatus; lastOkAt?: Timestamp | null },
  ): Promise<void> {
    const body: Record<string, unknown> = { status: patch.status };
    if (patch.lastOkAt !== undefined) body["last_ok_at"] = patch.lastOkAt;
    await this.#request(`/connections?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      prefer: "return=minimal",
    });
  }

  async listProjects(): Promise<Project[]> {
    const { rows } = await this.#request<ProjectRow>("/projects?select=*");
    return rows.map(toProject);
  }

  async listResourcesForProject(projectId: string): Promise<Resource[]> {
    const { rows } = await this.#request<ResourceRow>(
      `/resources?select=*&project_id=eq.${encodeURIComponent(projectId)}&archived=is.false`,
    );
    return rows.map(toResource);
  }

  async listHealthEventsForProject(projectId: string, limit: number): Promise<Event[]> {
    // Events link to a project through the resource they were recorded
    // against, not through events.project_id — that column is null on
    // everything stored before a resource was grouped, and nothing backfills
    // it. Resolve the project's resources first, then their events. This
    // mirrors the dashboard's own project query so the card colour the engine
    // writes and the project page a click opens agree.
    const { rows: resourceRows } = await this.#request<{ id: string }>(
      `/resources?select=id&project_id=eq.${encodeURIComponent(projectId)}`,
    );
    const ids = resourceRows.map((r) => r.id);
    if (ids.length === 0) return [];
    const list = ids.map((id) => `"${id}"`).join(",");
    const { rows } = await this.#request<EventRow>(
      `/events?select=*&resource_id=in.(${list})&type=in.(${HEALTH_EVENT_TYPES.join(",")})` +
        "&or=(payload->>target.is.null,payload->>target.neq.preview)" +
        `&order=occurred_at.desc&limit=${limit}`,
    );
    return rows.map(toEvent);
  }

  async markStaleRuns(cutoff: Timestamp): Promise<number> {
    const { rows } = await this.#request<{ id: string }>(
      `/runs?status=eq.running&last_seen_at=lt.${encodeURIComponent(cutoff)}&select=id`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "stale" }),
        prefer: "return=representation",
      },
    );
    return rows.length;
  }

  async setProjectHealth(
    projectId: string,
    health: Health,
    reason: string | null,
  ): Promise<void> {
    await this.#request(`/projects?id=eq.${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        health,
        health_reason: reason,
        updated_at: new Date().toISOString(),
      }),
      prefer: "return=minimal",
    });
  }

  async listAutomations(): Promise<Automation[]> {
    const { rows } = await this.#request<AutomationRow>("/automations?select=*&order=created_at");
    return rows.map(toAutomation);
  }

  async listEventsSince(type: string, since: Timestamp, limit: number): Promise<TriggerEvent[]> {
    // The project comes from the resource; events.project_id is often null.
    const { rows } = await this.#request<
      EventRow & { resources: { project_id: string | null } | null }
    >(
      `/events?select=*,resources(project_id)&type=eq.${encodeURIComponent(type)}` +
        `&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=${limit}`,
    );
    return rows.map((r) => ({ ...toEvent(r), projectId: r.resources?.project_id ?? null }));
  }

  async startAutomationRun(
    automationId: string, triggerKey: string, projectId: string | null,
  ): Promise<Run | null> {
    const { rows } = await this.#request<RunRow>("/runs?on_conflict=automation_id,trigger_key", {
      method: "POST",
      body: JSON.stringify({
        kind: "automation", source: "engine", automation_id: automationId,
        trigger_key: triggerKey, project_id: projectId,
      }),
      prefer: "resolution=ignore-duplicates,return=representation",
    });
    return rows[0] ? toRun(rows[0]) : null;
  }

  async listRunningSessions(): Promise<Run[]> {
    const { rows } = await this.#request<RunRow>("/runs?select=*&kind=eq.agent_session&status=eq.running");
    return rows.map(toRun);
  }

  async listPendingApprovals(): Promise<Approval[]> {
    const { rows } = await this.#request<ApprovalRow>(
      "/approvals?select=*&decision=eq.pending&order=created_at",
    );
    return rows.map(toApproval);
  }

  async getRun(id: string): Promise<Run | null> {
    const { rows } = await this.#request<RunRow>(`/runs?select=*&id=eq.${encodeURIComponent(id)}`);
    return rows[0] ? toRun(rows[0]) : null;
  }

  async listFinishedSessions(since: Timestamp): Promise<Run[]> {
    const { rows: ended } = await this.#request<{ claude_session_id: string }>(
      `/runs?select=claude_session_id&kind=eq.agent_session&finished_at=gte.${encodeURIComponent(since)}`,
    );
    const ids = [...new Set(ended.map((r) => r.claude_session_id))];
    if (ids.length === 0) return [];
    const list = ids.map((id) => encodeURIComponent(`"${id}"`)).join(",");
    const { rows } = await this.#request<RunRow>(
      `/runs?select=*&claude_session_id=in.(${list})&order=started_at`,
    );
    return rows.map(toRun);
  }

  async listDatabaseWarnings(resourceId: string): Promise<DatabaseWarning[]> {
    const { rows } = await this.#request<DatabaseWarningRow>(
      `/database_warnings?select=*&resource_id=eq.${encodeURIComponent(resourceId)}`,
    );
    return rows.map(toDatabaseWarning);
  }

  async listDatabaseWarningsForProject(projectId: string): Promise<DatabaseWarning[]> {
    // "critical" sorts before "warning".
    const { rows } = await this.#request<DatabaseWarningRow>(
      `/database_warnings?select=*,resources!inner(project_id)&resources.project_id=eq.${encodeURIComponent(projectId)}` +
        "&resources.archived=is.false&resources.hidden=is.false&order=severity,title",
    );
    return rows.map(toDatabaseWarning);
  }

  async replaceDatabaseWarnings(
    resourceId: string, warnings: DatabaseWarning[], checkedAt: Timestamp,
  ): Promise<void> {
    if (warnings.length > 0) {
      await this.#request("/database_warnings?on_conflict=resource_id,key", {
        method: "POST",
        body: JSON.stringify(warnings.map((w) => ({
          resource_id: resourceId, key: w.key, category: w.category, severity: w.severity,
          title: w.title, new_at: w.newAt, checked_at: checkedAt,
        }))),
        prefer: "resolution=merge-duplicates,return=minimal",
      });
    }
    const gone = encodeURIComponent(`(checked_at.is.null,checked_at.lt."${checkedAt}")`);
    await this.#request(
      `/database_warnings?resource_id=eq.${encodeURIComponent(resourceId)}&or=${gone}`,
      { method: "DELETE", prefer: "return=minimal" },
    );
  }

  async saveTask(task: NewTask): Promise<string> {
    const { rows } = await this.#request<{ id: string }>("/tasks?on_conflict=source_key&select=id", {
      method: "POST",
      body: JSON.stringify({
        source_key: task.sourceKey, project_id: task.projectId, title: task.title, spec: task.spec,
      }),
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows[0]!.id;
  }

  async finishRun(
    id: string,
    result: { status: "succeeded" | "failed"; summary: string; output: string | null },
  ): Promise<void> {
    const at = new Date().toISOString();
    await this.#request(`/runs?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ ...result, finished_at: at, last_seen_at: at }),
      prefer: "return=minimal",
    });
  }

  /** A Discord channel's webhook address, from Vault. A secret: never log it. */
  async discordWebhookUrl(channel: string): Promise<string | null> {
    const { rows } = await this.#request<string | null>("/rpc/discord_webhook_url", {
      method: "POST",
      body: JSON.stringify({ channel }),
    });
    return rows[0] ?? null;
  }

  /** The bot's token, from Vault, and its channel. A secret: never log it. */
  async discordBot(): Promise<{ token: string; channelId: string } | null> {
    const { rows } = await this.#request<{ token: string | null; channel_id: string | null }>(
      "/rpc/discord_bot", { method: "POST", body: "{}" },
    );
    const { token, channel_id: channelId } = rows[0] ?? {};
    return token && channelId ? { token, channelId } : null;
  }
}
