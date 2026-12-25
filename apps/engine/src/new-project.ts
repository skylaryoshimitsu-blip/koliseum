/**
 * new-project — makes a new project's GitHub repo, Vercel project and database.
 *
 *   POST /new-project   { name, kind, about, database }                  -> NewProjectPlan, and makes nothing
 *   POST /new-project   { name, kind, about, database, confirm: true }   -> NewProjectResult
 *
 * The caller's own sign-in is the authentication, as for pull-request: the database
 * checks that it is the owner with the second factor before anything is made, and the
 * service key cannot stand in for it. It is deployed with verify_jwt off, like the others.
 *
 * GITHUB_TOKEN_CREATE makes the repo and is used for nothing else.
 */

import { createProject, noDatabase, REPO_OWNER, slugOf, takenBy, type NewProjectPlan, type NewProjectResult } from "../../../packages/core/src/agent/new-project.ts";

/** Any origin may call: only a sign-in token counts, and another site could not have one. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
interface Row { id: string; created_at: string; repo_made: boolean; database_id: string | null; project_id: string; approval_id: string }

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return refuse(405, "POST only");

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return refuse(503, "not configured");

  const authorization = req.headers.get("authorization");
  if (!authorization) return refuse(401, "Sign in first.");

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const about = typeof body?.about === "string" ? body.about.trim() : "";
  const kind = body?.kind;
  if (!name || !about || (kind !== "zenyra" && kind !== "personal")) return refuse(400, "Give the project a name and say what it should do.");
  if (name.length > 60) return refuse(400, "That name is over 60 characters. Make it shorter.");
  if (about.length > 10_000) return refuse(400, "That description is over 10,000 characters. Make it shorter.");
  const slug = slugOf(name);
  if (!slug) return refuse(400, "The name needs at least one letter or number from A to Z or 0 to 9.");
  const repo = `${REPO_OWNER}/${slug}`;

  const githubToken = Deno.env.get("GITHUB_TOKEN_OWN")?.trim();
  const vercelToken = Deno.env.get("VERCEL_TOKEN_OWN")?.trim();
  const createToken = Deno.env.get("GITHUB_TOKEN_CREATE")?.trim();
  if (!githubToken || !vercelToken) return refuse(503, "GITHUB_TOKEN_OWN or VERCEL_TOKEN_OWN is not set.");
  if (!createToken) return refuse(503, "GITHUB_TOKEN_CREATE is not set, so nothing can be made from here.");
  const deps = { githubToken, vercelToken, signal: AbortSignal.timeout(120_000) };

  const rpc = (fn: string, args: Record<string, unknown>, key: string, as: string) =>
    fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: key, authorization: as, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
  const notAllowed = async (fn: string, answer: Response) => {
    if (answer.status === 401 || answer.status === 403) return refuse(401, "Your sign-in has expired. Sign in again.");
    const said = await answer.json().catch(() => ({})) as { code?: string; message?: string };
    // P0001 is a sentence written for the owner.
    if (said.code === "P0001" && said.message) return refuse(409, said.message);
    console.log(`new-project: ${fn} ${answer.status} ${said.code ?? ""}`);
    return refuse(500, "That did not go through. Try again.");
  };

  const checked = await rpc("check_new_project", { name, repo }, anonKey, authorization);
  if (!checked.ok) return await notAllowed("check_new_project", checked);
  const [earlier] = await checked.json() as Row[];
  // One that an earlier attempt made stays part of the project.
  const database = body?.database === true || Boolean(earlier?.database_id);
  if (!earlier || (database && !earlier.database_id)) {
    try {
      const problem = (earlier ? null : await takenBy(slug, deps))
        ?? (database ? await noDatabase(slug, earlier?.created_at ?? null, deps) : null);
      if (problem) return refuse(409, problem);
    } catch (error) {
      console.log(`new-project: checking the name: ${error instanceof Error ? error.message : "failed"}`);
      return refuse(502, "GitHub or Vercel could not be read, so nothing was made. Try again.");
    }
  }
  if (body?.confirm !== true) return json(200, { name, repo, repoMade: earlier?.repo_made ?? false, database } satisfies NewProjectPlan);

  const begun = await rpc("begin_new_project", { name, kind, about, repo, with_database: database }, anonKey, authorization);
  if (!begun.ok) return await notAllowed("begin_new_project", begun);
  const row = await begun.json() as Row;

  const { githubId, vercelId, databaseId, error } = await createProject(slug, row.created_at, database, { ...deps, createToken });
  console.log(`new-project: ${row.id} repo ${githubId ? "made" : "not made"}, site ${vercelId ? "made" : "not made"}, database ${databaseId ? "made" : database ? "not made" : "not wanted"}`);
  // Only the saving is tried again, never the making.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const saved = await rpc("settle_new_project", {
      made: row.id, github_id: githubId ?? null, vercel_id: vercelId ?? null, error: error ?? null, database_id: databaseId ?? null,
    }, serviceKey, `Bearer ${serviceKey}`).catch(() => null);
    if (saved?.ok) {
      const done = await saved.json() as Row;
      return json(200, (error
        ? { state: "stopped", repoMade: done.repo_made, error }
        : { state: "created", projectId: done.project_id, approvalId: done.approval_id, repo }) satisfies NewProjectResult);
    }
    console.log(`new-project: ${row.id} not saved, ${saved?.status ?? "no answer"} (${attempt})`);
  }
  return json(200, {
    state: "stopped", repoMade: Boolean(githubId),
    error: error ?? "Everything was made, but Koliseum could not save them. Wait three minutes and try again: nothing is made twice.",
  } satisfies NewProjectResult);
});

const refuse = (status: number, error: string) => json(status, { error });

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
