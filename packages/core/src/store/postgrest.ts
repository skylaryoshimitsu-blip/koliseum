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
  Connection, ConnectionStatus, Event, Health, Project, Resource, Store,
  SyncState, Timestamp,
} from "../types.ts";
import type { FetchLike } from "../adapters/impl/http.ts";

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
    const body = rows.map((r) => ({
      connection_id: r.connectionId,
      provider: r.provider,
      external_id: r.externalId,
      name: r.name,
      url: r.url,
      hidden: r.hidden,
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

  async listRecentEventsForProject(projectId: string, limit: number): Promise<Event[]> {
    const { rows } = await this.#request<EventRow>(
      `/events?select=*&project_id=eq.${encodeURIComponent(projectId)}` +
        `&order=occurred_at.desc&limit=${limit}`,
    );
    return rows.map(toEvent);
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
}

interface ConnectionRow {
  id: string; provider: Connection["provider"]; label: string;
  owner_kind: Connection["ownerKind"]; client_name: string | null;
  secret_name: string; status: ConnectionStatus;
  expires_at: string | null; last_ok_at: string | null;
}
interface ResourceRow {
  id: string; connection_id: string; provider: Resource["provider"];
  external_id: string; name: string; url: string | null;
  project_id: string | null; hidden: boolean; archived: boolean;
  last_activity_at: string | null;
}
interface ProjectRow {
  id: string; name: string; kind: Project["kind"]; client_name: string | null;
  health: Health; health_reason: string | null; pinned: boolean;
}
interface EventRow {
  source: Event["source"]; type: string; severity: Event["severity"];
  title: string; url: string | null; payload: Record<string, unknown>;
  external_id: string; occurred_at: string;
}
interface SyncStateRow {
  connection_id: string; last_synced_at: string | null;
  last_error: string | null; cursor: Record<string, unknown> | null;
}

const toConnection = (r: ConnectionRow): Connection => ({
  id: r.id, provider: r.provider, label: r.label, ownerKind: r.owner_kind,
  clientName: r.client_name, secretName: r.secret_name, status: r.status,
  expiresAt: r.expires_at, lastOkAt: r.last_ok_at,
});

const toResource = (r: ResourceRow): Resource => ({
  id: r.id, connectionId: r.connection_id, provider: r.provider,
  externalId: r.external_id, name: r.name, url: r.url,
  projectId: r.project_id, hidden: r.hidden, archived: r.archived,
  lastActivityAt: r.last_activity_at,
});

const toProject = (r: ProjectRow): Project => ({
  id: r.id, name: r.name, kind: r.kind, clientName: r.client_name,
  health: r.health, healthReason: r.health_reason, pinned: r.pinned,
});

const toEvent = (r: EventRow): Event => ({
  source: r.source, type: r.type, severity: r.severity, title: r.title,
  url: r.url, externalId: r.external_id, occurredAt: r.occurred_at,
  payload: r.payload ?? {},
});
