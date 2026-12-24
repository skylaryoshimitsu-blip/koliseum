// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/lessons.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/lessons.ts (or the core jobs and
// adapters), then regenerate from the repo root:
//
//     pnpm build:engine
//
// It is committed rather than built on deploy so that what Supabase runs is
// exactly what was reviewed on the branch.


// ../../packages/core/src/adapters/impl/http.ts
var AdapterAuthError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.name = "AdapterAuthError";
    this.status = status;
  }
};
var AdapterRateLimitError = class extends Error {
  retryAfterMs;
  constructor(retryAfterMs, message) {
    super(message);
    this.name = "AdapterRateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
};
var AdapterHttpError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.name = "AdapterHttpError";
    this.status = status;
  }
};
var DEFAULT_MAX_RETRIES = 2;
var DEFAULT_MAX_WAIT_MS = 3e4;
function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function retryDelayMs(response, now) {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1e3);
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = response.headers.get("x-ratelimit-reset");
  const remaining = response.headers.get("x-ratelimit-remaining");
  if (reset !== null && (remaining === null || remaining === "0")) {
    const at = Number(reset) * 1e3;
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  return null;
}
function isRateLimited(response) {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return response.headers.get("x-ratelimit-remaining") === "0";
}
var HttpClient = class {
  #token;
  #fetch;
  #sleep;
  #maxRetries;
  #maxWaitMs;
  #extraHeaders;
  constructor(options) {
    this.#token = options.token;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#sleep = options.sleep ?? realSleep;
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.#extraHeaders = options.extraHeaders ?? {};
  }
  /** GET a JSON body, retrying a rate limit a bounded number of times. */
  async getJson(url, signal) {
    let attempt = 0;
    for (; ; ) {
      const response = await this.#fetch(url, {
        method: "GET",
        headers: {
          authorization: `Bearer ${this.#token}`,
          accept: "application/json",
          ...this.#extraHeaders
        },
        ...signal ? { signal } : {}
      });
      if (response.ok) return await response.json();
      if (isRateLimited(response)) {
        const delay = retryDelayMs(response, Date.now()) ?? 1e3;
        if (attempt >= this.#maxRetries || delay > this.#maxWaitMs) {
          throw new AdapterRateLimitError(
            delay,
            `rate limited by ${hostOf(url)}; giving up after ${attempt} retr${attempt === 1 ? "y" : "ies"}`
          );
        }
        attempt += 1;
        await this.#sleep(delay);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        throw new AdapterAuthError(
          response.status,
          `${hostOf(url)} rejected the token with ${response.status}`
        );
      }
      throw new AdapterHttpError(
        response.status,
        `${hostOf(url)} returned ${response.status}`
      );
    }
  }
};
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "provider";
  }
}

