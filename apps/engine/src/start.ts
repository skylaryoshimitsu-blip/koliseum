/**
 * agent-start — starts one Claude Code session for an approved spec.
 *
 * It exists because the scheduled tasks' tokens live only in this project's
 * function secrets. There is one task for the owner's projects, one for clients'
 * that runs without the owner's keys, and one for each setup an agent can have,
 * with its own model and accounts. The database says which a start is for, and
 * one never stands in for another. It is deployed with verify_jwt off and does its own check:
 * the caller must present x-engine-secret, compared inside the database like
 * engine-tick's. start_agent and request_changes call it, with the id of a start
 * they have recorded; what the session is told comes from that row, never from the caller.
 */

import { LINK_HOURS, startSession, taskText, type AgentTask } from "../../../packages/core/src/agent/start-session.ts";

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json(500, { ok: false, error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing" });

  if (!(await secretMatches(url, serviceKey, req.headers.get("x-engine-secret") ?? ""))) {
    return json(401, { ok: false, error: "bad or missing x-engine-secret" });
  }

  const body = (await req.json().catch(() => null)) as { start?: unknown } | null;
  if (typeof body?.start !== "string") return json(400, { ok: false, error: "start is missing" });

  const claimed = await rpc(url, serviceKey, "claim_agent_start", { start: body.start });
  if (!claimed.ok) return json(502, { ok: false, error: `claim_agent_start ${claimed.status}` });
  const work = (await claimed.json()) as (Omit<AgentTask, "files"> & {
    client: boolean; setup?: string | null; files?: { name: string; size: number; path: string }[];
  }) | null;
  if (!work) return json(409, { ok: false, error: "no such start, or it was already used" });

  const task = work.client !== false ? "AGENT_CLIENT" : work.setup ? `AGENT_SETUP_${work.setup}` : "AGENT_BUILDER";
  const fireUrl = Deno.env.get(`${task}_FIRE_URL`)?.trim();
  const token = Deno.env.get(`${task}_TOKEN`)?.trim();
  const missing = [!fireUrl && `${task}_FIRE_URL`, !token && `${task}_TOKEN`].filter(Boolean).join(" and ");
  const files = await Promise.all((work.files ?? []).map(async ({ name, size, path }) =>
    ({ name, size, url: await fileLink(url, serviceKey, path) })));
  // An agent without its files would guess at them.
  const lost = files.filter((f) => !f.url).map((f) => f.name).join(", ");
  const result = !fireUrl || !token ? notStarted(`${missing} not saved yet`)
    : lost ? notStarted(`these files could not be read: ${lost}`)
    : await startSession({ fireUrl, token, task: taskText({ ...work, files: files as { name: string; size: number; url: string }[] }) });
  console.log(`agent-start: ${body.start} ${result.ok ? `started ${result.sessionId}` : result.error}`);

  // Only the saving is tried again, never the start.
  const outcome = result.ok
    ? { state: "started", session_id: result.sessionId, session_url: result.sessionUrl }
    : { state: result.mayHaveStarted ? "unclear" : "refused", error: result.error };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const saved = await rpc(url, serviceKey, "settle_agent_start", { start: body.start, ...outcome }).catch(() => null);
    if (saved?.ok) break;
    console.log(`agent-start: ${body.start} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
  }
  return json(result.ok ? 200 : 502, result);
});

const notStarted = (error: string) => ({ ok: false as const, mayHaveStarted: false, error });

/** An address anyone who has it can fetch this one file from, for a while. The agent has no sign-in here. */
async function fileLink(url: string, serviceKey: string, path: string): Promise<string | null> {
  try {
    const response = await fetch(`${url}/storage/v1/object/sign/chat-files/${encodeURIComponent(path)}`, {
      method: "POST",
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ expiresIn: LINK_HOURS * 3600 }),
    });
    const { signedURL } = (await response.json()) as { signedURL?: unknown };
    return response.ok && typeof signedURL === "string" ? `${url}/storage/v1${signedURL}` : null;
  } catch {
    return null;
  }
}

function rpc(url: string, serviceKey: string, name: string, args: Record<string, unknown>): Promise<Response> {
  return fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
}

/** Compared inside the database, so the stored value never reaches this process. */
async function secretMatches(url: string, serviceKey: string, presented: string): Promise<boolean> {
  if (!presented) return false;
  try {
    const response = await rpc(url, serviceKey, "engine_tick_secret_matches", { candidate: presented });
    return response.ok && (await response.json()) === true;
  } catch {
    return false;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
