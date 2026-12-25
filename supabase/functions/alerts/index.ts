// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/alerts.ts and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/alerts.ts (or the core jobs and
// adapters), then regenerate from the repo root:
//
//     pnpm build:engine
//
// It is committed rather than built on deploy so that what Supabase runs is
// exactly what was reviewed on the branch.


// ../../packages/core/src/adapters/impl/web-push.ts
var ES256 = { name: "ECDSA", namedCurve: "P-256" };
var ECDH = { name: "ECDH", namedCurve: "P-256" };
var TIMEOUT_MS = 1e4;
var KEPT_SECONDS = 24 * 3600;
var RECORD_SIZE = 4096;
var utf8 = (text) => new TextEncoder().encode(text);
var base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
var fromBase64url = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
function join(...parts) {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
async function newPushKey() {
  const { privateKey } = await crypto.subtle.generateKey(ES256, true, ["sign", "verify"]);
  const { x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  return JSON.stringify({ kty: "EC", crv: "P-256", x, y, d });
}
function publicPushKey(key) {
  const { x, y } = JSON.parse(key);
  return base64url(join(new Uint8Array([4]), fromBase64url(x), fromBase64url(y)));
}
async function sendPush({ device, message, key, subject, fetch: send = fetch, now = /* @__PURE__ */ new Date() }) {
  try {
    const response = await send(device.endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `vapid t=${await token(device.endpoint, key, subject, now)}, k=${publicPushKey(key)}`,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(KEPT_SECONDS),
        urgency: "high"
      },
      body: await encrypt(message, device),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (response.ok) return "sent";
    return response.status === 404 || response.status === 410 ? "gone" : { failed: `answered ${response.status}` };
  } catch {
    return { failed: "could not be reached" };
  }
}
async function token(endpoint, key, sub, now) {
  const part = (value) => base64url(utf8(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1e3) + 12 * 3600, sub };
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signer = await crypto.subtle.importKey("jwk", JSON.parse(key), ES256, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, utf8(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}
async function encrypt(message, device, fixed) {
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const pair = fixed?.pair ?? await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const theirs = fromBase64url(device.p256dh);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, ECDH, false, []) },
    pair.privateKey,
    256
  ));
  const secret = await derive(fromBase64url(device.auth), shared, join(utf8("WebPush: info\0"), theirs, ours), 32);
  const aes = await derive(salt, secret, utf8("Content-Encoding: aes128gcm\0"), 16);
  const iv = await derive(salt, secret, utf8("Content-Encoding: nonce\0"), 12);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await crypto.subtle.importKey("raw", aes, "AES-GCM", false, ["encrypt"]),
    join(utf8(message), new Uint8Array([2]))
  );
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return join(salt, size, new Uint8Array([ours.length]), ours, new Uint8Array(sealed));
}
async function derive(salt, from, info, length) {
  const material = await crypto.subtle.importKey("raw", from, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, material, length * 8));
}

// src/alerts.ts
var CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS"
};
var APP = "https://koliseum-8xgz.vercel.app";
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return json(503, { error: "not configured" });
  const call = (path, init, key2, as) => fetch(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: key2, authorization: as, "content-type": "application/json" } });
  const rpc = (name, args, key2 = serviceKey, as = `Bearer ${serviceKey}`) => call(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) }, key2, as);
  const send = async (device2, alert, key2) => {
    const result2 = await sendPush({ device: device2, message: JSON.stringify(alert), key: key2, subject: APP });
    if (result2 === "gone") await call(`push_devices?id=eq.${device2.id}`, { method: "DELETE" }, serviceKey, `Bearer ${serviceKey}`).catch(() => void 0);
    console.log(`alerts: ${alert.id} to ${device2.id}: ${typeof result2 === "string" ? result2 : result2.failed}`);
    return result2;
  };
  const body = await req.json().catch(() => null);
  const secret = req.headers.get("x-engine-secret");
  if (secret !== null) {
    const matches = await rpc("engine_tick_secret_matches", { candidate: secret });
    if (!matches.ok || await matches.json() !== true) return json(401, { error: "bad x-engine-secret" });
    if (typeof body?.alert !== "string") return json(400, { error: "alert is missing" });
    const [claimed, saved2] = await Promise.all([rpc("claim_alert", { alert: body.alert }), rpc("push_key", {})]);
    if (!claimed.ok || !saved2.ok) return json(502, { error: `claim_alert ${claimed.status}, push_key ${saved2.status}` });
    const work = await claimed.json();
    const key2 = await saved2.json();
    if (!work || !key2) return json(409, { error: "nothing to send" });
    const { devices, ...alert } = work;
    const results = await Promise.all(devices.map((d) => send(d, alert, key2)));
    const sent = results.filter((r) => r === "sent").length;
    await call(`alerts?id=eq.${alert.id}`, { method: "PATCH", body: JSON.stringify({ sent }) }, serviceKey, `Bearer ${serviceKey}`);
    return json(200, { sent, of: devices.length });
  }
  const authorization = req.headers.get("authorization");
  if (!authorization) return json(401, { error: "Sign in first." });
  const testing = body?.action === "test";
  if (!testing && body?.action !== "key") return json(400, { error: "action must be key or test" });
  if (testing && !/^[0-9a-f-]{36}$/.test(String(body.device))) return json(400, { error: "device is missing" });
  const allowed = await rpc("push_test", testing ? { device: body.device } : {}, anonKey, authorization);
  if (!allowed.ok) return json(401, { error: "Your sign-in has expired. Sign in again." });
  const device = await allowed.json();
  let saved = await rpc("push_key", {});
  let key = saved.ok ? await saved.json() : null;
  if (saved.ok && !key) {
    saved = await rpc("push_key", { new_key: await newPushKey() });
    key = saved.ok ? await saved.json() : null;
  }
  if (!key) return json(502, { error: "That did not go through. Try again." });
  if (!testing) return json(200, { key: publicPushKey(key) });
  if (!device) return json(404, { error: "This device is not signed up any more. Turn it off and on again." });
  const result = await send(device, { id: "test", title: "Koliseum alerts work", body: "This is what an alert looks like." }, key);
  if (result === "sent") return json(200, { ok: true });
  return json(502, { error: result === "gone" ? "This device stopped taking alerts. Turn it off and on again." : "The test could not be sent. Try again." });
});
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}
