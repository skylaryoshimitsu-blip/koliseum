/**
 * go-live — puts a task's work live: its SQL, its code and the deploy, in order. Then
 * checks that it worked, and starts the agent that looks at the site.
 *
 *   POST /go-live   { approval, url }                                   -> GoLiveView
 *   POST /go-live   { approval, url, start: { sha, files, at } }        -> { id }
 *   POST /go-live   { go_live }   from the database, with x-engine-secret
 *   POST /go-live   { check }     the same, once it is live
 *
 * The first two carry the owner's own sign-in, which the database checks: only the
 * owner with the second factor can look or tap. The tap is stored with the commit and
 * the SQL files that were shown. The database then hands it back here, right away or at
 * its time, and calls again every minute until it is done. That call names a stored tap
 * and nothing else, so the secret cannot put anything live that was not tapped. It is
 * deployed with verify_jwt off, like the other functions.
 *
 * GITHUB_TOKEN_MERGE is used for the merge, and to see that it may merge. The key for a
 * database is named after the connection it was found by: SB_TOKEN_MAIN_APPLY, say.
 */

import { DatabaseError } from "../../../packages/core/src/agent/database-changes.ts";
import {
  readPlan, runGoLive, samePlan, type GoLiveJob, type GoLiveRun, type GoLiveView, type PlanTarget,
} from "../../../packages/core/src/agent/go-live.ts";
import { lookText, runLiveCheck, type LiveCheckJob } from "../../../packages/core/src/agent/live-check.ts";
import { readPull } from "../../../packages/core/src/agent/pull-request.ts";
import { startSession } from "../../../packages/core/src/agent/start-session.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

