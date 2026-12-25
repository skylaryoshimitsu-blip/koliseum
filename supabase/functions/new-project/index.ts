// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/new-project.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/new-project.ts (or the core jobs and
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

// ../../packages/core/src/agent/new-project.ts
var REPO_OWNER = "skylaryoshimitsu-blip";
var VERCEL = "https://api.vercel.com";
function slugOf(name) {
  const slug = name.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  return slug || null;
}
async function find(url, token, deps, extraHeaders = {}) {
  try {
    return await new HttpClient({ token, fetch: deps.fetch, extraHeaders }).getJson(url, deps.signal);
  } catch (error) {
    if (error instanceof AdapterHttpError && error.status === 404) return null;
    throw error;
  }
}
var findRepo = (slug, deps) => find(`${API}/repos/${REPO_OWNER}/${slug}`, deps.githubToken, deps, HEADERS);
var deployed = async (site, deps) => (await new HttpClient({ token: deps.vercelToken, fetch: deps.fetch }).getJson(`${VERCEL}/v7/deployments?projectId=${site}&limit=1`, deps.signal)).deployments.length > 0;
var findSite = (slug, deps) => find(`${VERCEL}/v9/projects/${slug}`, deps.vercelToken, deps);
async function takenBy(slug, deps) {
  const [repo, site] = await Promise.all([findRepo(slug, deps), findSite(slug, deps)]);
  if (repo) return `You already have a GitHub repo called ${slug}. Pick another name.`;
  return site ? `You already have a Vercel project called ${slug}. Pick another name.` : null;
}
async function post(url, token, body, deps, headers = {}) {
  try {
    const response = await (deps.fetch ?? fetch)(url, {
      method: "POST",
      redirect: "error",
      headers: { ...headers, authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: deps.signal
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}
function vercelSaid(body) {
  const said = body?.error?.message;
  return said ? `Vercel said: ${said.slice(0, 300)}` : "Vercel did not confirm it. Try again.";
}
var REGION = "sin1";
var PUBLIC_PREFIX = "NEXT_PUBLIC_";
var FREE_DATABASES = 2;
var read = (path, deps) => new HttpClient({ token: deps.vercelToken, fetch: deps.fetch }).getJson(VERCEL + path, deps.signal);
var databases = async (deps) => (await read("/v1/storage/stores", deps)).stores.filter((s) => s.product?.slug === "supabase");
async function installation(deps) {
  const list = await read(
    "/v1/integrations/configurations?view=account&installationType=marketplace&integrationIdOrSlug=supabase",
    deps
  );
  return list.find((c) => c.slug === "supabase" && !c.deletedAt)?.id ?? null;
}
var madeAfter = (store, since) => store.createdAt >= Date.parse(since) - 6e4;
async function noDatabase(slug, since, deps) {
  const [all, installed] = await Promise.all([databases(deps), installation(deps)]);
  const same = all.find((s) => s.name === slug);
  if (same) return since && madeAfter(same, since) ? null : `You already have a database called ${slug}. Pick another name.`;
  if (!installed) return "Supabase is not installed in your Vercel account, so no database can be made.";
  const without = "Untick Add a database to create the project without one.";
  if (all.filter((s) => s.billingPlan?.id === "free" && s.status === "available").length >= FREE_DATABASES) {
    return `There is no room for another free database: ${FREE_DATABASES} are active already. ${without}`;
  }
  const { plans } = await read(
    `/v1/integrations/integration/supabase/products/supabase/plans?integrationConfigurationId=${installed}`,
    deps
  );
  const free = plans.find((p) => p.id === "free");
  if (free && !free.disabled) return null;
  return `Vercel does not offer a free database now${free?.disabledReason ? `: ${free.disabledReason.slice(0, 200)}` : "."} ${without}`;
}
async function makeDatabase(slug, since, site, deps) {
  const before = "The repo and the Vercel project are made";
  const look = async () => (await databases(deps)).find((s) => s.name === slug) ?? null;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let store, installed;
  try {
    [store, installed] = await Promise.all([look(), installation(deps)]);
  } catch {
    return { error: `${before}. Vercel could not be read, so the database is not. Try again.` };
  }
  if (!installed) return { error: `${before}, but not the database: Supabase is not installed in your Vercel account.` };
  if (!store) {
    const made = await post(`${VERCEL}/v1/storage/stores/integration/direct`, deps.vercelToken, {
      name: slug,
      integrationConfigurationId: installed,
      integrationProductIdOrSlug: "supabase",
      billingPlanId: "free",
      metadata: { region: REGION, publicEnvVarPrefix: PUBLIC_PREFIX }
    }, deps);
    store = await lookAgain(look());
    if (!store && made.status !== 200) {
      console.log(`new-project: Vercel refused the database, ${made.status} ${JSON.stringify(made.body)?.slice(0, 1e3)}`);
      return { error: `${before}, but not the database. ${vercelSaid(made.body)}` };
    }
  }
  if (store && !madeAfter(store, since)) return { error: `${before}. There is another database called ${slug}, so it was left alone.` };
  for (let i = 0; i < 20 && !(store?.status === "available" && store.externalResourceId); i++) {
    if (store?.status === "error") return { error: `${before}, but Supabase could not set up the database. Look at it in Vercel, under Storage.` };
    await sleep(3e3);
    store = await lookAgain(look()) ?? store;
  }
  if (store?.status !== "available" || !store.externalResourceId) {
    return { databaseId: store?.externalResourceId ?? void 0, error: `${before}. The database is still being set up. Try again in a minute.` };
  }
  const databaseId = store.externalResourceId;
  const connected = (s) => Boolean(s?.projectsMetadata?.some((p) => p.projectId === site));
  if (!connected(store)) {
    const joined = await post(`${VERCEL}/v1/integrations/installations/${installed}/resources/${store.id}/connections`, deps.vercelToken, {
      projectId: site,
      envVarEnvironments: ["production", "preview"],
      makeEnvVarsSensitive: true
    }, deps);
    if (joined.status !== 201 && !connected(await lookAgain(look()))) {
      return { databaseId, error: `${before}, and so is the database, but it is not connected yet. ${vercelSaid(joined.body)}` };
    }
  }
  return { databaseId };
}
var lookAgain = (look) => look.catch(() => null);
async function createProject(slug, since, withDatabase, deps) {
  const full = `${REPO_OWNER}/${slug}`;
  const ours = (r) => r.private && r.full_name === full && Date.parse(r.created_at) >= Date.parse(since) - 6e4;
  let repo;
  try {
    repo = await findRepo(slug, deps);
  } catch {
    return { error: "GitHub could not be read, so nothing was made. Try again." };
  }
  if (!repo) {
    const made = await post(`${API}/user/repos`, deps.createToken, { name: slug, private: true, auto_init: true }, deps, HEADERS);
    repo = made.status === 201 ? made.body : await lookAgain(findRepo(slug, deps));
    if (!repo) {
      if (made.status === 401) return { error: "GitHub did not accept GITHUB_TOKEN_CREATE. It may have expired." };
      if (made.status === 403 || made.status === 404) return { error: "GITHUB_TOKEN_CREATE is not allowed to make repos. Give it the Repository creation permission, Read and write." };
      return { error: `GitHub did not confirm the repo${made.status ? ` (it answered ${made.status})` : ""}. Try again.` };
    }
  }
  if (!ours(repo)) return { error: `There is another GitHub repo at ${full}, so it was left alone.` };
  const githubId = String(repo.id);
  const linked = (p) => p.link?.type === "github" && `${p.link.org}/${p.link.repo}`.toLowerCase() === full.toLowerCase();
  let site;
  try {
    site = await findSite(slug, deps);
  } catch {
    return { githubId, error: "The repo is made. Vercel could not be read, so its project is not. Try again." };
  }
  if (!site) {
    const made = await post(`${VERCEL}/v11/projects`, deps.vercelToken, { name: slug, gitRepository: { type: "github", repo: full } }, deps);
    site = made.status === 200 || made.status === 201 ? made.body : await lookAgain(findSite(slug, deps));
    if (!site) return { githubId, error: `The repo is made, but not the Vercel project. ${vercelSaid(made.body)}` };
  }
  if (!linked(site)) return { githubId, error: `The repo is made. The Vercel project called ${slug} is not connected to it, so it was left alone.` };
  const { databaseId, error } = withDatabase ? await makeDatabase(slug, since, site.id, deps) : {};
  if (error) return { githubId, databaseId, error };
  try {
    if (await deployed(site.id, deps)) return { githubId, vercelId: site.id, databaseId };
  } catch {
    return { githubId, databaseId, error: "The repo and the Vercel project are made. Vercel could not be read, so the first deploy is not. Try again." };
  }
  const first = await post(`${VERCEL}/v13/deployments`, deps.vercelToken, {
    name: slug,
    project: site.id,
    target: "production",
    projectSettings: { framework: null },
    gitSource: { type: "github", repoId: repo.id, ref: repo.default_branch }
  }, deps);
  if (first.status !== 200 && !await deployed(site.id, deps).catch(() => false)) {
    return { githubId, databaseId, error: `The repo and the Vercel project are made, but not the first deploy. ${vercelSaid(first.body)}` };
  }
  return { githubId, vercelId: site.id, databaseId };
}

// src/new-project.ts
var CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS"
};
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
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const about = typeof body?.about === "string" ? body.about.trim() : "";
  const kind = body?.kind;
  if (!name || !about || kind !== "zenyra" && kind !== "personal") return refuse(400, "Give the project a name and say what it should do.");
  if (name.length > 60) return refuse(400, "That name is over 60 characters. Make it shorter.");
  if (about.length > 1e4) return refuse(400, "That description is over 10,000 characters. Make it shorter.");
  const slug = slugOf(name);
  if (!slug) return refuse(400, "The name needs at least one letter or number from A to Z or 0 to 9.");
  const repo = `${REPO_OWNER}/${slug}`;
  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const vercelToken = Deno.env.get("VERCEL_TOKEN_OWN")?.trim();
  const createToken = Deno.env.get("GITHUB_TOKEN_CREATE")?.trim();
  if (!githubToken || !vercelToken) return refuse(503, "GITHUB_TOKEN_OWN or VERCEL_TOKEN_OWN is not set.");
  if (!createToken) return refuse(503, "GITHUB_TOKEN_CREATE is not set, so nothing can be made from here.");
  const deps = { githubToken, vercelToken, signal: AbortSignal.timeout(12e4) };
  const rpc = (fn, args, key, as) => fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, authorization: as, "content-type": "application/json" },
    body: JSON.stringify(args)
  });
  const notAllowed = async (fn, answer) => {
    if (answer.status === 401 || answer.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    const said = await answer.json().catch(() => ({}));
    if (said.code === "P0001" && said.message) return refuse(409, said.message);
    console.log(`new-project: ${fn} ${answer.status} ${said.code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  };
  const checked = await rpc("check_new_project", { name, repo }, anonKey, authorization);
  if (!checked.ok) return await notAllowed("check_new_project", checked);
  const [earlier] = await checked.json();
  const database = body?.database === true || Boolean(earlier?.database_id);
  if (!earlier || database && !earlier.database_id) {
    try {
      const problem = (earlier ? null : await takenBy(slug, deps)) ?? (database ? await noDatabase(slug, earlier?.created_at ?? null, deps) : null);
      if (problem) return refuse(409, problem);
    } catch (error2) {
      console.log(`new-project: checking the name: ${error2 instanceof Error ? error2.message : "failed"}`);
      return refuse(502, "GitHub or Vercel could not be read, so nothing was made. Try again.");
    }
  }
  if (body?.confirm !== true) return json(200, { name, repo, repoMade: earlier?.repo_made ?? false, database });
  const begun = await rpc("begin_new_project", { name, kind, about, repo, with_database: database }, anonKey, authorization);
  if (!begun.ok) return await notAllowed("begin_new_project", begun);
  const row = await begun.json();
  const { githubId, vercelId, databaseId, error } = await createProject(slug, row.created_at, database, { ...deps, createToken });
  console.log(`new-project: ${row.id} repo ${githubId ? "made" : "not made"}, site ${vercelId ? "made" : "not made"}, database ${databaseId ? "made" : database ? "not made" : "not wanted"}`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const saved = await rpc("settle_new_project", {
      made: row.id,
      github_id: githubId ?? null,
      vercel_id: vercelId ?? null,
      error: error ?? null,
      database_id: databaseId ?? null
    }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
    if (saved?.ok) {
      const done = await saved.json();
      return json(200, error ? { state: "stopped", repoMade: done.repo_made, error } : { state: "created", projectId: done.project_id, approvalId: done.approval_id, repo });
    }
    console.log(`new-project: ${row.id} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
  }
  return json(200, {
    state: "stopped",
    repoMade: Boolean(githubId),
    error: error ?? "Everything was made, but Koliseum could not save them. Wait three minutes and try again: nothing is made twice."
  });
});
var refuse = (status, error) => json(status, { error });
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
