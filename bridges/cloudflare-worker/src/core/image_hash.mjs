/**
 * Purpose: Derive a stable idempotency key from the exact image bytes already fetched.
 * Owns: Base64 decoding, media-type detection and SHA-256; it never fetches or persists image content.
 * Dependencies: Web Crypto.
 * Invariants: Identical bytes produce the same key regardless of data URI media type.
 */
export function detectImageMime(bytes) {
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => bytes[i] === v);
  const webp = [0x52, 0x49, 0x46, 0x46].every((v, i) => bytes[i] === v)
    && [0x57, 0x45, 0x42, 0x50].every((v, i) => bytes[i + 8] === v);
  return jpeg ? "jpeg" : png ? "png" : webp ? "webp" : null;
}

export async function canonicalImageData(dataUri) {
  const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(String(dataUri || ""));
  if (!match || match[1].length > Math.ceil(20 * 1024 * 1024 / 3) * 4) {
    throw new Error("Invalid image data");
  }
  const binary = atob(match[1]);
  if (binary.length > 20 * 1024 * 1024) throw new Error("Invalid image data");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const mime = detectImageMime(bytes);
  if (!mime) throw new Error("Invalid image data");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const encoded = match[1].replace(/=+$/, "");
  const normalized = encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  return {
    dataUri: `data:image/${mime};base64,${normalized}`,
    key: `img:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
  };
}

export async function imageIdempotencyKey(dataUri) {
  return (await canonicalImageData(dataUri)).key;
}
