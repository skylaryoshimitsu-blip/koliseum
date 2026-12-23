/**
 * Vercel deploy-hosting adapter — read endpoints only.
 *
 * Vercel tokens cannot be made read-only, so this file calls nothing but GET
 * endpoints by construction.
 *
 * Endpoints verified against the published OpenAPI spec: `GET /v10/projects`
 * and `GET /v7/deployments`, which already carries `errorCode` / `errorMessage`
 * so a failed build needs no second request. Triage adds `GET /v13/deployments`
 * and `GET /v3/deployments/{id}/events` for the branch and the build log.
 */

import type {
  Deployment,
  DeployHostingAdapter,
  DeploymentDetails,
  DeploymentState,
  DeployProject,
  DeployTarget,
} from "../deploy-hosting.ts";
import type { Event, Resource } from "../../types.ts";
import { HttpClient, type HttpClientOptions } from "./http.ts";

const API = "https://api.vercel.com";
const PAGE = 100;
const MAX_PAGES = 10;
/** How many recent deployments to look at per project. */
const DEPLOYMENTS_PER_PROJECT = 5;
/** How much of a build log to read, from its end. */
const LOG_EVENTS = 500;

interface VcProject {
  id: string;
  name: string;
  framework: string | null;
  updatedAt?: number;
}

interface VcDeployment {
  uid?: string;
  id?: string;
  name: string;
  url: string | null;
  state?: string;
  readyState?: string;
  target: string | null;
  created: number;
  ready?: number;
  projectId?: string;
  errorCode?: string | null;
  errorMessage?: string | null;
  inspectorUrl?: string | null;
  meta?: Record<string, string>;
}

interface VcLogEvent {
  text?: string;
  payload?: { text?: string };
}

export interface VercelAdapterOptions extends HttpClientOptions {
  /** Team slug or id, when the token is scoped to a team. */
  teamId?: string;
}

export class VercelAdapter implements DeployHostingAdapter {
  readonly id = "vercel";
  readonly #http: HttpClient;
  readonly #teamQuery: string;

  constructor(options: VercelAdapterOptions) {
    this.#http = new HttpClient(options);
    this.#teamQuery = options.teamId ? `&teamId=${encodeURIComponent(options.teamId)}` : "";
  }

  async verify(signal?: AbortSignal): Promise<boolean> {
    await this.#http.getJson<unknown>(`${API}/v2/user`, signal);
    return true;
  }

  async listProjects(signal?: AbortSignal): Promise<DeployProject[]> {
    const out: DeployProject[] = [];
    let from: string | number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url =
        `${API}/v10/projects?limit=${PAGE}${this.#teamQuery}` +
        (from === undefined ? "" : `&from=${from}`);
      const body = await this.#http.getJson<{
        projects: VcProject[];
        pagination?: { next: number | null };
      }>(url, signal);

      for (const p of body.projects ?? []) {
        out.push({
          externalId: p.id,
          name: p.name,
          framework: p.framework,
          region: null,
          url: null,
        });
      }

