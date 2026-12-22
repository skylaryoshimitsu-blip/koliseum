/**
 * HMAC signature check for incoming webhooks.
 *
 * Works on the raw body bytes: parsing and re-serialising would change them.
 * The comparison is done by the crypto library, in constant time.
 */

export async function signatureMatches(
  algorithm: "SHA-1" | "SHA-256",
  secret: string,
  body: Uint8Array<ArrayBuffer>,
  presentedHex: string,
): Promise<boolean> {
  const length = algorithm === "SHA-1" ? 40 : 64;
  if (secret.length === 0 || presentedHex.length !== length || !/^[0-9a-f]+$/i.test(presentedHex)) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: algorithm },
    false,
    ["verify"],
  );
  const signature = new Uint8Array(length / 2);
  for (let i = 0; i < signature.length; i++) {
    signature[i] = parseInt(presentedHex.slice(i * 2, i * 2 + 2), 16);
  }
  return await crypto.subtle.verify("HMAC", key, signature, body);
}
