/**
 * pull-request — shows one of a task's pull requests, and merges it.
 *
 *   POST /pull-request   { approval: uuid, url: string }               -> TaskPull
 *   POST /pull-request   { approval: uuid, url: string, merge: sha }   -> MergeResult
 *
 * Merging is the one thing Koliseum writes to GitHub, and it happens only when
 * the owner confirms it on the task's page. The caller's own sign-in is the
 * authentication, as in chat: it is handed to begin_merge, and the database
 * checks that it is the owner with the second factor and that this pull request
 * may be merged. The service key cannot stand in for it, so nothing that runs by
 * itself can merge. It is deployed with verify_jwt off, like the other functions.
 *
 * GITHUB_TOKEN_MERGE can write and is used for the merge request alone.
 */

import { mergePull, readPull, type MergeResult, type TaskPull } from "../../../packages/core/src/agent/pull-request.ts";

/** Any origin may call: only a sign-in token counts, and another site could not have one. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const SHA = /^[0-9a-f]{40}$/;

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return refuse(405, "POST only");

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return refuse(503, "not configured");

  const authorization = req.headers.get("authorization");
  if (!authorization) return refuse(401, "Sign in first.");

  const body = (await req.json().catch(() => null)) as { approval?: unknown; url?: unknown; merge?: unknown } | null;
  if (typeof body?.approval !== "string" || typeof body.url !== "string") return refuse(400, "approval and url are needed");
  const merging = body.merge !== undefined;
  if (merging && (typeof body.merge !== "string" || !SHA.test(body.merge))) return refuse(400, "merge must be a full commit id");

  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const mergeToken = Deno.env.get("GITHUB_TOKEN_MERGE")?.trim();
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");
  if (merging && !mergeToken) return refuse(503, "GITHUB_TOKEN_MERGE is not set, so nothing can be merged from here.");
  const deps = { githubToken, vercelToken: Deno.env.get("VERCEL_TOKEN_OWN")?.trim(), signal: AbortSignal.timeout(40_000) };

  const rpc = (name: string, args: Record<string, unknown>, key: string, as: string) =>
    fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: key, authorization: as, "content-type": "application/json" },
      body: JSON.stringify(args),
    });

  const target = { approval: body.approval, url: body.url };
  const allowed = merging
    ? await rpc("begin_merge", { ...target, sha: body.merge }, anonKey, authorization)
    : await rpc("task_pull", target, anonKey, authorization);
  if (!allowed.ok) {
    const { code, message } = await allowed.json().catch(() => ({})) as { code?: string; message?: string };
    // P0001 is one of the function's own sentences, written to be read.
    if (code === "P0001") return refuse(409, message ?? "That is not allowed.");
    if (allowed.status === 401 || allowed.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    console.log(`pull-request: ${merging ? "begin_merge" : "task_pull"} ${allowed.status} ${code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  }
  const { repo, number, client, merges, id } = await allowed.json() as {
    repo: string; number: number; client: boolean; merges: boolean; id?: string;
  };

  if (!merging) {
    try {
      const pull = await readPull(repo, number, deps);
      const theirs = pull.state === "open" && !merges ? { waiting: null, blocked: "The client's team merges it, on GitHub." } : {};
      return json(200, { ...pull, ...theirs, client } satisfies TaskPull);
    } catch (error) {
      console.log(`pull-request: reading ${repo}#${number}: ${error instanceof Error ? error.message : "failed"}`);
      return refuse(502, "GitHub could not be read. Try again.");
    }
  }

  const result: MergeResult = await mergePull(repo, number, body.merge as string, { ...deps, mergeToken: mergeToken! });
  console.log(`pull-request: merge ${repo}#${number} ${result.state}`);
  // Only the saving is tried again, never the merge.
  const outcome = result.state === "merged" ? { state: result.state, merge_sha: result.mergeSha } : result;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const saved = await rpc("settle_merge", { merge: id, ...outcome }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
    if (saved?.ok) break;
    console.log(`pull-request: merge ${id} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
  }
  return json(200, result);
});

const refuse = (status: number, error: string) => json(status, { error });

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
