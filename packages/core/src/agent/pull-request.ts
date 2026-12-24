/**
 * A pull request as its task page shows it, and the one place Koliseum writes
 * to GitHub: merging it when the owner confirms.
 *
 * Reading and merging use different tokens. Only mergePull is given the one
 * that can write.
 */

import { GitHubAdapter } from "../adapters/impl/github.ts";
import { HttpClient } from "../adapters/impl/http.ts";
import type { CheckConclusion, CheckSummary } from "../adapters/code-hosting.ts";

const API = "https://api.github.com";
const HEADERS = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "koliseum-engine",
};
const FAILED: CheckConclusion[] = ["failure", "timed_out", "cancelled"];

export interface PullView {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  /** The commit everything below is about, and the only one a merge may take. */
  headSha: string;
  base: string;
  changedFiles: number;
  additions: number;
  deletions: number;
  checks: { name: string; conclusion: CheckConclusion; url: string | null }[];
  previews: string[];
  /** Why it cannot be merged yet, when waiting is enough. */
  waiting: string | null;
  /** Why it cannot be merged from here, when waiting is not enough. */
  blocked: string | null;
  /** Once merged: the production deploy. Null when merging this repo deploys nothing. */
  live: { state: "building" | "live" | "failed"; url: string | null } | null;
}

/** As GitHub has it, and whether it is a client's: merging that changes the client's app. */
export type TaskPull = PullView & { client: boolean };

interface GhPull {
  number: number;
  title: string;
  html_url: string;
  state: "open" | "closed";
  merged: boolean;
  merge_commit_sha: string | null;
  draft: boolean;
  mergeable: boolean | null;
  changed_files: number;
  additions: number;
  deletions: number;
  head: { sha: string };
  base: { ref: string; repo: { default_branch: string } };
}

