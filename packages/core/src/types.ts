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

/** A row of `public.connections`. */
export interface Connection {
  id: string;
  provider: Provider;
  label: string;
  ownerKind: OwnerKind;
  clientName: string | null;
  /** GitHub accounts this connection covers. Null: everything its token sees. */
  owners: string[] | null;
  /** Name of the secret holding the token. Never the token. */
  secretName: string;
  status: ConnectionStatus;
  expiresAt: Timestamp | null;
  lastOkAt: Timestamp | null;
}

/** A row of `public.projects`. */
export interface Project {
  id: string;
  name: string;
  kind: ProjectKind;
  clientName: string | null;
  health: Health;
  healthReason: string | null;
  pinned: boolean;
  /** Left off Home, the Projects page and the menus. Only the web app looks at it. */
  hidden?: boolean;
}

/** How a run ended, that it is still going, or that it went quiet ("stale"). */
export type RunStatus = "running" | "succeeded" | "failed" | "cancelled" | "stale";

/**
 * A row of `public.runs`: one agent-kit session (later, an automation run).
 *
 * `projectId` follows the project its `repo` is grouped into: the ingest
 * function sets it on every post, and a database trigger refiles past runs when
 * the repo is regrouped. The dashboard still matches by repo at read time.
 */
export interface Run {
  id: string;
  taskId: string | null;
  projectId: string | null;
  kind: "agent_session" | "automation";
  status: RunStatus;
  source: string;
  /** The agent-kit session; null on an automation's run. */
  claudeSessionId: string | null;
  /** The automation this is a run of; null on a session's run. */
  automationId: string | null;
  repo: string | null;
  branch: string | null;
  headSha: string | null;
  commits: number;
  pushes: number;
  pullRequests: { url?: string; number?: number; title?: string }[];
  summary: string | null;
  /** The full text an automation produced. */
  output: string | null;
  costUsd: number | null;
  /** Measured by agent-kit over the whole session, every repo included. */
  agentSeconds: number | null;
  handsOnSeconds: number | null;
  startedAt: Timestamp;
  finishedAt: Timestamp | null;
  /** The last time the session reported in. */
  lastSeenAt: Timestamp;
}

export type AutomationNotify = "discord" | "home" | "both";
export type AutomationGate = "none" | "before_send" | "prod_merge" | "prod_sql";

/** What sets an automation off. Cron expressions are in Asia/Manila time. */
export type AutomationTrigger =
  | { kind: "event"; type: string; filters: Record<string, unknown> }
  | { kind: "schedule"; cron: string }
  | { kind: "manual" };

/** A row of `public.automations`. */
export interface Automation {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  /** The named job it runs; see jobs/automations/actions.ts. */
  action: string;
  gate: AutomationGate;
  notify: AutomationNotify;
  enabled: boolean;
  enabledAt: Timestamp | null;
  probationUntil: Timestamp | null;
}

/** An event an automation may run on, with the project it belongs to. */
export interface TriggerEvent extends Event {
  projectId: string | null;
}

/** A row of `public.database_warnings`: something an advisor warns about now. */
export interface DatabaseWarning {
  /** The row's id, once it is stored. */
  id?: string;
  resourceId: string;
  /** Supabase's own id for the finding: one table, function or setting. */
  key: string;
  category: "security" | "performance";
  severity: "warning" | "critical";
  title: string;
  /** When a check found it as new; null if it was there at the first check. */
  newAt: Timestamp | null;
  /** The last check that saw it; null until one has. */
  checkedAt: Timestamp | null;
  /** When the owner marked it safe. The check never writes this. */
  safeAt?: Timestamp | null;
}

/** A piece of work to record in `public.tasks`. */
export interface NewTask {
  /** What it came from. The same source never makes a second task. */
  sourceKey: string;
  projectId: string | null;
  title: string;
  spec: string;
}

/** The kind of gate an approval represents. */
export type GateType = "spec" | "prod_merge" | "prod_sql";
/** Where an approval was decided. */
export type DecidedFrom = "web" | "discord";
export type Decision = "pending" | "approved" | "rejected";

