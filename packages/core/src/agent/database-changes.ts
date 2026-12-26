/**
 * The database changes in a project's repo that its database does not have yet,
 * and applying them when the owner confirms.
 *
 * Files are read from the repo's main branch, so only what was merged counts.
 * What was applied is read from the database's own history, not from Koliseum's.
 */

import { AdapterAuthError, AdapterHttpError, HttpClient } from "../adapters/impl/http.ts";
import { API, HEADERS } from "./pull-request.ts";

const SUPABASE = "https://api.supabase.com/v1/projects";

/** One migration file, as the owner is shown it. */
export interface DatabaseChange {
  /** The file's name without .sql. */
  name: string;
  /** Git's fingerprint of the file, so what is applied is what was shown. */
  sha: string;
  sql: string;
  /** It can remove data or tables. */
  deletes: boolean;
}

export interface DatabaseView {
  waiting: DatabaseChange[];
  applied: string[];
  /** Applied from here, then edited in the repo. The edit does nothing. */
  edited: string[];
}

export interface ApplyResult {
  applied: string[];
  /** Why it stopped. Nothing after that change was tried. */
  error?: string;
}

export interface DatabaseDeps {
  githubToken: string;
  /** The only token that can change a database. */
  applyToken: string;
  /** What that token is called, for the owner. SB_TOKEN_APPLY when left out. */
  applyTokenName?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

export interface Target {
  repo: string;
  database_id: string;
  /** What was applied from here. */
  applied: { name: string; sha: string }[];
}

/** A failure in words the owner can act on. */
export class DatabaseError extends Error {}

export async function readChanges(target: Target, deps: DatabaseDeps): Promise<DatabaseView> {
  const [files, history] = await Promise.all([migrationFiles(target.repo, deps), appliedNames(target.database_id, deps)]);
  const github = githubOf(deps);
  const waiting = await Promise.all(files.filter((f) => !history.has(f.name)).map(async ({ name, sha }) => {
    const sql = await readFile(target.repo, sha, github, deps.signal);
    return { name, sha, sql, deletes: deletes(sql) };
  }));
  return {
    waiting,
    applied: files.filter((f) => history.has(f.name)).map((f) => f.name),
    edited: files.filter((f) => history.has(f.name) && target.applied.some((a) => a.name === f.name && a.sha !== f.sha)).map((f) => f.name),
  };
}

/** A file by git's fingerprint, so it can only be the one that was shown. */
export async function readFile(repo: string, sha: string, github: HttpClient, signal?: AbortSignal): Promise<string> {
  const blob = await github.getJson<{ content: string }>(`${API}/repos/${repo}/git/blobs/${sha}`, signal)
    .catch(() => { throw new DatabaseError(UNREAD); });
  return new TextDecoder().decode(Uint8Array.from(atob(blob.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
}

export const UNREAD = "GitHub could not be read. Try again.";
export const githubOf = (deps: Pick<DatabaseDeps, "githubToken" | "fetch">) => new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS });

/** In the order they are applied. */
async function migrationFiles(repo: string, deps: DatabaseDeps): Promise<{ name: string; sha: string }[]> {
  try {
    const list = await githubOf(deps).getJson<{ type: string; name: string; sha: string }[]>(
      `${API}/repos/${repo}/contents/supabase/migrations`, deps.signal);
    return list.filter((f) => f.type === "file" && f.name.endsWith(".sql"))
      .map((f) => ({ name: f.name.slice(0, -4), sha: f.sha }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (error) {
    if (error instanceof AdapterHttpError && error.status === 404) return [];
    throw new DatabaseError(UNREAD);
  }
}

/** Supabase numbers a change itself when it is applied, so changes are matched by name. */
export async function appliedNames(ref: string, deps: Omit<DatabaseDeps, "githubToken">): Promise<Set<string>> {
  try {
    const list = await new HttpClient({ token: deps.applyToken, fetch: deps.fetch })
      .getJson<{ version: string; name?: string }[]>(`${SUPABASE}/${ref}/database/migrations`, deps.signal);
    // The second form is a change that Supabase's own tools applied from the file.
    return new Set(list.flatMap((m) => m.name ? [m.name, `${m.version}_${m.name}`] : [m.version]));
  } catch (error) {
    throw new DatabaseError(error instanceof AdapterAuthError
      ? tokenRefused(error.status, deps.applyTokenName)
      : "Supabase could not read this database. If it was not used for a week it may be paused.");
  }
}

const tokenRefused = (status: number, name = "SB_TOKEN_APPLY") => status === 401
  ? `Supabase did not accept ${name}. It may have expired.`
  : `${name} may not change this database. It needs the Migrations permission, Read and write, for the organization the database is in.`;

/** Errs on the side of warning. Dropping a policy, an index or a rule deletes no data. */
export function deletes(sql: string): boolean {
  const code = sql.replace(/--.*$/gm, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  return /\bdrop\s+(table|column|schema|database|type|domain|extension|owned|materialized\s+view)\b|\btruncate\b|\bdelete\s+from\b/i.test(code)
    || /\balter\s+table\b[^;]*\bdrop\s+(?!constraint\b|default\b|not\s+null\b|expression\b|identity\b)/i.test(code);
}

/**
 * Applies the changes that were shown, one at a time and in order, and stops at the
 * first that fails. Refuses if anything differs from what was shown.
 */
export async function applyChanges(
  target: Target,
  shown: { name: string; sha: string }[],
  deps: DatabaseDeps & {
    /** Records a change before it is applied. Its id also keeps Supabase from applying a repeat. */
    begin: (change: DatabaseChange) => Promise<string>;
    settle: (id: string, state: "applied" | "refused" | "unclear", error?: string) => Promise<void>;
  },
): Promise<ApplyResult> {
  const applied: string[] = [];
  try {
    const { waiting } = await readChanges(target, deps);
    if (waiting.length !== shown.length || waiting.some((w, i) => w.name !== shown[i]!.name || w.sha !== shown[i]!.sha)) {
      return { applied, error: "The changes are not the ones you were shown any more, so nothing was applied. Read them again." };
    }
    for (const change of waiting) {
      const id = await deps.begin(change);
      const { state, error } = await applyOne(target.database_id, change, id, deps);
      await deps.settle(id, state, error);
      if (state !== "applied") return { applied, error: state === "refused" && error?.includes(NOT_APPLIED) ? `${error} If the SQL is wrong, give an agent this message in a new task, then apply its fix here.` : error };
      applied.push(change.name);
    }
    return { applied };
  } catch (error) {
    if (error instanceof DatabaseError) return { applied, error: error.message };
    throw error;
  }
}

const NOT_APPLIED = "was not applied.";

/** One change, sent once. What came of it is read from the database when the answer is lost. */
export async function applyOne(ref: string, change: Pick<DatabaseChange, "name" | "sql">, id: string, deps: Omit<DatabaseDeps, "githubToken">): Promise<{ state: "applied" | "refused" | "unclear"; error?: string }> {
  let status = 0, said: string | undefined;
  try {
    const response = await (deps.fetch ?? fetch)(`${SUPABASE}/${ref}/database/migrations`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${deps.applyToken}`, "content-type": "application/json", "idempotency-key": id },
      // As a stream, which can be sent only once: given text, Deno sends it again
      // by itself when a connection it was reusing drops.
      body: new Blob([JSON.stringify({ query: change.sql, name: change.name })]).stream(),
      duplex: "half",
      signal: deps.signal,
    } as RequestInit);
    if (response.ok) return { state: "applied" };
    status = response.status;
    said = (await response.json().catch(() => null) as { message?: string } | null)?.message?.slice(0, 600);
  } catch {
    // Falls through: only the database knows whether it was applied.
  }
  if (status === 401 || status === 403) return { state: "refused", error: tokenRefused(status, deps.applyTokenName) };
  const after = await appliedNames(ref, { ...deps, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (after?.has(change.name)) return { state: "applied" };
  if (status && after) return { state: "refused", error: `${change.name} ${NOT_APPLIED} ${said ? `Supabase said: ${said}` : `Supabase answered ${status}.`}` };
  return { state: "unclear", error: `Supabase did not confirm ${change.name}. Wait three minutes, then look again before you retry.` };
}
