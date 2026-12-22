/**
 * GitHub code-hosting adapter — read endpoints only.
 *
 * CI status comes from Actions workflow runs and commit statuses. The Checks
 * API is deliberately not called: fine-grained tokens cannot use it.
 */

import type {
  CheckSummary,
  CodeHostingAdapter,
  PullRequestSummary,
  Repository,
} from "../code-hosting.ts";
import type { Event, Resource } from "../../types.ts";
import { HttpClient, type HttpClientOptions } from "./http.ts";

const API = "https://api.github.com";
const PAGE = 100;
/** Stop paging runaway accounts; one run must stay short. */
const MAX_PAGES = 10;

interface GhRepo {
  id: number;
  full_name: string;
  default_branch: string;
  private: boolean;
  archived: boolean;
  html_url: string;
  pushed_at: string | null;
}

interface GhPull {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  merged_at: string | null;
  html_url: string;
  updated_at: string;
}

interface GhWorkflowRun {
  id: number;
  name: string | null;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  updated_at: string;
}

interface GhCombinedStatus {
  state: string;
  statuses: { context: string; state: string; target_url: string | null; updated_at: string }[];
}

interface GhCommit {
  sha: string;
  html_url: string;
  commit: { message: string; author: { date: string } | null };
}

export class GitHubAdapter implements CodeHostingAdapter {
  readonly id = "github";
  readonly #http: HttpClient;

  constructor(options: HttpClientOptions) {
    this.#http = new HttpClient({
      ...options,
      extraHeaders: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "koliseum-engine",
        ...(options.extraHeaders ?? {}),
      },
    });
  }

  async verify(signal?: AbortSignal): Promise<boolean> {
    await this.#http.getJson<{ login?: string }>(`${API}/user`, signal);
    return true;
  }

  async listRepositories(signal?: AbortSignal): Promise<Repository[]> {
    const out: Repository[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await this.#http.getJson<GhRepo[]>(
        `${API}/user/repos?per_page=${PAGE}&page=${page}&affiliation=owner,collaborator,organization_member&sort=pushed`,
        signal,
      );
      for (const r of batch) {
        out.push({
          externalId: String(r.id),
          fullName: r.full_name,
          defaultBranch: r.default_branch,
          private: r.private,
          archived: r.archived,
          url: r.html_url,
          pushedAt: r.pushed_at,
        });
      }
      if (batch.length < PAGE) break;
    }
    return out;
  }

  async listOpenPullRequests(
    repo: string,
    signal?: AbortSignal,
  ): Promise<PullRequestSummary[]> {
    const pulls = await this.#http.getJson<GhPull[]>(
      `${API}/repos/${repo}/pulls?state=open&per_page=${PAGE}`,
      signal,
    );
    return pulls.map((p) => ({
      number: p.number,
      title: p.title,
      state: p.merged_at ? ("merged" as const) : (p.state === "open" ? ("open" as const) : ("closed" as const)),
      draft: p.draft,
      url: p.html_url,
      updatedAt: p.updated_at,
    }));
  }

  /**
   * Actions runs plus commit statuses for one commit. Never the Checks API —
   * fine-grained tokens cannot call it.
   */
  async listChecks(
    repo: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<CheckSummary[]> {
    const out: CheckSummary[] = [];

    const runs = await this.#http.getJson<{ workflow_runs: GhWorkflowRun[] }>(
      `${API}/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(ref)}&per_page=10`,
      signal,
    );
    for (const run of runs.workflow_runs ?? []) {
      out.push({
        name: run.name ?? `run ${run.id}`,
        conclusion: mapConclusion(run.status, run.conclusion),
        url: run.html_url,
        completedAt: run.conclusion ? run.updated_at : null,
      });
    }

    const combined = await this.#http.getJson<GhCombinedStatus>(
      `${API}/repos/${repo}/commits/${encodeURIComponent(ref)}/status`,
      signal,
    );
    for (const s of combined.statuses ?? []) {
      out.push({
        name: s.context,
        conclusion: mapStatusState(s.state),
        url: s.target_url,
        completedAt: s.updated_at,
      });
    }

    return out;
  }

  toResources(repositories: Repository[], connectionId: string): Resource[] {
    return repositories.map((r) => ({
      id: "",
      connectionId,
      provider: "github" as const,
      externalId: r.externalId,
      name: r.fullName,
      url: r.url,
      projectId: null,
      hidden: false,
      archived: r.archived,
      lastActivityAt: r.pushedAt,
    }));
  }

  async collectEvents(resource: Resource, signal?: AbortSignal): Promise<Event[]> {
    const repo = resource.name;
    const events: Event[] = [];

    const pulls = await this.listOpenPullRequests(repo, signal);
    for (const p of pulls) {
      events.push({
        source: "github",
        type: "pull_request.open",
        severity: "info",
        title: `${repo}#${p.number} ${p.title}`,
        url: p.url,
        externalId: `github:pr:${resource.externalId}:${p.number}:${p.updatedAt}`,
        occurredAt: p.updatedAt,
        payload: { repo, number: p.number, draft: p.draft },
      });
    }

    const head = await this.#http.getJson<GhCommit>(
      `${API}/repos/${repo}/commits/HEAD`,
      signal,
    );
    events.push({
      source: "github",
      type: "commit.head",
      severity: "info",
      title: `${repo}: ${firstLine(head.commit.message)}`,
      url: head.html_url,
      externalId: `github:commit:${resource.externalId}:${head.sha}`,
      occurredAt: head.commit.author?.date ?? new Date().toISOString(),
      payload: { repo, sha: head.sha },
    });

    const checks = await this.listChecks(repo, head.sha, signal);
    for (const c of checks) {
      const failed = c.conclusion === "failure" || c.conclusion === "timed_out";
      events.push({
        source: "github",
        type: "ci.result",
        severity: failed ? "critical" : "info",
        title: `${repo}: ${c.name} ${c.conclusion}`,
        url: c.url,
        externalId: `github:ci:${resource.externalId}:${head.sha}:${c.name}`,
        occurredAt: c.completedAt ?? head.commit.author?.date ?? new Date().toISOString(),
        payload: { repo, sha: head.sha, conclusion: c.conclusion },
      });
    }

    return events;
  }
}

function firstLine(message: string): string {
  const line = message.split("\n", 1)[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

function mapConclusion(status: string, conclusion: string | null): CheckSummary["conclusion"] {
  if (status !== "completed") return "pending";
  switch (conclusion) {
    case "success": return "success";
    case "failure": return "failure";
    case "cancelled": return "cancelled";
    case "timed_out": return "timed_out";
    default: return "neutral";
  }
}

function mapStatusState(state: string): CheckSummary["conclusion"] {
  switch (state) {
    case "success": return "success";
    case "failure": case "error": return "failure";
    case "pending": return "pending";
    default: return "neutral";
  }
}
