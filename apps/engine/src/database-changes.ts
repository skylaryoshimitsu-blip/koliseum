/**
 * database-changes — shows the database changes a new project still needs, and applies them.
 *
 *   POST /database-changes   { approval: uuid }                              -> DatabaseView
 *   POST /database-changes   { approval: uuid, apply: [{ name, sha }, …] }   -> ApplyResult
 *
 * Applying happens only when the owner confirms it on the task's page. The caller's own
 * sign-in is the authentication, as for pull-request: the database checks that it is the
 * owner with the second factor, and names the database, which is always one Koliseum
 * made. The service key cannot stand in for it, so nothing that runs by itself can
 * apply anything. It is deployed with verify_jwt off, like the other functions.
 *
 * SB_TOKEN_APPLY can change databases and is used by this function alone.
 */

import { applyChanges, DatabaseError, readChanges, type DatabaseChange, type Target } from "../../../packages/core/src/agent/database-changes.ts";

/** Any origin may call: only a sign-in token counts, and another site could not have one. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return refuse(405, "POST only");

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return refuse(503, "not configured");

  const authorization = req.headers.get("authorization");
  if (!authorization) return refuse(401, "Sign in first.");

  const body = (await req.json().catch(() => null)) as { approval?: unknown; apply?: unknown } | null;
  if (typeof body?.approval !== "string" || !UUID.test(body.approval)) return refuse(400, "approval is needed");
  const { approval, apply } = body;
  if (apply !== undefined && !isShown(apply)) return refuse(400, "apply must list the changes that were shown");

  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const applyToken = Deno.env.get("SB_TOKEN_APPLY")?.trim();
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");
  if (!applyToken) return refuse(503, "SB_TOKEN_APPLY is not set, so database changes cannot be read or applied.");
  const deps = { githubToken, applyToken, signal: AbortSignal.timeout(120_000) };

  const rpc = (name: string, args: Record<string, unknown>, key: string, as: string) =>
    fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: key, authorization: as, "content-type": "application/json" },
      body: JSON.stringify(args),
    });

  const found = await rpc("task_database", { approval }, anonKey, authorization);
  if (found.status === 401 || found.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
  if (!found.ok) {
    console.log(`database-changes: task_database ${found.status}`);
    return refuse(500, "That did not go through. Try again.");
  }
  const target = await found.json() as Target | null;
  if (!target) return refuse(409, "Koliseum did not make a database for this project.");
  // The token can reach Koliseum's own database too.
  if (new URL(url).hostname.split(".")[0] === target.database_id) return refuse(409, "Koliseum does not change its own database from here.");

  try {
    if (apply === undefined) return json(200, await readChanges(target, deps));

    const result = await applyChanges(target, apply, {
      ...deps,
      begin: async (change: DatabaseChange) => {
        const begun = await rpc("begin_database_change", { approval, name: change.name, file_sha: change.sha, sql: change.sql }, anonKey, authorization);
        if (begun.ok) return await begun.json() as string;
        const { code, message } = await begun.json().catch(() => ({})) as { code?: string; message?: string };
        console.log(`database-changes: begin_database_change ${begun.status} ${code ?? ""}`);
        // P0001 is one of the function's own sentences, written to be read.
        throw new DatabaseError(code === "P0001" && message ? message
          : begun.status === 401 || begun.status === 403 ? "Your sign-in has expired. Sign in again." : "Koliseum could not record it, so it was not applied. Try again.");
      },
      settle: async (change, state, error) => {
        // Only the saving is tried again, never the change.
        for (let attempt = 1; attempt <= 3; attempt++) {
          const saved = await rpc("settle_database_change", { change, state, error: error ?? null }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
          if (saved?.ok) return;
          console.log(`database-changes: ${change} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
        }
      },
    });
    console.log(`database-changes: ${target.database_id} ${result.applied.length} of ${apply.length} applied`);
    return json(200, result);
  } catch (error) {
    if (error instanceof DatabaseError) return refuse(502, error.message);
    console.log(`database-changes: ${error instanceof Error ? error.message : "failed"}`);
    return refuse(500, "That did not go through. Look again before you retry.");
  }
});

function isShown(value: unknown): value is { name: string; sha: string }[] {
  return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v?.name === "string" && typeof v?.sha === "string");
}

const refuse = (status: number, error: string) => json(status, { error });

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
