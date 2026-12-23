// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/webhook.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/webhook.ts (or the core jobs and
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
  const failed2 = c.conclusion === "failure" || c.conclusion === "timed_out";
  return {
    source: "github",
    type: "ci.result",
    severity: failed2 ? "critical" : "info",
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

// ../../packages/core/src/adapters/impl/vercel.ts
var API = "https://api.vercel.com";
var PAGE = 100;
var MAX_PAGES = 10;
var DEPLOYMENTS_PER_PROJECT = 5;
var VercelAdapter = class {
  id = "vercel";
  #http;
  #teamQuery;
  constructor(options) {
    this.#http = new HttpClient(options);
    this.#teamQuery = options.teamId ? `&teamId=${encodeURIComponent(options.teamId)}` : "";
  }
  async verify(signal) {
    await this.#http.getJson(`${API}/v2/user`, signal);
    return true;
  }
  async listProjects(signal) {
    const out = [];
    let from;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `${API}/v10/projects?limit=${PAGE}${this.#teamQuery}` + (from === void 0 ? "" : `&from=${from}`);
      const body = await this.#http.getJson(url, signal);
      for (const p of body.projects ?? []) {
        out.push({
          externalId: p.id,
          name: p.name,
          framework: p.framework,
          region: null,
          url: null
        });
      }
      const next = body.pagination?.next;
      if (next === null || next === void 0) break;
      from = next;
    }
    return out;
  }
  /** One request; both the mapped deployments and the error summaries come from it. */
  async #raw(projectExternalId, limit, target, signal) {
    const body = await this.#http.getJson(
      `${API}/v7/deployments?projectId=${encodeURIComponent(projectExternalId)}&limit=${limit}${target}${this.#teamQuery}`,
      signal
    );
    return body.deployments ?? [];
  }
  async listDeployments(projectExternalId, options) {
    const limit = options?.limit ?? DEPLOYMENTS_PER_PROJECT;
    const target = options?.target ? `&target=${options.target}` : "";
    const raw = await this.#raw(projectExternalId, limit, target, options?.signal);
    return raw.map((d) => ({
      externalId: d.uid ?? d.id ?? "",
      projectExternalId,
      state: mapState(d.state ?? d.readyState),
      target: d.target === "production" ? "production" : "preview",
      url: d.url ? `https://${d.url}` : null,
      commitSha: d.meta?.["githubCommitSha"] ?? null,
      createdAt: new Date(d.created).toISOString(),
      readyAt: d.ready ? new Date(d.ready).toISOString() : null
    }));
  }
  /** Names only. Koliseum checks that a variable is present, never its value. */
  async listEnvVarNames(projectExternalId, target, signal) {
    const body = await this.#http.getJson(
      `${API}/v9/projects/${encodeURIComponent(projectExternalId)}/env${this.#teamQuery ? `?${this.#teamQuery.slice(1)}` : ""}`,
      signal
    );
    return (body.envs ?? []).filter((e) => !e.target || e.target.includes(target)).map((e) => e.key);
  }
  toResources(projects, connectionId) {
    return projects.map((p) => ({
      id: "",
      connectionId,
      provider: "vercel",
      externalId: p.externalId,
      name: p.name,
      url: p.url,
      projectId: null,
      hidden: false,
      archived: false,
      lastActivityAt: null
    }));
  }
  async collectEvents(resource, signal) {
    const raw = await this.#raw(resource.externalId, DEPLOYMENTS_PER_PROJECT, "", signal);
    const errorsById = /* @__PURE__ */ new Map();
    for (const d of raw) {
      const key = d.uid ?? d.id ?? "";
      const summary = errorSummary(d);
      if (summary) errorsById.set(key, summary);
    }
    const deployments = raw.map((d) => ({
      externalId: d.uid ?? d.id ?? "",
      state: mapState(d.state ?? d.readyState),
      target: d.target === "production" ? "production" : "preview",
      url: d.url ? `https://${d.url}` : null,
      createdAt: new Date(d.created).toISOString(),
      readyAt: d.ready ? new Date(d.ready).toISOString() : null
    }));
    return deployments.map(
      (d) => deploymentEvent(resource.name, { ...d, reason: errorsById.get(d.externalId) ?? null })
    );
  }
};
function deploymentEvent(project, d) {
  const failed2 = d.state === "error";
  return {
    source: "vercel",
    type: `deployment.${d.state}`,
    severity: failed2 ? "critical" : "info",
    title: failed2 ? `${project} ${d.target} deploy failed: ${d.reason ?? "no reason given"}` : `${project} ${d.target} deploy ${d.state}`,
    url: d.url,
    externalId: `vercel:deployment:${d.externalId}:${d.state}`,
    occurredAt: d.readyAt ?? d.createdAt,
    payload: {
      project,
      target: d.target,
      state: d.state,
      ...d.reason ? { error: d.reason } : {}
    }
  };
}
function errorSummary(d) {
  const parts = [d.errorCode, d.errorMessage].filter(
    (x) => typeof x === "string" && x.length > 0
  );
  if (parts.length === 0) return null;
  const text = parts.join(": ");
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}
function mapState(state) {
  switch ((state ?? "").toUpperCase()) {
    case "BLOCKED":
      return "blocked";
    case "BUILDING":
      return "building";
    case "CANCELED":
      return "canceled";
    case "DELETED":
      return "deleted";
    case "ERROR":
      return "error";
    case "INITIALIZING":
      return "initializing";
    case "QUEUED":
      return "queued";
    case "READY":
      return "ready";
    default:
      return "queued";
  }
}

