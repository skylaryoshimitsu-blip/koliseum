/**
 * agent-ingest — records agent-kit sessions as runs in the Koliseum core.
 *
 * agent-kit's hooks POST here when a session starts, commits/pushes/opens a PR,
 * and ends. Each session+repo is one row in public.runs, upserted on
 * (claude_session_id, repo), so repeated posts during a session update one run
 * rather than piling up. Every post refreshes last_seen_at, which the engine
 * uses to spot sessions that vanished, and files the run under the project its
 * repo is grouped into (a database trigger refiles it if the repo moves).
 *
 * It also handles approval gates (action "gate"/"gate_status"): a gate attaches
 * to the asking session's open run and waits for the owner to decide it.
 *
 * And it answers "stop_status": whether the owner pressed Stop on a session that
 * Koliseum started. agent-kit asks after each action, and stops when told to.
 *
 * And it keeps what a session posts to Discord (action "notice"), and answers
 * whether the owner wants that kind of message in Discord as well.
 *
 * And it takes a watcher's check-in (action "checkin"), so the database can tell the
 * owner when one goes quiet during its shift.
 *
 * Authentication: this function does its own, so it is deployed with verify_jwt
 * off. The caller presents x-ingest-secret, compared inside the database against
 * a value held in Vault (public.agent_ingest_secret_matches). The secret is
 * never read into this process, never logged and never stored in the repo.
 *
 * Writes use the service role, which bypasses RLS. The function accepts only a
 * small, validated shape; it never runs caller-supplied SQL.
 */

type Action = "open" | "update" | "close" | "gate" | "gate_status" | "stop_status" | "notice" | "checkin";
const ACTIONS: ReadonlySet<string> = new Set([
  "open",
  "update",
  "close",
  "gate",
  "gate_status",
  "stop_status",
  "notice",
  "checkin",
]);
const STATUSES: ReadonlySet<string> = new Set([
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
const NOTICE_KINDS: ReadonlySet<string> = new Set([
  "approvals",
  "agents",
  "alerts",
  "reports",
  "lessons",
  "log",
]);
const NOTICE_LENGTH = 20_000;
/** About 3 MB of PDF. */
const PDF_LENGTH = 4_000_000;
const GATE_TYPES: ReadonlySet<string> = new Set(["spec", "prod_merge", "prod_sql"]);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A non-negative integer, or undefined if the input isn't a usable number. */
function count(value: unknown): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.floor(n);
}

async function secretMatches(
  url: string,
  serviceKey: string,
  presented: string,
): Promise<boolean> {
  if (presented.length === 0) return false;
  try {
    const response = await fetch(
      `${url}/rest/v1/rpc/agent_ingest_secret_matches`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ candidate: presented }),
      },
    );
    if (!response.ok) return false;
    return (await response.json()) === true;
  } catch {
    return false;
  }
}

/** Service-role headers for a PostgREST call. */
function restHeaders(serviceKey: string, prefer?: string): HeadersInit {
  const h: Record<string, string> = {
    apikey: serviceKey,
    authorization: `Bearer ${serviceKey}`,
    "content-type": "application/json",
  };
  if (prefer) h["prefer"] = prefer;
  return h;
}

/** Keep one message. A failure is only logged: its sender can still post it to Discord. */
async function keepNotice(
  url: string,
  serviceKey: string,
  notice: { kind: string; repo: string | null; body: string; pdf?: string },
): Promise<boolean> {
  try {
    const response = await fetch(`${url}/rest/v1/notices`, {
      method: "POST",
      headers: restHeaders(serviceKey, "return=minimal"),
      body: JSON.stringify(notice),
    });
    if (!response.ok) console.log(`agent-ingest: notice failed ${response.status}`);
    return response.ok;
  } catch {
    return false;
  }
}

/** Whether the owner wants this kind of message in Discord. Yes when it can't be read. */
async function wantedInDiscord(url: string, serviceKey: string, kind: string): Promise<boolean> {
  try {
    const found = await fetch(`${url}/rest/v1/settings?key=eq.discord_off&select=value`, {
      headers: restHeaders(serviceKey),
    });
    const off = found.ok ? ((await found.json()) as Array<{ value: unknown }>)[0]?.value : null;
    return !(Array.isArray(off) && off.includes(kind));
  } catch {
    return true;
  }
}