      const next = body.pagination?.next;
      if (next === null || next === undefined) break;
      from = next;
    }
    return out;
  }

  /** One request; both the mapped deployments and the error summaries come from it. */
  async #raw(
    projectExternalId: string,
    limit: number,
    target: string,
    signal?: AbortSignal,
  ): Promise<VcDeployment[]> {
    const body = await this.#http.getJson<{ deployments: VcDeployment[] }>(
      `${API}/v7/deployments?projectId=${encodeURIComponent(projectExternalId)}&limit=${limit}${target}${this.#teamQuery}`,
      signal,
    );
    return body.deployments ?? [];
  }

  async listDeployments(
    projectExternalId: string,
    options?: { target?: DeployTarget; limit?: number; signal?: AbortSignal },
  ): Promise<Deployment[]> {
    const limit = options?.limit ?? DEPLOYMENTS_PER_PROJECT;
    const target = options?.target ? `&target=${options.target}` : "";
    const raw = await this.#raw(projectExternalId, limit, target, options?.signal);
    return raw.map((d) => ({
      externalId: d.uid ?? d.id ?? "",
      projectExternalId,
      state: mapState(d.state ?? d.readyState),
      target: d.target === "production" ? ("production" as const) : ("preview" as const),
      url: d.url ? `https://${d.url}` : null,
      commitSha: d.meta?.["githubCommitSha"] ?? null,
      createdAt: new Date(d.created).toISOString(),
      readyAt: d.ready ? new Date(d.ready).toISOString() : null,
    }));
  }

  async getDeployment(externalId: string, signal?: AbortSignal): Promise<DeploymentDetails> {
    const d = await this.#http.getJson<VcDeployment>(
      `${API}/v13/deployments/${encodeURIComponent(externalId)}${this.#teamQuery.replace("&", "?")}`,
      signal,
    );
    return {
      errorMessage: errorSummary(d),
      branch: d.meta?.["githubCommitRef"] ?? null,
      commitMessage: d.meta?.["githubCommitMessage"] ?? null,
      inspectorUrl: d.inspectorUrl ?? null,
    };
  }

  async getBuildLog(externalId: string, signal?: AbortSignal): Promise<string[]> {
    const events = await this.#http.getJson<VcLogEvent[]>(
      `${API}/v3/deployments/${encodeURIComponent(externalId)}/events?direction=backward&follow=0&limit=${LOG_EVENTS}${this.#teamQuery}`,
      signal,
    );
    return events.map((e) => e.text ?? e.payload?.text ?? "").reverse();
  }

  /** Names only. Koliseum checks that a variable is present, never its value. */
  async listEnvVarNames(
    projectExternalId: string,
    target: DeployTarget,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const body = await this.#http.getJson<{ envs: { key: string; target?: string[] }[] }>(
      `${API}/v9/projects/${encodeURIComponent(projectExternalId)}/env${this.#teamQuery ? `?${this.#teamQuery.slice(1)}` : ""}`,
      signal,
    );
    return (body.envs ?? [])
      .filter((e) => !e.target || e.target.includes(target))
      .map((e) => e.key);
  }

  toResources(projects: DeployProject[], connectionId: string): Resource[] {
    return projects.map((p) => ({
      id: "",
      connectionId,
      provider: "vercel" as const,
      externalId: p.externalId,
      name: p.name,
      url: p.url,
      projectId: null,
      hidden: false,
      archived: false,
      lastActivityAt: null,
    }));
  }

  async collectEvents(resource: Resource, signal?: AbortSignal): Promise<Event[]> {
    const raw = await this.#raw(resource.externalId, DEPLOYMENTS_PER_PROJECT, "", signal);

    const errorsById = new Map<string, string>();
    for (const d of raw) {
      const key = d.uid ?? d.id ?? "";
      const summary = errorSummary(d);
      if (summary) errorsById.set(key, summary);
    }

    const deployments = raw.map((d) => ({
      externalId: d.uid ?? d.id ?? "",
      state: mapState(d.state ?? d.readyState),
      target: d.target === "production" ? ("production" as const) : ("preview" as const),
      url: d.url ? `https://${d.url}` : null,
      createdAt: new Date(d.created).toISOString(),
      readyAt: d.ready ? new Date(d.ready).toISOString() : null,
    }));

    return deployments.map((d) =>
      deploymentEvent(resource.name, { ...d, reason: errorsById.get(d.externalId) ?? null }),
    );
  }
}

export interface DeploymentInfo {
  externalId: string;
  state: DeploymentState;
  target: "production" | "preview";
  url: string | null;
  createdAt: string;
  readyAt: string | null;
  /** Why it failed, when known. */
  reason: string | null;
}

/** Shared with the webhook receiver, so both store the same external id. */
export function deploymentEvent(project: string, d: DeploymentInfo): Event {
  const failed = d.state === "error";
  return {
    source: "vercel",
    type: `deployment.${d.state}`,
    severity: failed ? "critical" : "info",
    title: failed
      ? `${project} ${d.target} deploy failed: ${d.reason ?? "no reason given"}`
      : `${project} ${d.target} deploy ${d.state}`,
    url: d.url,
    externalId: `vercel:deployment:${d.externalId}:${d.state}`,
    occurredAt: d.readyAt ?? d.createdAt,
    payload: {
      project,
      target: d.target,
      state: d.state,
      ...(d.reason ? { error: d.reason } : {}),
    },
  };
}

/** A short, human-readable reason. Truncated so one bad build cannot bloat a row. */
function errorSummary(d: VcDeployment): string | null {
  const parts = [d.errorCode, d.errorMessage].filter(
    (x): x is string => typeof x === "string" && x.length > 0,
  );
  if (parts.length === 0) return null;
  const text = parts.join(": ");
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

function mapState(state: string | undefined): DeploymentState {
  switch ((state ?? "").toUpperCase()) {
    case "BLOCKED": return "blocked";
    case "BUILDING": return "building";
    case "CANCELED": return "canceled";
    case "DELETED": return "deleted";
    case "ERROR": return "error";
    case "INITIALIZING": return "initializing";
    case "QUEUED": return "queued";
    case "READY": return "ready";
    default: return "queued";
  }
}
