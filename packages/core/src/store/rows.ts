/**
 * The database's own row shapes, and the mappers to the domain types.
 *
 * Shared so the engine (service role, through PostgREST) and the dashboard
 * (publishable key, through PostgREST under row level security) agree on what
 * a row means, instead of each keeping its own copy of the mapping.
 */

import type {
  Approval, Automation, Connection, ConnectionStatus, DatabaseWarning, Decision, DecidedFrom, Event,
  GateType, Health, Project, Provider, Resource,
  Run, RunStatus, Severity, SyncState,
} from "../types.ts";

export interface ConnectionRow {
  id: string;
  provider: Provider;
  label: string;
  owner_kind: Connection["ownerKind"];
  client_name: string | null;
  /** Missing on a database without the client_repos migration. */
  owners?: string[] | null;
  secret_name: string;
  status: ConnectionStatus;
  expires_at: string | null;
  last_ok_at: string | null;
}

export interface ResourceRow {
  id: string;
  connection_id: string;
  provider: Provider;
  external_id: string;
  name: string;
  url: string | null;
  project_id: string | null;
  hidden: boolean;
  archived: boolean;
  last_activity_at: string | null;
}

export interface ProjectRow {
  id: string;
  name: string;
  kind: Project["kind"];
  client_name: string | null;
  health: Health;
  health_reason: string | null;
  pinned: boolean;
}

export interface EventRow {
  id?: string;
  resource_id?: string | null;
  project_id?: string | null;
  source: Event["source"];
  type: string;
  severity: Severity;
  title: string;
  url: string | null;
  payload: Record<string, unknown> | null;
  external_id: string;
  occurred_at: string;
}

export interface SyncStateRow {
  connection_id: string;
  last_synced_at: string | null;
  last_error: string | null;
  cursor: Record<string, unknown> | null;
}

export interface RunRow {
  id: string;
  task_id: string | null;
  project_id: string | null;
  kind: Run["kind"];
  status: RunStatus;
  source: string;
  claude_session_id: string | null;
  automation_id: string | null;
  repo: string | null;
  branch: string | null;
  head_sha: string | null;
  commits: number;
  pushes: number;
  prs: Run["pullRequests"] | null;
  summary: string | null;
  output: string | null;
  cost_usd: number | null;
  agent_seconds: number | null;
  hands_on_seconds: number | null;
  started_at: string;
  finished_at: string | null;
  last_seen_at: string;
}

export const toConnection = (r: ConnectionRow): Connection => ({
  id: r.id, provider: r.provider, label: r.label, ownerKind: r.owner_kind,
  clientName: r.client_name, owners: r.owners ?? null, secretName: r.secret_name, status: r.status,
  expiresAt: r.expires_at, lastOkAt: r.last_ok_at,
});

export const toResource = (r: ResourceRow): Resource => ({
  id: r.id, connectionId: r.connection_id, provider: r.provider,
  externalId: r.external_id, name: r.name, url: r.url,
  projectId: r.project_id, hidden: r.hidden, archived: r.archived,
  lastActivityAt: r.last_activity_at,
});

export const toProject = (r: ProjectRow): Project => ({
  id: r.id, name: r.name, kind: r.kind, clientName: r.client_name,
  health: r.health, healthReason: r.health_reason, pinned: r.pinned,
});

export const toEvent = (r: EventRow): Event => ({
  source: r.source, type: r.type, severity: r.severity, title: r.title,
  url: r.url, externalId: r.external_id, occurredAt: r.occurred_at,
  payload: r.payload ?? {},
});

export const toSyncState = (r: SyncStateRow): SyncState => ({
  connectionId: r.connection_id,
  lastSyncedAt: r.last_synced_at,
  lastError: r.last_error,
  cursor: r.cursor ?? {},
});

export interface ApprovalRow {
  id: string;
  run_id: string | null;
  gate_type: GateType;
  title: string;
  detail: string | null;
  decision: Decision;
  decided_from: DecidedFrom | null;
  decided_at: string | null;
  created_at: string;
}

export const toApproval = (r: ApprovalRow): Approval => ({
  id: r.id,
  runId: r.run_id,
  gateType: r.gate_type,
  title: r.title,
  detail: r.detail,
  decision: r.decision,
  decidedFrom: r.decided_from,
  decidedAt: r.decided_at,
  createdAt: r.created_at,
});

export const toRun = (r: RunRow): Run => ({
  id: r.id,
  taskId: r.task_id,
  projectId: r.project_id,
  kind: r.kind,
  status: r.status,
  source: r.source,
  claudeSessionId: r.claude_session_id,
  automationId: r.automation_id,
  repo: r.repo,
  branch: r.branch,
  headSha: r.head_sha,
  commits: r.commits,
  pushes: r.pushes,
  pullRequests: r.prs ?? [],
  summary: r.summary,
  output: r.output,
  costUsd: r.cost_usd,
  agentSeconds: r.agent_seconds, handsOnSeconds: r.hands_on_seconds,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  lastSeenAt: r.last_seen_at,
});

export interface AutomationRow {
  id: string;
  name: string;
  trigger_kind: Automation["trigger"]["kind"];
  trigger: { type?: string; filters?: Record<string, unknown>; cron?: string };
  action: string;
  gate: Automation["gate"];
  notify: Automation["notify"];
  enabled: boolean;
  enabled_at: string | null;
  probation_until: string | null;
}

function toTrigger(r: AutomationRow): Automation["trigger"] {
  switch (r.trigger_kind) {
    case "event":
      return { kind: "event", type: r.trigger.type ?? "", filters: r.trigger.filters ?? {} };
    case "schedule":
      return { kind: "schedule", cron: r.trigger.cron ?? "" };
    case "manual":
      return { kind: "manual" };
  }
}

export const toAutomation = (r: AutomationRow): Automation => ({
  id: r.id, name: r.name, trigger: toTrigger(r), action: r.action,
  gate: r.gate, notify: r.notify, enabled: r.enabled,
  enabledAt: r.enabled_at, probationUntil: r.probation_until,
});

export interface DatabaseWarningRow {
  id: string;
  resource_id: string;
  key: string;
  category: DatabaseWarning["category"];
  severity: DatabaseWarning["severity"];
  title: string;
  new_at: string | null;
  checked_at: string | null;
  safe_at: string | null;
}

export const toDatabaseWarning = (r: DatabaseWarningRow): DatabaseWarning => ({
  id: r.id, resourceId: r.resource_id, key: r.key, category: r.category, severity: r.severity,
  title: r.title, newAt: r.new_at, checkedAt: r.checked_at, safeAt: r.safe_at,
});

/**
 * An event as stored, keeping the identifiers the table holds.
 *
 * The adapters produce `Event` without them, because they do not know what a
 * row will be called. Reading one back, those columns are how an event is
 * tied to a resource and so to a project.
 */
export interface StoredEvent extends Event {
  id: string | null;
  resourceId: string | null;
  projectId: string | null;
}

export const toStoredEvent = (r: EventRow): StoredEvent => ({
  ...toEvent(r),
  id: r.id ?? null,
  resourceId: r.resource_id ?? null,
  projectId: r.project_id ?? null,
});