// ../../packages/core/src/adapters/impl/discord.ts
var MAX_LENGTH = 2e3;
var SUPPRESS_EMBEDS = 1 << 2;
var TIMEOUT_MS = 1e4;
var DiscordNotifier = class {
  #webhookUrl;
  #fetch;
  constructor(options) {
    this.#webhookUrl = options.webhookUrl;
    this.#fetch = options.fetch ?? ((i, init) => globalThis.fetch(i, init));
  }
  async send(notification) {
    const { channel } = notification.target;
    let url;
    try {
      url = await this.#webhookUrl(channel);
    } catch {
      return failed(`could not look up the #${channel} address`);
    }
    if (!url) return failed(`no address saved for #${channel}`);
    const text = [`**${notification.title}**`, notification.body, notification.url].filter(Boolean).join("\n");
    try {
      const response = await this.#fetch(`${url}?wait=true`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}\u2026` : text,
          flags: SUPPRESS_EMBEDS,
          // Text from commits and logs must never ping anyone.
          allowed_mentions: { parse: [] }
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (!response.ok) return failed(`Discord answered ${response.status}`);
      const { id } = await response.json();
      return { delivered: true, externalId: id ?? null, error: null };
    } catch {
      return failed("could not reach Discord");
    }
  }
};
function failed(error) {
  return { delivered: false, externalId: null, error };
}

// ../../packages/core/src/adapters/impl/signature.ts
async function signatureMatches(algorithm, secret, body, presentedHex) {
  const length = algorithm === "SHA-1" ? 40 : 64;
  if (secret.length === 0 || presentedHex.length !== length || !/^[0-9a-f]+$/i.test(presentedHex)) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: algorithm },
    false,
    ["verify"]
  );
  const signature = new Uint8Array(length / 2);
  for (let i = 0; i < signature.length; i++) {
    signature[i] = parseInt(presentedHex.slice(i * 2, i * 2 + 2), 16);
  }
  return await crypto.subtle.verify("HMAC", key, signature, body);
}

