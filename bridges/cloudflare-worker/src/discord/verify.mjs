/**
 * Purpose: Verify Discord Interactions Ed25519 request signatures using Web Crypto.
 * Owns: Hex decoding, Ed25519 signature verification and raw-body request validation.
 * Dependencies: Web Crypto API (crypto.subtle) only.
 * Invariants: Rejects malformed keys, signatures or timestamps without throwing; never logs secrets.
 */

const TEXT_ENCODER = new TextEncoder();

export function hexToBytes(hex) {
  if (typeof hex !== "string") return null;
  const trimmed = hex.trim();
  if (!trimmed || trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(trimmed)) return null;
  const bytes = new Uint8Array(trimmed.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function importEd25519PublicKey(subtle, keyBytes) {
  try {
    return await subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
  } catch (err) {
    if (err?.name === "NotSupportedError") {
      return await subtle.importKey(
        "raw",
        keyBytes,
        { name: "NODE-ED25519", namedCurve: "NODE-ED25519" },
        false,
        ["verify"],
      );
    }
    throw err;
  }
}

export async function verifyDiscordSignature({
  publicKeyHex,
  signatureHex,
  timestamp,
  rawBody,
  subtle = globalThis.crypto?.subtle,
}) {
  if (!subtle || typeof timestamp !== "string" || !timestamp.trim()) return false;
  if (typeof rawBody !== "string" && !(rawBody instanceof Uint8Array)) return false;

  const keyBytes = hexToBytes(publicKeyHex);
  const sigBytes = hexToBytes(signatureHex);
  if (!keyBytes || keyBytes.length !== 32 || !sigBytes || sigBytes.length !== 64) return false;

  try {
    const cryptoKey = await importEd25519PublicKey(subtle, keyBytes);
    const tsBytes = TEXT_ENCODER.encode(timestamp);
    const bodyBytes = rawBody instanceof Uint8Array ? rawBody : TEXT_ENCODER.encode(rawBody);
    const message = new Uint8Array(tsBytes.length + bodyBytes.length);
    message.set(tsBytes, 0);
    message.set(bodyBytes, tsBytes.length);
    const algorithm = cryptoKey.algorithm?.name === "NODE-ED25519" ? "NODE-ED25519" : "Ed25519";
    return Boolean(await subtle.verify(algorithm, cryptoKey, sigBytes, message));
  } catch {
    return false;
  }
}

export async function verifyDiscordRequest(request, publicKeyHex, { subtle = globalThis.crypto?.subtle } = {}) {
  const signature = request.headers.get("X-Signature-Ed25519") || "";
  const timestamp = request.headers.get("X-Signature-Timestamp") || "";
  const rawBody = await request.text();
  if (!signature || !timestamp || !publicKeyHex) {
    return { valid: false, rawBody, signature, timestamp };
  }
  const valid = await verifyDiscordSignature({
    publicKeyHex,
    signatureHex: signature,
    timestamp,
    rawBody,
    subtle,
  });
  return { valid, rawBody, signature, timestamp };
}
