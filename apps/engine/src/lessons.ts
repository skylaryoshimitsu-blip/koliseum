/**
 * lessons — the lessons agents suggested, and the owner's decision on one.
 *
 *   POST /lessons   {}                                                    -> LessonView[]
 *   POST /lessons   { number, sha, decision: "approve" | "reject" }       -> LessonResult
 *
 * Approving merges the lesson's pull request on agent-kit and rejecting closes
 * it. The caller's own sign-in is the authentication, as for pull-request: the
 * database checks that it is the owner with the second factor. The service key
 * cannot stand in for it, so no agent can approve its own lesson. It is deployed
 * with verify_jwt off, like the other functions.
 *
 * GITHUB_TOKEN_MERGE can write and is used for the decision alone.
 */

import { approveLesson, readLessons, rejectLesson, type LessonView } from "../../../packages/core/src/agent/lessons.ts";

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

  const body = (await req.json().catch(() => null)) as { number?: unknown; sha?: unknown; decision?: unknown } | null;
  if (!body || typeof body !== "object") return refuse(400, "a JSON body is needed");
  const { number, sha, decision } = body;
  const deciding = decision !== undefined;
  if (deciding && !(Number.isSafeInteger(number) && (number as number) > 0 && typeof sha === "string" && SHA.test(sha) &&
    (decision === "approve" || decision === "reject"))) return refuse(400, "number, a full commit id and approve or reject are needed");

  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const mergeToken = Deno.env.get("GITHUB_TOKEN_MERGE")?.trim();
  if (!githubToken) return refuse(503, "GITHUB_TOKEN_OWN is not set.");
  if (deciding && !mergeToken) return refuse(503, "GITHUB_TOKEN_MERGE is not set, so nothing can be decided from here.");
  const deps = { githubToken, signal: AbortSignal.timeout(40_000) };

  const rpc = (name: string, args: Record<string, unknown>, key: string, as: string) =>
    fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: key, authorization: as, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
  const notAllowed = async (name: string, answer: Response) => {
    if (answer.status === 401 || answer.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    console.log(`lessons: ${name} ${answer.status} ${(await answer.json().catch(() => ({})) as { code?: string }).code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  };

  if (!deciding) {
    // Asked with no names first: this is what checks who is asking.
    const allowed = await rpc("lesson_sources", { runs: [] }, anonKey, authorization);
    if (!allowed.ok) return await notAllowed("lesson_sources", allowed);
    try {
      const lessons = await readLessons(deps);
      const runs = lessons.flatMap((l) => l.run ?? []);
      const known = runs.length ? await rpc("lesson_sources", { runs }, anonKey, authorization) : null;
      const sources = known?.ok ? await known.json() as (NonNullable<LessonView["source"]> & { run: string })[] : [];
      return json(200, lessons.map((l): LessonView => {
        const { run: _, ...source } = sources.find((s) => s.run === l.run) ?? { run: null };
        return { ...l, source: "project" in source ? source : null };
      }));
    } catch (error) {
      console.log(`lessons: reading: ${error instanceof Error ? error.message : "failed"}`);
      return refuse(502, "The lessons could not be read from GitHub. Try again.");
    }
  }

  const begun = await rpc("begin_lesson", { number, sha, decision }, anonKey, authorization);
  if (!begun.ok) return await notAllowed("begin_lesson", begun);
  const id = await begun.json() as string;

  const write = { ...deps, mergeToken: mergeToken! };
  const { mergeSha, ...result } = decision === "approve"
    ? await approveLesson(number as number, sha as string, write)
    : { ...await rejectLesson(number as number, write), mergeSha: undefined };
  console.log(`lessons: ${decision} #${number} ${result.state}`);
  // Only the saving is tried again, never the decision.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const saved = await rpc("settle_lesson", { lesson: id, ...result, ...(mergeSha ? { merge_sha: mergeSha } : {}) }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
    if (saved?.ok) break;
    console.log(`lessons: decision ${id} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
  }
  return json(200, result);
});

const refuse = (status: number, error: string) => json(status, { error });

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
