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
/** Enough to cover the closings between two syncs many times over. */
const CLOSED_PULLS = 30;

interface GhRepo {
  id: number;
  full_name: string;
  default_branch: string;
  private: boolean;
  archived: boolean;
  html_url: string;
  pushed_at: string | null;
}

export interface GhPull {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  merged_at: string | null;
  closed_at?: string | null;
  html_url: string;
  updated_at: string;
}

export interface GhWorkflowRun {
  id: number;
  run_attempt?: number;
  name: string | null;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  updated_at: string;
}

export interface GhStatus {
  id: number;
  context: string;
  state: string;
  target_url: string | null;
  updated_at: string;
}

interface GhCombinedStatus {
  state: string;
  statuses: GhStatus[];
}

interface GhCommit {
  sha: string;
  html_url: string;
  commit: { message: string; author: { date: string } | null };
}

export interface GitHubAdapterOptions extends HttpClientOptions {
  /** List only repositories of these accounts. Empty or missing: every one the token sees. */
  owners?: string[] | null;
  /**
   * Also collect closed and merged pull requests. For repositories without our
   * webhook, which otherwise reports them; without either, they look open for good.
   */
  closedPulls?: boolean;
}

export class GitHubAdapter implements CodeHostingAdapter {
  readonly id = "github";
  readonly #http: HttpClient;
  readonly #owners: Set<string> | null;
  readonly #closedPulls: boolean;

  constructor(options: GitHubAdapterOptions) {
    this.#owners = options.owners?.length ? new Set(options.owners.map((o) => o.toLowerCase())) : null;
    this.#closedPulls = options.closedPulls ?? false;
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
        if (this.#owners && !this.#owners.has(r.full_name.split("/")[0]!.toLowerCase())) continue;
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

  async getPullRequest(repo: string, number: number, signal?: AbortSignal): Promise<PullRequestSummary> {
    return toPullRequest(await this.#http.getJson(`${API}/repos/${repo}/pulls/${number}`, signal));
  }

  async listOpenPullRequests(
    repo: string,
    signal?: AbortSignal,
  ): Promise<PullRequestSummary[]> {
    const pulls = await this.#http.getJson<GhPull[]>(
      `${API}/repos/${repo}/pulls?state=open&per_page=${PAGE}`,
      signal,
    );
    return pulls.map(toPullRequest);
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
      out.push(runToCheck(run));
    }

    const combined = await this.#http.getJson<GhCombinedStatus>(
      `${API}/repos/${repo}/commits/${encodeURIComponent(ref)}/status`,
      signal,
    );
    for (const s of combined.statuses ?? []) {
      out.push(statusToCheck(s));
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
    for (const p of pulls) events.push(pullRequestEvent(resource, p));

    if (this.#closedPulls) {
      const closed = await this.#http.getJson<GhPull[]>(
        `${API}/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${CLOSED_PULLS}`,
        signal,
      );
      // Dated by the closing: a later comment must not make it a new event.
      for (const p of closed) {
        events.push(pullRequestEvent(resource, toPullRequest({ ...p, updated_at: p.merged_at ?? p.closed_at ?? p.updated_at })));
      }
    }

    const head = await this.#http.getJson<GhCommit>(
      `${API}/repos/${repo}/commits/HEAD`,
      signal,
    );
    events.push(headCommitEvent(resource, {
      sha: head.sha,
      message: head.commit.message,
      url: head.html_url,
      at: head.commit.author?.date ?? null,
    }));

    const checks = await this.listChecks(repo, head.sha, signal);
    for (const c of checks) {
      // Only finished results are events; an unfinished one is picked up later.
      if (c.conclusion !== "pending") events.push(checkEvent(resource, head.sha, c));
    }

    return events;
  }
}

/*
 * Event builders, shared by the sync above and the webhook receiver.
 *
 * Both must produce the same external id for the same happening: that id is
 * what stops a webhook and a later poll from storing it twice.
 */

type RepoRef = Pick<Resource, "externalId" | "name">;

export function pullRequestEvent(repo: RepoRef, p: PullRequestSummary): Event {
  return {
    source: "github",
    type: `pull_request.${p.state}`,
    severity: "info",
    title: `${repo.name}#${p.number} ${p.title}`,
    url: p.url,
    externalId: `github:pr:${repo.externalId}:${p.number}:${p.updatedAt}` +
      (p.state === "open" ? "" : `:${p.state}`),
    occurredAt: p.updatedAt,
    payload: { repo: repo.name, number: p.number, draft: p.draft },
  };
}

export interface CommitInfo {
  sha: string;
  message: string;
  url: string | null;
  at: string | null;
}

/** The newest commit on the default branch. */
export function headCommitEvent(repo: RepoRef, c: CommitInfo): Event {
  return {
    source: "github",
    type: "commit.head",
    severity: "info",
    title: `${repo.name}: ${firstLine(c.message)}`,
    url: c.url,
    externalId: `github:commit:${repo.externalId}:${c.sha}`,
    occurredAt: c.at ?? new Date().toISOString(),
    payload: { repo: repo.name, sha: c.sha },
  };
}

/** A finished CI result on the default branch. */
export function checkEvent(repo: RepoRef, sha: string, c: CheckSummary): Event {
  const failed = c.conclusion === "failure" || c.conclusion === "timed_out";
  return {
    source: "github",
    type: "ci.result",
    severity: failed ? "critical" : "info",
    title: `${repo.name}: ${c.name} ${c.conclusion}`,
    url: c.url,
    externalId: `github:ci:${repo.externalId}:${sha}:${c.name}:${c.id}`,
    occurredAt: c.completedAt ?? new Date().toISOString(),
    payload: { repo: repo.name, sha, conclusion: c.conclusion },
  };
}

export function toPullRequest(p: GhPull): PullRequestSummary {
  return {
    number: p.number,
    title: p.title,
    state: p.merged_at ? "merged" : p.state === "open" ? "open" : "closed",
    draft: p.draft,
    url: p.html_url,
    updatedAt: p.updated_at,
  };
}

export function runToCheck(run: GhWorkflowRun): CheckSummary {
  return {
    id: `run-${run.id}-${run.run_attempt ?? 1}`,
    name: run.name ?? `run ${run.id}`,
    conclusion: mapConclusion(run.status, run.conclusion),
    url: run.html_url,
    completedAt: run.conclusion ? run.updated_at : null,
  };
}

export function statusToCheck(s: GhStatus): CheckSummary {
  return {
    id: `status-${s.id}`,
    name: s.context,
    conclusion: mapStatusState(s.state),
    url: s.target_url,
    completedAt: s.updated_at,
  };
}

export function firstLine(message: string): string {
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
