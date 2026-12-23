/**
 * discord-interactions — Discord's Interactions Endpoint for Koliseum approvals.
 *
 * Discord POSTs here when its setup check runs (a PING) and when someone taps an
 * Approve/Reject button on a gate message. Every request is signed by Discord
 * with Ed25519; this function verifies that signature against the app's public
 * key before trusting anything, so an unsigned or forged request is rejected.
 *
 * Discord drops a reply that takes longer than 3 seconds, so a button tap is
 * acknowledged as soon as its signature checks out and the work happens after:
 * it checks the tapper is the owner (their Discord user id, held in
 * public.settings as owner_discord_id), records the decision on the pending
 * approval with the service role (a Discord tap has no Supabase login, so the
 * function has already done the authorising), and edits the message to show the
 * outcome. The decision lands in the same approvals row the dashboard reads, so
 * both routes agree and the agent learns it through gate_status. Tapping a gate
 * that is already decided never changes it, only brings its message up to date.
 *
 * The Start fix button on a failed-deploy post asks for that approval: it raises
 * a spec gate for the task and swaps the button for Approve and Reject.
 *
 * verify_jwt is off: Discord calls this directly and the Ed25519 signature is
 * the authentication. The app's public key is public (Discord publishes it), so
 * it is held in public.settings as discord_public_key; an env var
 * DISCORD_PUBLIC_KEY overrides it if set. SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
 */

import nacl from "https://esm.sh/tweetnacl@1.0.3";

// Discord interaction types and response types we use.
const TYPE_PING = 1;
const TYPE_MESSAGE_COMPONENT = 3;
const RESP_PONG = 1;
const RESP_MESSAGE = 4;
const RESP_DEFERRED_UPDATE = 6;
const FLAG_EPHEMERAL = 64;

const ASK_FIX = "🚦 Approve this fix? Approving clears an agent to work on it. Nothing starts by itself.";

const DISCORD_API = "https://discord.com/api/v10";

// Supabase's runtime keeps the function alive for work handed to waitUntil.
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

// The app's public key, kept between requests so most taps skip the lookup.
let cachedPublicKey: string | null = null;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return out;
}

function restHeaders(serviceKey: string, prefer?: string): HeadersInit {
  const h: Record<string, string> = {
    apikey: serviceKey,
    authorization: `Bearer ${serviceKey}`,
    "content-type": "application/json",
  };
  if (prefer) h["prefer"] = prefer;
  return h;
}

/** Read one public.settings value as text, or null if it isn't set. */
async function settingValue(
  url: string,
  serviceKey: string,
  key: string,
): Promise<string | null> {
  try {
    const r = await fetch(
      `${url}/rest/v1/settings?key=eq.${encodeURIComponent(key)}&select=value`,
      { headers: restHeaders(serviceKey) },
    );
    if (!r.ok) return null;
    const rows = (await r.json()) as Array<{ value: unknown }>;
    const v = rows[0]?.value;
    if (typeof v === "string") return v.trim();
    return v == null ? null : String(v);
  } catch {
    return null;
  }
}

/** Record a decision on a still-pending approval. Returns true if one changed. */
async function recordDecision(
  url: string,
  serviceKey: string,
  approvalId: string,
  decision: "approved" | "rejected",
): Promise<boolean> {
  const q = new URLSearchParams({ id: `eq.${approvalId}`, decision: "eq.pending" });
  const r = await fetch(`${url}/rest/v1/approvals?${q.toString()}`, {
    method: "PATCH",
    headers: restHeaders(serviceKey, "return=representation"),
    body: JSON.stringify({
      decision,
      decided_from: "discord",
      decided_at: new Date().toISOString(),
    }),
  });
  if (!r.ok) return false;
  const rows = (await r.json()) as unknown[];
  return rows.length === 1;
}

/** Read an approval's current decision, or null if the row doesn't exist. */
async function readApproval(
  url: string,
  serviceKey: string,
  approvalId: string,
): Promise<{ decision: string; decided_from: string | null } | null> {
  const r = await fetch(
    `${url}/rest/v1/approvals?id=eq.${encodeURIComponent(approvalId)}&select=decision,decided_from`,
    { headers: restHeaders(serviceKey) },
  );
  if (!r.ok) throw new Error(`approval lookup failed: ${r.status}`);
  const rows = (await r.json()) as Array<{ decision: string; decided_from: string | null }>;
  return rows[0] ?? null;
}

