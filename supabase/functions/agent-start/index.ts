// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/start.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/start.ts (or the core jobs and
// adapters), then regenerate from the repo root:
//
//     pnpm build:engine
//
// It is committed rather than built on deploy so that what Supabase runs is
// exactly what was reviewed on the branch.


// ../../packages/core/src/agent/start-session.ts
var MAX_TASK = 65536;
var FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_]+\/fire$/;
async function startSession(input) {
  const task = input.task.trim();
  if (!task) return failed("the task is empty");
  if (task.length > MAX_TASK) return failed(`the task is over ${MAX_TASK} characters`);
  if (!FIRE_URL.test(input.fireUrl)) return failed("the saved address is not a Claude Code fire URL");
  const send = input.fetch ?? fetch;
  let response;
  try {
    response = await send(input.fireUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${input.token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "experimental-cc-routine-2026-04-01",
        "content-type": "application/json"
      },
      body: JSON.stringify({ text: task }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 3e4)
    });
  } catch {
    return failed("no answer from Claude Code", true);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = [body?.error?.type, body?.error?.message].filter((x) => typeof x === "string").join(": ");
    return failed(`Claude Code answered ${response.status}${reason ? ` ${reason}` : ""}`, response.status >= 500);
  }
  const { claude_code_session_id: id, claude_code_session_url: url } = body ?? {};
  if (typeof id !== "string" || typeof url !== "string") return failed("Claude Code's answer had no session in it", true);
  return { ok: true, sessionId: id, sessionUrl: url };
}
function failed(error, mayHaveStarted = false) {
  return { ok: false, error, mayHaveStarted };
}

// src/start.ts
Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json(500, { ok: false, error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing" });
  if (!await secretMatches(url, serviceKey, req.headers.get("x-engine-secret") ?? "")) {
    return json(401, { ok: false, error: "bad or missing x-engine-secret" });
  }
  const fireUrl = Deno.env.get("AGENT_BUILDER_FIRE_URL")?.trim();
  const token = Deno.env.get("AGENT_BUILDER_TOKEN")?.trim();
  if (!fireUrl || !token) return json(500, { ok: false, error: "AGENT_BUILDER_FIRE_URL or AGENT_BUILDER_TOKEN is not set" });
  const body = await req.json().catch(() => null);
  if (typeof body?.task !== "string") return json(400, { ok: false, error: "task is missing" });
  const result = await startSession({ fireUrl, token, task: body.task });
  console.log(`agent-start: ${result.ok ? `started ${result.sessionId}` : result.error}`);
  return json(result.ok ? 200 : 502, result);
});
async function secretMatches(url, serviceKey, presented) {
  if (!presented) return false;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/engine_tick_secret_matches`, {
      method: "POST",
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ candidate: presented })
    });
    return response.ok && await response.json() === true;
  } catch {
    return false;
  }
}
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
