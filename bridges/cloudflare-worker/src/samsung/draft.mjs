/**
 * Purpose: Bind Samsung confirmation to one reviewed draft, across Worker isolates.
 * Owns: Canonical UTF-8 draft, five-minute expiry, route-specific HMAC and verification.
 * Dependencies: Web Crypto, a server-only key, shared JSON/base64url helpers.
 * Invariants: No I/O or writes. Client echoes are comparisons only, never commit inputs.
 */
import { base64UrlDecode, base64UrlEncode } from "../core/base64url.mjs";
import { stableStringify } from "../core/canonical_json.mjs";

const encoder = new TextEncoder();
const prefix = "samsung-draft-v3.";
const ttl = 5 * 60_000;
const maxBytes = 16_384;
const invalid = { error_code: "INVALID_CONFIRMATION_TOKEN" };

// Parser output is a flat record of ledger fields. Reject non-JSON numbers (e.g.
// arithmetic overflow) rather than canonicalizing them to the same string as null.
export function isSamsungDraft(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && typeof value.account_name === "string" && value.account_name.trim().length > 0
    && (typeof value.amount === "number" || typeof value.amount === "string")
    && Number.isFinite(Number(value.amount)) && Number(value.amount) > 0
    && Object.values(value).every((v) => v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v));
}

function hmacKey(secret, usage) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signSamsungDraft(parsed, plan, secret) {
  const bytes = encoder.encode(stableStringify({ parsed, plan, exp: Date.now() + ttl }));
  if (bytes.length > maxBytes) return { error_code: "DRAFT_TOO_LARGE" };
  const payload = prefix + base64UrlEncode(bytes);
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), encoder.encode(payload));
  return { confirmation_token: `${payload}.${base64UrlEncode(signature)}` };
}

export async function verifySamsungDraft(token, echoed, secret) {
  if (typeof token !== "string" || token.length > Math.ceil(maxBytes * 4 / 3) + prefix.length + 44) return invalid;
  if (!token.startsWith(prefix)) return invalid;
  const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token.slice(prefix.length));
  if (!parts) return invalid;
  const [, payload, mac] = parts;
  const signature = base64UrlDecode(mac);
  if (base64UrlEncode(signature) !== mac || !await crypto.subtle.verify(
    "HMAC", await hmacKey(secret, "verify"), signature, encoder.encode(prefix + payload),
  )) return invalid;
  // Only decode application data after authentication.
  const { parsed, exp, plan } = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload)));
  if (!Number.isSafeInteger(exp) || !isSamsungDraft(parsed)) return invalid;
  if (exp <= Date.now()) return { error_code: "EXPIRED_CONFIRMATION_TOKEN" };
  if (echoed !== undefined && (!isSamsungDraft(echoed) || stableStringify(echoed) !== stableStringify(parsed))) {
    return { error_code: "PREVIEW_MISMATCH" };
  }
  return { parsed, plan };
}
