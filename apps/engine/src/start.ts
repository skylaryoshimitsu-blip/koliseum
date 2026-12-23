/**
 * agent-start — starts one Claude Code session for an approved spec.
 *
 * It exists because the scheduled task's token lives only in this project's
 * function secrets. It is deployed with verify_jwt off and does its own check:
 * the caller must present x-engine-secret, compared inside the database like
 * engine-tick's. confirm_chat_action calls it, with the id of a start it has
 * recorded; what the session is told comes from that row, never from the caller.
 */

import { startSession } from "../../../packages/core/src/agent/start-session.ts";

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json(500, { ok: false, error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing" });

  if (!(await secretMatches(url, serviceKey, req.headers.get("x-engine-secret") ?? ""))) {
    return json(401, { ok: false, error: "bad or missing x-engine-secret" });
  }

  const fireUrl = Deno.env.get("AGENT_BUILDER_FIRE_URL")?.trim();
  const token = Deno.env.get("AGENT_BUILDER_TOKEN")?.trim();

  const body = (await req.json().catch(() => null)) as { start?: unknown } | null;
  if (typeof body?.start !== "string") return json(400, { ok: false, error: "start is missing" });

  const claimed = await rpc(url, serviceKey, "claim_agent_start", { start: body.start });
  if (!claimed.ok) return json(502, { ok: false, error: `claim_agent_start ${claimed.status}` });
  const work = (await claimed.json()) as { repo: string; title: string; spec: string } | null;
  if (!work) return json(409, { ok: false, error: "no such start, or it was already used" });

  const result = fireUrl && token
    ? await startSession({ fireUrl, token, task: `Repo: ${work.repo}\nTask: ${work.title}\n\n${work.spec}` })
    : { ok: false as const, mayHaveStarted: false, error: "AGENT_BUILDER_FIRE_URL or AGENT_BUILDER_TOKEN is not set" };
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
