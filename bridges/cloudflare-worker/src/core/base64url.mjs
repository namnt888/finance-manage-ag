/**
 * Purpose: Encode/decode URL-safe base64 without padding.
 * Owns: Binary strings and byte arrays; callers choose their text encoding.
 * Dependencies: Web platform btoa/atob.
 * Invariants: Pure conversion; not encryption or authentication.
 */
export function base64UrlEncode(bytes) {
  const binary = typeof bytes === "string" ? bytes : String.fromCharCode(...new Uint8Array(bytes));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text) {
  const base = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base + "=".repeat((4 - base.length % 4) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}
