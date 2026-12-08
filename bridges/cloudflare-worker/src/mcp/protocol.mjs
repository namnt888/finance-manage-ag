/**
 * Purpose: Pure protocol primitives for the MCP/OAuth surface: base64url, HMAC-signed OAuth tokens, PKCE, HTML escaping
 * and JSON/MCP response builders.
 * Owns: base64UrlEncode/Decode, htmlEscape, oauthHmacSign, oauthSignCode, oauthVerifySignedToken, oauthVerifyCode,
 *       oauthIssueTokens, isValidBridgeToken, pkceS256, jsonResponse, mcpJsonResponse.
 * Dependencies: core/version.mjs, mcp_contract.mjs (registryFingerprint). No database, ledger, Telegram or route code.
 * Invariants:
 *  - Signed tokens are `<base64url(JSON)>.<base64url(HMAC-SHA256)>` keyed by BRIDGE_API_TOKEN; verification is
 *    signature first, then JSON/`exp` checks, and never throws (returns null).
 *  - The raw BRIDGE_API_TOKEN is itself a valid bearer; signed access tokens are accepted only when kind === "access_token"
 *    (refresh tokens and authorization codes must be rejected as bearers).
 *  - MCP responses carry Cache-Control: no-store, the existing contract headers and a diagnostic release build ID;
 *    the registry headers are computed from the tool list of the profile being served.
 */
import { BRIDGE_VERSION, SCHEMA_VERSION } from "../core/version.mjs";
import { base64UrlEncode, base64UrlDecode } from "../core/base64url.mjs";
import { registryFingerprint } from "../mcp_contract.mjs";
// Compatibility: Phase 1/downstream callers; Finance Bridge owns removal in Phase 5 after a release and caller audit.
export { base64UrlEncode, base64UrlDecode };

const releaseBuildId = typeof __FINANCE_BUILD_ID__ === "string" ? __FINANCE_BUILD_ID__ : "local";

/**
 * Escapes text for safe interpolation into HTML text or double-quoted attributes.
 * @param {unknown} text
 * @returns {string} Text with & < > " replaced by entities.
 * Side effects: none. Read/write: n/a.
 */
export function htmlEscape(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * HMAC-SHA256 of `payload` keyed by `secret`.
 * @param {string} payload Text to sign.
 * @param {string} secret Signing key (BRIDGE_API_TOKEN).
 * @returns {Promise<string>} base64url signature.
 * Side effects: none (WebCrypto). Read/write: n/a.
 */
export async function oauthHmacSign(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64UrlEncode(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
}

/**
 * Serialises and signs a token body.
 * @param {object} data JSON-serialisable claims (kind, client_id, exp as epoch milliseconds, ...).
 * @param {string} secret Signing key.
 * @returns {Promise<string>} "<payload>.<signature>".
 * Side effects: none. Read/write: n/a.
 */
export async function oauthSignCode(data, secret) {
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(data)));
  return `${payload}.${await oauthHmacSign(payload, secret)}`;
}

/**
 * Verifies signature, JSON shape and expiry of a signed token.
 * @param {string} token Candidate "<payload>.<signature>".
 * @param {string} secret Signing key.
 * @returns {Promise<object|null>} Claims when valid and unexpired (exp is epoch milliseconds), otherwise null.
 * Side effects: none; never throws. Read/write: n/a.
 */
