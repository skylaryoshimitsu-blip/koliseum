/**
 * agent-ingest — records agent-kit sessions as runs in the Koliseum core.
 *
 * agent-kit's hooks POST here when a session starts, commits/pushes/opens a PR,
 * and ends. Each session+repo is one row in public.runs, upserted on
 * (claude_session_id, repo), so repeated posts during a session update one run
 * rather than piling up. A run is never tied to a project here: the dashboard
 * links it to one at read time by matching its repo, so grouping a repo later
 * files its past runs with no backfill.
 *
 * Authentication: this function does its own, so it is deployed with verify_jwt
 * off. The caller presents x-ingest-secret, compared inside the database against
 * a value held in Vault (public.agent_ingest_secret_matches). The secret is
 * never read into this process, never logged and never stored in the repo.
 *
 * Writes use the service role, which bypasses RLS. The function accepts only a
 * small, validated shape; it never runs caller-supplied SQL.
 */

type Action = "open" | "update" | "close";
const ACTIONS: ReadonlySet<string> = new Set(["open", "update", "close"]);
const STATUSES: ReadonlySet<string> = new Set([
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A non-negative integer, or undefined if the input isn't a usable number. */
function count(value: unknown): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.floor(n);
}

async function secretMatches(
  url: string,
  serviceKey: string,
  presented: string,
): Promise<boolean> {
  if (presented.length === 0) return false;
  try {
    const response = await fetch(
      `${url}/rest/v1/rpc/agent_ingest_secret_matches`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ candidate: presented }),
      },
    );
    if (!response.ok) return false;
    return (await response.json()) === true;
  } catch {
    return false;
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "POST only" });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return json(500, {
      ok: false,
      error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing",
    });
  }

  const presented = req.headers.get("x-ingest-secret") ?? "";
  if (!(await secretMatches(url, serviceKey, presented))) {
    return json(401, { ok: false, error: "bad or missing x-ingest-secret" });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "body must be JSON" });
  }

  const action = String(body["action"] ?? "");
  if (!ACTIONS.has(action)) {
    return json(400, { ok: false, error: "action must be open, update or close" });
  }
  const sessionId = String(body["session_id"] ?? "").trim();
  const repo = String(body["repo"] ?? "").trim();
  if (sessionId.length === 0 || repo.length === 0) {
    return json(400, { ok: false, error: "session_id and repo are required" });
  }

  // Build only the columns this post carries. Omitted columns are left as they
  // are (merge-duplicates), so an update never clobbers earlier values and the
  // DB defaults (started_at, status) apply on first insert.
  const row: Record<string, unknown> = {
    claude_session_id: sessionId,
    repo,
    source: "agent-kit",
  };

  const branch = body["branch"];
  if (typeof branch === "string" && branch.length > 0) row["branch"] = branch;
  const headSha = body["head_sha"];
  if (typeof headSha === "string" && headSha.length > 0) row["head_sha"] = headSha;
  const summary = body["summary"];
  if (typeof summary === "string") row["summary"] = summary;

  const commits = count(body["commits"]);
  if (commits !== undefined) row["commits"] = commits;
  const pushes = count(body["pushes"]);
  if (pushes !== undefined) row["pushes"] = pushes;
  const costUsd = Number(body["cost_usd"]);
  if (Number.isFinite(costUsd) && costUsd >= 0) row["cost_usd"] = costUsd;

  if (Array.isArray(body["prs"])) row["prs"] = body["prs"];

  if (action === "open") {
    row["status"] = "running";
  }

  if (action === "close") {
    row["finished_at"] = new Date().toISOString();
    const status = String(body["status"] ?? "succeeded");
    row["status"] = STATUSES.has(status) ? status : "succeeded";
  } else if (typeof body["status"] === "string" && STATUSES.has(body["status"] as string)) {
    row["status"] = body["status"];
  }

  try {
    const response = await fetch(
      `${url}/rest/v1/runs?on_conflict=claude_session_id,repo`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          "content-type": "application/json",
          // Insert if new, update the matching row if it exists; keep columns
          // this post didn't send. Return the row so the caller can confirm.
          prefer: "resolution=merge-duplicates,return=representation",
        },
        body: JSON.stringify(row),
      },
    );
    if (!response.ok) {
      const text = await response.text();
      console.log(`agent-ingest: upsert failed ${response.status}: ${text}`);
      return json(502, { ok: false, error: `upsert failed: ${response.status}` });
    }
    const rows = (await response.json()) as Array<{ id?: string; status?: string }>;
    const run = rows[0] ?? {};
    console.log(
      `agent-ingest: ${action} ${repo} session=${sessionId.slice(0, 8)} -> run ${run.id ?? "?"} (${run.status ?? "?"})`,
    );
    return json(200, { ok: true, action, run_id: run.id ?? null, status: run.status ?? null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`agent-ingest: upsert error: ${message}`);
    return json(502, { ok: false, error: "upsert error" });
  }
});