// ../../packages/core/src/jobs/compute-health.ts
async function computeHealth(input) {
  const { project, resources, events, connections, store } = input;
  const verdict = decide(resources, events, connections);
  const changed = verdict.health !== project.health || verdict.reason !== project.healthReason;
  if (changed && store) {
    await store.setProjectHealth(project.id, verdict.health, verdict.reason);
  }
  return {
    projectId: project.id,
    health: verdict.health,
    reason: verdict.reason,
    changed
  };
}
var IN_PROGRESS = /* @__PURE__ */ new Set([
  "deployment.queued",
  "deployment.initializing",
  "deployment.building"
]);
function decide(resources, events, connections) {
  const ids = new Set(resources.map((r) => r.id));
  const ordered = [...events].sort(
    (a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)
  );
  const latestDeployByResource = /* @__PURE__ */ new Map();
  for (const event of ordered) {
    if (!event.type.startsWith("deployment.") || IN_PROGRESS.has(event.type)) continue;
    if (event.payload["target"] === "preview") continue;
    const key = String(event.payload["project"] ?? event.type);
    if (!latestDeployByResource.has(key)) latestDeployByResource.set(key, event);
  }
  for (const [, event] of latestDeployByResource) {
    if (event.type === "deployment.error") {
      const detail = event.payload["error"];
      return {
        health: "failing",
        reason: typeof detail === "string" && detail.length > 0 ? `Latest deploy failed: ${detail}` : "Latest deploy failed"
      };
    }
  }
  const latestShaByRepo = /* @__PURE__ */ new Map();
  for (const event of ordered) {
    if (event.type !== "commit.head" && event.type !== "ci.result") continue;
    const repo = String(event.payload["repo"] ?? "");
    const sha = event.payload["sha"];
    if (repo.length > 0 && typeof sha === "string" && sha.length > 0 && !latestShaByRepo.has(repo)) {
      latestShaByRepo.set(repo, sha);
    }
  }
  const seenChecks = /* @__PURE__ */ new Set();
  const ciFailure = ordered.find((e) => {
    if (e.type !== "ci.result") return false;
    if (e.payload["sha"] !== latestShaByRepo.get(String(e.payload["repo"] ?? ""))) return false;
    const suffix = ` ${String(e.payload["conclusion"] ?? "")}`;
    const check = e.title.endsWith(suffix) ? e.title.slice(0, -suffix.length) : e.title;
    if (seenChecks.has(check)) return false;
    seenChecks.add(check);
    return e.severity === "critical";
  });
  if (ciFailure) {
    return { health: "failing", reason: `CI failed: ${ciFailure.title}` };
  }
  const advisorWarning = ordered.find(
    (e) => e.type.startsWith("advisor.") && (e.severity === "warning" || e.severity === "critical")
  );
  if (advisorWarning) {
    return { health: "warning", reason: `Advisor: ${advisorWarning.title}` };
  }
  const broken = connections.filter(
    (c) => c.status === "failing" || c.status === "expired"
  );
  if (broken.length > 0) {
    const names = broken.map((c) => `${c.label} (${c.status})`).join(", ");
    return { health: "warning", reason: `Connection not syncing: ${names}` };
  }
  void ids;
  return { health: "healthy", reason: null };
}

// ../../packages/core/src/jobs/refresh-health.ts
var EVENTS_PER_PROJECT = 50;
async function refreshHealth(store, project, connections, now) {
  const resources = await store.listResourcesForProject(project.id);
  const events = await store.listHealthEventsForProject(project.id, EVENTS_PER_PROJECT);
  const used = new Set(resources.map((r) => r.connectionId));
  return await computeHealth({
    project,
    resources,
    events,
    store,
    now,
    connections: connections.filter((c) => used.has(c.id))
  });
}

// ../../packages/core/src/jobs/automations/actions.ts
var AUTOMATION_ACTIONS = {
  "engine.check": {
    description: "Connections syncing and projects failing",
    channel: "logs",
    run: engineCheck
  }
};
async function engineCheck({ store }) {
  const [connections, projects] = await Promise.all([store.listConnections(), store.listProjects()]);
  const down = connections.filter((c) => c.status !== "ok").map((c) => c.label);
  const failing = projects.filter((p) => p.health === "failing").map((p) => p.name);
  const named = (names) => names.length > 0 ? ` (${names.join(", ")})` : "";
  return {
    summary: `${connections.length - down.length} of ${connections.length} connections syncing` + (down.length > 0 ? `, not syncing: ${down.join(", ")}` : "") + ` \xB7 ${failing.length} of ${projects.length} projects failing${named(failing)}`
  };
}

// ../../packages/core/src/jobs/automations/cron.ts
var MANILA_OFFSET_MS = 8 * 60 * 6e4;
var MINUTE_MS = 6e4;
var LOOK_BACK_MINUTES = 32 * 24 * 60;
var LIMITS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
function lastOccurrence(cron, now) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`"${cron}" is not a five-field schedule`);
  const [minutes, hours, days, months, weekdays] = fields.map((f, i) => allowed(f, i));
  const eitherDay = fields[2] !== "*" && fields[4] !== "*";
  const latest = Math.floor((now.getTime() + MANILA_OFFSET_MS) / MINUTE_MS) * MINUTE_MS;
  for (let i = 0; i <= LOOK_BACK_MINUTES; i++) {
    const at = new Date(latest - i * MINUTE_MS);
    if (!minutes.has(at.getUTCMinutes()) || !hours.has(at.getUTCHours())) continue;
    if (!months.has(at.getUTCMonth() + 1)) continue;
    const day = days.has(at.getUTCDate());
    const weekday = weekdays.has(at.getUTCDay());
    if (eitherDay ? day || weekday : day && weekday) {
      return new Date(at.getTime() - MANILA_OFFSET_MS);
    }
  }
  return null;
}
function allowed(field, index) {
  const [min, max] = LIMITS[index];
  const out = /* @__PURE__ */ new Set();
  for (const part of field.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error(`"${field}" is not a valid schedule field`);
    const step = match[3] === void 0 ? 1 : Number(match[3]);
    const from = match[1] === void 0 ? min : Number(match[1]);
    const to = match[2] !== void 0 ? Number(match[2]) : match[1] === void 0 || match[3] !== void 0 ? max : from;
    if (step < 1 || from < min || to > max || from > to) {
      throw new Error(`"${field}" is out of range`);
    }
    for (let n = from; n <= to; n += step) out.add(n);
  }
  return out;
}

