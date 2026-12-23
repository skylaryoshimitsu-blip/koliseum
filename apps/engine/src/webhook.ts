/**
 * webhook-in — receives GitHub and Vercel events the moment they happen.
 *
 *   POST /webhook-in/github   signed with GITHUB_WEBHOOK_SECRET (x-hub-signature-256)
 *   POST /webhook-in/vercel   signed with VERCEL_WEBHOOK_SECRET (x-vercel-signature)
 *
 * The signature is the authentication, so this is deployed with verify_jwt off.
 * It is checked against the raw body before anything is parsed or stored; a bad
 * one gets 401 and a log line. The 5-minute sync stays as the backup for
 * anything missed.
 *
 * It only ever reads from the providers: one lookup, for why a deploy failed.
 */

import { DiscordNotifier, VercelAdapter } from "../../../packages/core/src/adapters/impl/index.ts";
import { signatureMatches } from "../../../packages/core/src/adapters/impl/signature.ts";
import { receiveWebhook, runAutomations } from "../../../packages/core/src/jobs/index.ts";
import { PostgrestStore } from "../../../packages/core/src/store/postgrest.ts";

/** Far above a normal delivery; anything larger is left to the sync. */
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const LOOKUP_TIMEOUT_MS = 5_000;

const PROVIDERS = {
  github: { secretName: "GITHUB_WEBHOOK_SECRET", header: "x-hub-signature-256", prefix: "sha256=", algorithm: "SHA-256" },
  vercel: { secretName: "VERCEL_WEBHOOK_SECRET", header: "x-vercel-signature", prefix: "", algorithm: "SHA-1" },
} as const;

Deno.serve(async (req: Request): Promise<Response> => {
  const provider = new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? "";
  if (provider !== "github" && provider !== "vercel") return json(404, { ok: false, error: "not found" });
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });

  const { secretName, header, prefix, algorithm } = PROVIDERS[provider];
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const secret = Deno.env.get(secretName)?.trim();
  if (!url || !serviceKey || !secret) {
    console.log(`webhook-in: ${provider} refused, ${secret ? "SUPABASE_URL or key" : secretName} not set`);
    return json(503, { ok: false, error: "not configured" });
  }

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return json(413, { ok: false, error: "too large" });
  }
  const body = new Uint8Array(await req.arrayBuffer());
  const presented = req.headers.get(header) ?? "";
  const valid = presented.startsWith(prefix) &&
    await signatureMatches(algorithm, secret, body, presented.slice(prefix.length));
  if (!valid) {
    console.log(`webhook-in: ${provider} rejected, ${presented ? "bad" : "missing"} signature`);
    return json(401, { ok: false, error: "bad signature" });
  }

  let delivery: unknown;
  try {
    delivery = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { ok: false, error: "body must be JSON" });
  }

  const kind = req.headers.get("x-github-event") ?? "";
  const store = new PostgrestStore({ url, serviceKey });
  try {
    const result = await receiveWebhook({
      provider,
      kind,
      delivery,
      store,
      now: new Date(),
      collect: async (resource, connection) => {
        const token = Deno.env.get(connection.secretName);
        if (!token) return [];
        return await new VercelAdapter({ token })
          .collectEvents(resource, AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
      },
    });
    console.log(`webhook-in: ${provider} ${kind} ${result.outcome}: ${result.detail}`);
    if (result.outcome === "stored") EdgeRuntime.waitUntil(automate(store));
    return json(200, { ok: true, outcome: result.outcome });
  } catch (error) {
    console.log(`webhook-in: ${provider} ${kind} failed: ${error instanceof Error ? error.message : String(error)}`);
    return json(500, { ok: false, error: "could not store the event" });
  }
});

/** Runs what the new event sets off, after the sender has had its answer. */
async function automate(store: PostgrestStore): Promise<void> {
  try {
    const settings = await store.getSettings();
    if (settings["engine_host"] !== "supabase") return;
    const notifier = new DiscordNotifier({ webhookUrl: (channel) => store.discordWebhookUrl(channel), bot: () => store.discordBot() });
    for (const line of await runAutomations({ store, notifier, now: new Date(), secret: (name) => Deno.env.get(name) })) {
      console.log(`webhook-in: automation ${line}`);
    }
  } catch (error) {
    console.log(`webhook-in: automations failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