async function takeNotice(
  url: string,
  serviceKey: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const kind = String(body["kind"] ?? "");
  const text = typeof body["body"] === "string" ? body["body"].trim() : "";
  if (!NOTICE_KINDS.has(kind) || text.length === 0) {
    return json(400, { ok: false, error: "a known kind and a body are required" });
  }
  const repo = String(body["repo"] ?? "").trim();
  const pdf = body["pdf"];
  const [kept, discord] = await Promise.all([
    keepNotice(url, serviceKey, {
      kind,
      repo: repo ? (await knownRepo(url, serviceKey, repo)).name : null,
      body: text.slice(0, NOTICE_LENGTH),
      ...(typeof pdf === "string" && pdf.length <= PDF_LENGTH && /^[A-Za-z0-9+/]+=*$/.test(pdf) ? { pdf } : {}),
    }),
    wantedInDiscord(url, serviceKey, kind),
  ]);
  // One that couldn't be kept is always worth posting.
  return json(200, { ok: kept, action: "notice", discord: discord || !kept });
}

/** A watcher is alive. The database checks what it says about its shift. */
async function takeCheckin(
  url: string,
  serviceKey: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const [watcher, repo, hours, days, time_zone] = ["watcher", "repo", "hours", "days", "time_zone"]
    .map((key) => String(body[key] ?? "").trim());
  if (!watcher || !repo) return json(400, { ok: false, error: "watcher and repo are required" });
  const kept = await fetch(`${url}/rest/v1/rpc/watcher_checkin`, {
    method: "POST",
    headers: restHeaders(serviceKey),
    body: JSON.stringify({ watcher, repo: (await knownRepo(url, serviceKey, repo)).name, hours, days, time_zone }),
  });
  if (!kept.ok) {
    console.log(`agent-ingest: checkin failed ${kept.status}`);
    return json(kept.status < 500 ? 400 : 502, { ok: false, error: "check-in not kept" });
  }
  return json(200, { ok: true, action: "checkin" });
}

/**
 * Create an approval gate. It attaches to the most recent still-running run for
 * the repo (the session that is asking), or stands alone if none is open. The
 * decision stays "pending" until the owner decides it on the dashboard.
 */
async function createGate(
  url: string,
  serviceKey: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const repo = String(body["repo"] ?? "").trim();
  const gateType = String(body["gate_type"] ?? "").trim();
  const title = String(body["title"] ?? "").trim();
  if (gateType.length === 0 || !GATE_TYPES.has(gateType)) {
    return json(400, { ok: false, error: "gate_type must be spec, prod_merge or prod_sql" });
  }
  if (title.length === 0) {
    return json(400, { ok: false, error: "title is required" });
  }

  // Find the run to attach to: newest running run for this repo.
  let runId: string | null = null;
  let name: string | null = null;
  if (repo.length > 0) {
    ({ name } = await knownRepo(url, serviceKey, repo));
    const q = new URLSearchParams({
      repo: `eq.${name}`,
      status: "eq.running",
      select: "id",
      order: "started_at.desc",
      limit: "1",
    });
    const found = await fetch(`${url}/rest/v1/runs?${q.toString()}`, {
      headers: restHeaders(serviceKey),
    });
    if (found.ok) {
      const rows = (await found.json()) as Array<{ id: string }>;
      runId = rows[0]?.id ?? null;
    }
  }

  const detail = body["detail"];
  const row: Record<string, unknown> = {
    run_id: runId,
    gate_type: gateType,
    title,
    detail: typeof detail === "string" && detail.length > 0 ? detail : null,
  };
  const inserted = await fetch(`${url}/rest/v1/approvals`, {
    method: "POST",
    headers: restHeaders(serviceKey, "return=representation"),
    body: JSON.stringify(row),
  });
  if (!inserted.ok) {
    console.log(`agent-ingest: gate insert failed ${inserted.status}: ${await inserted.text()}`);
    return json(502, { ok: false, error: "gate insert failed" });
  }
  const rows = (await inserted.json()) as Array<{ id: string }>;
  const id = rows[0]?.id ?? null;
  console.log(`agent-ingest: gate ${gateType} "${title}" -> approval ${id} (run ${runId ?? "none"})`);
  const [discord] = await Promise.all([
    wantedInDiscord(url, serviceKey, "approvals"),
    keepNotice(url, serviceKey, {
      kind: "approvals",
      repo: name,
      body: `🚦 **Gate: ${gateType}**\n${title}${row["detail"] ? `\n${row["detail"]}` : ""}`.slice(0, NOTICE_LENGTH),
    }),
  ]);
  return json(200, { ok: true, action: "gate", approval_id: id, run_id: runId, discord });
}