// ../../packages/core/src/jobs/automations/run-automations.ts
var DAY_MS = 24 * 60 * 6e4;
var EVENTS_PER_PASS = 50;
async function runAutomations(input) {
  const { store, now } = input;
  const lines = [];
  for (const automation of await store.listAutomations()) {
    if (!automation.enabled || automation.enabledAt === null) continue;
    try {
      for (const { key, event } of await due(store, automation, automation.enabledAt, now)) {
        const run = await store.startAutomationRun(automation.id, key, event?.projectId ?? null);
        if (run) lines.push(await execute(input, automation, run, event));
      }
    } catch (error) {
      lines.push(`${automation.name}: could not run: ${messageOf(error)}`);
    }
  }
  return lines;
}
function onProbation(automation, now) {
  return automation.probationUntil === null || Date.parse(automation.probationUntil) > now.getTime();
}
async function due(store, automation, enabledAt, now) {
  const { trigger } = automation;
  if (trigger.kind === "schedule") {
    const at = lastOccurrence(trigger.cron, now);
    if (at === null || at.getTime() < Date.parse(enabledAt)) return [];
    return [{ key: `schedule:${at.toISOString()}`, event: null }];
  }
  if (trigger.kind === "event") {
    const since = new Date(Math.max(Date.parse(enabledAt), now.getTime() - DAY_MS)).toISOString();
    const events = await store.listEventsSince(trigger.type, since, EVENTS_PER_PASS);
    return events.filter((e) => Object.entries(trigger.filters).every(([k, v]) => e.payload[k] === v)).reverse().map((event) => ({ key: `event:${event.source}:${event.externalId}`, event }));
  }
  return [];
}
async function execute({ store, notifier, now, actions = AUTOMATION_ACTIONS }, automation, run, event) {
  const action = Object.hasOwn(actions, automation.action) ? actions[automation.action] : void 0;
  let status = "succeeded";
  let result;
  try {
    if (!action) throw new Error(`no job named ${automation.action}`);
    if (automation.gate !== "none") throw new Error(`its ${automation.gate} gate is not built yet`);
    result = await action.run({ automation, event, store, now });
  } catch (error) {
    status = "failed";
    result = { summary: `Failed: ${messageOf(error)}` };
  }
  const probation = onProbation(automation, now);
  if (status === "failed" || probation || automation.notify !== "home") {
    const sent = await notifier.send({
      target: { channel: status === "failed" ? "logs" : action?.channel ?? "logs" },
      severity: status === "failed" ? "critical" : "info",
      title: `${probation ? "PROBATION \xB7 " : ""}${automation.name}`,
      body: result.output ?? result.summary,
      url: null
    });
    if (!sent.delivered) {
      status = "failed";
      result = { ...result, summary: `${result.summary} \xB7 Discord post failed: ${sent.error}` };
    }
  }
  await store.finishRun(run.id, {
    status,
    summary: result.summary,
    output: result.output ?? null
  });
  return `${automation.name}: ${status}: ${result.summary}`;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// ../../packages/core/src/adapters/impl/github-webhook.ts
function githubRepoId(delivery) {
  const id = delivery?.repository?.id;
  return typeof id === "number" ? String(id) : null;
}
function githubWebhookEvent(kind, delivery, repo) {
  const d = delivery;
  const main = d.repository?.default_branch;
  switch (kind) {
    case "push": {
      const c = d.head_commit;
      const branch = d.ref?.startsWith("refs/heads/") ? d.ref.slice("refs/heads/".length) : null;
      if (d.deleted || !c || branch === null) return null;
      const event = headCommitEvent(repo, {
        sha: c.id,
        message: c.message,
        url: c.url,
        at: toIso(c.timestamp)
      });
      if (branch === main) return event;
      return {
        ...event,
        type: "commit.branch",
        title: `${repo.name} (${branch}): ${firstLine(c.message)}`,
        externalId: `github:branch:${repo.externalId}:${branch}:${c.id}`,
        payload: { ...event.payload, branch }
      };
    }
    case "pull_request":
      return d.pull_request ? pullRequestEvent(repo, toPullRequest(d.pull_request)) : null;
    case "workflow_run": {
      const run = d.workflow_run;
      if (!run) return null;
      const onMain = run.head_branch === main && run.head_repository?.id === d.repository?.id;
      return finished(repo, run.head_sha, runToCheck(run), onMain);
    }
    case "status": {
      const s = delivery;
      const onMain = (s.branches ?? []).some((b) => b.name === main);
      return finished(repo, s.sha, statusToCheck({ ...s, updated_at: toIso(s.updated_at) }), onMain);
    }
    default:
      return null;
  }
}
function finished(repo, sha, check, onMain) {
  if (check.conclusion === "pending") return null;
  const event = checkEvent(repo, sha, check);
  if (onMain) return event;
  return {
    ...event,
    type: "ci.branch",
    severity: event.severity === "critical" ? "warning" : "info",
    // Its own id: once merged, the sync must still be able to store the result.
    externalId: event.externalId.replace("github:ci:", "github:ci-branch:")
  };
}
function toIso(at) {
  const time = Date.parse(at);
  return Number.isFinite(time) ? new Date(time).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
}

// ../../packages/core/src/adapters/impl/vercel-webhook.ts
var STATES = {
  "deployment.created": "building",
  "deployment.succeeded": "ready",
  "deployment.error": "error",
  "deployment.canceled": "canceled"
};
function vercelProjectId(delivery) {
  return delivery?.payload?.project?.id ?? null;
}
function vercelWebhookEvent(delivery, project) {
  const d = delivery;
  const state = STATES[d.type ?? ""];
  const deployment = d.payload?.deployment;
  if (!state || !deployment?.id) return null;
  const time = new Date(d.createdAt ?? Number.NaN);
  const at = (Number.isFinite(time.getTime()) ? time : /* @__PURE__ */ new Date()).toISOString();
  return deploymentEvent(project.name, {
    externalId: deployment.id,
    state,
    target: d.payload?.target === "production" ? "production" : "preview",
    url: deployment.url ? `https://${deployment.url.replace(/^https?:\/\//, "")}` : null,
    createdAt: at,
    readyAt: null,
    reason: null
  });
}

// ../../packages/core/src/jobs/receive-webhook.ts
async function receiveWebhook(input) {
  const { provider, kind, delivery, store, now, collect } = input;
  const externalId = provider === "github" ? githubRepoId(delivery) : vercelProjectId(delivery);
  if (externalId === null) return ignored("not about a repo or project");
  const resource = await store.findResource(provider, externalId);
  if (resource === null) return ignored("not a known resource yet; the sync will add it");
  if (resource.hidden) return ignored(`${resource.name} is hidden`);
  let event = provider === "github" ? githubWebhookEvent(kind, delivery, resource) : vercelWebhookEvent(delivery, resource);
  if (event === null) return ignored("nothing to record");
  const connections = await store.listConnections();
  const connection = connections.find((c) => c.id === resource.connectionId);
  if (event.type === "deployment.error" && collect && connection) {
    try {
      const id = event.externalId;
      event = (await collect(resource, connection)).find((e) => e.externalId === id) ?? event;
    } catch {
    }
  }
  if (resource.projectId !== null) {
    event = { ...event, payload: { ...event.payload, projectId: resource.projectId } };
  }
  const added = await store.insertEvents([event], resource.id);
  if (added === 0) return { outcome: "duplicate", detail: event.title };
  if (resource.projectId !== null) {
    const project = (await store.listProjects()).find((p) => p.id === resource.projectId);
    if (project) await refreshHealth(store, project, connections, now).catch(() => void 0);
  }
  return { outcome: "stored", detail: event.title };
}
function ignored(detail) {
  return { outcome: "ignored", detail };
}

// ../../packages/core/src/store/rows.ts
var toConnection = (r) => ({
  id: r.id,
  provider: r.provider,
  label: r.label,
  ownerKind: r.owner_kind,
  clientName: r.client_name,
  secretName: r.secret_name,
  status: r.status,
  expiresAt: r.expires_at,
  lastOkAt: r.last_ok_at
});
var toResource = (r) => ({
  id: r.id,
  connectionId: r.connection_id,
  provider: r.provider,
  externalId: r.external_id,
  name: r.name,
  url: r.url,
  projectId: r.project_id,
  hidden: r.hidden,
  archived: r.archived,
  lastActivityAt: r.last_activity_at
});
var toProject = (r) => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  clientName: r.client_name,
  health: r.health,
  healthReason: r.health_reason,
  pinned: r.pinned
});
var toEvent = (r) => ({
  source: r.source,
  type: r.type,
  severity: r.severity,
  title: r.title,
  url: r.url,
  externalId: r.external_id,
  occurredAt: r.occurred_at,
  payload: r.payload ?? {}
});
var toRun = (r) => ({
  id: r.id,
  taskId: r.task_id,
  projectId: r.project_id,
  kind: r.kind,
  status: r.status,
  source: r.source,
  claudeSessionId: r.claude_session_id,
  automationId: r.automation_id,
  repo: r.repo,
  branch: r.branch,
  headSha: r.head_sha,
  commits: r.commits,
  pushes: r.pushes,
  pullRequests: r.prs ?? [],
  summary: r.summary,
  output: r.output,
  costUsd: r.cost_usd,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  lastSeenAt: r.last_seen_at
});
function toTrigger(r) {
  switch (r.trigger_kind) {
    case "event":
      return { kind: "event", type: r.trigger.type ?? "", filters: r.trigger.filters ?? {} };
    case "schedule":
      return { kind: "schedule", cron: r.trigger.cron ?? "" };
    case "manual":
      return { kind: "manual" };
  }
}
var toAutomation = (r) => ({
  id: r.id,
  name: r.name,
  trigger: toTrigger(r),
  action: r.action,
  gate: r.gate,
  notify: r.notify,
  enabled: r.enabled,
  enabledAt: r.enabled_at,
  probationUntil: r.probation_until
});

