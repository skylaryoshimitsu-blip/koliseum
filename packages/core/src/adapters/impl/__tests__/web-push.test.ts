import { describe, expect, it } from "vitest";
import { encrypt, newPushKey, publicPushKey, sendPush } from "../web-push.ts";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

/** The example in RFC 8291, Appendix A. */
const RFC = {
  message: "When I grow up, I want to be a watermelon",
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  private: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  public: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const device = { endpoint: "https://push.example.com/send/abc", p256dh: RFC.p256dh, auth: RFC.auth };

describe("encrypt", () => {
  it("makes exactly what the standard's example says", async () => {
    const x = bytes(RFC.public).slice(1, 33), y = bytes(RFC.public).slice(33);
    const url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
    const jwk = { kty: "EC", crv: "P-256", x: url(x), y: url(y) };
    const curve = { name: "ECDH", namedCurve: "P-256" };
    const pair = {
      publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
      privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: RFC.private }, curve, false, ["deriveBits"]),
    };
    const sealed = await encrypt(RFC.message, device, { salt: bytes(RFC.salt), pair });
    expect(url(sealed)).toBe(RFC.body);
  });
});

describe("sendPush", () => {
  const answering = (status: number) => {
    const calls: [string, RequestInit][] = [];
    return { calls, fetch: async (url: string | URL | Request, init?: RequestInit) => { calls.push([String(url), init!]); return new Response(null, { status }); } };
  };

  it("signs for that push service, so the browser's key fits the signature", async () => {
    const key = await newPushKey();
    const to = answering(201);
    const now = new Date("2026-12-25T00:00:00Z");
    expect(await sendPush({ device, message: "hi", key, subject: "https://app.example.com", fetch: to.fetch, now })).toBe("sent");
    const [url, init] = to.calls[0]!;
    expect(url).toBe(device.endpoint);
    const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec((init.headers as Record<string, string>)["authorization"]!)!;
    expect(k).toBe(publicPushKey(key));
    const [head, claims, signature] = jwt!.split(".");
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      aud: "https://push.example.com", exp: now.getTime() / 1000 + 12 * 3600, sub: "https://app.example.com",
    });
    const verifier = await crypto.subtle.importKey("raw", bytes(k!), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifier, bytes(signature!), Buffer.from(`${head}.${claims}`))).toBe(true);
  });

  it("tells a device that is gone from one that can't be reached", async () => {
    const key = await newPushKey();
    const send = (fetch: typeof globalThis.fetch) => sendPush({ device, message: "hi", key, subject: "https://a.example", fetch });
    expect(await send(answering(410).fetch)).toBe("gone");
    expect(await send(answering(404).fetch)).toBe("gone");
    expect(await send(answering(500).fetch)).toEqual({ failed: "answered 500" });
    const failed = await send(async () => { throw new Error(`no route to ${device.endpoint}`); });
    expect(failed).toEqual({ failed: "could not be reached" });
  });
});
