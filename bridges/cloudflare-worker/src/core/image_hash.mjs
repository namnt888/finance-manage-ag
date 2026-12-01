/**
 * Purpose: Derive a stable idempotency key from the exact image bytes already fetched.
 * Owns: Base64 decoding and SHA-256; it never fetches or persists image content.
 * Dependencies: Web Crypto.
 * Invariants: Identical bytes produce the same key regardless of data URI media type.
 */
export async function imageIdempotencyKey(dataUri) {
  const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(String(dataUri || ""));
  if (!match || match[1].length > Math.ceil(20 * 1024 * 1024 / 3) * 4) {
    throw new Error("Invalid image data");
  }
  const binary = atob(match[1]);
  if (binary.length > 20 * 1024 * 1024) throw new Error("Invalid image data");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `img:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
