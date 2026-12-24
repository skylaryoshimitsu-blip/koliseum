/**
 * engine-tick — the Phase 1 engine runner.
 *
 * Thin by design. It resolves tokens, builds adapters and calls the jobs in
 * packages/core; it holds no sync logic of its own, so the VPS runner added in
 * a later phase can call the same jobs without a rewrite.
 *
 * Authentication: this function does its own, so it is deployed with
 * verify_jwt off. The caller must present x-engine-secret, which is compared
 * inside the database against a value held in Vault. The secret is never read
 * into this process, never logged and never stored in the repo.
 */

import {
  DiscordNotifier,
  GitHubAdapter,
  SupabaseAdapter,
  VercelAdapter,
} from "../../../packages/core/src/adapters/impl/index.ts";
import { PostgrestStore } from "../../../packages/core/src/store/postgrest.ts";
import {
  checkRuns, refreshHealth, runAutomations, runRequested, syncProject,
} from "../../../packages/core/src/jobs/index.ts";
import type {
  Connection,
  Store,
} from "../../../packages/core/src/types.ts";
import type { ProviderAdapter } from "../../../packages/core/src/jobs/sync-project.ts";

const DEFAULT_QUIET_AFTER_DAYS = 90;

Deno.serve(async (req: Request): Promise<Response> => {
  const started = Date.now();
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !serviceKey) {
    return json(500, { ok: false, error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing" });
  }

  const store = new PostgrestStore({ url, serviceKey });

  // 1. Authenticate the caller against the Vault secret, inside the database.
  const presented = req.headers.get("x-engine-secret") ?? "";
  if (!(await secretMatches(url, serviceKey, presented))) {
    return json(401, { ok: false, error: "bad or missing x-engine-secret" });
  }

  // 2. Only one runner may be live at a time.
  const settings = await store.getSettings();
  const engineHost = String(settings["engine_host"] ?? "").replace(/^"|"$/g, "");
  if (engineHost !== "supabase") {
    console.log(`engine-tick: engine_host is ${engineHost || "unset"}, not supabase — exiting`);
    return json(200, { ok: true, skipped: true, engineHost });
  }

  // 2b. Run now on the dashboard asks for one automation, without a sync.
  const notifier = new DiscordNotifier({ webhookUrl: (channel) => store.discordWebhookUrl(channel), bot: () => store.discordBot() });
  const body = (await req.json().catch(() => null)) as { automation_run?: unknown } | null;
  if (typeof body?.automation_run === "string") {
    const line = await runRequested({ store, notifier, now: new Date(), secret: (name) => Deno.env.get(name) }, body.automation_run);
    console.log(`engine-tick: automation ${line}`);
    return json(200, { ok: true, automation: line });
  }

  const quietAfterDays = Number(settings["quiet_after_days"] ?? DEFAULT_QUIET_AFTER_DAYS);
  const now = new Date();

  // 3. One connection at a time; a failure in one never reaches the others.
  const connections = await store.listConnections();
  const summaries: string[] = [];

  for (const connection of connections) {
    const token = Deno.env.get(connection.secretName);
    if (!token) {
      // Name only — never the value, and never whether some other name holds one.
      summaries.push(`${connection.label}: no secret named ${connection.secretName}`);
      await store.updateConnection(connection.id, { status: "failing" });
      console.log(`engine-tick: ${connection.label} skipped, secret ${connection.secretName} not set`);
      continue;
    }

    const adapter = adapterFor(connection, token);
    if (!adapter) {
      summaries.push(`${connection.label}: unknown provider ${connection.provider}`);
      continue;
    }

    const result = await syncProject({ connection, adapter, store, quietAfterDays, now });
    const line =
      `${connection.label}: ${result.status}` +
      ` discovered=${result.discovered} archived=${result.archived}` +
      ` detailed=${result.detailed} quiet=${result.skippedQuiet}` +
      ` events=${result.eventsInserted}` +
      (result.error ? ` error="${result.error}"` : "") +
      (result.warnings.length > 0 ? ` warnings=${result.warnings.length}` : "");
    summaries.push(line);
    console.log(`engine-tick: ${line}`);
    for (const warning of result.warnings) {
      console.log(`engine-tick:   ${connection.label} warning: ${warning}`);
    }
  }

  // 4. Recompute health for every project.
  const healthLines = await recomputeHealth(store, connections, now);
  for (const line of healthLines) console.log(`engine-tick: ${line}`);

  // 5. Flag runs whose session went quiet. A failure here never fails the tick.
  let staleRuns: number | string;
  try {
    staleRuns = await checkRuns({ store, now });
  } catch (error) {
    staleRuns = `failed: ${messageOf(error)}`;
  }
  console.log(`engine-tick: runs marked stale: ${staleRuns}`);

  // 6. Run the automations that are due, on what the sync just stored.
  let automations: string[];
  try {
    automations = await runAutomations({ store, notifier, now: new Date(), secret: (name) => Deno.env.get(name) });
  } catch (error) {
    automations = [`could not run: ${messageOf(error)}`];
  }
  for (const line of automations) console.log(`engine-tick: automation ${line}`);

  const ms = Date.now() - started;
  console.log(`engine-tick: done in ${ms}ms across ${connections.length} connection(s)`);

  return json(200, {
    ok: true,
    ms,
    connections: summaries,
    projects: healthLines,
    staleRuns,
    automations,
  });
});

async function recomputeHealth(
  store: Store,
  connections: Connection[],
  now: Date,
): Promise<string[]> {
  const lines: string[] = [];
  let projects: Awaited<ReturnType<Store["listProjects"]>> = [];
  try {
    projects = await store.listProjects();
  } catch (error) {
    lines.push(`health: could not list projects: ${messageOf(error)}`);
    return lines;
  }

  for (const project of projects) {
    try {
      const result = await refreshHealth(store, project, connections, now);
      lines.push(
        `health: ${project.name} = ${result.health}` +
          (result.changed ? " (changed)" : "") +
          (result.reason ? ` — ${result.reason}` : ""),
      );
    } catch (error) {
      lines.push(`health: ${project.name} failed: ${messageOf(error)}`);
    }
  }
  return lines;
}

function adapterFor(connection: Connection, token: string): ProviderAdapter | null {
  switch (connection.provider) {
    // No webhook can be added to a client's repos, so the sync looks for merges.
    case "github": return new GitHubAdapter({
      token, owners: connection.owners, closedPulls: connection.ownerKind === "client",
    });
    case "vercel": return new VercelAdapter({ token });
    case "supabase": return new SupabaseAdapter({ token });
    default: return null;
  }
}

/**
 * Compares the presented secret inside the database. The stored value is never
 * returned to this process, so it cannot be logged or leaked from here.
 */
async function secretMatches(
  url: string,
  serviceKey: string,
  presented: string,
): Promise<boolean> {
  if (presented.length === 0) return false;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/engine_tick_secret_matches`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        authorization: `Bearer ${serviceKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ candidate: presented }),
    });
    if (!response.ok) return false;
    return (await response.json()) === true;
  } catch {
    return false;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