/** Any origin may call: only a sign-in token counts, and another site could not have one. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
/** What a database's key may be called, so a name from the database reads nothing else. */
const KEY = /^SB_TOKEN_([A-Z0-9_]+_)?APPLY$/;
const env = (name: string) => Deno.env.get(name)?.trim() || undefined;
const keyOf = (name: string | null | undefined) => name && KEY.test(name) ? env(name) : undefined;

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return refuse(405, "POST only");

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return refuse(503, "not configured");
  const githubToken = env("GITHUB_TOKEN_OWN"), mergeToken = env("GITHUB_TOKEN_MERGE"), vercelToken = env("VERCEL_TOKEN_OWN");
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");

  const rpc = (name: string, args: Record<string, unknown>, key = serviceKey, as = `Bearer ${serviceKey}`) =>
    fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: key, authorization: as, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
  /** Asks the database, or throws. */
  const ask = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const answer = await rpc(name, args);
    if (!answer.ok) throw new Error(`${name} ${answer.status}`);
    return (answer.status === 204 ? null : await answer.json().catch(() => null)) as T;
  };
  /** For what may be said twice: how something ended. */
  const keep = async (name: string, args: Record<string, unknown>): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      try { return void await ask(name, args); } catch (error) { if (attempt === 3) throw error; }
    }
  };

  const body = (await req.json().catch(() => null)) as {
    go_live?: unknown; check?: unknown; approval?: unknown; url?: unknown; start?: { sha?: unknown; files?: unknown; at?: unknown };
  } | null;

  const secret = req.headers.get("x-engine-secret");
  if (secret !== null) {
    const matches = await rpc("engine_tick_secret_matches", { candidate: secret });
    if (!matches.ok || (await matches.json()) !== true) return refuse(401, "bad x-engine-secret");
    if (typeof body?.check === "string" && UUID.test(body.check)) {
      const check = body.check, job = await ask<(LiveCheckJob & { key: string | null }) | null>("claim_go_live_check", { go_live_check: check });
      if (!job) return json(200, { nothing: true });
      const work = (async () => {
        const results = await runLiveCheck(job, { githubToken, applyToken: keyOf(job.key), applyTokenName: job.key ?? undefined });
        // Asked once: a second answer would be no, and nobody would look. The database gives up on it by itself.
        if (!await ask<boolean>("save_go_live_check", { go_live_check: check, results })) return;
        const fireUrl = env("AGENT_BUILDER_FIRE_URL"), token = env("AGENT_BUILDER_TOKEN");
        const agent = fireUrl && token ? await startSession({ fireUrl, token, task: lookText(job) })
          : { ok: false as const, error: "AGENT_BUILDER_FIRE_URL or AGENT_BUILDER_TOKEN is not saved" };
        console.log(`go-live: check ${check} ${agent.ok ? `started ${agent.sessionId}` : agent.error}`);
        await keep("save_go_live_look", { go_live_check: check, ...(agent.ok ? { session_id: agent.sessionId, session_url: agent.sessionUrl } : { error: agent.error }) });
      })().catch((error) => console.log(`go-live: check ${check}: ${error instanceof Error ? error.message : "failed"}`));
      EdgeRuntime.waitUntil(work);
      return json(202, { started: true });
    }
    const id = body?.go_live;
    if (typeof id !== "string" || !UUID.test(id)) return refuse(400, "go_live is missing");
    const job = await ask<(GoLiveJob & { key: string | null }) | null>("claim_go_live", { go_live: id });
    if (!job) return json(200, { nothing: true });
    const work = runGoLive(job, {
      githubToken, vercelToken, mergeToken: mergeToken ?? "", applyToken: keyOf(job.key), applyTokenName: job.key ?? undefined,
      save: async (now) => {
        await keep("save_go_live", { go_live: id, ...now });
        console.log(`go-live: ${id} ${now.state ?? now.step ?? "goes on later"}`);
      },
      beginChange: (name, file_sha, sql) => ask<string>("begin_go_live_change", { go_live: id, name, file_sha, sql }),
      settleChange: (change, state, error) => keep("settle_database_change", { change, state, error: error ?? null }),
      beginMerge: () => ask<string>("begin_go_live_merge", { go_live: id }),
      settleMerge: (merge, result) => keep("settle_merge", {
        merge, ...(result.state === "merged" ? { state: result.state, merge_sha: result.mergeSha } : result),
      }),
    // Whatever broke, the database hands it back in a few minutes.
    }).catch((error) => console.log(`go-live: ${id}: ${error instanceof Error ? error.message : "failed"}`));
    EdgeRuntime.waitUntil(work);
    return json(202, { started: true });
  }

  const authorization = req.headers.get("authorization");
  if (!authorization) return refuse(401, "Sign in first.");
  if (typeof body?.approval !== "string" || typeof body.url !== "string") return refuse(400, "approval and url are needed");
  const target = { approval: body.approval, url: body.url }, start = body.start;
  const shown = start?.files as { name: string; sha: string }[] | undefined;
  if (start && (typeof start.sha !== "string" || !SHA.test(start.sha) || !Array.isArray(shown)
    || shown.some((f) => typeof f?.name !== "string" || typeof f.sha !== "string")
    || !(start.at == null || typeof start.at === "string" && !Number.isNaN(Date.parse(start.at))))) {
    return refuse(400, "start needs sha, files and at");
  }

  /** Asks as the owner. A sentence of the database's own is passed on. */
  const asOwner = async <T>(name: string, args: Record<string, unknown>): Promise<T | Response> => {
    const answer = await rpc(name, args, anonKey, authorization);
    if (answer.ok) return await answer.json() as T;
    const { code, message } = await answer.json().catch(() => ({})) as { code?: string; message?: string };
    if (code === "P0001") return refuse(409, message ?? "That is not allowed.");
    if (answer.status === 401 || answer.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    console.log(`go-live: ${name} ${answer.status} ${code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  };

  const found = await asOwner<PlanTarget & { run: GoLiveRun | null }>("task_go_live", target);
  if (found instanceof Response) return found;
  const { run, ...where } = found;
  try {
    const signal = AbortSignal.timeout(40_000);
    const pull = await readPull(where.repo, where.number, { githubToken, vercelToken, signal });
    const plan = pull.state !== "open" ? null : await readPlan(where, pull.changedFiles, {
      githubToken, mergeToken, applyToken: "key" in where.database ? keyOf(where.database.key) : undefined, signal,
    });
    if (!start) return json(200, { pull, plan, run } satisfies GoLiveView);

    const why = !plan ? "It is not open any more."
      : pull.headSha !== start.sha || !samePlan(plan, shown!) ? "It changed after you opened this. Look at it again."
      : plan.problem ?? pull.blocked ?? pull.waiting;
    if (why) return refuse(409, why);
    const id = await asOwner<string>("begin_go_live", {
      ...target, sha: start.sha, at: start.at ?? null,
      files: plan!.sql.filter((f) => !f.applied).map(({ name, sha, when }) => ({ name, sha, when })),
      site: plan!.site,
    });
    return id instanceof Response ? id : json(200, { id });
  } catch (error) {
    if (error instanceof DatabaseError) return refuse(502, error.message);
    console.log(`go-live: reading ${where.repo}#${where.number}: ${error instanceof Error ? error.message : "failed"}`);
    return refuse(502, "GitHub could not be read. Try again.");
  }
});

const refuse = (status: number, error: string) => json(status, { error });

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
