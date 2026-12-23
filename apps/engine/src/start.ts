/**
 * agent-start — starts one Claude Code session for a task.
 *
 * It exists because the scheduled task's token lives only in this project's
 * function secrets. It is deployed with verify_jwt off and does its own check:
 * the caller must present x-engine-secret, compared inside the database like
 * engine-tick's. Nothing calls it on its own.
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
  if (!fireUrl || !token) return json(500, { ok: false, error: "AGENT_BUILDER_FIRE_URL or AGENT_BUILDER_TOKEN is not set" });

  const body = (await req.json().catch(() => null)) as { task?: unknown } | null;
  if (typeof body?.task !== "string") return json(400, { ok: false, error: "task is missing" });

  const result = await startSession({ fireUrl, token, task: body.task });
  console.log(`agent-start: ${result.ok ? `started ${result.sessionId}` : result.error}`);
  return json(result.ok ? 200 : 502, result);
});

/** Compared inside the database, so the stored value never reaches this process. */
async function secretMatches(url: string, serviceKey: string, presented: string): Promise<boolean> {
  if (!presented) return false;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/engine_tick_secret_matches`, {
      method: "POST",
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ candidate: presented }),
    });
    return response.ok && (await response.json()) === true;
  } catch {
    return false;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
