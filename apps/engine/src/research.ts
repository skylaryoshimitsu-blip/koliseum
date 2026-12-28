/**
 * research — works on one piece of deep research a tap started.
 *
 *   POST /research   { research: uuid }   from the database, with x-engine-secret
 *
 * The database calls it when one is started or stopped and once a minute while
 * one is going. Each call takes one look at the researcher on Anthropic's
 * servers, does the next thing, and saves how it stands. claim_research gives a
 * job to one call at a time, so two never act on it together.
 *
 * Only the database calls it, so it is deployed with verify_jwt off and checks
 * the secret itself, like the other functions.
 */

import { researchClient, researchTrouble, workOnResearch, type ResearchJob } from "../../../packages/core/src/chat/research.ts";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json(503, { error: "not configured" });

  /** Asks the database, or throws. */
  const ask = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const answer = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!answer.ok) throw new Error(`${name} ${answer.status}`);
    return (answer.status === 204 ? null : await answer.json().catch(() => null)) as T;
  };
  /** For what may be said twice. */
  const keep = async (name: string, args: Record<string, unknown>): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      try { return void await ask(name, args); } catch (error) { if (attempt === 3) throw error; }
    }
  };

  const secret = req.headers.get("x-engine-secret");
  if (!secret || await ask<boolean>("engine_tick_secret_matches", { candidate: secret }) !== true) {
    return json(401, { error: "bad x-engine-secret" });
  }
  const id = ((await req.json().catch(() => null)) as { research?: unknown } | null)?.research;
  if (typeof id !== "string" || !UUID.test(id)) return json(400, { error: "research is missing" });

  const job = await ask<ResearchJob | null>("claim_research", { research: id });
  if (!job) return json(200, { nothing: true });
  const end = (report: string | null, error?: string) => {
    console.log(`research: ${id} ${report ? "done" : `failed: ${error}`}`);
    return keep("end_research", { research: id, report, error: error ?? null });
  };
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY")?.trim();
  if (!apiKey) {
    await end(null, "Claude is not connected: ANTHROPIC_API_KEY has not been saved.");
    return json(200, { ended: true });
  }

  EdgeRuntime.waitUntil(workOnResearch(job, {
    client: researchClient(apiKey),
    saveSetup: (setup) => keep("save_research_setup", { setup }),
    save: (now) => keep("save_research", { research: id, now_is: now }),
    end,
  // Whatever broke, the next minute's look goes on from what was saved.
  }).catch((error) => console.log(`research: ${id}: ${researchTrouble(error)}`)));
  return json(202, { started: true });
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
