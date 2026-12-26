// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/go-live.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/go-live.ts (or the core jobs and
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

// ../../packages/core/src/agent/database-changes.ts
var SUPABASE = "https://api.supabase.com/v1/projects";
var DatabaseError = class extends Error {
};
async function readFile(repo, sha, github, signal) {
  const blob = await github.getJson(`${API2}/repos/${repo}/git/blobs/${sha}`, signal).catch(() => {
    throw new DatabaseError(UNREAD);
  });
  return new TextDecoder().decode(Uint8Array.from(atob(blob.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
}
var UNREAD = "GitHub could not be read. Try again.";
var githubOf = (deps) => new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS });
async function appliedNames(ref, deps) {
  try {
    const list = await new HttpClient({ token: deps.applyToken, fetch: deps.fetch }).getJson(`${SUPABASE}/${ref}/database/migrations`, deps.signal);
    return new Set(list.flatMap((m) => m.name ? [m.name, `${m.version}_${m.name}`] : [m.version]));
  } catch (error) {
    throw new DatabaseError(error instanceof AdapterAuthError ? tokenRefused(error.status, deps.applyTokenName) : "Supabase could not read this database. If it was not used for a week it may be paused.");
  }
}
var tokenRefused = (status, name = "SB_TOKEN_APPLY") => status === 401 ? `Supabase did not accept ${name}. It may have expired.` : `${name} may not change this database. It needs the Migrations permission, Read and write, for the organization the database is in.`;
function deletes(sql) {
  const code = sql.replace(/--.*$/gm, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  return /\bdrop\s+(table|column|schema|database|type|domain|extension|owned|materialized\s+view)\b|\btruncate\b|\bdelete\s+from\b/i.test(code) || /\balter\s+table\b[^;]*\bdrop\s+(?!constraint\b|default\b|not\s+null\b|expression\b|identity\b)/i.test(code);
}
var NOT_APPLIED = "was not applied.";
async function applyOne(ref, change, id, deps) {
  let status = 0, said;
  try {
    const response = await (deps.fetch ?? fetch)(`${SUPABASE}/${ref}/database/migrations`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${deps.applyToken}`, "content-type": "application/json", "idempotency-key": id },
      // As a stream, which can be sent only once: given text, Deno sends it again
      // by itself when a connection it was reusing drops.
      body: new Blob([JSON.stringify({ query: change.sql, name: change.name })]).stream(),
      duplex: "half",
      signal: deps.signal
    });
    if (response.ok) return { state: "applied" };
    status = response.status;
    said = (await response.json().catch(() => null))?.message?.slice(0, 600);
  } catch {
  }
  if (status === 401 || status === 403) return { state: "refused", error: tokenRefused(status, deps.applyTokenName) };
  const after = await appliedNames(ref, { ...deps, signal: AbortSignal.timeout(1e4) }).catch(() => null);
  if (after?.has(change.name)) return { state: "applied" };
  if (status && after) return { state: "refused", error: `${change.name} ${NOT_APPLIED} ${said ? `Supabase said: ${said}` : `Supabase answered ${status}.`}` };
  return { state: "unclear", error: `Supabase did not confirm ${change.name}. Wait three minutes, then look again before you retry.` };
}

// ../../packages/core/src/agent/go-live.ts
var FIRST_LINE = /^\uFEFF?\s*--\s*go live:\s*(before|after|not run)\b/i;
function turnOf(sql) {
  const said = FIRST_LINE.exec(sql)?.[1]?.toLowerCase();
  return said === "before" || said === "after" ? said : said ? "never" : null;
}
var NONE = { sql: [], left: [], problem: null, ask: null };
var PAGE2 = 100;
async function readPlan(target, changedFiles, deps) {
  const { repo, number, database } = target;
  const github = githubOf(deps);
  const no = (problem, ask = null, rest = {}) => ({ ...NONE, ...rest, problem, ask });
  const list = (names) => names.join(", ");
  if (!deps.mergeToken) return no("GITHUB_TOKEN_MERGE is not set, so nothing can be merged from here.");
  const mayMerge = await new HttpClient({ token: deps.mergeToken, fetch: deps.fetch, extraHeaders: HEADERS }).getJson(`${API2}/repos/${repo}`, deps.signal).then(() => true, (e) => {
    if (e.status === 401 || e.status === 403 || e.status === 404) return false;
    throw new DatabaseError(UNREAD);
  });
  if (!mayMerge) return no(`GITHUB_TOKEN_MERGE is not allowed in ${repo}.`);
  const files = [];
  for (let page = 1; files.length < changedFiles; page++) {
    const some = await github.getJson(`${API2}/repos/${repo}/pulls/${number}/files?per_page=${PAGE2}&page=${page}`, deps.signal).catch(() => {
      throw new DatabaseError(UNREAD);
    });
    files.push(...some);
    if (some.length < PAGE2) break;
  }
  if (files.length < changedFiles) return no("It changes more files than GitHub lists, so Koliseum cannot see all of its SQL.");
  const sqlFiles = files.filter((f) => /\.sql$/i.test(f.filename)).sort((a, b) => a.filename < b.filename ? -1 : 1);
  const read = await Promise.all(sqlFiles.filter((f) => f.status === "added").map(async (f) => {
    const sql2 = await readFile(repo, f.sha, github, deps.signal);
    return { path: f.filename, name: f.filename.split("/").pop().replace(/\.sql$/i, ""), sha: f.sha, sql: sql2, turn: turnOf(sql2) };
  }));
  const left = [
    ...read.filter((f) => f.turn === "never").map((f) => f.path),
    ...sqlFiles.filter((f) => f.status !== "added").map((f) => f.filename)
  ];
  const silent = read.filter((f) => f.turn === null).map((f) => f.path);
  if (silent.length > 0) {
    return no(
      `The agent did not say when this SQL runs: ${list(silent)}.`,
      `Say when each of these SQL files runs, in its first line, and change nothing else: ${list(silent)}. Use "-- Go live: before the merge", "-- Go live: after the merge" or "-- Go live: not run".`,
      { left }
    );
  }
  const runs = read.flatMap(({ turn, ...f }) => turn === "before" || turn === "after" ? [{ ...f, when: turn }] : []).sort((a, b) => Number(a.when === "after") - Number(b.when === "after"));
  const plan = (applied) => runs.map(({ name, sha, sql: sql2, when }) => ({ name, sha, sql: sql2, when, deletes: deletes(sql2), applied: applied.has(name) }));
  if (runs.length === 0) return { ...NONE, left };
  const twice = runs.filter((f, i) => runs.some((o, j) => j !== i && o.name === f.name)).map((f) => f.path);
  if (twice.length > 0) {
    return no(`These SQL files share a name: ${list(twice)}.`, `Give each of these SQL files its own name: ${list(twice)}.`, { sql: plan(/* @__PURE__ */ new Set()), left });
  }
  if ("problem" in database) return no(database.problem, null, { sql: plan(/* @__PURE__ */ new Set()), left });
  if (!deps.applyToken) return no(`Koliseum has no key for this database yet. It needs ${database.key}.`, null, { sql: plan(/* @__PURE__ */ new Set()), left });
  let history;
  try {
    history = await appliedNames(database.id, { applyToken: deps.applyToken, applyTokenName: database.key, fetch: deps.fetch, signal: deps.signal });
  } catch (error) {
    if (error instanceof DatabaseError) return no(error.message, null, { sql: plan(/* @__PURE__ */ new Set()), left });
    throw error;
  }
  const sql = plan(history);
  const edited = sql.filter((f) => f.applied && target.applied.some((a) => a.name === f.name && a.sha !== f.sha)).map((f) => f.name);
  if (edited.length > 0) {
    return no(
      `This SQL already ran and was changed since: ${list(edited)}.`,
      `This SQL already ran on the live database, so a change to it does nothing: ${list(edited)}. Put the file back as it was, and put the change in a new file.`,
      { sql, left }
    );
  }
  return { sql, left, problem: null, ask: null };
}
function samePlan(plan, shown) {
  const now = plan.sql.filter((f) => !f.applied);
  return now.length === shown.length && now.every((f, i) => f.name === shown[i].name && f.sha === shown[i].sha);
}
var WORK_MS = 45e3;
var SQL_MS = 6e4;
var CHECKS_MS = 15 * 6e4;
var DEPLOY_MS = 40 * 6e4;
var LOOK_MS = 1e4;
async function runGoLive(job, deps) {
  const { repo, number } = job;
  const now = deps.now ?? Date.now, wait = deps.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const began = now();
  let step = job.step, since = Date.parse(job.step_at);
  const stop = (error) => deps.save({ state: "stopped", error });
  const move = async (to) => {
    await deps.save({ step: to });
    step = to;
    since = now();
  };
  while (now() - began < WORK_MS) {
    const pull = await readPull(repo, number, { ...deps, signal: AbortSignal.timeout(2e4) }).catch(() => null);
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
        const result = await mergePull(repo, number, job.head_sha, { ...deps, signal: AbortSignal.timeout(4e4) });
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
async function runSql(job, turn, deps, tired) {
  const files = job.files.filter((f) => f.when === turn);
  if (files.length === 0) return null;
  if (!job.same_database || !job.database_id) return "The project's database is not the one it was when you tapped.";
  if (!deps.applyToken) return `Koliseum has no key for this database. It needs ${deps.applyTokenName}.`;
  const github = githubOf(deps);
  const apply = { applyToken: deps.applyToken, applyTokenName: deps.applyTokenName, fetch: deps.fetch };
  try {
    const history = await appliedNames(job.database_id, { ...apply, signal: AbortSignal.timeout(2e4) });
    for (const file of files) {
      const open = job.changes.filter((c) => c.name === file.name && (c.state === "applying" || c.state === "unclear"));
      if (history.has(file.name)) {
        for (const c of open) await deps.settleChange(c.id, "applied");
        continue;
      }
      const lost = open.find((c) => c.state === "applying");
      if (lost) {
        const error2 = `Koliseum lost touch while ${file.name} was running, and the database does not have it.`;
        await deps.settleChange(lost.id, "unclear", error2);
        return error2;
      }
      if (tired()) return "later";
      const sql = await readFile(job.repo, file.sha, github, AbortSignal.timeout(2e4));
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

// src/go-live.ts
var CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS"
};
var UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
var SHA = /^[0-9a-f]{40}$/;
var KEY = /^SB_TOKEN_([A-Z0-9_]+_)?APPLY$/;
var env = (name) => Deno.env.get(name)?.trim() || void 0;
var keyOf = (name) => name && KEY.test(name) ? env(name) : void 0;
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return refuse(405, "POST only");
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return refuse(503, "not configured");
  const githubToken = env("GITHUB_TOKEN_OWN"), mergeToken = env("GITHUB_TOKEN_MERGE"), vercelToken = env("VERCEL_TOKEN_OWN");
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");
  const rpc = (name, args, key = serviceKey, as = `Bearer ${serviceKey}`) => fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key, authorization: as, "content-type": "application/json" },
    body: JSON.stringify(args)
  });
  const ask = async (name, args) => {
    const answer = await rpc(name, args);
    if (!answer.ok) throw new Error(`${name} ${answer.status}`);
    return answer.status === 204 ? null : await answer.json().catch(() => null);
  };
  const keep = async (name, args) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return void await ask(name, args);
      } catch (error) {
        if (attempt === 3) throw error;
      }
    }
  };
  const body = await req.json().catch(() => null);
  const secret = req.headers.get("x-engine-secret");
  if (secret !== null) {
    const matches = await rpc("engine_tick_secret_matches", { candidate: secret });
    if (!matches.ok || await matches.json() !== true) return refuse(401, "bad x-engine-secret");
    const id = body?.go_live;
    if (typeof id !== "string" || !UUID.test(id)) return refuse(400, "go_live is missing");
    const job = await ask("claim_go_live", { go_live: id });
    if (!job) return json(200, { nothing: true });
    const work = runGoLive(job, {
      githubToken,
      vercelToken,
      mergeToken: mergeToken ?? "",
      applyToken: keyOf(job.key),
      applyTokenName: job.key ?? void 0,
      save: async (now) => {
        await keep("save_go_live", { go_live: id, ...now });
        console.log(`go-live: ${id} ${now.state ?? now.step ?? "goes on later"}`);
      },
      beginChange: (name, file_sha, sql) => ask("begin_go_live_change", { go_live: id, name, file_sha, sql }),
      settleChange: (change, state, error) => keep("settle_database_change", { change, state, error: error ?? null }),
      beginMerge: () => ask("begin_go_live_merge", { go_live: id }),
      settleMerge: (merge, result) => keep("settle_merge", {
        merge,
        ...result.state === "merged" ? { state: result.state, merge_sha: result.mergeSha } : result
      })
      // Whatever broke, the database hands it back in a few minutes.
    }).catch((error) => console.log(`go-live: ${id}: ${error instanceof Error ? error.message : "failed"}`));
    EdgeRuntime.waitUntil(work);
    return json(202, { started: true });
  }
  const authorization = req.headers.get("authorization");
  if (!authorization) return refuse(401, "Sign in first.");
  if (typeof body?.approval !== "string" || typeof body.url !== "string") return refuse(400, "approval and url are needed");
  const target = { approval: body.approval, url: body.url }, start = body.start;
  const shown = start?.files;
  if (start && (typeof start.sha !== "string" || !SHA.test(start.sha) || !Array.isArray(shown) || shown.some((f) => typeof f?.name !== "string" || typeof f.sha !== "string") || !(start.at == null || typeof start.at === "string" && !Number.isNaN(Date.parse(start.at))))) {
    return refuse(400, "start needs sha, files and at");
  }
  const asOwner = async (name, args) => {
    const answer = await rpc(name, args, anonKey, authorization);
    if (answer.ok) return await answer.json();
    const { code, message } = await answer.json().catch(() => ({}));
    if (code === "P0001") return refuse(409, message ?? "That is not allowed.");
    if (answer.status === 401 || answer.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    console.log(`go-live: ${name} ${answer.status} ${code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  };
  const found = await asOwner("task_go_live", target);
  if (found instanceof Response) return found;
  const { run, ...where } = found;
  try {
    const signal = AbortSignal.timeout(4e4);
    const pull = await readPull(where.repo, where.number, { githubToken, vercelToken, signal });
    const plan = pull.state !== "open" ? null : await readPlan(where, pull.changedFiles, {
      githubToken,
      mergeToken,
      applyToken: "key" in where.database ? keyOf(where.database.key) : void 0,
      signal
    });
    if (!start) return json(200, { pull, plan, run });
    const why = !plan ? "It is not open any more." : pull.headSha !== start.sha || !samePlan(plan, shown) ? "It changed after you opened this. Look at it again." : plan.problem ?? pull.blocked ?? pull.waiting;
    if (why) return refuse(409, why);
    const id = await asOwner("begin_go_live", {
      ...target,
      sha: start.sha,
      at: start.at ?? null,
      files: plan.sql.filter((f) => !f.applied).map(({ name, sha, when }) => ({ name, sha, when }))
    });
    return id instanceof Response ? id : json(200, { id });
  } catch (error) {
    if (error instanceof DatabaseError) return refuse(502, error.message);
    console.log(`go-live: reading ${where.repo}#${where.number}: ${error instanceof Error ? error.message : "failed"}`);
    return refuse(502, "GitHub could not be read. Try again.");
  }
});
var refuse = (status, error) => json(status, { error });
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
