// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/main.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/main.ts (or the core jobs and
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
var API2 = "https://api.vercel.com";
var PAGE2 = 100;
var MAX_PAGES2 = 10;
var DEPLOYMENTS_PER_PROJECT = 5;
var LOG_EVENTS = 500;
var VercelAdapter = class {
  id = "vercel";
  #http;
  #teamQuery;
  constructor(options) {
    this.#http = new HttpClient(options);
    this.#teamQuery = options.teamId ? `&teamId=${encodeURIComponent(options.teamId)}` : "";
  }
  async verify(signal) {
    await this.#http.getJson(`${API2}/v2/user`, signal);
    return true;
  }
  async listProjects(signal) {
    const out = [];
    let from;
    for (let page = 0; page < MAX_PAGES2; page++) {
      const url = `${API2}/v10/projects?limit=${PAGE2}${this.#teamQuery}` + (from === void 0 ? "" : `&from=${from}`);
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
      `${API2}/v7/deployments?projectId=${encodeURIComponent(projectExternalId)}&limit=${limit}${target}${this.#teamQuery}`,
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
  async getDeployment(externalId, signal) {
    const d = await this.#http.getJson(
      `${API2}/v13/deployments/${encodeURIComponent(externalId)}${this.#teamQuery.replace("&", "?")}`,
      signal
    );
    return {
      errorMessage: errorSummary(d),
      branch: d.meta?.["githubCommitRef"] ?? null,
      commitMessage: d.meta?.["githubCommitMessage"] ?? null,
      inspectorUrl: d.inspectorUrl ?? null
    };
  }
  async getBuildLog(externalId, signal) {
    const events = await this.#http.getJson(
      `${API2}/v3/deployments/${encodeURIComponent(externalId)}/events?direction=backward&follow=0&limit=${LOG_EVENTS}${this.#teamQuery}`,
      signal
    );
    return events.map((e) => e.text ?? e.payload?.text ?? "").reverse();
  }
  /** Names only. Koliseum checks that a variable is present, never its value. */
  async listEnvVarNames(projectExternalId, target, signal) {
    const body = await this.#http.getJson(
      `${API2}/v9/projects/${encodeURIComponent(projectExternalId)}/env${this.#teamQuery ? `?${this.#teamQuery.slice(1)}` : ""}`,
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

// ../../packages/core/src/adapters/impl/supabase.ts
var API3 = "https://api.supabase.com";
var SupabaseAdapter = class {
  id = "supabase";
  #http;
  constructor(options) {
    this.#http = new HttpClient(options);
  }
  async verify(signal) {
    await this.#http.getJson(`${API3}/v1/projects`, signal);
    return true;
  }
  async listProjects(signal) {
    const projects = await this.#http.getJson(`${API3}/v1/projects`, signal);
    return (projects ?? []).map((p) => ({
      externalId: p.ref,
      name: p.name,
      region: p.region,
      status: mapStatus(p.status),
      postgresVersion: p.database?.version ?? null,
      createdAt: p.created_at
    }));
  }
  /**
   * Not available on the Management API for an arbitrary project, and Phase 1
   * has no need of it. Returns empty rather than pretending.
   */
  async listMigrations(_projectExternalId, _signal) {
    return [];
  }
  async getAdvisors(projectExternalId, signal) {
    const out = [];
    for (const kind of ["security", "performance"]) {
      const body = await this.#http.getJson(
        `${API3}/v1/projects/${encodeURIComponent(projectExternalId)}/advisors/${kind}`,
        signal
      );
      for (const lint of body.lints ?? []) {
        out.push({
          key: `${kind}:${lint.cache_key ?? `${lint.name}:${lint.detail ?? ""}`}`,
          level: mapLevel(lint.level),
          category: kind,
          title: lint.title,
          detail: lint.detail ?? lint.description ?? "",
          remediationUrl: lint.remediation ?? null
        });
      }
    }
    return out;
  }
  toResources(projects, connectionId) {
    return projects.map((p) => ({
      id: "",
      connectionId,
      provider: "supabase",
      externalId: p.externalId,
      name: p.name,
      url: `https://supabase.com/dashboard/project/${p.externalId}`,
      projectId: null,
      hidden: false,
      archived: p.status === "removed",
      lastActivityAt: null
    }));
  }
  /** Advisor warnings are not events: the nightly database check tracks them. */
  async collectEvents(resource, signal) {
    const events = [];
    const projects = await this.listProjects(signal);
    const self = projects.find((p) => p.externalId === resource.externalId);
    if (self && self.status !== "active_healthy") {
      events.push({
        source: "supabase",
        type: "project.status",
        severity: self.status === "inactive" ? "warning" : "critical",
        title: `${resource.name} is ${self.status.replace(/_/g, " ")}`,
        url: resource.url,
        externalId: `supabase:status:${resource.externalId}:${self.status}`,
        occurredAt: (/* @__PURE__ */ new Date()).toISOString(),
        payload: { project: resource.name, status: self.status }
      });
    }
    return events;
  }
};
function mapLevel(level) {
  switch (level) {
    case "ERROR":
      return "error";
    case "WARN":
      return "warning";
    default:
      return "info";
  }
}
function mapStatus(status) {
  const lower = status.toLowerCase();
  const known = [
    "active_healthy",
    "active_unhealthy",
    "coming_up",
    "going_down",
    "inactive",
    "init_failed",
    "pause_failed",
    "pausing",
    "promoting",
    "removed",
    "resizing",
    "restarting",
    "restore_failed",
    "restoring",
    "rightsizing",
    "unknown",
    "upgrading"
  ];
  return known.includes(lower) ? lower : "unknown";
}

// ../../packages/core/src/adapters/impl/discord.ts
var MAX_LENGTH = 2e3;
var SUPPRESS_EMBEDS = 1 << 2;
var TIMEOUT_MS = 1e4;
var API4 = "https://discord.com/api/v10";
var DiscordNotifier = class {
  #webhookUrl;
  #bot;
  #fetch;
  constructor(options) {
    this.#webhookUrl = options.webhookUrl;
    this.#bot = options.bot;
    this.#fetch = options.fetch ?? ((i, init) => globalThis.fetch(i, init));
  }
  async send(notification) {
    const { channel } = notification.target;
    const { button } = notification;
    let url;
    let headers = {};
    try {
      if (button) {
        const bot = await this.#bot?.();
        url = bot ? `${API4}/channels/${bot.channelId}/messages` : null;
        if (bot) headers = { authorization: `Bot ${bot.token}` };
      } else {
        const webhook = await this.#webhookUrl(channel);
        url = webhook && `${webhook}?wait=true`;
      }
    } catch {
      return failed(`could not look up the #${channel} address`);
    }
    if (!url) return failed(button ? "the bot is not set up" : `no address saved for #${channel}`);
    const text = [`**${notification.title}**`, notification.body, notification.url].filter(Boolean).join("\n");
    const message = JSON.stringify({
      content: text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}\u2026` : text,
      flags: SUPPRESS_EMBEDS,
      // Text from commits and logs must never ping anyone.
      allowed_mentions: { parse: [] },
      ...button ? {
        components: [{ type: 1, components: [{ type: 2, style: 1, label: button.label, custom_id: button.id }] }]
      } : {}
    });
    try {
      const response = await this.#fetch(url, {
        method: "POST",
        ...notification.file ? { headers, body: withFile(message, notification.file) } : { headers: { ...headers, "content-type": "application/json" }, body: message },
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
function withFile(message, file) {
  const form = new FormData();
  form.append("payload_json", message);
  form.append("files[0]", new Blob([file.bytes], { type: file.type }), file.name);
  return form;
}
function failed(error) {
  return { delivered: false, externalId: null, error };
}

// ../../packages/core/src/store/rows.ts
var toConnection = (r) => ({
  id: r.id,
  provider: r.provider,
  label: r.label,
  ownerKind: r.owner_kind,
  clientName: r.client_name,
  owners: r.owners ?? null,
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
var toApproval = (r) => ({
  id: r.id,
  runId: r.run_id,
  gateType: r.gate_type,
  title: r.title,
  detail: r.detail,
  decision: r.decision,
  decidedFrom: r.decided_from,
  decidedAt: r.decided_at,
  createdAt: r.created_at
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
  agentSeconds: r.agent_seconds,
  handsOnSeconds: r.hands_on_seconds,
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
var toDatabaseWarning = (r) => ({
  id: r.id,
  resourceId: r.resource_id,
  key: r.key,
  category: r.category,
  severity: r.severity,
  title: r.title,
  newAt: r.new_at,
  checkedAt: r.checked_at,
  safeAt: r.safe_at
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
      `/events?select=*&resource_id=in.(${list})&type=in.(${HEALTH_EVENT_TYPES.join(",")})&or=(payload->>target.is.null,payload->>target.neq.preview)&order=occurred_at.desc&limit=${limit}`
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
  async listRunningSessions() {
    const { rows } = await this.#request("/runs?select=*&kind=eq.agent_session&status=eq.running");
    return rows.map(toRun);
  }
  async listPendingApprovals() {
    const { rows } = await this.#request(
      "/approvals?select=*&decision=eq.pending&order=created_at"
    );
    return rows.map(toApproval);
  }
  async getRun(id) {
    const { rows } = await this.#request(`/runs?select=*&id=eq.${encodeURIComponent(id)}`);
    return rows[0] ? toRun(rows[0]) : null;
  }
  async listFinishedSessions(since) {
    const { rows: ended } = await this.#request(
      `/runs?select=claude_session_id&kind=eq.agent_session&finished_at=gte.${encodeURIComponent(since)}`
    );
    const ids = [...new Set(ended.map((r) => r.claude_session_id))];
    if (ids.length === 0) return [];
    const list = ids.map((id) => encodeURIComponent(`"${id}"`)).join(",");
    const { rows } = await this.#request(
      `/runs?select=*&claude_session_id=in.(${list})&order=started_at`
    );
    return rows.map(toRun);
  }
  async listDatabaseWarnings(resourceId) {
    const { rows } = await this.#request(
      `/database_warnings?select=*&resource_id=eq.${encodeURIComponent(resourceId)}`
    );
    return rows.map(toDatabaseWarning);
  }
  async listDatabaseWarningsForProject(projectId) {
    const { rows } = await this.#request(
      `/database_warnings?select=*,resources!inner(project_id)&resources.project_id=eq.${encodeURIComponent(projectId)}&resources.archived=is.false&resources.hidden=is.false&order=severity,title`
    );
    return rows.map(toDatabaseWarning);
  }
  async replaceDatabaseWarnings(resourceId, warnings, checkedAt) {
    if (warnings.length > 0) {
      await this.#request("/database_warnings?on_conflict=resource_id,key", {
        method: "POST",
        body: JSON.stringify(warnings.map((w) => ({
          resource_id: resourceId,
          key: w.key,
          category: w.category,
          severity: w.severity,
          title: w.title,
          new_at: w.newAt,
          checked_at: checkedAt
        }))),
        prefer: "resolution=merge-duplicates,return=minimal"
      });
    }
    const gone = encodeURIComponent(`(checked_at.is.null,checked_at.lt."${checkedAt}")`);
    await this.#request(
      `/database_warnings?resource_id=eq.${encodeURIComponent(resourceId)}&or=${gone}`,
      { method: "DELETE", prefer: "return=minimal" }
    );
  }
  async saveTask(task) {
    const { rows } = await this.#request("/tasks?on_conflict=source_key&select=id", {
      method: "POST",
      body: JSON.stringify({
        source_key: task.sourceKey,
        project_id: task.projectId,
        title: task.title,
        spec: task.spec
      }),
      prefer: "resolution=merge-duplicates,return=representation"
    });
    return rows[0].id;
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
  /** The bot's token, from Vault, and its channel. A secret: never log it. */
  async discordBot() {
    const { rows } = await this.#request(
      "/rpc/discord_bot",
      { method: "POST", body: "{}" }
    );
    const { token, channel_id: channelId } = rows[0] ?? {};
    return token && channelId ? { token, channelId } : null;
  }
};

// ../../packages/core/src/jobs/sync-project.ts
var DAY_MS = 24 * 60 * 60 * 1e3;
async function syncProject(input) {
  const { connection, adapter, store, quietAfterDays, now, signal } = input;
  const result = {
    connectionId: connection.id,
    label: connection.label,
    discovered: 0,
    archived: 0,
    detailed: 0,
    skippedQuiet: 0,
    eventsInserted: 0,
    status: "ok",
    error: null,
    warnings: []
  };
  const previous = await safe(() => store.getSyncState(connection.id), null);
  const cursor = { ...previous?.cursor ?? {} };
  const detailedAt = {
    ...cursor.detailedAt ?? {}
  };
  try {
    const discovered = await discover(adapter, connection.id, signal);
    result.discovered = discovered.length;
    const known = await store.listResources(connection.id);
    const stored = discovered.length > 0 ? await store.upsertResources(discovered) : [];
    const seen = new Set(discovered.map((r) => r.externalId));
    const vanished = known.filter((r) => !r.archived && !seen.has(r.externalId));
    if (vanished.length > 0) {
      result.archived = await store.archiveResources(vanished.map((r) => r.id));
    }
    const live = (stored.length > 0 ? stored : known).filter(
      (r) => !r.archived && !r.hidden
    );
    for (const resource of live) {
      if (!shouldDetail(resource, detailedAt[resource.externalId], quietAfterDays, now)) {
        result.skippedQuiet += 1;
        continue;
      }
      try {
        const events = await adapter.collectEvents(resource, signal);
        result.detailed += 1;
        detailedAt[resource.externalId] = now.toISOString();
        if (events.length > 0) {
          result.eventsInserted += await store.insertEvents(
            stamp(events, resource),
            resource.id
          );
        }
      } catch (error) {
        if (error instanceof AdapterAuthError) throw error;
        result.warnings.push(`${resource.name}: ${messageOf(error)}`);
      }
    }
    await store.updateConnection(connection.id, {
      status: "ok",
      lastOkAt: now.toISOString()
    });
    result.status = "ok";
  } catch (error) {
    result.status = error instanceof AdapterAuthError ? expiredOrFailing(connection, now) : "failing";
    result.error = messageOf(error);
    await safe(
      () => store.updateConnection(connection.id, { status: result.status }),
      void 0
    );
  }
  cursor.detailedAt = detailedAt;
  await safe(
    () => store.saveSyncState({
      connectionId: connection.id,
      lastSyncedAt: now.toISOString(),
      lastError: result.error,
      cursor
    }),
    void 0
  );
  return result;
}
async function discover(adapter, connectionId, signal) {
  if ("listRepositories" in adapter) {
    return adapter.toResources(await adapter.listRepositories(signal), connectionId);
  }
  if ("listDeployments" in adapter) {
    return adapter.toResources(await adapter.listProjects(signal), connectionId);
  }
  return adapter.toResources(await adapter.listProjects(signal), connectionId);
}
function shouldDetail(resource, lastDetailedAt, quietAfterDays, now) {
  if (resource.provider === "vercel") return true;
  const quiet = resource.lastActivityAt === null || now.getTime() - Date.parse(resource.lastActivityAt) > quietAfterDays * DAY_MS;
  if (!quiet) return true;
  if (lastDetailedAt === void 0) return true;
  return now.getTime() - Date.parse(lastDetailedAt) >= DAY_MS;
}
function stamp(events, resource) {
  if (resource.projectId === null) return events;
  return events.map((e) => ({ ...e, payload: { ...e.payload, projectId: resource.projectId } }));
}
function expiredOrFailing(connection, now) {
  if (connection.expiresAt === null) return "failing";
  return Date.parse(connection.expiresAt) <= now.getTime() ? "expired" : "failing";
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
async function safe(fn, fallback) {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

// ../../packages/core/src/jobs/check-runs.ts
var RUN_STALE_AFTER_MINUTES = 120;
async function checkRuns({ store, now }) {
  const cutoff = new Date(now.getTime() - RUN_STALE_AFTER_MINUTES * 6e4);
  return store.markStaleRuns(cutoff.toISOString());
}

// ../../packages/core/src/jobs/compute-health.ts
async function computeHealth(input) {
  const { project, resources, events, connections, warnings, store } = input;
  const verdict = decide(resources, events, connections, warnings);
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
function decide(resources, events, connections, warnings = []) {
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
  const open = warnings.filter((w) => !w.safeAt);
  const [worst] = open;
  if (worst) {
    return {
      health: "warning",
      reason: open.length === 1 ? `Database warning: ${worst.title}` : `${open.length} database warnings, including ${worst.title}`
    };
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
  const warnings = await store.listDatabaseWarningsForProject(project.id);
  const used = new Set(resources.map((r) => r.connectionId));
  return await computeHealth({
    project,
    resources,
    events,
    warnings,
    store,
    now,
    connections: connections.filter((c) => used.has(c.id))
  });
}

// ../../packages/core/src/jobs/automations/words.ts
function manila(at) {
  return new Date(at).toLocaleString("en-US", {
    timeZone: "Asia/Manila",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).replace(/\u202f/g, " ");
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
function groupBy(items, keyOf) {
  const groups = /* @__PURE__ */ new Map();
  for (const item of items) groups.set(keyOf(item), [...groups.get(keyOf(item)) ?? [], item]);
  return groups;
}

// ../../packages/core/src/jobs/automations/database-check.ts
var LOOKUP_TIMEOUT_MS = 4e4;
var MAX_NAMED = 4;
async function databaseCheck({ store, now, secret }) {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const added = [];
  const cleared = [];
  const unread = [];
  let checked = 0, first = 0, open = 0, paused = 0;
  const check = async (adapter, database) => {
    const findings = (await adapter.getAdvisors(database.externalId, signal)).filter((f) => f.level !== "info");
    const before = new Map((await store.listDatabaseWarnings(database.id)).map((w) => [w.key, w]));
    const isFirst = before.size > 0 && [...before.values()].every((w) => w.checkedAt === null);
    const at = now.toISOString();
    const current = new Map(findings.map((f) => [f.key, {
      resourceId: database.id,
      key: f.key,
      category: f.category,
      title: f.title,
      severity: f.level === "error" ? "critical" : "warning",
      newAt: before.has(f.key) ? before.get(f.key).newAt : isFirst ? null : at,
      checkedAt: at
    }]));
    await store.replaceDatabaseWarnings(database.id, [...current.values()], at);
    checked++;
    open += current.size;
    if (isFirst) {
      first++;
      return;
    }
    const name = (warning) => ({ database: database.name, warning });
    added.push(...[...current.values()].filter((w) => !before.has(w.key)).map(name));
    cleared.push(...[...before.values()].filter((w) => !current.has(w.key)).map(name));
  };
  const connections = (await store.listConnections()).filter((c) => c.provider === "supabase");
  await Promise.all(connections.map(async (connection) => {
    const databases = (await store.listResources(connection.id)).filter((r) => !r.hidden && !r.archived);
    if (databases.length === 0) return;
    try {
      const token = secret(connection.secretName);
      if (!token) throw new Error("no token");
      const adapter = new SupabaseAdapter({ token });
      const running = new Set((await adapter.listProjects(signal)).filter((p) => p.status === "active_healthy").map((p) => p.externalId));
      await Promise.all(databases.map(async (database) => {
        if (!running.has(database.externalId)) {
          paused++;
          return;
        }
        await check(adapter, database).catch(() => unread.push(database.name));
      }));
    } catch {
      unread.push(...databases.map((d) => d.name));
    }
  }));
  if (checked === 0 && unread.length > 0) throw new Error(`could not read ${unread.sort().join(", ")}`);
  return {
    summary: [
      ...added.length > 0 ? [`${added.length} new: ${named(added)}`] : [],
      ...cleared.length > 0 ? [`${cleared.length} cleared: ${named(cleared)}`] : [],
      ...first > 0 ? [`First check of ${plural(first, "database")}`] : [],
      ...added.length + cleared.length + first === 0 ? ["No changes"] : [],
      `${plural(open, "open warning")} in ${plural(checked, "database")}`,
      ...paused > 0 ? [`${paused} not running, so not checked`] : [],
      ...unread.length > 0 ? [`could not read ${unread.sort().join(", ")}`] : []
    ].join(" \xB7 ")
  };
}
function named(warnings) {
  const kinds = [...groupBy(warnings, ({ database, warning }) => `${database}: ${warning.title}`)].sort(([a, x], [b, y]) => rank(x) - rank(y) || a.localeCompare(b)).map(([kind, all]) => all.length > 1 ? `${kind} (${all.length})` : kind);
  const more = kinds.length - MAX_NAMED;
  return kinds.slice(0, MAX_NAMED).join(", ") + (more > 0 ? ` and ${plural(more, "more kind")}` : "");
}
function rank(warnings) {
  return warnings[0].warning.severity === "critical" ? 0 : 1;
}

// ../../packages/core/src/jobs/automations/deploy-triage.ts
var RUN_NOW_MS = 30 * 24 * 60 * 6e4;
var LOOKUP_TIMEOUT_MS2 = 2e4;
var MAX_EVENTS = 50;
var MAX_LINES = 6;
var MAX_LINE = 160;
async function deployTriage({ event, store, now, secret }) {
  const since = new Date(now.getTime() - RUN_NOW_MS).toISOString();
  const failed2 = event ?? (await store.listEventsSince("deployment.error", since, MAX_EVENTS)).sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0];
  if (!failed2) return { summary: "No failed deploys in the last 30 days" };
  const { project, target, error } = failed2.payload;
  const owner = (await store.listProjects()).find((p) => p.id === failed2.projectId);
  const isClient = owner?.kind === "client";
  const name = owner?.name ?? project;
  const { details, lines, unread } = await lookUp(failed2, isClient, store, secret);
  const reason = redact(details?.errorMessage ?? error ?? "Vercel gave no reason");
  const fixedSince = (await store.listEventsSince("deployment.ready", failed2.occurredAt, MAX_EVENTS)).some((e) => e.payload["project"] === project && e.payload["target"] === target && Date.parse(e.occurredAt) > Date.parse(failed2.occurredAt));
  const facts = [
    `Cause: ${reason}`,
    ...details?.branch ? [`Branch: ${details.branch}`] : [],
    ...details?.commitMessage && !isClient ? [`Commit: ${clip(redact(details.commitMessage.split("\n")[0]))}`] : [],
    ...fixedSince ? [`A later ${target} deploy has worked since.`] : [],
    ...unread ? ["The build log could not be read."] : []
  ];
  const link = details?.inspectorUrl ?? failed2.url;
  const taskId = await store.saveTask({
    sourceKey: `${failed2.source}:${failed2.externalId}`,
    projectId: failed2.projectId,
    title: `Fix the failed ${target} deploy of ${name}`,
    spec: [...facts, ...lines.length > 0 ? ["From the build log:", ...lines] : [], ...link ? [link] : []].join("\n")
  });
  return {
    title: `Deploy failed: ${name} (${target})`,
    summary: `${name} ${target}: ${clip(reason)}`,
    output: [
      ...facts,
      ...lines.length > 0 ? [`\`\`\`
${lines.join("\n").replaceAll("```", "'''")}
\`\`\``] : [],
      ...link ? [link] : []
    ].join("\n"),
    button: { label: "Start fix", id: `fix:${taskId}` }
  };
}
async function lookUp(failed2, isClient, store, secret) {
  const id = failed2.externalId.split(":")[2];
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS2);
  for (const connection of await store.listConnections()) {
    const token = connection.provider === "vercel" ? secret(connection.secretName) : void 0;
    if (!token) continue;
    const vercel = new VercelAdapter({ token });
    const details = await vercel.getDeployment(id, signal).catch(() => null);
    if (!details) continue;
    if (isClient) return { details, lines: [], unread: false };
    const log = await vercel.getBuildLog(id, signal).catch(() => null);
    return { details, lines: keyLines(log ?? []), unread: log === null };
  }
  return { details: null, lines: [], unread: !isClient };
}
var PROBLEM = /\berr(or)?\b|error:|\bfailed\b|\bcannot\b|could not|not found|\bunable to\b|\bexceeded\b|\bmissing\b|\bunexpected\b/i;
var NOISE = /\b(0|no) errors?\b|^(npm )?warn|\bwarning\b|deprecated/i;
function keyLines(log) {
  const lines = log.flatMap((text) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").split("\n")).map((l) => l.trimEnd()).filter((l) => l.trim());
  const first = lines.findIndex((l) => PROBLEM.test(l) && !NOISE.test(l));
  return first < 0 ? [] : lines.slice(first, first + MAX_LINES).map((l) => clip(redact(l)));
}
function redact(text) {
  return text.replace(/(\/\/[^\s/:@]*:)[^\s/@]+@/g, "$1[hidden]@").replace(/((?:key|token|secret|password|passwd|pwd|auth\w*)["']?\s*[=:]\s*["']?(?:bearer\s+)?)[^\s"',;]{6,}/gi, "$1[hidden]").replace(/\beyJ[\w-]{10,}(?:\.[\w-]+)*/g, "[hidden]").replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b/g, "[hidden]");
}
function clip(text) {
  return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}\u2026` : text;
}

// ../../packages/core/src/view/home.ts
var HOUR_MS = 60 * 60 * 1e3;
var DAY_MS2 = 24 * HOUR_MS;
var EXPIRY_WARNING_DAYS = 14;
function connectionFlags(connections, now) {
  return connections.map((connection) => {
    const daysUntilExpiry = connection.expiresAt === null ? null : Math.floor((Date.parse(connection.expiresAt) - now.getTime()) / DAY_MS2);
    return {
      connection,
      daysUntilExpiry,
      expiringSoon: daysUntilExpiry !== null && daysUntilExpiry <= EXPIRY_WARNING_DAYS,
      healthy: connection.status === "ok"
    };
  }).sort((a, b) => a.connection.label.localeCompare(b.connection.label));
}

// ../../packages/core/src/jobs/automations/morning-brief.ts
var DAY_MS3 = 24 * 60 * 6e4;
var LOOKUP_TIMEOUT_MS3 = 1e4;
var MAX_EVENTS2 = 500;
var MAX_LISTED = 8;
var MAX_TITLE = 70;
var GATE = { spec: "Spec", prod_merge: "Prod merge", prod_sql: "Prod SQL" };
async function morningBrief({ store, now, secret }) {
  const since = new Date(now.getTime() - DAY_MS3).toISOString();
  const [projects, connections, approvals, running, ready, failed2, pulls] = await Promise.all([
    store.listProjects(),
    store.listConnections(),
    store.listPendingApprovals(),
    store.listRunningSessions(),
    store.listEventsSince("deployment.ready", since, MAX_EVENTS2),
    store.listEventsSince("deployment.error", since, MAX_EVENTS2),
    openPullRequests(store, secret)
  ]);
  const needsYou = [
    ...approvals.map((a) => `Approve or reject: ${short(a.title)} (${GATE[a.gateType]})`),
    ...projects.filter((p) => p.health === "failing").map((p) => `${p.name} is failing: ${short(p.healthReason ?? "no reason recorded")}`),
    ...connectionFlags(connections, now).flatMap(({ connection: c, healthy, expiringSoon, daysUntilExpiry: days }) => {
      if (expiringSoon) return [`${c.label} token ${days < 0 ? "has expired" : `expires in ${plural(days, "day")}`}`];
      return healthy ? [] : [`${c.label} is not syncing (${c.status})`];
    })
  ];
  const recent = (e) => Date.parse(e.occurredAt) >= Date.parse(since);
  const worked = ready.filter(recent);
  const broke = failed2.filter(recent);
  const live = worked.filter((e) => e.payload["target"] === "production");
  const deploys = [
    ...broke.map((e) => failedDeploy(e, worked, projects)),
    ...live.length > 0 ? [`Production: ${tally(live.map((e) => nameOf(e, projects)))}`] : [],
    ...worked.length > live.length ? [`Previews: ${worked.length - live.length}`] : []
  ];
  const sessions = groupBy(running, (r) => r.claudeSessionId ?? r.id);
  const inProgress = [...sessions.values()].map((runs) => {
    const repos = runs.map((r) => r.repo?.split("/").at(-1) ?? "unknown repo").sort();
    const started = runs.map((r) => r.startedAt).reduce((a, b) => Date.parse(a) < Date.parse(b) ? a : b);
    return `${repos.join(", ")}: started ${manila(started)}`;
  });
  const sections = [
    ["Needs you", needsYou, "Nothing"],
    ["Deploys, last 24 hours", deploys, "None"],
    ["Agent sessions in progress", inProgress, "None"],
    [`Open PRs (${pulls.open.length})`, pulls.open.map(({ repo, pr }) => `${repo.split("/").at(-1)} [#${pr.number}](${pr.url}) ${short(pr.title)}${pr.draft ? " (draft)" : ""}`), "None"]
  ];
  if (pulls.unread.length > 0) {
    sections.push(["Could not be read from GitHub", pulls.unread, ""]);
  }
  return {
    title: `Morning brief: ${manila(now.toISOString()).split(", ").slice(0, 2).join(", ")}`,
    summary: `${needsYou.length === 0 ? "Nothing needs you" : `${plural(needsYou.length, "thing")} ${needsYou.length === 1 ? "needs" : "need"} you`} \xB7 ${plural(worked.length + broke.length, "deploy")}, ${broke.length} failed \xB7 ${plural(pulls.open.length, "open PR")} \xB7 ${plural(sessions.size, "session")} in progress`,
    output: sections.map(([heading, items, none]) => [
      `**${heading}**`,
      ...(items.length > 0 ? items.slice(0, MAX_LISTED) : [none]).map((i) => `\u2022 ${i}`),
      ...items.length > MAX_LISTED ? [`\u2022 and ${items.length - MAX_LISTED} more`] : []
    ].join("\n")).join("\n\n")
  };
}
async function openPullRequests(store, secret) {
  const open = [];
  const unread = [];
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS3);
  const connections = (await store.listConnections()).filter((c) => c.provider === "github");
  await Promise.all(connections.map(async (connection) => {
    const token = secret(connection.secretName);
    const repos = (await store.listResources(connection.id)).filter((r) => !r.hidden && !r.archived);
    await Promise.all(repos.map(async ({ name: repo }) => {
      try {
        if (!token) throw new Error("no token");
        const pulls = await new GitHubAdapter({ token }).listOpenPullRequests(repo, signal);
        open.push(...pulls.map((pr) => ({ repo, pr })));
      } catch {
        unread.push(repo.split("/").at(-1));
      }
    }));
  }));
  open.sort((a, b) => b.pr.updatedAt.localeCompare(a.pr.updatedAt));
  return { open, unread: unread.sort() };
}
function failedDeploy(e, worked, projects) {
  const { project, target, error } = e.payload;
  const fixed = worked.some((w) => w.payload["project"] === project && w.payload["target"] === target && Date.parse(w.occurredAt) > Date.parse(e.occurredAt));
  return `Failed: ${nameOf(e, projects)} ${String(target)}: ${short(String(error ?? "no reason given"))}` + (fixed ? " (a later one worked)" : "");
}
function nameOf(e, projects) {
  return projects.find((p) => p.id === e.projectId)?.name ?? String(e.payload["project"] ?? "Unknown");
}
function tally(names) {
  return [...groupBy(names, (n) => n)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([name, all]) => `${name} ${all.length}`).join(", ");
}
function short(text) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}\u2026` : line;
}

// ../../packages/core/src/jobs/automations/report-pdf.ts
var PAGE3 = [612, 792];
var MARGIN = 62;
var WIDTH = PAGE3[0] - 2 * MARGIN;
var INDENT = 14;
async function reportPdf(title, subtitle, sections) {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.1);
  const grey = rgb(0.35, 0.35, 0.35);
  let page = doc.addPage(PAGE3);
  let y = PAGE3[1] - MARGIN;
  const write = (text, font, size, color = ink, bullet = false) => {
    const x = MARGIN + (bullet ? INDENT : 0);
    wrap(text, font, size, WIDTH - (bullet ? INDENT : 0)).forEach((line, i) => {
      y -= size * 1.4;
      if (y < MARGIN) {
        page = doc.addPage(PAGE3);
        y = PAGE3[1] - MARGIN - size * 1.4;
      }
      if (bullet && i === 0) page.drawText("\u2022", { x: MARGIN + 2, y, size, font, color });
      page.drawText(line, { x, y, size, font, color });
    });
  };
  write(title, bold, 18);
  write(subtitle, regular, 10, grey);
  for (const { heading, items } of sections) {
    y -= 14;
    if (y < MARGIN + 50) y = 0;
    write(heading, bold, 13);
    y -= 2;
    for (const item of items) write(item, regular, 11, ink, true);
  }
  return await doc.save();
}
function wrap(text, font, size, width) {
  const drawable = new Set(font.getCharacterSet());
  const clean = [...text.replace(/→/g, "->").replace(/\s+/g, " ")].filter((c) => drawable.has(c.codePointAt(0))).join("");
  const fits = (s) => font.widthOfTextAtSize(s, size) <= width;
  const lines = [];
  let line = "";
  for (const word of clean.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (!fits(line)) {
      let n = line.length - 1;
      while (n > 1 && !fits(line.slice(0, n))) n--;
      lines.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  if (line) lines.push(line);
  return lines;
}

// ../../packages/core/src/jobs/automations/work-report.ts
var SESSION_FINISHED = "run.finished";
var SETTLE_MS = 10 * 6e4;
var RUN_NOW_MS2 = 30 * 24 * 60 * 6e4;
var LOOKUP_TIMEOUT_MS4 = 1e4;
var NO_SUMMARY = "Ended without a written summary.";
var OWN = "own";
async function finishedSessions(store, since, now, settleMs = SETTLE_MS) {
  const sessions = groupBy(await store.listFinishedSessions(since), (r) => r.claudeSessionId);
  if (sessions.size === 0) return [];
  const projects = await store.listProjects();
  const events = [];
  for (const [sessionId, runs] of sessions) {
    const closedAt = Math.max(...runs.map((r) => Date.parse(r.finishedAt ?? "") || 0));
    if (runs.some((r) => r.status === "running") || closedAt > now.getTime() - settleMs) continue;
    for (const [audience, mine] of groupBy(runs, (r) => audienceOf(r, projects))) {
      if (!mine.some(didWork)) continue;
      const ids = new Set(mine.map((r) => r.projectId));
      events.push({
        source: "engine",
        type: SESSION_FINISHED,
        severity: "info",
        title: "Agent session finished",
        url: null,
        externalId: `session:${sessionId}:${audience}`,
        occurredAt: new Date(closedAt).toISOString(),
        payload: { sessionId, audience },
        projectId: ids.size === 1 ? [...ids][0] : null
      });
    }
  }
  return events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}
async function workReport({ event, store, now, secret }) {
  const since = new Date(now.getTime() - RUN_NOW_MS2).toISOString();
  const wanted = event ?? (await finishedSessions(store, since, now, 0)).at(-1);
  if (!wanted) throw new Error("no finished session to report");
  const { sessionId, audience } = wanted.payload;
  const [all, projects] = await Promise.all([store.listFinishedSessions(since), store.listProjects()]);
  const session = all.filter((r) => r.claudeSessionId === sessionId);
  const runs = session.filter((r) => audienceOf(r, projects) === audience);
  if (runs.length === 0) throw new Error("the session is no longer closed");
  const mixed = runs.length < session.length;
  const forClient = audience !== OWN;
  const names = [...new Set(runs.map((r) => projects.find((p) => p.id === r.projectId)?.name ?? r.repo?.split("/").at(-1) ?? "Unknown"))];
  const pulls = await pullRequests(runs, store, secret);
  const commits = runs.reduce((n, r) => n + r.commits, 0);
  const start = runs.map((r) => r.startedAt).reduce((a, b) => Date.parse(a) < Date.parse(b) ? a : b);
  const period = `${manila(start)} to ${manila(wanted.occurredAt)} (Manila time)`;
  const ended = runs.some((r) => r.status === "failed") ? "Ended with a failure" : runs.some((r) => r.status === "cancelled") ? "Stopped before it was finished" : null;
  const sections = [
    { heading: "Outcome", items: ended ? [ended] : [] },
    { heading: "What was done", items: whatWasDone(runs, forClient && mixed) },
    { heading: "Pull requests", items: pulls },
    { heading: "Commits", items: commits > 0 ? [String(commits)] : [] },
    { heading: "Time", items: timeSpent(runs, mixed, forClient) }
  ].filter((s) => s.items.length > 0);
  const title = `Work Report: ${names.join(", ")}`;
  const day = new Date(Date.parse(wanted.occurredAt) + 8 * 60 * 6e4).toISOString().slice(0, 10);
  return {
    title,
    summary: `${names.join(", ")}: ${plural(pulls.length, "PR")}, ${plural(commits, "commit")}`,
    output: [period, ...sections.map((s) => `
**${s.heading}**
${s.items.map((i) => `\u2022 ${i}`).join("\n")}`)].join("\n"),
    file: {
      name: `work-report-${names.join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${day}.pdf`,
      type: "application/pdf",
      bytes: await reportPdf(title, period, sections)
    }
  };
}
function audienceOf(run, projects) {
  const project = projects.find((p) => p.id === run.projectId);
  return project?.kind === "client" ? project.id : OWN;
}
var written = (run) => run.summary !== null && !run.summary.startsWith(NO_SUMMARY);
function didWork(run) {
  return run.commits > 0 || run.pullRequests.length > 0 || written(run);
}
function whatWasDone(runs, hideWritten) {
  const lines = runs.flatMap((r) => {
    if (r.summary === null || hideWritten && written(r)) return [];
    return r.summary.split("\n").filter((l) => l.trim() && l !== NO_SUMMARY && !l.startsWith("PRs opened:"));
  });
  return [...new Set(lines)];
}
function timeSpent(runs, mixed, forClient) {
  if (mixed && forClient) return ["Not measured separately for this project"];
  const longest = (values) => {
    const known = values.filter((v) => v !== null);
    return known.length > 0 ? duration(Math.max(...known)) : "not measured";
  };
  return [
    `Hands-on (Tahj): ${longest(runs.map((r) => r.handsOnSeconds))}`,
    `Agent run time: ${longest(runs.map((r) => r.agentSeconds))}`,
    ...mixed ? ["Both cover the whole session, client work included"] : []
  ];
}
async function pullRequests(runs, store, secret) {
  const links = runs.flatMap((r) => r.pullRequests.map((p) => ({ repo: r.repo ?? "", ...p }))).sort((a, b) => a.repo.localeCompare(b.repo) || (a.number ?? 0) - (b.number ?? 0));
  if (links.length === 0) return [];
  const connections = (await store.listConnections()).filter((c) => c.provider === "github");
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS4);
  return await Promise.all(links.map(async ({ repo, number, url }) => {
    let found = null;
    const owner = repo.split("/")[0].toLowerCase();
    for (const c of connections) {
      if (found || number === void 0) break;
      const token = secret(c.secretName);
      if (!token || c.owners && !c.owners.some((o) => o.toLowerCase() === owner)) continue;
      found = await new GitHubAdapter({ token }).getPullRequest(repo, number, signal).catch(() => null);
    }
    return `#${number ?? "?"} ${found ? `${found.title} (${found.state})` : "(could not be read from GitHub)"}` + (url ? `: ${url}` : "");
  }));
}
function duration(seconds) {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

// ../../packages/core/src/jobs/automations/actions.ts
var AUTOMATION_ACTIONS = {
  "engine.check": {
    description: "Connections syncing and projects failing",
    channel: "logs",
    kind: "alerts",
    run: engineCheck
  },
  "work.report": {
    description: "What a session did, its PRs and time, with a PDF",
    channel: "reports",
    kind: "reports",
    run: workReport
  },
  "morning.brief": {
    description: "What needs you, deploys, open PRs and sessions in progress",
    channel: "logs",
    kind: "reports",
    run: morningBrief
  },
  "database.check": {
    description: "New and cleared security and performance warnings",
    channel: "logs",
    kind: "alerts",
    run: databaseCheck
  },
  "deploy.triage": {
    description: "Why a deploy failed, with a Start fix button",
    channel: "logs",
    kind: "alerts",
    run: deployTriage
  }
};
async function engineCheck({ store }) {
  const [connections, projects] = await Promise.all([store.listConnections(), store.listProjects()]);
  const down = connections.filter((c) => c.status !== "ok").map((c) => c.label);
  const failing = projects.filter((p) => p.health === "failing").map((p) => p.name);
  const named2 = (names) => names.length > 0 ? ` (${names.join(", ")})` : "";
  return {
    summary: `${connections.length - down.length} of ${connections.length} connections syncing` + (down.length > 0 ? `, not syncing: ${down.join(", ")}` : "") + ` \xB7 ${failing.length} of ${projects.length} projects failing${named2(failing)}`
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
var DAY_MS4 = 24 * 60 * 6e4;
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
      lines.push(`${automation.name}: could not run: ${messageOf2(error)}`);
    }
  }
  return lines;
}
async function runRequested(input, runId) {
  const run = await input.store.getRun(runId);
  if (run === null || run.status !== "running") return `run ${runId}: nothing to do`;
  const automation = (await input.store.listAutomations()).find((a) => a.id === run.automationId);
  if (!automation) return `run ${runId}: not an automation's run`;
  return await execute(input, automation, run, null);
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
    const since = new Date(Math.max(Date.parse(enabledAt), now.getTime() - DAY_MS4)).toISOString();
    const events = trigger.type === SESSION_FINISHED ? await finishedSessions(store, since, now) : await store.listEventsSince(trigger.type, since, EVENTS_PER_PASS);
    return events.filter((e) => Object.entries(trigger.filters).every(([k, v]) => e.payload[k] === v)).reverse().map((event) => ({ key: `event:${event.source}:${event.externalId}`, event }));
  }
  return [];
}
async function execute({ store, notifier, now, secret = () => void 0, actions = AUTOMATION_ACTIONS }, automation, run, event) {
  const action = Object.hasOwn(actions, automation.action) ? actions[automation.action] : void 0;
  let status = "succeeded";
  let result;
  try {
    if (!action) throw new Error(`no job named ${automation.action}`);
    if (automation.gate !== "none") throw new Error(`its ${automation.gate} gate is not built yet`);
    result = await action.run({ automation, event, store, now, secret });
  } catch (error) {
    status = "failed";
    result = { summary: `Failed: ${messageOf2(error)}` };
  }
  const probation = onProbation(automation, now);
  const wanted = status === "failed" || probation || automation.notify !== "home";
  if (wanted && await sentToDiscord(store, status === "failed" ? "alerts" : action?.kind ?? "alerts")) {
    const sent = await notifier.send({
      target: { channel: status === "failed" ? "logs" : action?.channel ?? "logs" },
      severity: status === "failed" ? "critical" : "info",
      title: `${probation ? "PROBATION \xB7 " : ""}${result.title ?? automation.name}`,
      body: result.output ?? result.summary,
      url: null,
      ...result.file ? { file: result.file } : {},
      ...result.button ? { button: result.button } : {}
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
async function sentToDiscord(store, kind) {
  const off = await store.getSettings().then((s) => s["discord_off"], () => null);
  return !(Array.isArray(off) && off.includes(kind));
}
function messageOf2(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/main.ts
var DEFAULT_QUIET_AFTER_DAYS = 90;
Deno.serve(async (req) => {
  const started = Date.now();
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return json(500, { ok: false, error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing" });
  }
  const store = new PostgrestStore({ url, serviceKey });
  const presented = req.headers.get("x-engine-secret") ?? "";
  if (!await secretMatches(url, serviceKey, presented)) {
    return json(401, { ok: false, error: "bad or missing x-engine-secret" });
  }
  const settings = await store.getSettings();
  const engineHost = String(settings["engine_host"] ?? "").replace(/^"|"$/g, "");
  if (engineHost !== "supabase") {
    console.log(`engine-tick: engine_host is ${engineHost || "unset"}, not supabase \u2014 exiting`);
    return json(200, { ok: true, skipped: true, engineHost });
  }
  const notifier = new DiscordNotifier({ webhookUrl: (channel) => store.discordWebhookUrl(channel), bot: () => store.discordBot() });
  const body = await req.json().catch(() => null);
  if (typeof body?.automation_run === "string") {
    const line = await runRequested({ store, notifier, now: /* @__PURE__ */ new Date(), secret: (name) => Deno.env.get(name) }, body.automation_run);
    console.log(`engine-tick: automation ${line}`);
    return json(200, { ok: true, automation: line });
  }
  const quietAfterDays = Number(settings["quiet_after_days"] ?? DEFAULT_QUIET_AFTER_DAYS);
  const now = /* @__PURE__ */ new Date();
  const connections = await store.listConnections();
  const summaries = [];
  for (const connection of connections) {
    const token = Deno.env.get(connection.secretName);
    if (!token) {
      summaries.push(`${connection.label}: no secret named ${connection.secretName}`);
      await store.updateConnection(connection.id, { status: "failing" });
      console.log(`engine-tick: ${connection.label} skipped, secret ${connection.secretName} not set`);
      continue;
    }
    const adapter = adapterFor(connection, token);
    if (!adapter) {
      summaries.push(`${connection.label}: unknown provider ${connection.provider}`);
      continue;
    }
    const result = await syncProject({ connection, adapter, store, quietAfterDays, now });
    const line = `${connection.label}: ${result.status} discovered=${result.discovered} archived=${result.archived} detailed=${result.detailed} quiet=${result.skippedQuiet} events=${result.eventsInserted}` + (result.error ? ` error="${result.error}"` : "") + (result.warnings.length > 0 ? ` warnings=${result.warnings.length}` : "");
    summaries.push(line);
    console.log(`engine-tick: ${line}`);
    for (const warning of result.warnings) {
      console.log(`engine-tick:   ${connection.label} warning: ${warning}`);
    }
  }
  const healthLines = await recomputeHealth(store, connections, now);
  for (const line of healthLines) console.log(`engine-tick: ${line}`);
  let staleRuns;
  try {
    staleRuns = await checkRuns({ store, now });
  } catch (error) {
    staleRuns = `failed: ${messageOf3(error)}`;
  }
  console.log(`engine-tick: runs marked stale: ${staleRuns}`);
  let automations;
  try {
    automations = await runAutomations({ store, notifier, now: /* @__PURE__ */ new Date(), secret: (name) => Deno.env.get(name) });
  } catch (error) {
    automations = [`could not run: ${messageOf3(error)}`];
  }
  for (const line of automations) console.log(`engine-tick: automation ${line}`);
  const ms = Date.now() - started;
  console.log(`engine-tick: done in ${ms}ms across ${connections.length} connection(s)`);
  return json(200, {
    ok: true,
    ms,
    connections: summaries,
    projects: healthLines,
    staleRuns,
    automations
  });
});
async function recomputeHealth(store, connections, now) {
  const lines = [];
  let projects = [];
  try {
    projects = await store.listProjects();
  } catch (error) {
    lines.push(`health: could not list projects: ${messageOf3(error)}`);
    return lines;
  }
  for (const project of projects) {
    try {
      const result = await refreshHealth(store, project, connections, now);
      lines.push(
        `health: ${project.name} = ${result.health}` + (result.changed ? " (changed)" : "") + (result.reason ? ` \u2014 ${result.reason}` : "")
      );
    } catch (error) {
      lines.push(`health: ${project.name} failed: ${messageOf3(error)}`);
    }
  }
  return lines;
}
function adapterFor(connection, token) {
  switch (connection.provider) {
    // No webhook can be added to a client's repos, so the sync looks for merges.
    case "github":
      return new GitHubAdapter({
        token,
        owners: connection.owners,
        closedPulls: connection.ownerKind === "client"
      });
    case "vercel":
      return new VercelAdapter({ token });
    case "supabase":
      return new SupabaseAdapter({ token });
    default:
      return null;
  }
}
async function secretMatches(url, serviceKey, presented) {
  if (presented.length === 0) return false;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/engine_tick_secret_matches`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        authorization: `Bearer ${serviceKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ candidate: presented })
    });
    if (!response.ok) return false;
    return await response.json() === true;
  } catch {
    return false;
  }
}
function messageOf3(error) {
  return error instanceof Error ? error.message : String(error);
}
function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}
