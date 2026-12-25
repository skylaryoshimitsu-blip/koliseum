/**
 * Web push: sends an alert to a phone or browser, through the address its maker
 * gave it (Apple, Google or Mozilla).
 *
 * They pass the message on without being able to read it: it is encrypted for the
 * one device (RFC 8291), and signed with Koliseum's own key (RFC 8292), so nobody
 * else can send to that address.
 */

import type { FetchLike } from "./http.ts";

export interface PushDevice {
  endpoint: string;
  /** The device's public key and secret, base64url, as the browser gave them. */
  p256dh: string;
  auth: string;
}

/** "gone" means the device no longer takes alerts and can be forgotten. */
export type PushResult = "sent" | "gone" | { failed: string };

const ES256 = { name: "ECDSA", namedCurve: "P-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const TIMEOUT_MS = 10_000;
/** How long a phone that is off can still get it. */
const KEPT_SECONDS = 24 * 3600;
const RECORD_SIZE = 4096;

const utf8 = (text: string) => new TextEncoder().encode(text);
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromBase64url = (text: string) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/** A new key pair to sign with, as JSON to keep secret. */
export async function newPushKey(): Promise<string> {
  const { privateKey } = await crypto.subtle.generateKey(ES256, true, ["sign", "verify"]) as CryptoKeyPair;
  const { x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  return JSON.stringify({ kty: "EC", crv: "P-256", x, y, d });
}

/** The half of the key a browser needs to sign up. */
export function publicPushKey(key: string): string {
  const { x, y } = JSON.parse(key) as { x: string; y: string };
  return base64url(join(new Uint8Array([4]), fromBase64url(x), fromBase64url(y)));
}

export async function sendPush({ device, message, key, subject, fetch: send = fetch, now = new Date() }: {
  device: PushDevice;
  message: string;
  key: string;
  /** Where the push services can find who sends this: a web address. */
  subject: string;
  fetch?: FetchLike;
  now?: Date;
}): Promise<PushResult> {
  try {
    const response = await send(device.endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `vapid t=${await token(device.endpoint, key, subject, now)}, k=${publicPushKey(key)}`,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(KEPT_SECONDS),
        urgency: "high",
      },
      body: await encrypt(message, device),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return "sent";
    return response.status === 404 || response.status === 410 ? "gone" : { failed: `answered ${response.status}` };
  } catch {
    // What went wrong can name the address, which is private.
    return { failed: "could not be reached" };
  }
}

/** Proves who sends it, to this push service only, for the next 12 hours. */
async function token(endpoint: string, key: string, sub: string, now: Date): Promise<string> {
  const part = (value: unknown) => base64url(utf8(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub };
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signer = await crypto.subtle.importKey("jwk", JSON.parse(key) as JsonWebKey, ES256, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, utf8(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}

/** RFC 8291, as one record. The last argument is only for its published example. */
export async function encrypt(
  message: string, device: Pick<PushDevice, "p256dh" | "auth">,
  fixed?: { salt: Uint8Array<ArrayBuffer>; pair: CryptoKeyPair },
): Promise<Uint8Array<ArrayBuffer>> {
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const pair = fixed?.pair ?? await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]) as CryptoKeyPair;
  const theirs = fromBase64url(device.p256dh);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, ECDH, false, []) }, pair.privateKey, 256));

  const secret = await derive(fromBase64url(device.auth), shared, join(utf8("WebPush: info\0"), theirs, ours), 32);
  const aes = await derive(salt, secret, utf8("Content-Encoding: aes128gcm\0"), 16);
  const iv = await derive(salt, secret, utf8("Content-Encoding: nonce\0"), 12);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, await crypto.subtle.importKey("raw", aes, "AES-GCM", false, ["encrypt"]),
    join(utf8(message), new Uint8Array([2])));

  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return join(salt, size, new Uint8Array([ours.length]), ours, new Uint8Array(sealed));
}

async function derive(
  salt: Uint8Array<ArrayBuffer>, from: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const material = await crypto.subtle.importKey("raw", from, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, material, length * 8));
}
