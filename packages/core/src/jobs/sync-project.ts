/**
 * Job: syncProject — discover a connection's resources and turn what changed
 * into events.
 *
 * Runtime contract: standard web APIs only. No Node-only modules, and nothing
 * host-specific; the database arrives as a `Store` and the provider as an
 * adapter, so the same job runs on the scheduled function and on a VPS.
 *
 * This function does not throw. One failing connection must never stop the
 * others, so every failure is caught and reported in the result.
 */

import type { CodeHostingAdapter } from "../adapters/code-hosting.ts";
import type { DatabaseHostAdapter } from "../adapters/database-host.ts";
import type { DeployHostingAdapter } from "../adapters/deploy-hosting.ts";
import { AdapterAuthError } from "../adapters/impl/http.ts";
import type {
  Connection,
  ConnectionStatus,
  Event,
  Resource,
  Store,
  SyncCursor,
} from "../types.ts";

export type ProviderAdapter =
  | CodeHostingAdapter
  | DeployHostingAdapter
  | DatabaseHostAdapter;

export interface SyncProjectInput {
  connection: Connection;
  adapter: ProviderAdapter;
  store: Store;
  /** settings.quiet_after_days — a resource idle this long is detailed daily. */
  quietAfterDays: number;
  now: Date;
  signal?: AbortSignal;
}

export interface SyncProjectResult {
  connectionId: string;
  label: string;
  discovered: number;
  archived: number;
  detailed: number;
  skippedQuiet: number;
  eventsInserted: number;
  status: ConnectionStatus;
  /** Null when the run succeeded. Mirrors sync_state.last_error. */
  error: string | null;
  /** Per-resource failures that did not sink the connection. */
  warnings: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Per-resource bookkeeping kept in sync_state.cursor. */
interface Cursor extends SyncCursor {
  detailedAt?: Record<string, string>;
}

export async function syncProject(
  input: SyncProjectInput,
): Promise<SyncProjectResult> {
  const { connection, adapter, store, quietAfterDays, now, signal } = input;
  const result: SyncProjectResult = {
    connectionId: connection.id,
    label: connection.label,
    discovered: 0,
    archived: 0,
    detailed: 0,
    skippedQuiet: 0,
    eventsInserted: 0,
    status: "ok",
    error: null,
    warnings: [],
  };

  const previous = await safe(() => store.getSyncState(connection.id), null);
  const cursor: Cursor = { ...(previous?.cursor ?? {}) };
  const detailedAt: Record<string, string> = {
    ...((cursor.detailedAt as Record<string, string> | undefined) ?? {}),
  };

  try {
    // 1. Discovery.
    const discovered = await discover(adapter, connection.id, signal);
    result.discovered = discovered.length;

    const known = await store.listResources(connection.id);
    const stored = discovered.length > 0 ? await store.upsertResources(discovered) : [];

    // 2. Anything previously known and no longer returned is gone from the account.
    const seen = new Set(discovered.map((r) => r.externalId));
    const vanished = known.filter((r) => !r.archived && !seen.has(r.externalId));
    if (vanished.length > 0) {
      result.archived = await store.archiveResources(vanished.map((r) => r.id));
    }

    // 3. Detail sync, skipping quiet resources that were done within the day.
    const live = (stored.length > 0 ? stored : known).filter(
      (r) => !r.archived && !r.hidden,
    );

    for (const resource of live) {
      if (!shouldDetail(resource, detailedAt[resource.externalId], quietAfterDays, now)) {
        result.skippedQuiet += 1;
        continue;
      }

      try {
        const events = await adapter.collectEvents(resource, signal);
        result.detailed += 1;
        detailedAt[resource.externalId] = now.toISOString();
        if (events.length > 0) {
          result.eventsInserted += await store.insertEvents(
            stamp(events, resource),
            resource.id,
          );
        }
      } catch (error) {
        // A single bad resource must not cost us the rest of the connection.
        if (error instanceof AdapterAuthError) throw error;
        result.warnings.push(`${resource.name}: ${messageOf(error)}`);
      }
    }

    await store.updateConnection(connection.id, {
      status: "ok",
      lastOkAt: now.toISOString(),
    });
    result.status = "ok";
  } catch (error) {
    result.status =
      error instanceof AdapterAuthError ? expiredOrFailing(connection, now) : "failing";
    result.error = messageOf(error);
    await safe(
      () => store.updateConnection(connection.id, { status: result.status }),
      undefined,
    );
  }

  cursor.detailedAt = detailedAt;
  await safe(
    () =>
      store.saveSyncState({
        connectionId: connection.id,
        lastSyncedAt: now.toISOString(),
        lastError: result.error,
        cursor,
      }),
    undefined,
  );

  return result;
}

/** Each provider discovers through its own listing call. */
async function discover(
  adapter: ProviderAdapter,
  connectionId: string,
  signal?: AbortSignal,
): Promise<Resource[]> {
  if ("listRepositories" in adapter) {
    return adapter.toResources(await adapter.listRepositories(signal), connectionId);
  }
  if ("listDeployments" in adapter) {
    return adapter.toResources(await adapter.listProjects(signal), connectionId);
  }
  return adapter.toResources(await adapter.listProjects(signal), connectionId);
}

/**
 * Quiet resources are detailed once a day; everything else every run.
 * Vercel does not say when a project was last active, so its projects are never
 * treated as quiet: a failed deploy must not wait a day to be seen.
 * A resource never detailed before is always detailed now.
 */
export function shouldDetail(
  resource: Resource,
  lastDetailedAt: string | undefined,
  quietAfterDays: number,
  now: Date,
): boolean {
  if (resource.provider === "vercel") return true;
  const quiet =
    resource.lastActivityAt === null ||
    now.getTime() - Date.parse(resource.lastActivityAt) > quietAfterDays * DAY_MS;
  if (!quiet) return true;
  if (lastDetailedAt === undefined) return true;
  return now.getTime() - Date.parse(lastDetailedAt) >= DAY_MS;
}

/** Carry the resource's project onto its events, so health can be computed. */
function stamp(events: Event[], resource: Resource): Event[] {
  if (resource.projectId === null) return events;
  return events.map((e) => ({ ...e, payload: { ...e.payload, projectId: resource.projectId } }));
}

function expiredOrFailing(connection: Connection, now: Date): ConnectionStatus {
  if (connection.expiresAt === null) return "failing";
  return Date.parse(connection.expiresAt) <= now.getTime() ? "expired" : "failing";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Bookkeeping must never be the thing that sinks a run. */
async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}
