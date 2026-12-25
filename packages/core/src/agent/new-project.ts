/**
 * Makes a new project's private GitHub repo and its Vercel project.
 *
 * Everything is looked for before they are made and again when the answer is not a plain
 * yes, so an attempt that stopped halfway can be repeated without making anything twice.
 */

import { AdapterHttpError, HttpClient, type FetchLike } from "../adapters/impl/http.ts";
import { API, HEADERS } from "./pull-request.ts";

/** The account new repos are made in, which is the one GITHUB_TOKEN_CREATE belongs to. */
export const REPO_OWNER = "skylaryoshimitsu-blip";
const VERCEL = "https://api.vercel.com";

export interface NewProjectPlan {
  name: string;
  repo: string;
  /** An earlier attempt stopped after making the repo, so only the rest is left. */
  repoMade: boolean;
}
export type NewProjectResult =
  | { state: "created"; projectId: string; approvalId: string; repo: string }
  | { state: "stopped"; repoMade: boolean; error: string };

/** The repo's and the Vercel project's name, or null when nothing usable is left. */
export function slugOf(name: string): string | null {
  const slug = name.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  return slug || null;
}

export interface NewProjectDeps {
  githubToken: string;
  vercelToken: string;
  fetch?: FetchLike;
  signal?: AbortSignal;
}
export interface CreateDeps extends NewProjectDeps {
  /** Used for the one request that makes the repo. */
  createToken: string;
}

interface GhRepo { id: number; full_name: string; private: boolean; created_at: string; default_branch: string }
interface VcProject { id: string; link?: { type?: string; org?: string; repo?: string } | null }

async function find<T>(url: string, token: string, deps: NewProjectDeps, extraHeaders = {}): Promise<T | null> {
  try {
    return await new HttpClient({ token, fetch: deps.fetch, extraHeaders }).getJson<T>(url, deps.signal);
  } catch (error) {
    if (error instanceof AdapterHttpError && error.status === 404) return null;
    throw error;
  }
}
const findRepo = (slug: string, deps: NewProjectDeps) =>
  find<GhRepo>(`${API}/repos/${REPO_OWNER}/${slug}`, deps.githubToken, deps, HEADERS);
/** Whether anything was ever deployed there. */
const deployed = async (site: string, deps: NewProjectDeps) =>
  (await new HttpClient({ token: deps.vercelToken, fetch: deps.fetch })
    .getJson<{ deployments: unknown[] }>(`${VERCEL}/v7/deployments?projectId=${site}&limit=1`, deps.signal)).deployments.length > 0;
const findSite = (slug: string, deps: NewProjectDeps) =>
  find<VcProject>(`${VERCEL}/v9/projects/${slug}`, deps.vercelToken, deps);

/** Why the name cannot be used, or null. */
export async function takenBy(slug: string, deps: NewProjectDeps): Promise<string | null> {
  const [repo, site] = await Promise.all([findRepo(slug, deps), findSite(slug, deps)]);
  if (repo) return `You already have a GitHub repo called ${slug}. Pick another name.`;
  return site ? `You already have a Vercel project called ${slug}. Pick another name.` : null;
}

async function post(url: string, token: string, body: unknown, deps: NewProjectDeps, headers = {}) {
  try {
    const response = await (deps.fetch ?? fetch)(url, {
      method: "POST",
      redirect: "error",
      headers: { ...headers, authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: deps.signal,
    });
    return { status: response.status, body: await response.json().catch(() => null) as unknown };
  } catch {
    return { status: 0, body: null };
  }
}

function vercelSaid(body: unknown): string {
  const said = (body as { error?: { message?: string } } | null)?.error?.message;
  return said ? `Vercel said: ${said.slice(0, 300)}` : "Vercel did not confirm it. Try again.";
}

/** Reads as nothing found when it cannot be read: the caller then reports what the request said. */
const lookAgain = <T>(look: Promise<T | null>) => look.catch(() => null);

export async function createProject(slug: string, since: string, deps: CreateDeps): Promise<{ githubId?: string; vercelId?: string; error?: string }> {
  const full = `${REPO_OWNER}/${slug}`;
  // Only a repo made after the owner's tap can be this attempt's own.
  const ours = (r: GhRepo) => r.private && r.full_name === full && Date.parse(r.created_at) >= Date.parse(since) - 60_000;

  let repo: GhRepo | null;
  try {
    repo = await findRepo(slug, deps);
  } catch {
    return { error: "GitHub could not be read, so nothing was made. Try again." };
  }
  if (!repo) {
    const made = await post(`${API}/user/repos`, deps.createToken, { name: slug, private: true, auto_init: true }, deps, HEADERS);
    repo = made.status === 201 ? made.body as GhRepo : await lookAgain(findRepo(slug, deps));
    if (!repo) {
      if (made.status === 401) return { error: "GitHub did not accept GITHUB_TOKEN_CREATE. It may have expired." };
      if (made.status === 403 || made.status === 404) return { error: "GITHUB_TOKEN_CREATE is not allowed to make repos. Give it the Repository creation permission, Read and write." };
      return { error: `GitHub did not confirm the repo${made.status ? ` (it answered ${made.status})` : ""}. Try again.` };
    }
  }
  if (!ours(repo)) return { error: `There is another GitHub repo at ${full}, so it was left alone.` };
  const githubId = String(repo.id);

  const linked = (p: VcProject) => p.link?.type === "github" && `${p.link.org}/${p.link.repo}`.toLowerCase() === full.toLowerCase();
  let site: VcProject | null;
  try {
    site = await findSite(slug, deps);
  } catch {
    return { githubId, error: "The repo is made. Vercel could not be read, so its project is not. Try again." };
  }
  if (!site) {
    const made = await post(`${VERCEL}/v11/projects`, deps.vercelToken, { name: slug, gitRepository: { type: "github", repo: full } }, deps);
    site = made.status === 200 || made.status === 201 ? made.body as VcProject : await lookAgain(findSite(slug, deps));
    if (!site) return { githubId, error: `The repo is made, but not the Vercel project. ${vercelSaid(made.body)}` };
  }
  if (!linked(site)) return { githubId, error: `The repo is made. The Vercel project called ${slug} is not connected to it, so it was left alone.` };

  // Vercel makes a project's first deploy the live one, whatever branch it is from, and
  // counts it even if it fails. So the empty repo takes that place, not an agent's branch.
  try {
    if (await deployed(site.id, deps)) return { githubId, vercelId: site.id };
  } catch {
    return { githubId, error: "The repo and the Vercel project are made. Vercel could not be read, so the first deploy is not. Try again." };
  }
  const first = await post(`${VERCEL}/v13/deployments`, deps.vercelToken, {
    name: slug, project: site.id, target: "production", projectSettings: { framework: null },
    gitSource: { type: "github", repoId: repo.id, ref: repo.default_branch },
  }, deps);
  if (first.status !== 200 && !await deployed(site.id, deps).catch(() => false)) {
    return { githubId, error: `The repo and the Vercel project are made, but not the first deploy. ${vercelSaid(first.body)}` };
  }
  return { githubId, vercelId: site.id };
}
