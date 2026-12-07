/**
 * Phase 1 unit characterization for mcp/protocol.mjs: base64url, HTML escaping, HMAC-signed OAuth tokens, PKCE and the
 * JSON/MCP response builders. Token crypto is cross-checked against an independent node:crypto implementation so the
 * wire format (HMAC-SHA256 over base64url(JSON), no padding) cannot drift unnoticed.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import {
  base64UrlDecode,
  base64UrlEncode,
  htmlEscape,
  isValidBridgeToken,
  jsonResponse,
  mcpJsonResponse,
  oauthHmacSign,
  oauthIssueTokens,
  oauthSignCode,
  oauthVerifyCode,
  oauthVerifySignedToken,
  pkceS256,
} from "../src/mcp/protocol.mjs";
import { registryFingerprint } from "../src/mcp_contract.mjs";
import { BRIDGE_VERSION, SCHEMA_VERSION } from "../src/core/version.mjs";

const SECRET = "protocol-test-secret";
const reference = {
  sign: (payload, secret = SECRET) => crypto.createHmac("sha256", secret).update(payload).digest("base64url"),
  token: (claims, secret = SECRET) => {
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${body}.${reference.sign(body, secret)}`;
  },
};

test("base64url encodes without padding, uses the URL-safe alphabet and round-trips bytes", () => {
  assert.equal(base64UrlEncode("hello"), "aGVsbG8");
  assert.equal(base64UrlEncode(""), "");
  assert.equal(base64UrlEncode("\xfb\xff\xfe"), "-__-");
  assert.equal(base64UrlEncode(new Uint8Array([251, 255, 254]).buffer), "-__-");
  assert.equal(base64UrlEncode(new Uint8Array([251, 255, 254])), "-__-");
  assert.deepEqual([...base64UrlDecode("-__-")], [251, 255, 254]);
  assert.deepEqual([...base64UrlDecode("aGVsbG8")], [...Buffer.from("hello")], "padding is optional on decode");
  assert.deepEqual([...base64UrlDecode("aGVsbG8=")], [...Buffer.from("hello")]);
  assert.throws(() => base64UrlDecode("***not base64***"));
  const random = crypto.randomBytes(37);
  assert.deepEqual([...base64UrlDecode(base64UrlEncode(random))], [...random]);
});

test("htmlEscape neutralises markup in text and attributes and coerces non-strings", () => {
  assert.equal(htmlEscape(`a&b<c>"d"'e'`), "a&amp;b&lt;c&gt;&quot;d&quot;'e'");
  assert.equal(htmlEscape(12), "12");
  assert.equal(htmlEscape(null), "null");
  assert.equal(htmlEscape("&amp;"), "&amp;amp;", "escaping is not idempotent by design");
});

test("oauthHmacSign matches HMAC-SHA256/base64url computed independently", async () => {
  for (const [payload, secret] of [["abc", SECRET], ["", SECRET], ["ünï€", "other-secret"]]) {
    assert.equal(await oauthHmacSign(payload, secret), reference.sign(payload, secret));
  }
});

test("oauthSignCode produces tokens an independent signer would produce", async () => {
  const claims = { kind: "access_token", client_id: "c1", exp: 4102444800000 };
  assert.equal(await oauthSignCode(claims, SECRET), reference.token(claims));
  const unicodeClaims = { kind: "batch_prune_review", name: "Thẻ HDBank", signature: "Ngân hàng thụ hưởng", exp: 4102444800000 };
  const token = await oauthSignCode(unicodeClaims, SECRET);
  assert.equal(token, reference.token(unicodeClaims));
  assert.deepEqual(await oauthVerifySignedToken(token, SECRET), unicodeClaims);
});

test("oauthVerifySignedToken accepts only authentic, unexpired JSON-object tokens and never throws", async () => {
  const future = Date.now() + 60_000;
  const valid = reference.token({ kind: "access_token", client_id: "c1", exp: future });
  assert.deepEqual(await oauthVerifySignedToken(valid, SECRET), { kind: "access_token", client_id: "c1", exp: future });

  const [body, signature] = valid.split(".");
  const forgedBody = Buffer.from(JSON.stringify({ kind: "access_token", client_id: "evil", exp: future })).toString("base64url");
  const rejects = [
    reference.token({ kind: "access_token", exp: Date.now() - 1 }),
    reference.token({ kind: "access_token", exp: future }, "other-secret"),
    `${forgedBody}.${signature}`,
    `${body}.${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`,
    `${body}.`,
    "",
    "garbage",
    `${body}.${signature}.extra`,
    reference.token(null),
    reference.token("string-claims"),
  ];
  for (const token of rejects) assert.equal(await oauthVerifySignedToken(token, SECRET), null, token.slice(0, 24));
  const notJson = `${Buffer.from("not json").toString("base64url")}`;
  assert.equal(await oauthVerifySignedToken(`${notJson}.${reference.sign(notJson)}`, SECRET), null);
});

test("oauthVerifyCode requires kind=authorization_code", async () => {
  const exp = Date.now() + 60_000;
  assert.equal((await oauthVerifyCode(reference.token({ kind: "authorization_code", challenge: "c", exp }), SECRET)).challenge, "c");
  for (const kind of ["access_token", "refresh_token", "other"]) {
    assert.equal(await oauthVerifyCode(reference.token({ kind, exp }), SECRET), null, kind);
  }
});

test("oauthIssueTokens signs a 30-day access token and a 180-day refresh token", async () => {
  const before = Date.now();
  const tokens = await oauthIssueTokens("client-9", SECRET);
  const after = Date.now();
  const access = await oauthVerifySignedToken(tokens.access_token, SECRET);
  const refresh = await oauthVerifySignedToken(tokens.refresh_token, SECRET);
  assert.deepEqual([access.kind, access.client_id, refresh.kind, refresh.client_id], ["access_token", "client-9", "refresh_token", "client-9"]);
  assert.ok(access.exp >= before + 30 * 86_400_000 && access.exp <= after + 30 * 86_400_000);
  assert.ok(refresh.exp >= before + 180 * 86_400_000 && refresh.exp <= after + 180 * 86_400_000);
  assert.equal((await oauthVerifySignedToken((await oauthIssueTokens(undefined, SECRET)).access_token, SECRET)).client_id, "");
});

test("isValidBridgeToken accepts the raw secret or a signed access token only", async () => {
  const exp = Date.now() + 60_000;
  const matrix = [
    [SECRET, true],
    [reference.token({ kind: "access_token", exp }), true],
    [reference.token({ kind: "refresh_token", exp }), false],
    [reference.token({ kind: "authorization_code", exp }), false],
    [reference.token({ kind: "access_token", exp: Date.now() - 1 }), false],
    [reference.token({ kind: "access_token", exp }, "other-secret"), false],
    ["wrong", false],
    ["", false],
    [null, false],
    [undefined, false],
  ];
  for (const [token, expected] of matrix) assert.equal(await isValidBridgeToken(token, SECRET), expected, String(token).slice(0, 24));
  assert.equal(await isValidBridgeToken(SECRET, ""), false, "no configured secret means nothing is valid");
  assert.equal(await isValidBridgeToken(SECRET, undefined), false);
});

test("pkceS256 matches the RFC 7636 appendix B vector", async () => {
  assert.equal(await pkceS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  assert.equal(await pkceS256("x".repeat(64)), crypto.createHash("sha256").update("x".repeat(64)).digest("base64url"));
});

test("jsonResponse serialises with no-store and lets cors headers through", async () => {
  const response = jsonResponse({ ok: true }, 201, { "Access-Control-Allow-Origin": "*", "Cache-Control": "public" });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store", "Cache-Control always wins over cors input");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(jsonResponse({}).status, 200);
});

test("mcpJsonResponse computes contract headers from the active tool list", async () => {
  const tools = [{ name: "zeta" }, { name: "alpha" }, { name: "ping" }];
  const response = mcpJsonResponse({ jsonrpc: "2.0", id: 1, result: {} }, { tools });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-finance-bridge-version"), BRIDGE_VERSION);
  assert.equal(response.headers.get("x-finance-schema-version"), SCHEMA_VERSION);
  assert.equal(response.headers.get("x-finance-tool-count"), "3");
  assert.equal(response.headers.get("x-finance-registry-fingerprint"), registryFingerprint(tools));
  assert.equal(response.headers.get("x-finance-build-id"), "local");
  assert.deepEqual(await response.json(), { jsonrpc: "2.0", id: 1, result: {} });
});

test("mcpJsonResponse header precedence: contract headers > explicit headers > cors", () => {
  const response = mcpJsonResponse({ id: null }, {
    status: 401,
    cors: { "Access-Control-Allow-Origin": "*", "X-Finance-Tool-Count": "99", "Cache-Control": "public" },
    headers: { "WWW-Authenticate": "Bearer x", "Content-Type": "text/plain", "X-Finance-Build-Id": "forged" },
    tools: [{ name: "only" }],
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("www-authenticate"), "Bearer x");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-finance-tool-count"), "1");
  assert.equal(response.headers.get("x-finance-build-id"), "local");
});

test("mcpJsonResponse requires the active tool list (no hidden registry default)", () => {
  assert.throws(() => mcpJsonResponse({ id: 1 }), TypeError);
  assert.throws(() => mcpJsonResponse({ id: 1 }, {}), TypeError);
  assert.equal(mcpJsonResponse({ id: 1 }, { tools: [] }).headers.get("x-finance-tool-count"), "0");
});
