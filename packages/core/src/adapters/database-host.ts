/**
 * Layer: database host.
 *
 * Managed Postgres projects and their migration history. Backed by
 * `connections` rows with `provider = 'supabase'`.
 * Interface only.
 */

import type { Event, Resource, SyncCursor, Timestamp } from "../types.js";

export type DatabaseStatus =
  | "active_healthy"
  | "inactive"
  | "coming_up"
  | "restoring"
  | "unknown";

export interface DatabaseProject {
  externalId: string;
  name: string;
  region: string;
  status: DatabaseStatus;
  postgresVersion: string | null;
  createdAt: Timestamp;
}

export interface AppliedMigration {
  /** Timestamp-prefixed version, e.g. `20261222030558`. */
  version: string;
  name: string;
}

export interface AdvisorFinding {
  level: "info" | "warning" | "error";
  category: "security" | "performance";
  title: string;
  detail: string;
  remediationUrl: string | null;
}

export interface DatabaseHostAdapter {
  readonly id: string;
  verify(signal?: AbortSignal): Promise<boolean>;
  listProjects(signal?: AbortSignal): Promise<DatabaseProject[]>;
  /** Migration history recorded on the remote database. Read-only. */
  listMigrations(
    projectExternalId: string,
    signal?: AbortSignal,
  ): Promise<AppliedMigration[]>;
  getAdvisors(
    projectExternalId: string,
    signal?: AbortSignal,
  ): Promise<AdvisorFinding[]>;
  pullEvents(
    cursor: SyncCursor,
    signal?: AbortSignal,
  ): Promise<{ events: Event[]; cursor: SyncCursor }>;
  toResources(projects: DatabaseProject[], connectionId: string): Resource[];
}