/** Call Discord's webhook for this interaction; its token is the credential. */
async function discordCall(
  interaction: Record<string, any>,
  method: "PATCH" | "POST",
  path: string,
  body: unknown,
): Promise<void> {
  const r = await fetch(
    `${DISCORD_API}/webhooks/${interaction.application_id}/${interaction.token}${path}`,
    {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!r.ok) throw new Error(`Discord ${method} failed: ${r.status} ${await r.text()}`);
}

/** Raise the spec gate for a task, or find the one it already has. */
async function startFix(
  url: string,
  serviceKey: string,
  taskId: string,
): Promise<{ id: string; decision: string; decided_from: string | null } | null> {
  const r = await fetch(`${url}/rest/v1/rpc/start_fix`, {
    method: "POST",
    headers: restHeaders(serviceKey),
    body: JSON.stringify({ task: taskId }),
  });
  if (!r.ok) throw new Error(`start_fix failed: ${r.status}`);
  const rows = (await r.json()) as Array<
    { id: string; decision: string; decided_from: string | null }
  >;
  return rows[0] ?? null;
}

/** Do the work of a tap, after Discord has had its acknowledgement. */
async function settleTap(
  url: string,
  serviceKey: string,
  interaction: Record<string, any>,
  id: string,
  action: "approved" | "rejected" | "start",
): Promise<void> {
  const tell = (content: string) =>
    discordCall(interaction, "POST", "", { flags: FLAG_EPHEMERAL, content });
  try {
    const tapperId = interaction.member?.user?.id ?? interaction.user?.id ?? null;
    const owner = await settingValue(url, serviceKey, "owner_discord_id");
    if (!owner) {
      return await tell("Discord approvals aren't configured yet (owner_discord_id is unset).");
    }
    if (tapperId !== owner) {
      return await tell("Only the owner can decide this gate.");
    }

    const original = String(interaction.message?.content ?? "");
    let outcome: { decision: string; decided_from: string | null } | null;
    if (action === "start") {
      const gate = await startFix(url, serviceKey, id);
      if (gate?.decision === "pending") {
        console.log(`discord-interactions: fix asked for task ${id}, approval ${gate.id}`);
        return await discordCall(interaction, "PATCH", "/messages/@original", {
          content: `${original}\n\n${ASK_FIX}`,
          components: [{
            type: 1,
            components: [
              { type: 2, style: 3, label: "Approve", custom_id: `gate:${gate.id}:approve` },
              { type: 2, style: 4, label: "Reject", custom_id: `gate:${gate.id}:reject` },
            ],
          }],
        });
      }
      outcome = gate;
    } else if (await recordDecision(url, serviceKey, id, action)) {
      outcome = { decision: action, decided_from: "discord" };
      console.log(`discord-interactions: ${action} approval ${id} by ${tapperId}`);
    } else {
      // Already decided, missing, or not saved: show what the row really says.
      outcome = await readApproval(url, serviceKey, id);
    }
    if (!outcome) {
      return await tell("This gate no longer exists.");
    }
    if (outcome.decision === "pending") {
      return await tell("Your decision wasn't saved. Please tap again.");
    }

    const mark = outcome.decision === "approved" ? "✅ Approved" : "❌ Rejected";
    const from = outcome.decided_from === "web" ? "the dashboard" : "Discord";
    // Show the outcome and drop the buttons so it can't be tapped twice.
    await discordCall(interaction, "PATCH", "/messages/@original", {
      content: `${original}\n\n${mark} from ${from}`,
      components: [],
    });
  } catch (e) {
    console.error(`discord-interactions: tap ${action} on ${id} failed: ${e}`);
    await tell("Something went wrong. Tap again to see where this gate stands.").catch(() => {});
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return json(405, { error: "POST only" });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return json(500, { error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing" });
  }

  // The app's Ed25519 public key. It is public (Discord publishes it), so it
  // lives in public.settings; an env var DISCORD_PUBLIC_KEY overrides it if set.
  const publicKey = Deno.env.get("DISCORD_PUBLIC_KEY") ?? cachedPublicKey ??
    await settingValue(url, serviceKey, "discord_public_key");
  if (!publicKey) {
    return json(500, { error: "Discord public key not configured" });
  }
  cachedPublicKey = publicKey;

  const signature = req.headers.get("x-signature-ed25519");
  const timestamp = req.headers.get("x-signature-timestamp");
  const raw = await req.text();
  if (!signature || !timestamp) {
    return json(401, { error: "missing signature headers" });
  }

  let verified = false;
  try {
    verified = nacl.sign.detached.verify(
      new TextEncoder().encode(timestamp + raw),
      hexToBytes(signature),
      hexToBytes(publicKey),
    );
  } catch {
    verified = false;
  }
  if (!verified) {
    cachedPublicKey = null; // in case the key was changed; read it again next time
    return json(401, { error: "invalid request signature" });
  }

  let interaction: Record<string, any>;
  try {
    interaction = JSON.parse(raw);
  } catch {
    return json(400, { error: "body must be JSON" });
  }

  // Discord's endpoint check.
  if (interaction.type === TYPE_PING) {
    return json(200, { type: RESP_PONG });
  }

  if (interaction.type === TYPE_MESSAGE_COMPONENT) {
    const ephemeral = (content: string) =>
      json(200, { type: RESP_MESSAGE, data: { flags: FLAG_EPHEMERAL, content } });

    // custom_id is "gate:<approval_id>:<approve|reject>".
    const customId = String(interaction.data?.custom_id ?? "");
    const parts = customId.split(":");
    // "fix:<task_id>" is the Start fix button.
    if (parts[0] === "fix" && parts[1]) {
      EdgeRuntime.waitUntil(settleTap(url, serviceKey, interaction, parts[1], "start"));
      return json(200, { type: RESP_DEFERRED_UPDATE });
    }
    if (parts[0] !== "gate" || parts.length < 3) {
      return ephemeral("Unknown action.");
    }
    const approvalId = parts[1];
    const decision = parts[2] === "approve"
      ? "approved"
      : parts[2] === "reject"
        ? "rejected"
        : null;
    if (decision === null) {
      return ephemeral("Unknown action.");
    }

    EdgeRuntime.waitUntil(settleTap(url, serviceKey, interaction, approvalId, decision));
    return json(200, { type: RESP_DEFERRED_UPDATE });
  }

  return json(200, {
    type: RESP_MESSAGE,
    data: { flags: FLAG_EPHEMERAL, content: "Unsupported interaction." },
  });
});