// ../../packages/core/src/store/postgrest.ts
var HEALTH_EVENT_TYPES = [
  "commit.head",
  "ci.result",
  "deployment.ready",
  "deployment.error",
  "deployment.canceled",
  "deployment.blocked",
  "deployment.deleted"
];
var PostgrestStore = class {
  #base;
  #key;
  #fetch;
  constructor(options) {
    this.#base = `${options.url.replace(/\/$/, "")}/rest/v1`;
    this.#key = options.serviceKey;
    this.#fetch = options.fetch ?? ((i, init) => globalThis.fetch(i, init));
  }
  async #request(path, init = {}) {
    const { prefer, ...rest } = init;
    const response = await this.#fetch(`${this.#base}${path}`, {
      ...rest,
      headers: {
        apikey: this.#key,
        authorization: `Bearer ${this.#key}`,
        "content-type": "application/json",
        ...prefer ? { prefer } : {},
        ...rest.headers
      }
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `postgrest ${response.status} on ${path.split("?")[0]}: ${body.slice(0, 200)}`
      );
    }
    const countHeader = response.headers.get("content-range");
    const text = await response.text();
    const rows = text.length === 0 ? [] : JSON.parse(text);
    return { rows: Array.isArray(rows) ? rows : [rows], countHeader };
  }
  async getSettings() {
    const { rows } = await this.#request(
      "/settings?select=key,value"
    );
    const out = {};
    for (const row of rows) out[row.key] = row.value;
    return out;
  }
  async listConnections() {
    const { rows } = await this.#request("/connections?select=*");
    return rows.map(toConnection);
  }
  async listResources(connectionId) {
    const { rows } = await this.#request(
      `/resources?select=*&connection_id=eq.${encodeURIComponent(connectionId)}`
    );
    return rows.map(toResource);
  }
  async upsertResources(rows) {
    if (rows.length === 0) return [];
    const body = rows.map((r) => ({
      connection_id: r.connectionId,
      provider: r.provider,
      external_id: r.externalId,
      name: r.name,
      url: r.url,
      archived: r.archived,
      last_activity_at: r.lastActivityAt
    }));
    const { rows: out } = await this.#request(
      "/resources?on_conflict=connection_id,external_id",
      {
        method: "POST",
        body: JSON.stringify(body),
        prefer: "resolution=merge-duplicates,return=representation"
      }
    );
    return out.map(toResource);
  }
  async findResource(provider, externalId) {
    const { rows } = await this.#request(
      `/resources?select=*&provider=eq.${provider}&external_id=eq.${encodeURIComponent(externalId)}&archived=is.false&limit=1`
    );
    return rows[0] ? toResource(rows[0]) : null;
  }
  async archiveResources(resourceIds) {
    if (resourceIds.length === 0) return 0;
    const list = resourceIds.map((id) => `"${id}"`).join(",");
    const { rows } = await this.#request(
      `/resources?id=in.(${list})&select=id`,
      {
        method: "PATCH",
        body: JSON.stringify({ archived: true }),
        prefer: "return=representation"
      }
    );
    return rows.length;
  }
  /**
   * Inserts, ignoring anything that collides on (source, external_id).
   * Returns how many rows were actually added, so a repeat poll reports zero.
   */
  async insertEvents(events, resourceId) {
    if (events.length === 0) return 0;
    const body = events.map((e) => ({
      resource_id: resourceId,
      project_id: e.payload["projectId"] ?? null,
      source: e.source,
      type: e.type,
      severity: e.severity,
      title: e.title,
      url: e.url,
      payload: e.payload,
      external_id: e.externalId,
      occurred_at: e.occurredAt
    }));
    const { rows } = await this.#request(
      "/events?on_conflict=source,external_id&select=id",
      {
        method: "POST",
        body: JSON.stringify(body),
        prefer: "resolution=ignore-duplicates,return=representation"
      }
    );
    return rows.length;
  }
  async saveSyncState(state) {
    await this.#request("/sync_state?on_conflict=connection_id", {
      method: "POST",
      body: JSON.stringify({
        connection_id: state.connectionId,
        last_synced_at: state.lastSyncedAt,
        last_error: state.lastError,
        cursor: state.cursor
      }),
      prefer: "resolution=merge-duplicates,return=minimal"
    });
  }
  async getSyncState(connectionId) {
    const { rows } = await this.#request(
      `/sync_state?select=*&connection_id=eq.${encodeURIComponent(connectionId)}`
    );
    const row = rows[0];
    if (!row) return null;
    return {
      connectionId: row.connection_id,
      lastSyncedAt: row.last_synced_at,
      lastError: row.last_error,
      cursor: row.cursor ?? {}
    };
  }
  async updateConnection(id, patch) {
    const body = { status: patch.status };
    if (patch.lastOkAt !== void 0) body["last_ok_at"] = patch.lastOkAt;
    await this.#request(`/connections?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      prefer: "return=minimal"
    });
  }
  async listProjects() {
    const { rows } = await this.#request("/projects?select=*");
    return rows.map(toProject);
  }
  async listResourcesForProject(projectId) {
    const { rows } = await this.#request(
      `/resources?select=*&project_id=eq.${encodeURIComponent(projectId)}&archived=is.false`
    );
    return rows.map(toResource);
  }
  async listHealthEventsForProject(projectId, limit) {
    const { rows: resourceRows } = await this.#request(
      `/resources?select=id&project_id=eq.${encodeURIComponent(projectId)}`
    );
    const ids = resourceRows.map((r) => r.id);
    if (ids.length === 0) return [];
    const list = ids.map((id) => `"${id}"`).join(",");
    const { rows } = await this.#request(
      `/events?select=*&resource_id=in.(${list})&or=(type.in.(${HEALTH_EVENT_TYPES.join(",")}),type.like.advisor.*)&or=(payload->>target.is.null,payload->>target.neq.preview)&order=occurred_at.desc&limit=${limit}`
    );
    return rows.map(toEvent);
  }
  async markStaleRuns(cutoff) {
    const { rows } = await this.#request(
      `/runs?status=eq.running&last_seen_at=lt.${encodeURIComponent(cutoff)}&select=id`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "stale" }),
        prefer: "return=representation"
      }
    );
    return rows.length;
  }
  async setProjectHealth(projectId, health, reason) {
    await this.#request(`/projects?id=eq.${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        health,
        health_reason: reason,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      }),
      prefer: "return=minimal"
    });
  }
  async listAutomations() {
    const { rows } = await this.#request("/automations?select=*&order=created_at");
    return rows.map(toAutomation);
  }
  async listEventsSince(type, since, limit) {
    const { rows } = await this.#request(
      `/events?select=*,resources(project_id)&type=eq.${encodeURIComponent(type)}&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=${limit}`
    );
    return rows.map((r) => ({ ...toEvent(r), projectId: r.resources?.project_id ?? null }));
  }
  async startAutomationRun(automationId, triggerKey, projectId) {
    const { rows } = await this.#request("/runs?on_conflict=automation_id,trigger_key", {
      method: "POST",
      body: JSON.stringify({
        kind: "automation",
        source: "engine",
        automation_id: automationId,
        trigger_key: triggerKey,
        project_id: projectId
      }),
      prefer: "resolution=ignore-duplicates,return=representation"
    });
    return rows[0] ? toRun(rows[0]) : null;
  }
  async getRun(id) {
    const { rows } = await this.#request(`/runs?select=*&id=eq.${encodeURIComponent(id)}`);
    return rows[0] ? toRun(rows[0]) : null;
  }
  async finishRun(id, result) {
    const at = (/* @__PURE__ */ new Date()).toISOString();
    await this.#request(`/runs?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ ...result, finished_at: at, last_seen_at: at }),
      prefer: "return=minimal"
    });
  }
  /** A Discord channel's webhook address, from Vault. A secret: never log it. */
  async discordWebhookUrl(channel) {
    const { rows } = await this.#request("/rpc/discord_webhook_url", {
      method: "POST",
      body: JSON.stringify({ channel })
    });
    return rows[0] ?? null;
  }
};

