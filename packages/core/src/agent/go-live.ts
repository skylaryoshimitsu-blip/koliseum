/**
 * The Go live button: what a pull request would do to the live site and its database,
 * in order, and doing exactly that once the owner has tapped. Checking it afterwards
 * is in live-check.ts.
 *
 * An agent says in the first line of each SQL file when it runs (SQL_TEXT in
 * start-session.ts). A file that doesn't say is never guessed at.
 */

import { HttpClient } from "../adapters/impl/http.ts";
import { endsItself, type LiveCheck } from "./live-check.ts";
import {
  appliedNames, applyOne, DatabaseError, deletes, githubOf, readFile, UNREAD, type DatabaseChange, type DatabaseDeps,
} from "./database-changes.ts";
import { API, HEADERS, mergePull, readPull, type MergeResult, type PullView, type ReadPullDeps } from "./pull-request.ts";

/** Before or after the merge. */
export type Turn = "before" | "after";

export interface GoLiveSql extends DatabaseChange {
  /** Check SQL runs last, in live-check.ts, and changes nothing. */
  when: Turn | "check";
  /** What it checks, in the agent's words. */
  says?: string;
  /** The database has it already, so it is skipped. */
  applied: boolean;
}

export interface GoLivePlan {
  /** What runs, in order. */
  sql: GoLiveSql[];
  /** What to look for on the live site. */
  site: LookFor[];
  /** SQL files in the pull request that do not run. */
  left: string[];
  /** Why it cannot go live from here. */
  problem: string | null;
  /** What to ask an agent, when an agent can solve that. */
  ask: string | null;
}

/** One page of the live site, and what it should show. */
export interface LookFor { path: string; says: string }

/** One tap on Go live, as it is stored. */
export interface GoLiveRun {
  id: string;
  head_sha: string;
  files: { name: string; sha: string; when: GoLiveSql["when"] }[];
  run_at: string;
  state: "scheduled" | "running" | "live" | "stopped";
  step: "before" | "merge" | "deploy" | "after";
  error: string | null;
  live_url: string | null;
  fix_id: string | null;
  finished_at: string | null;
  /** How each file that was sent to the database ended. */
  changes: Record<string, "applying" | "applied" | "refused" | "unclear">;
  /** The last check that it worked. Null when there was nothing to check. */
  check: LiveCheck | null;
}

export interface GoLiveView {
  pull: PullView;
  /** Only while it can still go live. */
  plan: GoLivePlan | null;
  run: GoLiveRun | null;
}

const FIRST_LINE = /^\uFEFF?\s*--\s*go live:\s*(before|after|not run|check)\b[: \t]*(.*)/i;

/** When a SQL file runs, by its first line, or null when it does not say. */
export function turnOf(sql: string): GoLiveSql["when"] | "never" | null {
  const said = FIRST_LINE.exec(sql)?.[1]?.toLowerCase();
  return said === "before" || said === "after" || said === "check" ? said : said ? "never" : null;
}