/** Read an approval's decision, so the agent can learn what the owner chose. */
async function readGateStatus(
  url: string,
  serviceKey: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const approvalId = String(body["approval_id"] ?? "").trim();
  if (approvalId.length === 0) {
    return json(400, { ok: false, error: "approval_id is required" });
  }
  const q = new URLSearchParams({
    id: `eq.${approvalId}`,
    select: "decision,decided_from,decided_at",
    limit: "1",
  });
  const found = await fetch(`${url}/rest/v1/approvals?${q.toString()}`, {
    headers: restHeaders(serviceKey),
  });
  if (!found.ok) {
    return json(502, { ok: false, error: "gate_status read failed" });
  }
  const rows = (await found.json()) as Array<
    { decision: string; decided_from: string | null; decided_at: string | null }
  >;
  if (rows.length === 0) {
    return json(404, { ok: false, error: "no such approval" });
  }
  return json(200, { ok: true, action: "gate_status", ...rows[0] });
}

/** The cloud session an id names. The prefix differs between who reports it, so it is dropped. */
function cloudSessionOf(body: Record<string, unknown>): string | null {
  return /^(?:cse|session)_([A-Za-z0-9]+)$/.exec(String(body["cloud_session_id"] ?? ""))?.[1] ?? null;
}

/** Whether a session should stop: true, false, or null when Koliseum did not start it. */
async function readStopStatus(
  url: string,
  serviceKey: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const session = cloudSessionOf(body);
  if (!session) return json(400, { ok: false, error: "cloud_session_id is required" });
  const found = await fetch(`${url}/rest/v1/rpc/agent_should_stop`, {
    method: "POST",
    headers: restHeaders(serviceKey),
    body: JSON.stringify({ session }),
  });
  if (!found.ok) return json(502, { ok: false, error: "stop_status read failed" });
  return json(200, { ok: true, action: "stop_status", stop: await found.json() });
}

/**
 * The repo a session was started from Koliseum to work in, and whether its run
 * there has work on it. Null for any other session, or when it can't be read.
 */
async function startedFor(
  url: string,
  serviceKey: string,
  cloud: string,
  session: string,
): Promise<{ repo: string; worked: boolean } | null> {
  try {
    const found = await fetch(`${url}/rest/v1/rpc/agent_session_repo`, {
      method: "POST",
      headers: restHeaders(serviceKey),
      body: JSON.stringify({ cloud, session }),
    });
    return found.ok ? await found.json() : null;
  } catch {
    return null;
  }
}

/**
 * A repo's name as GitHub spells it, and the project it is grouped into. Sessions
 * can report it in other letter case (GitHub accepts any), which would otherwise
 * make a second run. A repo Koliseum doesn't know keeps the name it came with.
 */
async function knownRepo(
  url: string,
  serviceKey: string,
  repo: string,
): Promise<{ name: string; project_id: string | null }> {
  const unknown = { name: repo, project_id: null };
  const q = new URLSearchParams({
    provider: "eq.github",
    name: `ilike.${repo}`,
    select: "name,project_id",
    order: "project_id.asc.nullslast",
  });
  try {
    const found = await fetch(`${url}/rest/v1/resources?${q.toString()}`, {
      headers: restHeaders(serviceKey),
    });
    if (!found.ok) return unknown;
    const rows = (await found.json()) as Array<{ name: string; project_id: string | null }>;
    // ilike reads "_" as any character, so the match is settled here.
    return rows.find((r) => r.name.toLowerCase() === repo.toLowerCase()) ?? unknown;
  } catch {
    return unknown;
  }
}