/** A row of `public.approvals`: a gate waiting on, or settled by, the owner. */
export interface Approval {
  id: string;
  runId: string | null;
  gateType: GateType;
  title: string;
  detail: string | null;
  decision: Decision;
  decidedFrom: DecidedFrom | null;
  decidedAt: Timestamp | null;
  createdAt: Timestamp;
}

/** A row of `public.sync_state`. */
export interface SyncState {
  connectionId: string;
  lastSyncedAt: Timestamp | null;
  lastError: string | null;
  cursor: SyncCursor;
}

/**
 * Everything the jobs need from the database, as a port.
 *
 * The jobs never speak to a host directly; a runner supplies an
 * implementation. That is what lets the same jobs run on the scheduled
 * function now and on a VPS later.
 */
export interface Store {
  getSettings(): Promise<Record<string, unknown>>;
  listConnections(): Promise<Connection[]>;
  listResources(connectionId: string): Promise<Resource[]>;
  /** Upsert on (connection_id, external_id). Returns the stored rows. */
  upsertResources(rows: Resource[]): Promise<Resource[]>;
  /** The live resource a provider's own id refers to, or null. */
  findResource(provider: Provider, externalId: string): Promise<Resource | null>;
  /** Mark resources archived by id. Returns how many changed. */
  archiveResources(resourceIds: string[]): Promise<number>;
  /** Insert, ignoring duplicates on (source, external_id). Returns rows added. */
  insertEvents(events: Event[], resourceId: string | null): Promise<number>;
  saveSyncState(state: SyncState): Promise<void>;
  getSyncState(connectionId: string): Promise<SyncState | null>;
  updateConnection(
    id: string,
    patch: { status: ConnectionStatus; lastOkAt?: Timestamp | null },
  ): Promise<void>;
  listProjects(): Promise<Project[]>;
  listResourcesForProject(projectId: string): Promise<Resource[]>;
  /** Newest events that bear on health; other kinds would crowd them out. */
  listHealthEventsForProject(projectId: string, limit: number): Promise<Event[]>;
  /** Mark running runs last seen before `cutoff` as stale. Returns how many. */
  markStaleRuns(cutoff: Timestamp): Promise<number>;
  setProjectHealth(
    projectId: string,
    health: Health,
    reason: string | null,
  ): Promise<void>;
  listAutomations(): Promise<Automation[]>;
  /** Events of one type stored since `since`, newest first. */
  listEventsSince(type: string, since: Timestamp, limit: number): Promise<TriggerEvent[]>;
  /** Start a run for one trigger. Null when that trigger already has a run. */
  startAutomationRun(
    automationId: string, triggerKey: string, projectId: string | null,
  ): Promise<Run | null>;
  getRun(id: string): Promise<Run | null>;
  /** Every run of each agent session that had a run finish since `since`. */
  listFinishedSessions(since: Timestamp): Promise<Run[]>;
  /** Agent sessions running now, one run per repo. */
  listRunningSessions(): Promise<Run[]>;
  /** Gates the owner has not decided yet, oldest first. */
  listPendingApprovals(): Promise<Approval[]>;
  listDatabaseWarnings(resourceId: string): Promise<DatabaseWarning[]>;
  /** Open warnings on a project's databases, critical ones first. */
  listDatabaseWarningsForProject(projectId: string): Promise<DatabaseWarning[]>;
  /** Make these a database's open warnings, dropping any not seen `checkedAt`. */
  replaceDatabaseWarnings(
    resourceId: string, warnings: DatabaseWarning[], checkedAt: Timestamp,
  ): Promise<void>;
  /** Record a task, or bring the one from the same source up to date. Returns its id. */
  saveTask(task: NewTask): Promise<string>;
  finishRun(
    id: string,
    result: { status: "succeeded" | "failed"; summary: string; output: string | null },
  ): Promise<void>;
}