// ../../packages/core/src/adapters/impl/github.ts
var API = "https://api.github.com";
var PAGE = 100;
var MAX_PAGES = 10;
var CLOSED_PULLS = 30;
var GitHubAdapter = class {
  id = "github";
  #http;
  #owners;
  #closedPulls;
  constructor(options) {
    this.#owners = options.owners?.length ? new Set(options.owners.map((o) => o.toLowerCase())) : null;
    this.#closedPulls = options.closedPulls ?? false;
    this.#http = new HttpClient({
      ...options,
      extraHeaders: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "koliseum-engine",
        ...options.extraHeaders ?? {}
      }
    });
  }
  async verify(signal) {
    await this.#http.getJson(`${API}/user`, signal);
    return true;
  }
  async listRepositories(signal) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await this.#http.getJson(
        `${API}/user/repos?per_page=${PAGE}&page=${page}&affiliation=owner,collaborator,organization_member&sort=pushed`,
        signal
      );
      for (const r of batch) {
        if (this.#owners && !this.#owners.has(r.full_name.split("/")[0].toLowerCase())) continue;
        out.push({
          externalId: String(r.id),
          fullName: r.full_name,
          defaultBranch: r.default_branch,
          private: r.private,
          archived: r.archived,
          url: r.html_url,
          pushedAt: r.pushed_at
        });
      }
      if (batch.length < PAGE) break;
    }
    return out;
  }
  async getPullRequest(repo, number, signal) {
    return toPullRequest(await this.#http.getJson(`${API}/repos/${repo}/pulls/${number}`, signal));
  }
  async listOpenPullRequests(repo, signal) {
    const pulls = await this.#http.getJson(
      `${API}/repos/${repo}/pulls?state=open&per_page=${PAGE}`,
      signal
    );
    return pulls.map(toPullRequest);
  }
  /**
   * Actions runs plus commit statuses for one commit. Never the Checks API —
   * fine-grained tokens cannot call it.
   */
  async listChecks(repo, ref, signal) {
    const out = [];
    const runs = await this.#http.getJson(
      `${API}/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(ref)}&per_page=10`,
      signal
    );
    for (const run of runs.workflow_runs ?? []) {
      out.push(runToCheck(run));
    }
    const combined = await this.#http.getJson(
      `${API}/repos/${repo}/commits/${encodeURIComponent(ref)}/status`,
      signal
    );
    for (const s of combined.statuses ?? []) {
      out.push(statusToCheck(s));
    }
    return out;
  }
  toResources(repositories, connectionId) {
    return repositories.map((r) => ({
      id: "",
      connectionId,
      provider: "github",
      externalId: r.externalId,
      name: r.fullName,
      url: r.url,
      projectId: null,
      hidden: false,
      archived: r.archived,
      lastActivityAt: r.pushedAt
    }));
  }
  async collectEvents(resource, signal) {
    const repo = resource.name;
    const events = [];
    const pulls = await this.listOpenPullRequests(repo, signal);
    for (const p of pulls) events.push(pullRequestEvent(resource, p));
    if (this.#closedPulls) {
      const closed = await this.#http.getJson(
        `${API}/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${CLOSED_PULLS}`,
        signal
      );
      for (const p of closed) {
        events.push(pullRequestEvent(resource, toPullRequest({ ...p, updated_at: p.merged_at ?? p.closed_at ?? p.updated_at })));
      }
    }
    const head = await this.#http.getJson(
      `${API}/repos/${repo}/commits/HEAD`,
      signal
    );
    events.push(headCommitEvent(resource, {
      sha: head.sha,
      message: head.commit.message,
      url: head.html_url,
      at: head.commit.author?.date ?? null
    }));
    const checks = await this.listChecks(repo, head.sha, signal);
    for (const c of checks) {
      if (c.conclusion !== "pending") events.push(checkEvent(resource, head.sha, c));
    }
    return events;
  }
};
function pullRequestEvent(repo, p) {
  return {
    source: "github",
    type: `pull_request.${p.state}`,
    severity: "info",
    title: `${repo.name}#${p.number} ${p.title}`,
    url: p.url,
    externalId: `github:pr:${repo.externalId}:${p.number}:${p.updatedAt}` + (p.state === "open" ? "" : `:${p.state}`),
    occurredAt: p.updatedAt,
    payload: { repo: repo.name, number: p.number, draft: p.draft }
  };
}
function headCommitEvent(repo, c) {
  return {
    source: "github",
    type: "commit.head",
    severity: "info",
    title: `${repo.name}: ${firstLine(c.message)}`,
    url: c.url,
    externalId: `github:commit:${repo.externalId}:${c.sha}`,
    occurredAt: c.at ?? (/* @__PURE__ */ new Date()).toISOString(),
    payload: { repo: repo.name, sha: c.sha }
  };
}
function checkEvent(repo, sha, c) {
  const failed = c.conclusion === "failure" || c.conclusion === "timed_out";
  return {
    source: "github",
    type: "ci.result",
    severity: failed ? "critical" : "info",
    title: `${repo.name}: ${c.name} ${c.conclusion}`,
    url: c.url,
    externalId: `github:ci:${repo.externalId}:${sha}:${c.name}:${c.id}`,
    occurredAt: c.completedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
    payload: { repo: repo.name, sha, conclusion: c.conclusion }
  };
}
function toPullRequest(p) {
  return {
    number: p.number,
    title: p.title,
    state: p.merged_at ? "merged" : p.state === "open" ? "open" : "closed",
    draft: p.draft,
    url: p.html_url,
    updatedAt: p.updated_at
  };
}
function runToCheck(run) {
  return {
    id: `run-${run.id}-${run.run_attempt ?? 1}`,
    name: run.name ?? `run ${run.id}`,
    conclusion: mapConclusion(run.status, run.conclusion),
    url: run.html_url,
    completedAt: run.conclusion ? run.updated_at : null
  };
}
function statusToCheck(s) {
  return {
    id: `status-${s.id}`,
    name: s.context,
    conclusion: mapStatusState(s.state),
    url: s.target_url,
    completedAt: s.updated_at
  };
}
function firstLine(message) {
  const line = message.split("\n", 1)[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}
function mapConclusion(status, conclusion) {
  if (status !== "completed") return "pending";
  switch (conclusion) {
    case "success":
      return "success";
    case "failure":
      return "failure";
    case "cancelled":
      return "cancelled";
    case "timed_out":
      return "timed_out";
    default:
      return "neutral";
  }
}
function mapStatusState(state) {
  switch (state) {
    case "success":
      return "success";
    case "failure":
    case "error":
      return "failure";
    case "pending":
      return "pending";
    default:
      return "neutral";
  }
}

// ../../packages/core/src/agent/pull-request.ts
var API2 = "https://api.github.com";
var HEADERS = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "koliseum-engine"
};
var FAILED = ["failure", "timed_out", "cancelled"];
async function readPull(repo, number, deps) {
  const { signal } = deps;
  const github = { token: deps.githubToken, fetch: deps.fetch };
  const pull = await new HttpClient({ ...github, extraHeaders: HEADERS }).getJson(`${API2}/repos/${repo}/pulls/${number}`, signal);
  const adapter = new GitHubAdapter(github);
  const checks = await adapter.listChecks(repo, pull.head.sha, signal);
  const deploys = checks.filter(isVercel);
  let live = null;
  if (pull.merged && pull.merge_commit_sha) {
    const after = (await adapter.listChecks(repo, pull.merge_commit_sha, signal)).filter(isVercel);
    if (after.length + deploys.length > 0) {
      const failed = after.some((c) => FAILED.includes(c.conclusion));
      const ready = after.length > 0 && after.every((c) => c.conclusion === "success");
      live = {
        state: failed ? "failed" : ready ? "live" : "building",
        url: ready ? (await addresses(after, deps, "production"))[0] ?? null : null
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
    ...open ? standing(pull, checks) : { waiting: null, blocked: null },
    live
  };
}
function standing(pull, checks) {
  const main = pull.base.repo.default_branch;
  const failed = checks.filter((c) => FAILED.includes(c.conclusion)).map((c) => c.name);
  const blocked = pull.draft ? "It is still a draft." : pull.base.ref !== main ? `It merges into ${pull.base.ref}, not ${main}.` : pull.mergeable === false ? `It conflicts with newer changes on ${main}.` : failed.length > 0 ? `Did not pass: ${failed.join(", ")}.` : null;
  const waiting = blocked ? null : checks.some((c) => c.conclusion === "pending") ? "Checks are still running." : pull.mergeable === null ? "GitHub is still working out if it can be merged." : null;
  return { waiting, blocked };
}
function isVercel(check) {
  return deploymentId(check) !== null;
}
function deploymentId(check) {
  return check.url?.match(/^https:\/\/vercel\.com\/[^/?#]+\/[^/?#]+\/([A-Za-z0-9]+)$/)?.[1] ?? null;
}
async function addresses(checks, deps, target) {
  if (!deps.vercelToken) return [];
  const vercel = new HttpClient({ token: deps.vercelToken, fetch: deps.fetch });
  const found = await Promise.all(checks.map(async (c) => {
    const d = await vercel.getJson(
      `https://api.vercel.com/v13/deployments/dpl_${deploymentId(c)}`,
      deps.signal
    ).catch(() => null);
    const main = [...d?.alias ?? []].sort((x, y) => x.length - y.length)[0];
    return target === "production" && main || d?.url;
  }));
  return found.filter((host) => !!host).map((host) => `https://${host}`);
}
async function mergePull(repo, number, sha, deps) {
  const before = await readPull(repo, number, deps).catch(() => null);
  if (!before) return { state: "refused", error: "GitHub could not be read, so nothing was merged. Try again." };
  if (before.state === "closed") return { state: "refused", error: "This pull request was closed." };
  if (before.headSha !== sha) return { state: "refused", error: MOVED };
  const stop = before.blocked ?? before.waiting;
  if (stop) return { state: "refused", error: stop };
  let status = 0;
  let message;
  if (before.state === "open") {
    try {
      const response = await (deps.fetch ?? fetch)(`${API2}/repos/${repo}/pulls/${number}/merge`, {
        method: "PUT",
        redirect: "error",
        headers: { ...HEADERS, authorization: `Bearer ${deps.mergeToken}`, "content-type": "application/json" },
        body: JSON.stringify({ sha, merge_method: "squash" }),
        signal: deps.signal
      });
      status = response.status;
      const body = await response.json().catch(() => null);
      if (response.ok && body?.merged && body.sha) return { state: "merged", mergeSha: body.sha };
      message = body?.message;
    } catch {
    }
  }
  const after = await new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS }).getJson(`${API2}/repos/${repo}/pulls/${number}`, AbortSignal.timeout(1e4)).catch(() => null);
  if (after?.merged && after.merge_commit_sha && after.head.sha === sha) {
    return { state: "merged", mergeSha: after.merge_commit_sha };
  }
  switch (status) {
    case 401:
      return { state: "refused", error: "GitHub did not accept GITHUB_TOKEN_MERGE. It may have expired." };
    case 403:
    case 404:
      return { state: "refused", error: `GITHUB_TOKEN_MERGE is not allowed to merge this in ${repo}.${message ? ` GitHub said: ${message}` : ""}` };
    case 409:
      return { state: "refused", error: MOVED };
    case 405:
    case 422:
      return { state: "refused", error: `GitHub refused: ${message ?? "it cannot be merged"}` };
    default:
      return { state: "unclear", error: "GitHub did not confirm it. Look at the pull request before trying again." };
  }
}
var MOVED = "New commits were added after you opened this. Look at it again, then merge.";

// ../../packages/core/src/agent/lessons.ts
var LESSONS_REPO = "skylaryoshimitsu-blip/agent-kit";
var BRANCH = /^claude\/lesson-\d+$/;
var FILE = /^lessons\/(fixes|working-style)\/L-\d+\.md$/;
var client = (deps) => new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS });
var isLesson = (p) => BRANCH.test(p.head.ref) && p.head.repo?.full_name === LESSONS_REPO;
async function readLessons(deps) {
  const open = await client(deps).getJson(`${API2}/repos/${LESSONS_REPO}/pulls?state=open&per_page=100`, deps.signal);
  const lessons = await Promise.all(open.filter(isLesson).map((p) => readLesson(p.number, deps)));
  return lessons.flatMap((l) => l?.open ? [l.lesson] : []).sort((x, y) => x.number - y.number);
}
async function readLesson(number, deps) {
  const github = client(deps), at = `${API2}/repos/${LESSONS_REPO}/pulls/${number}`;
  const [pull, files] = await Promise.all([
    github.getJson(at, deps.signal),
    github.getJson(`${at}/files?per_page=100`, deps.signal)
  ]);
  if (!isLesson(pull)) return null;
  const text = files.length === 1 ? textOf(files[0]) : null;
  const parsed = text === null ? null : parse(text);
  const lesson = {
    number,
    url: pull.html_url,
    headSha: pull.head.sha,
    title: parsed?.title ?? pull.title,
    parts: parsed?.parts ?? [],
    run: parsed?.run ?? null,
    blocked: text === null ? "It changes more than one new lesson file. Look at it on GitHub." : !parsed ? "It is not written as one lesson. Look at it on GitHub." : pull.mergeable === false ? "It conflicts with a newer change. Look at it on GitHub." : null
  };
  return { lesson, open: pull.state === "open", settling: pull.mergeable == null };
}
function textOf({ filename, status, additions, patch }) {
  if (status !== "added" || !FILE.test(filename) || !patch) return null;
  const lines = patch.split("\n").filter((l) => l.startsWith("+")).map((l) => l.slice(1));
  return lines.length === additions ? lines.join("\n") : null;
}
function parse(text) {
  const [head, ...lines] = text.trim().split("\n");
  const title = head?.match(/^### (L-\d+ · .+)$/)?.[1];
  if (!title || lines.some((l) => /^#{1,3} /.test(l))) return null;
  const parts = [];
  for (const line of lines) {
    const part = line.match(/^- \*\*(.+?):\*\* ?(.*)$/);
    if (part) parts.push({ label: part[1], text: part[2] });
    else if (parts.length) parts.at(-1).text += `
${line}`;
    else if (line.trim()) return null;
  }
  const source = parts.find((p) => p.label === "Source");
  const run = source?.text.match(/(?: · )?\brun ([0-9a-f]{12})$/);
  if (source && run) source.text = source.text.slice(0, run.index);
  return { title, run: run?.[1] ?? null, parts: parts.filter((p) => p.text.trim()) };
}
var UNREAD = { state: "refused", error: "GitHub could not be read, so nothing changed. Try again." };
async function current(number, deps) {
  const found = await readLesson(number, deps).catch(() => void 0);
  if (found === void 0) return { stop: UNREAD };
  if (!found) return { stop: { state: "refused", error: "That pull request is not a lesson." } };
  return { found };
}
async function approveLesson(number, sha, deps, pause = 1500) {
  for (let look = 1; ; look++) {
    const { found, stop } = await current(number, deps);
    if (stop) return stop;
    if (found.lesson.blocked) return { state: "refused", error: found.lesson.blocked };
    if (!found.settling || look === 5) break;
    await new Promise((r) => setTimeout(r, pause));
  }
  const result = await mergePull(LESSONS_REPO, number, sha, deps);
  return result.state === "merged" ? { state: "done", mergeSha: result.mergeSha } : result;
}
async function rejectLesson(number, deps) {
  const { found, stop } = await current(number, deps);
  if (stop) return stop;
  const at = `${API2}/repos/${LESSONS_REPO}/pulls/${number}`;
  let status = 0;
  if (found.open) {
    status = await (deps.fetch ?? fetch)(at, {
      method: "PATCH",
      redirect: "error",
      headers: { ...HEADERS, authorization: `Bearer ${deps.mergeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
      signal: deps.signal
    }).then((r) => r.status, () => 0);
  }
  const after = await client(deps).getJson(at, AbortSignal.timeout(1e4)).catch(() => null);
  if (after?.merged) return { state: "refused", error: "It was already approved." };
  if (after?.state === "closed" || !after && status === 200) return { state: "done" };
  if (status === 401) return { state: "refused", error: 'GitHub did not accept your "Koliseum merge" token. It may have expired.' };
  if (status === 403 || status === 404) {
    return { state: "refused", error: 'Your "Koliseum merge" token on GitHub may not close pull requests yet. Give it the Pull requests permission, Read and write.' };
  }
  return { state: "unclear", error: "GitHub did not confirm it. Look at the pull request before trying again." };
}

// src/lessons.ts
var CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS"
};
var SHA = /^[0-9a-f]{40}$/;
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return refuse(405, "POST only");
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return refuse(503, "not configured");
  const authorization = req.headers.get("authorization");
  if (!authorization) return refuse(401, "Sign in first.");
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return refuse(400, "a JSON body is needed");
  const { number, sha, decision } = body;
  const deciding = decision !== void 0;
  if (deciding && !(Number.isSafeInteger(number) && number > 0 && typeof sha === "string" && SHA.test(sha) && (decision === "approve" || decision === "reject"))) return refuse(400, "number, a full commit id and approve or reject are needed");
  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const mergeToken = Deno.env.get("GITHUB_TOKEN_MERGE")?.trim();
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");
  if (deciding && !mergeToken) return refuse(503, "GITHUB_TOKEN_MERGE is not set, so nothing can be decided from here.");
  const deps = { githubToken, signal: AbortSignal.timeout(4e4) };
  const rpc = (name, args, key, as) => fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key, authorization: as, "content-type": "application/json" },
    body: JSON.stringify(args)
  });
  const notAllowed = async (name, answer) => {
    if (answer.status === 401 || answer.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    console.log(`lessons: ${name} ${answer.status} ${(await answer.json().catch(() => ({}))).code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  };
  if (!deciding) {
    const allowed = await rpc("lesson_sources", { runs: [] }, anonKey, authorization);
    if (!allowed.ok) return await notAllowed("lesson_sources", allowed);
    try {
      const lessons = await readLessons(deps);
      const runs = lessons.flatMap((l) => l.run ?? []);
      const known = runs.length ? await rpc("lesson_sources", { runs }, anonKey, authorization) : null;
      const sources = known?.ok ? await known.json() : [];
      return json(200, lessons.map((l) => {
        const { run: _, ...source } = sources.find((s) => s.run === l.run) ?? { run: null };
        return { ...l, source: "project" in source ? source : null };
      }));
    } catch (error) {
      console.log(`lessons: reading: ${error instanceof Error ? error.message : "failed"}`);
      return refuse(502, "The lessons could not be read from GitHub. Try again.");
    }
  }
  const begun = await rpc("begin_lesson", { number, sha, decision }, anonKey, authorization);
  if (!begun.ok) return await notAllowed("begin_lesson", begun);
  const id = await begun.json();
  const write = { ...deps, mergeToken };
  const { mergeSha, ...result } = decision === "approve" ? await approveLesson(number, sha, write) : { ...await rejectLesson(number, write), mergeSha: void 0 };
  console.log(`lessons: ${decision} #${number} ${result.state}`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const saved = await rpc("settle_lesson", { lesson: id, ...result, ...mergeSha ? { merge_sha: mergeSha } : {} }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
    if (saved?.ok) break;
    console.log(`lessons: decision ${id} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
  }
  return json(200, result);
});
var refuse = (status, error) => json(status, { error });
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
