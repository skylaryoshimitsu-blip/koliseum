/**
 * Supabase database-host adapter — read endpoints only, Management API.
 *
 * Endpoints verified against https://api.supabase.com/api/v1-json:
 *   GET /v1/projects
 *   GET /v1/projects/{ref}/advisors/security
 *   GET /v1/projects/{ref}/advisors/performance
 * The advisors are separate path segments, not a lint_type query parameter.
 */

import type {
  AdvisorFinding,
  AppliedMigration,
  DatabaseHostAdapter,
  DatabaseProject,
  DatabaseStatus,
} from "../database-host.ts";
import type { Event, Resource, Severity } from "../../types.ts";
import { HttpClient, type HttpClientOptions } from "./http.ts";

const API = "https://api.supabase.com";

interface SbProject {
  id: string;
  ref: string;
  name: string;
  region: string;
  status: string;
  created_at: string;
  database?: { version?: string } | null;
}

interface SbLint {
  name: string;
  title: string;
  level: "ERROR" | "WARN" | "INFO";
  categories?: string[];
  description?: string;
  detail?: string;
  remediation?: string | null;
  cache_key?: string;
}

export class SupabaseAdapter implements DatabaseHostAdapter {
  readonly id = "supabase";
  readonly #http: HttpClient;

  constructor(options: HttpClientOptions) {
    this.#http = new HttpClient(options);
  }

  async verify(signal?: AbortSignal): Promise<boolean> {
    await this.#http.getJson<SbProject[]>(`${API}/v1/projects`, signal);
    return true;
  }

  async listProjects(signal?: AbortSignal): Promise<DatabaseProject[]> {
    const projects = await this.#http.getJson<SbProject[]>(`${API}/v1/projects`, signal);
    return (projects ?? []).map((p) => ({
      externalId: p.ref,
      name: p.name,
      region: p.region,
      status: mapStatus(p.status),
      postgresVersion: p.database?.version ?? null,
      createdAt: p.created_at,
    }));
  }

  /**
   * Not available on the Management API for an arbitrary project, and Phase 1
   * has no need of it. Returns empty rather than pretending.
   */
  async listMigrations(
    _projectExternalId: string,
    _signal?: AbortSignal,
  ): Promise<AppliedMigration[]> {
    return [];
  }

  async getAdvisors(
    projectExternalId: string,
    signal?: AbortSignal,
  ): Promise<AdvisorFinding[]> {
    const out: AdvisorFinding[] = [];
    for (const kind of ["security", "performance"] as const) {
      const body = await this.#http.getJson<{ lints?: SbLint[] }>(
        `${API}/v1/projects/${encodeURIComponent(projectExternalId)}/advisors/${kind}`,
        signal,
      );
      for (const lint of body.lints ?? []) {
        out.push({
          level: mapLevel(lint.level),
          category: kind,
          title: lint.title,
          detail: lint.detail ?? lint.description ?? "",
          remediationUrl: lint.remediation ?? null,
        });
      }
    }
    return out;
  }

  toResources(projects: DatabaseProject[], connectionId: string): Resource[] {
    return projects.map((p) => ({
      id: "",
      connectionId,
      provider: "supabase" as const,
      externalId: p.externalId,
      name: p.name,
      url: `https://supabase.com/dashboard/project/${p.externalId}`,
      projectId: null,
      hidden: false,
      archived: p.status === "removed",
      lastActivityAt: null,
    }));
  }

  async collectEvents(resource: Resource, signal?: AbortSignal): Promise<Event[]> {
    const events: Event[] = [];

    const projects = await this.listProjects(signal);
    const self = projects.find((p) => p.externalId === resource.externalId);
    if (self && self.status !== "active_healthy") {
      events.push({
        source: "supabase",
        type: "project.status",
        severity: self.status === "inactive" ? "warning" : "critical",
        title: `${resource.name} is ${self.status.replace(/_/g, " ")}`,
        url: resource.url,
        externalId: `supabase:status:${resource.externalId}:${self.status}`,
        occurredAt: new Date().toISOString(),
        payload: { project: resource.name, status: self.status },
      });
    }

    const advisors = await this.getAdvisors(resource.externalId, signal);
    for (const a of advisors) {
      if (a.level === "info") continue;
      events.push({
        source: "supabase",
        type: `advisor.${a.category}`,
        severity: a.level === "error" ? "critical" : "warning",
        title: `${resource.name}: ${a.title}`,
        url: a.remediationUrl,
        externalId: `supabase:advisor:${resource.externalId}:${a.category}:${a.title}`,
        occurredAt: new Date().toISOString(),
        payload: { project: resource.name, category: a.category, detail: a.detail },
      });
    }

    return events;
  }
}

function mapLevel(level: SbLint["level"]): AdvisorFinding["level"] {
  switch (level) {
    case "ERROR": return "error";
    case "WARN": return "warning";
    default: return "info";
  }
}

function mapStatus(status: string): DatabaseStatus {
  const lower = status.toLowerCase();
  const known: DatabaseStatus[] = [
    "active_healthy", "active_unhealthy", "coming_up", "going_down", "inactive",
    "init_failed", "pause_failed", "pausing", "promoting", "removed", "resizing",
    "restarting", "restore_failed", "restoring", "rightsizing", "unknown", "upgrading",
  ];
  return known.includes(lower as DatabaseStatus) ? (lower as DatabaseStatus) : "unknown";
}

/** Exported for the job: advisor level to event severity. */
export function advisorSeverity(level: AdvisorFinding["level"]): Severity {
  return level === "error" ? "critical" : level === "warning" ? "warning" : "info";
}
