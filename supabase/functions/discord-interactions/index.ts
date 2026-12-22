/**
 * discord-interactions — Discord's Interactions Endpoint for Koliseum approvals.
 *
 * Discord POSTs here when its setup check runs (a PING) and when someone taps an
 * Approve/Reject button on a gate message. Every request is signed by Discord
 * with Ed25519; this function verifies that signature against the app's public
 * key before trusting anything, so an unsigned or forged request is rejected.
 *
 * On a button tap it checks the tapper is the owner (their Discord user id, held
 * in public.settings as owner_discord_id), records the decision on the pending
 * approval with the service role (a Discord tap has no Supabase login, so the
 * function has already done the authorising), and edits the message to show the
 * outcome. The decision lands in the same approvals row the dashboard reads, so
 * both routes agree and the agent learns it through gate_status.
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
const RESP_UPDATE_MESSAGE = 7;
const FLAG_EPHEMERAL = 64;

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
  const publicKey = Deno.env.get("DISCORD_PUBLIC_KEY") ??
    await settingValue(url, serviceKey, "discord_public_key");
  if (!publicKey) {
    return json(500, { error: "Discord public key not configured" });
  }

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

    const tapperId = interaction.member?.user?.id ?? interaction.user?.id ?? null;
    const owner = await settingValue(url, serviceKey, "owner_discord_id");
    if (!owner) {
      return ephemeral("Discord approvals aren't configured yet (owner_discord_id is unset).");
    }
    if (tapperId !== owner) {
      return ephemeral("Only the owner can decide this gate.");
    }

    const changed = await recordDecision(url, serviceKey, approvalId, decision);
    if (!changed) {
      return ephemeral("This gate was already decided, or no longer exists.");
    }

    const original = String(interaction.message?.content ?? "");
    const mark = decision === "approved" ? "✅ Approved" : "❌ Rejected";
    console.log(`discord-interactions: ${decision} approval ${approvalId} by ${tapperId}`);
    // Edit the message in place and drop the buttons so it can't be tapped twice.
    return json(200, {
      type: RESP_UPDATE_MESSAGE,
      data: { content: `${original}\n\n${mark} from Discord`, components: [] },
    });
  }

  return json(200, {
    type: RESP_MESSAGE,
    data: { flags: FLAG_EPHEMERAL, content: "Unsupported interaction." },
  });
});
