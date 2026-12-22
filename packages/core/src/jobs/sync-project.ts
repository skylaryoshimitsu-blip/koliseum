/**
 * Job: syncProject — stub.
 *
 * Pulls resources and events for one connection and writes them to the
 * database, advancing `sync_state.cursor`.
 *
 * Runtime contract: standard web APIs only (fetch, AbortSignal, URL,
 * crypto.subtle). No Node-only modules — this runs on edge/serverless.
 */

import type { CodeHostingAdapter } from "../adapters/code-hosting.ts";
import type { DatabaseHostAdapter } from "../adapters/database-host.ts";
import type { DeployHostingAdapter } from "../adapters/deploy-hosting.ts";
import type { Provider, SyncCursor } from "../types.ts";

export interface SyncProjectInput {
  connectionId: string;
  provider: Provider;
  /** Where the previous run stopped. Empty object on first run. */
  cursor: SyncCursor;
  adapter: CodeHostingAdapter | DeployHostingAdapter | DatabaseHostAdapter;
  signal?: AbortSignal;
}

export interface SyncProjectResult {
  connectionId: string;
  resourcesUpserted: number;
  eventsInserted: number;
  cursor: SyncCursor;
  /** Set when the run failed; mirrors `sync_state.last_error`. */
  error: string | null;
}

/**
 * Not implemented yet — scaffold only.
 */
export async function syncProject(
  input: SyncProjectInput,
): Promise<SyncProjectResult> {
  void input;
  throw new Error("syncProject: not implemented");
}