// src/webhook.ts
var MAX_BODY_BYTES = 5 * 1024 * 1024;
var LOOKUP_TIMEOUT_MS = 5e3;
var PROVIDERS = {
  github: { secretName: "GITHUB_WEBHOOK_SECRET", header: "x-hub-signature-256", prefix: "sha256=", algorithm: "SHA-256" },
  vercel: { secretName: "VERCEL_WEBHOOK_SECRET", header: "x-vercel-signature", prefix: "", algorithm: "SHA-1" }
};
Deno.serve(async (req) => {
  const provider = new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? "";
  if (provider !== "github" && provider !== "vercel") return json(404, { ok: false, error: "not found" });
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });
  const { secretName, header, prefix, algorithm } = PROVIDERS[provider];
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const secret = Deno.env.get(secretName)?.trim();
  if (!url || !serviceKey || !secret) {
    console.log(`webhook-in: ${provider} refused, ${secret ? "SUPABASE_URL or key" : secretName} not set`);
    return json(503, { ok: false, error: "not configured" });
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return json(413, { ok: false, error: "too large" });
  }
  const body = new Uint8Array(await req.arrayBuffer());
  const presented = req.headers.get(header) ?? "";
  const valid = presented.startsWith(prefix) && await signatureMatches(algorithm, secret, body, presented.slice(prefix.length));
  if (!valid) {
    console.log(`webhook-in: ${provider} rejected, ${presented ? "bad" : "missing"} signature`);
    return json(401, { ok: false, error: "bad signature" });
  }
  let delivery;
  try {
    delivery = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { ok: false, error: "body must be JSON" });
  }
  const kind = req.headers.get("x-github-event") ?? "";
  const store = new PostgrestStore({ url, serviceKey });
  try {
    const result = await receiveWebhook({
      provider,
      kind,
      delivery,
      store,
      now: /* @__PURE__ */ new Date(),
      collect: async (resource, connection) => {
        const token = Deno.env.get(connection.secretName);
        if (!token) return [];
        return await new VercelAdapter({ token }).collectEvents(resource, AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
      }
    });
    console.log(`webhook-in: ${provider} ${kind} ${result.outcome}: ${result.detail}`);
    if (result.outcome === "stored") EdgeRuntime.waitUntil(automate(store));
    return json(200, { ok: true, outcome: result.outcome });
  } catch (error) {
    console.log(`webhook-in: ${provider} ${kind} failed: ${error instanceof Error ? error.message : String(error)}`);
    return json(500, { ok: false, error: "could not store the event" });
  }
});
async function automate(store) {
  try {
    const settings = await store.getSettings();
    if (settings["engine_host"] !== "supabase") return;
    const notifier = new DiscordNotifier({ webhookUrl: (channel) => store.discordWebhookUrl(channel) });
    for (const line of await runAutomations({ store, notifier, now: /* @__PURE__ */ new Date() })) {
      console.log(`webhook-in: automation ${line}`);
    }
  } catch (error) {
    console.log(`webhook-in: automations failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}