/** A stale run whose session has reported in again is running after all. */
async function reviveIfStale(url: string, serviceKey: string, runId: string): Promise<boolean> {
  const response = await fetch(`${url}/rest/v1/runs?id=eq.${runId}&status=eq.stale`, {
    method: "PATCH",
    headers: restHeaders(serviceKey, "return=minimal"),
    body: JSON.stringify({ status: "running", finished_at: null }),
  });
  if (!response.ok) console.log(`agent-ingest: revive failed ${response.status}`);
  return response.ok;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "POST only" });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return json(500, {
      ok: false,
      error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing",
    });
  }

  const presented = req.headers.get("x-ingest-secret") ?? "";
  if (!(await secretMatches(url, serviceKey, presented))) {
    return json(401, { ok: false, error: "bad or missing x-ingest-secret" });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "body must be JSON" });
  }

  const action = String(body["action"] ?? "");
  if (!ACTIONS.has(action)) {
    return json(400, {
      ok: false,
      error: "action must be open, update, close, gate, gate_status, stop_status, notice or checkin",
    });
  }

  // Approvals take a different shape from runs, so route them before the
  // run-only validation below.
  if (action === "gate") return await createGate(url, serviceKey, body);
  if (action === "gate_status") return await readGateStatus(url, serviceKey, body);
  if (action === "stop_status") return await readStopStatus(url, serviceKey, body);
  if (action === "notice") return await takeNotice(url, serviceKey, body);
  if (action === "checkin") return await takeCheckin(url, serviceKey, body);

  const sessionId = String(body["session_id"] ?? "").trim();
  let repo = String(body["repo"] ?? "").trim();
  if (sessionId.length === 0 || repo.length === 0) {
    return json(400, { ok: false, error: "session_id and repo are required" });
  }

  let known = await knownRepo(url, serviceKey, repo);
  repo = known.name;

  // Which cloud session this is, so a run can be matched to the task it was
  // started for.
  const cloudSession = cloudSessionOf(body);

  // A session started from Koliseum begins in agent-kit and adds its task's repo.
  // With no work of its own, the first repo's post is about the task, so it is
  // filed there: one session, one line, in the right project. Once the task's repo
  // has work on its run, that run is posted too and says more; only the cost,
  // which comes with the first repo, is still taken from here.
  let noteOnly = false;
  const idle = !count(body["commits"]) && !count(body["pushes"]) &&
    !(Array.isArray(body["prs"]) && body["prs"].length > 0);
  if (cloudSession && idle) {
    const task = await startedFor(url, serviceKey, cloudSession, sessionId);
    if (task && task.repo !== repo) {
      const kept = task.worked ? ["cost_usd"] : ["cost_usd", "status", "summary", "agent_seconds", "hands_on_seconds"];
      body = Object.fromEntries(Object.entries(body).filter(([key]) => kept.includes(key)));
      known = await knownRepo(url, serviceKey, task.repo);
      repo = known.name;
      noteOnly = task.worked;
    }
  }

  // Build only the columns this post carries. Omitted columns are left as they
  // are (merge-duplicates), so an update never clobbers earlier values and the
  // DB defaults (started_at, status) apply on first insert.
  const row: Record<string, unknown> = {
    claude_session_id: sessionId,
    repo,
    source: "agent-kit",
    last_seen_at: new Date().toISOString(),
  };
  if (known.project_id !== null) row["project_id"] = known.project_id;

  const branch = body["branch"];
  if (typeof branch === "string" && branch.length > 0) row["branch"] = branch;
  const headSha = body["head_sha"];
  if (typeof headSha === "string" && headSha.length > 0) row["head_sha"] = headSha;
  const summary = body["summary"];
  if (typeof summary === "string") row["summary"] = summary;

  if (cloudSession) row["cloud_session_id"] = cloudSession;

  const commits = count(body["commits"]);
  if (commits !== undefined) row["commits"] = commits;
  const pushes = count(body["pushes"]);
  if (pushes !== undefined) row["pushes"] = pushes;
  const costUsd = Number(body["cost_usd"]);
  if (Number.isFinite(costUsd) && costUsd >= 0) row["cost_usd"] = costUsd;

  const agentSeconds = count(body["agent_seconds"]);
  if (agentSeconds !== undefined) row["agent_seconds"] = agentSeconds;
  const handsOnSeconds = count(body["hands_on_seconds"]);
  if (handsOnSeconds !== undefined) row["hands_on_seconds"] = handsOnSeconds;

  if (Array.isArray(body["prs"])) row["prs"] = body["prs"];

  if (action === "open" && !noteOnly) {
    row["status"] = "running";
    row["finished_at"] = null;
  }

  if (action === "close" && !noteOnly) {
    row["finished_at"] = new Date().toISOString();
    const status = String(body["status"] ?? "succeeded");
    row["status"] = STATUSES.has(status) ? status : "succeeded";
  } else if (typeof body["status"] === "string" && STATUSES.has(body["status"] as string)) {
    row["status"] = body["status"];
  }

  try {
    const response = await fetch(
      `${url}/rest/v1/runs?on_conflict=claude_session_id,repo`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          "content-type": "application/json",
          // Insert if new, update the matching row if it exists; keep columns
          // this post didn't send. Return the row so the caller can confirm.
          prefer: "resolution=merge-duplicates,return=representation",
        },
        body: JSON.stringify(row),
      },
    );
    if (!response.ok) {
      const text = await response.text();
      console.log(`agent-ingest: upsert failed ${response.status}: ${text}`);
      return json(502, { ok: false, error: `upsert failed: ${response.status}` });
    }
    const rows = (await response.json()) as Array<{ id?: string; status?: string }>;
    const run = rows[0] ?? {};
    if (action === "update" && run.id && run.status === "stale") {
      if (await reviveIfStale(url, serviceKey, run.id)) run.status = "running";
    }
    console.log(
      `agent-ingest: ${action} ${repo} session=${sessionId.slice(0, 8)} -> run ${run.id ?? "?"} (${run.status ?? "?"})`,
    );
    return json(200, { ok: true, action, run_id: run.id ?? null, status: run.status ?? null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`agent-ingest: upsert error: ${message}`);
    return json(502, { ok: false, error: "upsert error" });
  }
});
