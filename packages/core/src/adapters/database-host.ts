/**
 * Layer: database host.
 *
 * Managed Postgres projects and their migration history. Backed by
 * `connections` rows with `provider = 'supabase'`.
 * Interface only.
 */

import type { Event, Resource, Timestamp } from "../types.ts";

/** Supabase project states, lowercased. Verified against the Management API spec. */
export type DatabaseStatus =
  | "active_healthy"
  | "active_unhealthy"
  | "coming_up"
  | "going_down"
  | "inactive"
  | "init_failed"
  | "pause_failed"
  | "pausing"
  | "promoting"
  | "removed"
  | "resizing"
  | "restarting"
  | "restore_failed"
  | "restoring"
  | "rightsizing"
  | "unknown"
  | "upgrading";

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
  /** Names this one finding, the same on every read. */
  key: string;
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
  /**
   * Events for ONE resource. The job decides which resources to call this for,
   * so that quiet resources can be detailed once a day instead of every run
   * (settings.quiet_after_days).
   */
  collectEvents(resource: Resource, signal?: AbortSignal): Promise<Event[]>;
  toResources(projects: DatabaseProject[], connectionId: string): Resource[];
}
