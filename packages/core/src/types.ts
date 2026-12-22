/**
 * Domain primitives shared by the adapters and jobs.
 *
 * These mirror the CHECK constraints on the live `public` schema
 * (migrations 20261222030558_phase1_core, 20261222030833_hide_is_owner).
 * Keep them in step with the database, not ahead of it.
 */

/** A connected third-party account Koliseum reads from. */
export type Provider = "github" | "vercel" | "supabase";

/** Who a connection or project belongs to. */
export type OwnerKind = "own" | "client";

/** `projects.kind` */
export type ProjectKind = "zenyra" | "client" | "personal";

/** `projects.health` — the rollup computed by `computeHealth`. */
export type Health = "healthy" | "warning" | "failing";

/** `connections.status` */
export type ConnectionStatus = "pending" | "ok" | "failing" | "expired";

/** `events.severity` */
export type Severity = "info" | "warning" | "critical";

/** `events.source` — providers plus Koliseum itself. */
export type EventSource = Provider | "engine";

/** ISO-8601 timestamp string, as returned by PostgREST. */
export type Timestamp = string;

/** A resource discovered on a provider (a repo, a deployment target, a database). */
export interface Resource {
  id: string;
  connectionId: string;
  provider: Provider;
  externalId: string;
  name: string;
  url: string | null;
  projectId: string | null;
  hidden: boolean;
  archived: boolean;
  lastActivityAt: Timestamp | null;
}

/** Something that happened on a provider, normalised across them. */
export interface Event {
  source: EventSource;
  type: string;
  severity: Severity;
  title: string;
  url: string | null;
  externalId: string;
  occurredAt: Timestamp;
  payload: Record<string, unknown>;
}

/** Where an incremental sync left off, persisted per connection. */
export interface SyncCursor {
  [key: string]: unknown;
}

/** Credential lookup: adapters receive a secret NAME and resolve it at call time. */
export interface CredentialRef {
  /** Name of the secret in the host's secret store — never the value. */
  secretName: string;
}