export async function oauthVerifySignedToken(token, secret) {
  const parts = String(token).split(".");
  if (parts.length !== 2) return null;
  const expected = await oauthHmacSign(parts[0], secret);
  let suppliedBytes;
  let expectedBytes;
  try {
    suppliedBytes = base64UrlDecode(parts[1]);
    expectedBytes = base64UrlDecode(expected);
  } catch {
    return null;
  }
  if (suppliedBytes.length !== expectedBytes.length) return null;
  let mismatch = 0;
  for (let index = 0; index < suppliedBytes.length; index++) {
    mismatch |= suppliedBytes[index] ^ expectedBytes[index];
  }
  if (mismatch !== 0) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    if (!data || typeof data !== "object"
        || typeof data.exp !== "number"
        || !Number.isSafeInteger(data.exp)
        || Number(data.exp) <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * @param {string} code Authorization code from /oauth/authorize.
 * @param {string} secret Signing key.
 * @returns {Promise<object|null>} Claims when the token is a valid, unexpired authorization_code; otherwise null.
 * Side effects: none. Read/write: n/a.
 */
export async function oauthVerifyCode(code, secret) {
  const data = await oauthVerifySignedToken(code, secret);
  return data?.kind === "authorization_code" ? data : null;
}

/**
 * Issues an access token (30 days) and refresh token (180 days) for a client.
 * @param {string} clientId OAuth client id; empty when anonymous.
 * @param {string} secret Signing key.
 * @returns {Promise<{access_token: string, refresh_token: string}>}
 * Side effects: reads the clock for `exp`. Read/write: n/a.
 */
export async function oauthIssueTokens(clientId, secret) {
  const now = Date.now();
  return {
    access_token: await oauthSignCode({
      kind: "access_token",
      client_id: clientId || "",
      exp: now + 30 * 24 * 60 * 60 * 1000,
    }, secret),
    refresh_token: await oauthSignCode({
      kind: "refresh_token",
      client_id: clientId || "",
      exp: now + 180 * 24 * 60 * 60 * 1000,
    }, secret),
  };
}

/**
 * Decides whether a presented credential may call the bridge.
 * @param {string|null|undefined} token Credential from query/header/Bearer.
 * @param {string|undefined} secret Configured BRIDGE_API_TOKEN.
 * @returns {Promise<boolean>} True for the raw secret or a valid unexpired signed access_token; false otherwise
 *   (including when no secret is configured).
 * Side effects: none. Read/write: n/a.
 */
export async function isValidBridgeToken(token, secret) {
  if (!secret || !token) return false;
  if (token === secret) return true;
  const data = await oauthVerifySignedToken(token, secret);
  return data?.kind === "access_token";
}

/**
 * RFC 7636 S256 code challenge.
 * @param {string} verifier PKCE code_verifier.
 * @returns {Promise<string>} base64url(SHA-256(verifier)).
 * Side effects: none. Read/write: n/a.
 */
export async function pkceS256(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64UrlEncode(digest);
}

/**
 * Plain JSON response used by OAuth routes.
 * @param {unknown} payload Serialised with JSON.stringify.
 * @param {number} [status=200]
 * @param {Record<string, string>} [cors={}] CORS headers merged first.
 * @returns {Response} application/json, Cache-Control: no-store.
 * Side effects: none. Read/write: n/a.
 */
export function jsonResponse(payload, status = 200, cors = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/**
 * JSON-RPC/MCP response carrying the contract headers for the profile being served.
 * @param {unknown} payload JSON-RPC envelope.
 * @param {{status?: number, headers?: Record<string, string>, cors?: Record<string, string>, tools: {name: string}[]}} options
 *   `tools` is the tool list of the active profile (full registry or one-tool facade) and is required: it drives
 *   X-Finance-Tool-Count and X-Finance-Registry-Fingerprint. `headers` override `cors`; contract headers always win.
 * @returns {Response} application/json; charset=utf-8 with Cache-Control: no-store.
 * Side effects: none. Read/write: n/a.
 */
export function mcpJsonResponse(payload, { status = 200, headers = {}, cors = {}, tools } = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...cors,
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Finance-Bridge-Version": BRIDGE_VERSION,
      "X-Finance-Schema-Version": SCHEMA_VERSION,
      "X-Finance-Tool-Count": String(tools.length),
      "X-Finance-Registry-Fingerprint": registryFingerprint(tools),
      "X-Finance-Build-Id": releaseBuildId,
    },
  });
}
