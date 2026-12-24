/**
 * Lessons that agents suggest, each a pull request on agent-kit adding one file.
 * The owner approves one by merging it or rejects it by closing it.
 *
 * Reading and deciding use different tokens. Only approveLesson and rejectLesson
 * are given the one that can write.
 */

import { HttpClient } from "../adapters/impl/http.ts";
import { API, HEADERS, mergePull, type MergePullDeps, type MergeResult, type ReadPullDeps } from "./pull-request.ts";

/** Public, so a lesson says nothing of the project it came from. */
export const LESSONS_REPO = "skylaryoshimitsu-blip/agent-kit";
/** What agent-kit's lessons.sh calls the branch it pushes a lesson on. */
const BRANCH = /^claude\/lesson-\d+$/;
const FILE = /^lessons\/(fixes|working-style)\/L-\d+\.md$/;

export interface Lesson {
  number: number;
  url: string;
  /** The commit the text below is from, and the only one an approval may take. */
  headSha: string;
  /** "L-038 · Title" as the file has it. */
  title: string;
  /** Everything in the file under its title: what went wrong, why, the fix. */
  parts: { label: string; text: string }[];
  /** Fingerprint of the session it came from. */
  run: string | null;
  /** Why it cannot be approved from here. */
  blocked: string | null;
}

/** With the work it came from, when Koliseum recorded that. */
export type LessonView = Lesson & {
  source: { project: string | null; title: string | null; approval_id: string | null } | null;
};

export type LessonResult = { state: "done" } | { state: "refused" | "unclear"; error: string };

interface GhPull {
  number: number;
  title: string;
  html_url: string;
  state: "open" | "closed";
  mergeable?: boolean | null;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}
interface GhFile { filename: string; status: string; additions: number; patch?: string }

const client = (deps: ReadPullDeps) => new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS });

/** The repo is public, so anyone can open a pull request from a copy of it. Those are not lessons. */
const isLesson = (p: GhPull) => BRANCH.test(p.head.ref) && p.head.repo?.full_name === LESSONS_REPO;

/** The lessons waiting for a decision, oldest first. */
export async function readLessons(deps: ReadPullDeps): Promise<Lesson[]> {
  const open = await client(deps).getJson<GhPull[]>(`${API}/repos/${LESSONS_REPO}/pulls?state=open&per_page=100`, deps.signal);
  const lessons = await Promise.all(open.filter(isLesson).map((p) => readLesson(p.number, deps)));
  return lessons.flatMap((l) => l?.open ? [l.lesson] : []).sort((x, y) => x.number - y.number);
}

/** One lesson, or null when that pull request is not one. */
async function readLesson(number: number, deps: ReadPullDeps) {
  const github = client(deps), at = `${API}/repos/${LESSONS_REPO}/pulls/${number}`;
  const [pull, files] = await Promise.all([
    github.getJson<GhPull>(at, deps.signal), github.getJson<GhFile[]>(`${at}/files?per_page=100`, deps.signal),
  ]);
  if (!isLesson(pull)) return null;
  const text = files.length === 1 ? textOf(files[0]!) : null;
  const parsed = text === null ? null : parse(text);
  const lesson: Lesson = {
    number, url: pull.html_url, headSha: pull.head.sha,
    title: parsed?.title ?? pull.title, parts: parsed?.parts ?? [], run: parsed?.run ?? null,
    blocked: text === null ? "It changes more than one new lesson file. Look at it on GitHub."
      : !parsed ? "It is not written as one lesson. Look at it on GitHub."
      : pull.mergeable === false ? "It conflicts with a newer change. Look at it on GitHub." : null,
  };
  return { lesson, open: pull.state === "open", settling: pull.mergeable == null };
}

/** The whole text of a new lesson file, or null when the change is anything else. */
function textOf({ filename, status, additions, patch }: GhFile): string | null {
  if (status !== "added" || !FILE.test(filename) || !patch) return null;
  const lines = patch.split("\n").filter((l) => l.startsWith("+")).map((l) => l.slice(1));
  // GitHub shortens a long patch. What is not shown must not be approved.
  return lines.length === additions ? lines.join("\n") : null;
}

function parse(text: string) {
  const [head, ...lines] = text.trim().split("\n");
  const title = head?.match(/^### (L-\d+ · .+)$/)?.[1];
  if (!title || lines.some((l) => /^#{1,3} /.test(l))) return null;
  const parts: Lesson["parts"] = [];
  for (const line of lines) {
    const part = line.match(/^- \*\*(.+?):\*\* ?(.*)$/);
    if (part) parts.push({ label: part[1]!, text: part[2]! });
    else if (parts.length) parts.at(-1)!.text += `\n${line}`;
    else if (line.trim()) return null;
  }
  const source = parts.find((p) => p.label === "Source");
  const run = source?.text.match(/(?: · )?\brun ([0-9a-f]{12})$/);
  if (source && run) source.text = source.text.slice(0, run.index);
  return { title, run: run?.[1] ?? null, parts: parts.filter((p) => p.text.trim()) };
}

const UNREAD: LessonResult = { state: "refused", error: "GitHub could not be read, so nothing changed. Try again." };

/** The lesson if it still is one and is open, or why not. */
async function current(number: number, deps: ReadPullDeps) {
  const found = await readLesson(number, deps).catch(() => undefined);
  if (found === undefined) return { stop: UNREAD };
  if (!found) return { stop: { state: "refused", error: "That pull request is not a lesson." } satisfies LessonResult };
  return { found };
}

/** Merges a lesson as it was shown. Refuses anything that is not just one new lesson file. */
export async function approveLesson(number: number, sha: string, deps: MergePullDeps, pause = 1_500): Promise<LessonResult & { mergeSha?: string }> {
  // GitHub works out afresh whether each one fits after another is merged.
  for (let look = 1; ; look++) {
    const { found, stop } = await current(number, deps);
    if (stop) return stop;
    if (found.lesson.blocked) return { state: "refused", error: found.lesson.blocked };
    if (!found.settling || look === 5) break;
    await new Promise((r) => setTimeout(r, pause));
  }
  const result: MergeResult = await mergePull(LESSONS_REPO, number, sha, deps);
  return result.state === "merged" ? { state: "done", mergeSha: result.mergeSha } : result;
}

/** Closes a lesson without merging it. */
export async function rejectLesson(number: number, deps: MergePullDeps): Promise<LessonResult> {
  const { found, stop } = await current(number, deps);
  if (stop) return stop;
  const at = `${API}/repos/${LESSONS_REPO}/pulls/${number}`;
  let status = 0;
  if (found.open) {
    status = await (deps.fetch ?? fetch)(at, {
      method: "PATCH",
      redirect: "error",
      headers: { ...HEADERS, authorization: `Bearer ${deps.mergeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
      signal: deps.signal,
    }).then((r) => r.status, () => 0);
  }
  const after = await client(deps).getJson<GhPull & { merged: boolean }>(at, AbortSignal.timeout(10_000)).catch(() => null);
  if (after?.merged) return { state: "refused", error: "It was already approved." };
  if (after?.state === "closed" || (!after && status === 200)) return { state: "done" };
  if (status === 401) return { state: "refused", error: "GitHub did not accept your \"Koliseum merge\" token. It may have expired." };
  if (status === 403 || status === 404) {
    return { state: "refused", error: "Your \"Koliseum merge\" token on GitHub may not close pull requests yet. Give it the Pull requests permission, Read and write." };
  }
  return { state: "unclear", error: "GitHub did not confirm it. Look at the pull request before trying again." };
}
