/**
 * alerts — sends Koliseum's alerts to the owner's phone and other devices.
 *
 *   POST /alerts   { alert }           from the database, with x-engine-secret
 *   POST /alerts   { action: "key" }   from the app -> { key }, to sign a device up
 *   POST /alerts   { action: "test", device }   from the app -> { ok }
 *
 * It exists because the messages are signed with a key only the server may have.
 * It makes that key itself the first time one is needed, and the database keeps it
 * in Vault, so nobody ever has to see it. The database calls it with the id of an
 * alert it has stored; what is sent comes from that row, never from the caller. The
 * app's calls carry the owner's own sign-in, which the database checks. It is
 * deployed with verify_jwt off, like the other functions.
 */

import { newPushKey, publicPushKey, sendPush, type PushDevice, type PushResult } from "../../../packages/core/src/adapters/impl/web-push.ts";

/** Any origin may call: only a sign-in token counts, and another site could not have one. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
/** Tells the push services who is sending. */
const APP = "https://koliseum-8xgz.vercel.app";

interface SavedDevice extends PushDevice { id: string }
interface Alert { id: string; title: string; body: string }

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return json(503, { error: "not configured" });

  const call = (path: string, init: RequestInit, key: string, as: string) =>
    fetch(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: key, authorization: as, "content-type": "application/json" } });
  const rpc = (name: string, args: Record<string, unknown>, key = serviceKey, as = `Bearer ${serviceKey}`) =>
    call(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) }, key, as);
  /** Sends to one device, and forgets it when it is gone. */
  const send = async (device: SavedDevice, alert: Alert, key: string): Promise<PushResult> => {
    const result = await sendPush({ device, message: JSON.stringify(alert), key, subject: APP });
    if (result === "gone") await call(`push_devices?id=eq.${device.id}`, { method: "DELETE" }, serviceKey, `Bearer ${serviceKey}`).catch(() => undefined);
    console.log(`alerts: ${alert.id} to ${device.id}: ${typeof result === "string" ? result : result.failed}`);
    return result;
  };

  const body = (await req.json().catch(() => null)) as { alert?: unknown; action?: unknown; device?: unknown } | null;
  const secret = req.headers.get("x-engine-secret");

  if (secret !== null) {
    const matches = await rpc("engine_tick_secret_matches", { candidate: secret });
    if (!matches.ok || (await matches.json()) !== true) return json(401, { error: "bad x-engine-secret" });
    if (typeof body?.alert !== "string") return json(400, { error: "alert is missing" });
    const [claimed, saved] = await Promise.all([rpc("claim_alert", { alert: body.alert }), rpc("push_key", {})]);
    if (!claimed.ok || !saved.ok) return json(502, { error: `claim_alert ${claimed.status}, push_key ${saved.status}` });
    const work = await claimed.json() as (Alert & { devices: SavedDevice[] }) | null;
    const key = await saved.json() as string | null;
    if (!work || !key) return json(409, { error: "nothing to send" });
    const { devices, ...alert } = work;
    const results = await Promise.all(devices.map((d) => send(d, alert, key)));
    const sent = results.filter((r) => r === "sent").length;
    await call(`alerts?id=eq.${alert.id}`, { method: "PATCH", body: JSON.stringify({ sent }) }, serviceKey, `Bearer ${serviceKey}`);
    return json(200, { sent, of: devices.length });
  }

  const authorization = req.headers.get("authorization");
  if (!authorization) return json(401, { error: "Sign in first." });
  const testing = body?.action === "test";
  if (!testing && body?.action !== "key") return json(400, { error: "action must be key or test" });
  if (testing && !/^[0-9a-f-]{36}$/.test(String(body.device))) return json(400, { error: "device is missing" });

  // This is what checks who is asking.
  const allowed = await rpc("push_test", testing ? { device: body.device } : {}, anonKey, authorization);
  if (!allowed.ok) return json(401, { error: "Your sign-in has expired. Sign in again." });
  const device = await allowed.json() as SavedDevice | null;

  let saved = await rpc("push_key", {});
  let key = saved.ok ? await saved.json() as string | null : null;
  if (saved.ok && !key) {
    // Two at once both get the one that was kept.
    saved = await rpc("push_key", { new_key: await newPushKey() });
    key = saved.ok ? await saved.json() as string | null : null;
  }
  if (!key) return json(502, { error: "That did not go through. Try again." });
  if (!testing) return json(200, { key: publicPushKey(key) });

  if (!device) return json(404, { error: "This device is not signed up any more. Turn it off and on again." });
  const result = await send(device, { id: "test", title: "Koliseum alerts work", body: "This is what an alert looks like." }, key);
  if (result === "sent") return json(200, { ok: true });
  return json(502, { error: result === "gone" ? "This device stopped taking alerts. Turn it off and on again." : "The test could not be sent. Try again." });
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