export interface ReadPullDeps {
  githubToken: string;
  /** Without it the page shows no preview or live link. */
  vercelToken?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

export async function readPull(repo: string, number: number, deps: ReadPullDeps): Promise<PullView> {
  const { signal } = deps;
  const github = { token: deps.githubToken, fetch: deps.fetch };
  const pull = await new HttpClient({ ...github, extraHeaders: HEADERS })
    .getJson<GhPull>(`${API}/repos/${repo}/pulls/${number}`, signal);
  const adapter = new GitHubAdapter(github);
  const checks = await adapter.listChecks(repo, pull.head.sha, signal);
  const deploys = checks.filter(isVercel);

  let live: PullView["live"] = null;
  if (pull.merged && pull.merge_commit_sha) {
    const after = (await adapter.listChecks(repo, pull.merge_commit_sha, signal)).filter(isVercel);
    if (after.length + deploys.length > 0) {
      const failed = after.some((c) => FAILED.includes(c.conclusion));
      const ready = after.length > 0 && after.every((c) => c.conclusion === "success");
      live = {
        state: failed ? "failed" : ready ? "live" : "building",
        url: ready ? (await addresses(after, deps, "production"))[0] ?? null : null,
      };
    }
  }

  const open = pull.state === "open";
  return {
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    state: pull.merged ? "merged" : pull.state,
    headSha: pull.head.sha,
    base: pull.base.ref,
    changedFiles: pull.changed_files,
    additions: pull.additions,
    deletions: pull.deletions,
    checks: checks.map(({ name, conclusion, url }) => ({ name, conclusion, url })),
    previews: open ? await addresses(deploys.filter((c) => c.conclusion === "success"), deps, "preview") : [],
    ...(open ? standing(pull, checks) : { waiting: null, blocked: null }),
    live,
  };
}

function standing(pull: GhPull, checks: CheckSummary[]): Pick<PullView, "waiting" | "blocked"> {
  const main = pull.base.repo.default_branch;
  const failed = checks.filter((c) => FAILED.includes(c.conclusion)).map((c) => c.name);
  const blocked = pull.draft ? "It is still a draft."
    : pull.base.ref !== main ? `It merges into ${pull.base.ref}, not ${main}.`
    : pull.mergeable === false ? `It conflicts with newer changes on ${main}.`
    : failed.length > 0 ? `Did not pass: ${failed.join(", ")}.`
    : null;
  const waiting = blocked ? null
    : checks.some((c) => c.conclusion === "pending") ? "Checks are still running."
    : pull.mergeable === null ? "GitHub is still working out if it can be merged."
    : null;
  return { waiting, blocked };
}

function isVercel(check: CheckSummary): boolean {
  return deploymentId(check) !== null;
}

/** Vercel's check on a commit links to the deployment it is about. */
function deploymentId(check: CheckSummary): string | null {
  return check.url?.match(/^https:\/\/vercel\.com\/[^/?#]+\/[^/?#]+\/([A-Za-z0-9]+)$/)?.[1] ?? null;
}

/** Where those deployments can be opened: each its own address, or for production the one visitors use. */
async function addresses(checks: CheckSummary[], deps: ReadPullDeps, target: "preview" | "production"): Promise<string[]> {
  if (!deps.vercelToken) return [];
  const vercel = new HttpClient({ token: deps.vercelToken, fetch: deps.fetch });
  const found = await Promise.all(checks.map(async (c) => {
    const d = await vercel.getJson<{ url?: string | null; alias?: string[] }>(
      `https://api.vercel.com/v13/deployments/dpl_${deploymentId(c)}`, deps.signal).catch(() => null);
    // Of the several Vercel gives production, the ones it makes up itself are the longer ones.
    const main = [...(d?.alias ?? [])].sort((x, y) => x.length - y.length)[0];
    return (target === "production" && main) || d?.url;
  }));
  return found.filter((host) => !!host).map((host) => `https://${host}`);
}

export type MergeResult =
  | { state: "merged"; mergeSha: string }
  | { state: "refused" | "unclear"; error: string };

export interface MergePullDeps extends ReadPullDeps {
  /** The only token that can write. */
  mergeToken: string;
}

/**
 * Merges one commit as one commit, like "Squash and merge" on GitHub. Looks
 * again first, so what blocked it on the page blocks it here, and names the
 * commit, so GitHub refuses if the branch has moved.
 */
export async function mergePull(repo: string, number: number, sha: string, deps: MergePullDeps): Promise<MergeResult> {
  const before = await readPull(repo, number, deps).catch(() => null);
  if (!before) return { state: "refused", error: "GitHub could not be read, so nothing was merged. Try again." };
  if (before.state === "closed") return { state: "refused", error: "This pull request was closed." };
  if (before.headSha !== sha) return { state: "refused", error: MOVED };
  const stop = before.blocked ?? before.waiting;
  if (stop) return { state: "refused", error: stop };

  let status = 0;
  let message: string | undefined;
  if (before.state === "open") {
    try {
      const response = await (deps.fetch ?? fetch)(`${API}/repos/${repo}/pulls/${number}/merge`, {
        method: "PUT",
        redirect: "error",
        headers: { ...HEADERS, authorization: `Bearer ${deps.mergeToken}`, "content-type": "application/json" },
        body: JSON.stringify({ sha, merge_method: "squash" }),
        signal: deps.signal,
      });
      status = response.status;
      const body = await response.json().catch(() => null) as { merged?: boolean; sha?: string; message?: string } | null;
      if (response.ok && body?.merged && body.sha) return { state: "merged", mergeSha: body.sha };
      message = body?.message;
    } catch {
      // Falls through: only GitHub knows whether it merged.
    }
  }

  // It may have merged all the same: an answer that got lost, or a second tap.
  const after = await new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS })
    .getJson<GhPull>(`${API}/repos/${repo}/pulls/${number}`, AbortSignal.timeout(10_000)).catch(() => null);
  if (after?.merged && after.merge_commit_sha && after.head.sha === sha) {
    return { state: "merged", mergeSha: after.merge_commit_sha };
  }
  switch (status) {
    case 401: return { state: "refused", error: "GitHub did not accept GITHUB_TOKEN_MERGE. It may have expired." };
    case 403: case 404:
      return { state: "refused", error: `GITHUB_TOKEN_MERGE is not allowed to merge this in ${repo}.${message ? ` GitHub said: ${message}` : ""}` };
    case 409: return { state: "refused", error: MOVED };
    case 405: case 422: return { state: "refused", error: `GitHub refused: ${message ?? "it cannot be merged"}` };
    default: return { state: "unclear", error: "GitHub did not confirm it. Look at the pull request before trying again." };
  }
}

const MOVED = "New commits were added after you opened this. Look at it again, then merge.";
