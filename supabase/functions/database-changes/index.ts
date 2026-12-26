// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/database-changes.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/database-changes.ts (or the core jobs and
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

// ../../packages/core/src/agent/pull-request.ts
var API = "https://api.github.com";
var HEADERS = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "koliseum-engine"
};

// ../../packages/core/src/agent/database-changes.ts
var SUPABASE = "https://api.supabase.com/v1/projects";
var DatabaseError = class extends Error {
};
async function readChanges(target, deps) {
  const [files, history] = await Promise.all([migrationFiles(target.repo, deps), appliedNames(target.database_id, deps)]);
  const github = githubOf(deps);
  const waiting = await Promise.all(files.filter((f) => !history.has(f.name)).map(async ({ name, sha }) => {
    const sql = await readFile(target.repo, sha, github, deps.signal);
    return { name, sha, sql, deletes: deletes(sql) };
  }));
  return {
    waiting,
    applied: files.filter((f) => history.has(f.name)).map((f) => f.name),
    edited: files.filter((f) => history.has(f.name) && target.applied.some((a) => a.name === f.name && a.sha !== f.sha)).map((f) => f.name)
  };
}
async function readFile(repo, sha, github, signal) {
  const blob = await github.getJson(`${API}/repos/${repo}/git/blobs/${sha}`, signal).catch(() => {
    throw new DatabaseError(UNREAD);
  });
  return new TextDecoder().decode(Uint8Array.from(atob(blob.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
}
var UNREAD = "GitHub could not be read. Try again.";
var githubOf = (deps) => new HttpClient({ token: deps.githubToken, fetch: deps.fetch, extraHeaders: HEADERS });
async function migrationFiles(repo, deps) {
  try {
    const list = await githubOf(deps).getJson(
      `${API}/repos/${repo}/contents/supabase/migrations`,
      deps.signal
    );
    return list.filter((f) => f.type === "file" && f.name.endsWith(".sql")).map((f) => ({ name: f.name.slice(0, -4), sha: f.sha })).sort((a, b) => a.name < b.name ? -1 : 1);
  } catch (error) {
    if (error instanceof AdapterHttpError && error.status === 404) return [];
    throw new DatabaseError(UNREAD);
  }
}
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
async function applyChanges(target, shown, deps) {
  const applied = [];
  try {
    const { waiting } = await readChanges(target, deps);
    if (waiting.length !== shown.length || waiting.some((w, i) => w.name !== shown[i].name || w.sha !== shown[i].sha)) {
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

// src/database-changes.ts
var CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS"
};
var UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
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
  if (typeof body?.approval !== "string" || !UUID.test(body.approval)) return refuse(400, "approval is needed");
  const { approval, apply } = body;
  if (apply !== void 0 && !isShown(apply)) return refuse(400, "apply must list the changes that were shown");
  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const applyToken = Deno.env.get("SB_TOKEN_APPLY")?.trim();
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");
  if (!applyToken) return refuse(503, "SB_TOKEN_APPLY is not set, so database changes cannot be read or applied.");
  const deps = { githubToken, applyToken, signal: AbortSignal.timeout(12e4) };
  const rpc = (name, args, key, as) => fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key, authorization: as, "content-type": "application/json" },
    body: JSON.stringify(args)
  });
  const found = await rpc("task_database", { approval }, anonKey, authorization);
  if (found.status === 401 || found.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
  if (!found.ok) {
    console.log(`database-changes: task_database ${found.status}`);
    return refuse(500, "That did not go through. Try again.");
  }
  const target = await found.json();
  if (!target) return refuse(409, "Koliseum did not make a database for this project.");
  if (new URL(url).hostname.split(".")[0] === target.database_id) return refuse(409, "Koliseum does not change its own database from here.");
  try {
    if (apply === void 0) return json(200, await readChanges(target, deps));
    const result = await applyChanges(target, apply, {
      ...deps,
      begin: async (change) => {
        const begun = await rpc("begin_database_change", { approval, name: change.name, file_sha: change.sha, sql: change.sql }, anonKey, authorization);
        if (begun.ok) return await begun.json();
        const { code, message } = await begun.json().catch(() => ({}));
        console.log(`database-changes: begin_database_change ${begun.status} ${code ?? ""}`);
        throw new DatabaseError(code === "P0001" && message ? message : begun.status === 401 || begun.status === 403 ? "Your sign-in has expired. Sign in again." : "Koliseum could not record it, so it was not applied. Try again.");
      },
      settle: async (change, state, error) => {
        for (let attempt = 1; attempt <= 3; attempt++) {
          const saved = await rpc("settle_database_change", { change, state, error: error ?? null }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
          if (saved?.ok) return;
          console.log(`database-changes: ${change} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
        }
      }
    });
    console.log(`database-changes: ${target.database_id} ${result.applied.length} of ${apply.length} applied`);
    return json(200, result);
  } catch (error) {
    if (error instanceof DatabaseError) return refuse(502, error.message);
    console.log(`database-changes: ${error instanceof Error ? error.message : "failed"}`);
    return refuse(500, "That did not go through. Look again before you retry.");
  }
});
function isShown(value) {
  return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v?.name === "string" && typeof v?.sha === "string");
}
var refuse = (status, error) => json(status, { error });
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