const SITE_LINE = /^\s*(?:[-*]\s+)?\**live check:\**\s*`?(\/[^\s`]{0,200})`?\s+(.{1,200})/i;
const SITE_LINES = 5;

/** What an agent wrote in its pull request to look for: "Live check: /menu shows the Easter section". */
export const siteLines = (text: string | null): LookFor[] => (text ?? "").split("\n")
  .flatMap((line) => { const m = SITE_LINE.exec(line.trimEnd()); return m ? [{ path: m[1]!, says: m[2]! }] : []; }).slice(0, SITE_LINES);

export interface PlanTarget {
  repo: string;
  number: number;
  /** Where the SQL runs, or why it can't. */
  database: { id: string; key: string } | { problem: string };
  /** What was applied from here before. */
  applied: { name: string; sha: string }[];
}

const NONE = { sql: [], site: [], left: [], problem: null, ask: null };
const PAGE = 100;

export async function readPlan(
  target: PlanTarget, changedFiles: number,
  deps: { githubToken: string; mergeToken?: string; applyToken?: string; fetch?: typeof fetch; signal?: AbortSignal },
): Promise<GoLivePlan> {
  const { repo, number, database } = target;
  const github = githubOf(deps);
  const no = (problem: string, ask: string | null = null, rest: Partial<GoLivePlan> = {}): GoLivePlan => ({ ...NONE, ...rest, problem, ask });
  const list = (names: string[]) => names.join(", ");

  // Found out now, not after the SQL ran.
  if (!deps.mergeToken) return no("GITHUB_TOKEN_MERGE is not set, so nothing can be merged from here.");
  const mayMerge = await new HttpClient({ token: deps.mergeToken, fetch: deps.fetch, extraHeaders: HEADERS })
    .getJson(`${API}/repos/${repo}`, deps.signal).then(() => true, (e: { status?: number }) => {
      if (e.status === 401 || e.status === 403 || e.status === 404) return false;
      throw new DatabaseError(UNREAD);
    });
  if (!mayMerge) return no(`GITHUB_TOKEN_MERGE is not allowed in ${repo}.`);

  const { body } = await github.getJson<{ body: string | null }>(`${API}/repos/${repo}/pulls/${number}`, deps.signal)
    .catch(() => { throw new DatabaseError(UNREAD); });
  const site = siteLines(body);
  const files: { filename: string; status: string; sha: string }[] = [];
  for (let page = 1; files.length < changedFiles; page++) {
    const some = await github.getJson<typeof files>(`${API}/repos/${repo}/pulls/${number}/files?per_page=${PAGE}&page=${page}`, deps.signal)
      .catch(() => { throw new DatabaseError(UNREAD); });
    files.push(...some);
    if (some.length < PAGE) break;
  }
  if (files.length < changedFiles) return no("It changes more files than GitHub lists, so Koliseum cannot see all of its SQL.");

  const sqlFiles = files.filter((f) => /\.sql$/i.test(f.filename)).sort((a, b) => (a.filename < b.filename ? -1 : 1));
  const read = await Promise.all(sqlFiles.filter((f) => f.status === "added").map(async (f) => {
    const sql = await readFile(repo, f.sha, github, deps.signal);
    return { path: f.filename, name: f.filename.split("/").pop()!.replace(/\.sql$/i, ""), sha: f.sha, sql, turn: turnOf(sql) };
  }));
  const left = [
    ...read.filter((f) => f.turn === "never").map((f) => f.path),
    ...sqlFiles.filter((f) => f.status !== "added").map((f) => f.filename),
  ];

  const silent = read.filter((f) => f.turn === null).map((f) => f.path);
  if (silent.length > 0) {
    return no(`The agent did not say when this SQL runs: ${list(silent)}.`,
      `Say when each of these SQL files runs, in its first line, and change nothing else: ${list(silent)}. Use "-- Go live: before the merge", "-- Go live: after the merge", "-- Go live: check: what it checks" or "-- Go live: not run".`, { left });
  }
  const order = ["before", "after", "check"];
  const runs = read.flatMap(({ turn, ...f }) => turn === null || turn === "never" ? [] : [{ ...f, when: turn }])
    .sort((a, b) => order.indexOf(a.when) - order.indexOf(b.when));
  // Check SQL is taken back after it ran, so it deletes nothing and is never in the history.
  const plan = (applied: Set<string>) => runs.map(({ name, sha, sql, when }): GoLiveSql => when === "check"
    ? { name, sha, sql, when, says: FIRST_LINE.exec(sql)?.[2]?.trim().slice(0, 200) || undefined, deletes: false, applied: false }
    : { name, sha, sql, when, deletes: deletes(sql), applied: applied.has(name) });
  if (runs.length === 0) return { ...NONE, site, left };

  const ending = runs.filter((f) => f.when === "check" && endsItself(f.sql)).map((f) => f.path);
  if (ending.length > 0) {
    return no(`This check could change the database: ${list(ending)}.`,
      `Take BEGIN, COMMIT, ROLLBACK and SET out of these check files, so that Koliseum can take back whatever they do: ${list(ending)}.`, { left });
  }

  const twice = runs.filter((f, i) => runs.some((o, j) => j !== i && o.name === f.name)).map((f) => f.path);
  if (twice.length > 0) {
    return no(`These SQL files share a name: ${list(twice)}.`, `Give each of these SQL files its own name: ${list(twice)}.`, { sql: plan(new Set()), site, left });
  }
  if ("problem" in database) return no(database.problem, null, { sql: plan(new Set()), site, left });
  if (!deps.applyToken) return no(`Koliseum has no key for this database yet. It needs ${database.key}.`, null, { sql: plan(new Set()), site, left });
  let history: Set<string>;
  try {
    history = await appliedNames(database.id, { applyToken: deps.applyToken, applyTokenName: database.key, fetch: deps.fetch, signal: deps.signal });
  } catch (error) {
    if (error instanceof DatabaseError) return no(error.message, null, { sql: plan(new Set()), site, left });
    throw error;
  }
  const sql = plan(history);
  const edited = sql.filter((f) => f.applied && target.applied.some((a) => a.name === f.name && a.sha !== f.sha)).map((f) => f.name);
  if (edited.length > 0) {
    return no(`This SQL already ran and was changed since: ${list(edited)}.`,
      `This SQL already ran on the live database, so a change to it does nothing: ${list(edited)}. Put the file back as it was, and put the change in a new file.`, { sql, site, left });
  }
  return { sql, site, left, problem: null, ask: null };
}

/** Whether what was on the page is still what would run. */
export function samePlan(plan: GoLivePlan, shown: { name: string; sha: string }[]): boolean {
  const now = plan.sql.filter((f) => !f.applied);
  return now.length === shown.length && now.every((f, i) => f.name === shown[i]!.name && f.sha === shown[i]!.sha);
}

/** A stored tap, taken to be carried out. */
export interface GoLiveJob {
  repo: string;
  number: number;
  head_sha: string;
  database_id: string | null;
  files: GoLiveRun["files"];
  step: GoLiveRun["step"];
  step_at: string;
  /** An agent is working on the task again. */
  busy: boolean;
  /** The project still has the database it had. */
  same_database: boolean;
  changes: { id: string; name: string; state: string }[];
}

export interface GoLiveDeps extends ReadPullDeps {
  mergeToken: string;
  applyToken?: string;
  applyTokenName?: string;
  /** Keeps how far it is. `again` leaves the rest to a later call. */
  save(now: { state?: "live" | "stopped"; step?: GoLiveRun["step"]; error?: string; live_url?: string | null; again?: number }): Promise<void>;
  beginChange(name: string, sha: string, sql: string): Promise<string>;
  settleChange(id: string, state: "applied" | "refused" | "unclear", error?: string): Promise<void>;
  beginMerge(): Promise<string>;
  settleMerge(id: string, result: MergeResult): Promise<void>;
  wait?(ms: number): Promise<void>;
  now?(): number;
}

/** Nothing new is begun after this long; the next call carries on. Leaves room for one slow piece of SQL. */
const WORK_MS = 45_000;
const SQL_MS = 60_000;
const CHECKS_MS = 15 * 60_000;
const DEPLOY_MS = 40 * 60_000;
const LOOK_MS = 10_000;

/**
 * Carries a tap out from the step it is at. Every call ends with it saved as live,
 * stopped, or to be picked up again. The first thing that goes wrong stops it.
 */
export async function runGoLive(job: GoLiveJob, deps: GoLiveDeps): Promise<void> {
  const { repo, number } = job;
  const now = deps.now ?? Date.now, wait = deps.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const began = now();
  let step = job.step, since = Date.parse(job.step_at);
  const stop = (error: string) => deps.save({ state: "stopped", error });
  const move = async (to: GoLiveRun["step"]) => { await deps.save({ step: to }); step = to; since = now(); };

  while (now() - began < WORK_MS) {
    const pull = await readPull(repo, number, { ...deps, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!pull) return deps.save({ again: 60 });

    if (step === "before" || step === "merge") {
      if (pull.state === "closed") return stop("The pull request was closed.");
      if (pull.headSha !== job.head_sha) return stop("The code changed after you tapped, so nothing more was done. Look at it again.");
      if (pull.state === "open") {
        if (job.busy) return stop("An agent is working on this again, so nothing more was done.");
        if (pull.blocked) return stop(pull.blocked);
        if (pull.waiting) {
          if (now() - since > CHECKS_MS) return stop(pull.waiting);
          return deps.save({ again: 30 });
        }
      }
    }

    if (step === "before" || step === "after") {
      const ended = await runSql(job, step, deps, () => now() - began > WORK_MS);
      if (ended === "later") return deps.save({ again: 0 });
      if (ended) return stop(ended);
      if (step === "after") return deps.save({ state: "live", live_url: pull.live?.url });
      await move("merge");
    } else if (step === "merge") {
      if (pull.state === "open") {
        const id = await deps.beginMerge();
        const result = await mergePull(repo, number, job.head_sha, { ...deps, signal: AbortSignal.timeout(40_000) });
        await deps.settleMerge(id, result);
        if (result.state !== "merged") return stop(result.error);
      }
      await move("deploy");
    } else if (!pull.live || pull.live.state === "live") {
      await move("after");
    } else if (pull.live.state === "failed") {
      return stop("The code is merged, but its deploy failed. The site still runs the version before it.");
    } else if (now() - since > DEPLOY_MS) {
      return stop("The code is merged, but its deploy has not finished. Look at it on Vercel.");
    } else {
      await wait(LOOK_MS);
    }
  }
  return deps.save({ again: 0 });
}

/** The SQL of one turn: null when all of it is in, "later" when out of time, or why it stopped. */
async function runSql(job: GoLiveJob, turn: Turn, deps: GoLiveDeps, tired: () => boolean): Promise<string | null> {
  const files = job.files.filter((f) => f.when === turn);
  if (files.length === 0) return null;
  if (!job.same_database || !job.database_id) return "The project's database is not the one it was when you tapped.";
  if (!deps.applyToken) return `Koliseum has no key for this database. It needs ${deps.applyTokenName}.`;
  const github = githubOf(deps);
  const apply = { applyToken: deps.applyToken, applyTokenName: deps.applyTokenName, fetch: deps.fetch } satisfies Partial<DatabaseDeps>;
  try {
    const history = await appliedNames(job.database_id, { ...apply, signal: AbortSignal.timeout(20_000) });
    for (const file of files) {
      const open = job.changes.filter((c) => c.name === file.name && (c.state === "applying" || c.state === "unclear"));
      if (history.has(file.name)) {
        for (const c of open) await deps.settleChange(c.id, "applied");
        continue;
      }
      // The call before this one ended while it was being sent. Sending it again could run it twice.
      const lost = open.find((c) => c.state === "applying");
      if (lost) {
        const error = `Koliseum lost touch while ${file.name} was running, and the database does not have it.`;
        await deps.settleChange(lost.id, "unclear", error);
        return error;
      }
      if (tired()) return "later";
      const sql = await readFile(job.repo, file.sha, github, AbortSignal.timeout(20_000));
      const id = await deps.beginChange(file.name, file.sha, sql);
      const { state, error } = await applyOne(job.database_id, { name: file.name, sql }, id, { ...apply, signal: AbortSignal.timeout(SQL_MS) });
      await deps.settleChange(id, state, error);
      if (state !== "applied") return error ?? `${file.name} did not run.`;
    }
    return null;
  } catch (error) {
    if (error instanceof DatabaseError) return error.message;
    throw error;
  }
}
