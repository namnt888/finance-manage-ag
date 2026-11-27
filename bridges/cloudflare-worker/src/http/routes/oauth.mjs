/**
 * Purpose: Serve OAuth discovery, registration, authorization and token exchange.
 * Owns: OAuth HTTP validation and response construction.
 * Dependencies: Pure MCP protocol crypto and canonical resource URLs.
 * Invariants: PKCE, token verification, redirects and response shapes remain unchanged; no finance SQL.
 */
import { base64UrlEncode } from "../../core/base64url.mjs";
import { htmlEscape, jsonResponse, oauthIssueTokens, oauthSignCode,
  oauthVerifyCode, oauthVerifySignedToken, pkceS256 } from "../../mcp/protocol.mjs";
import { MCP_RESOURCE_URL, MCP_OS_RESOURCE_URL, MCP_READ_RESOURCE_URL, MCP_WRITE_RESOURCE_URL,
  MCP_SIMULATE_RESOURCE_URL } from "../../mcp/resources.mjs";

/** Validates OAuth requests and secrets; signs tokens only, with no DB/network calls or timeout to apply. */
export async function handleOauthRoutes(request, env, url, cors, config) {
  const origin = url.origin;
  const bridgeToken = config.bridgeToken(env);

  if (request.method === "GET" && (
    url.pathname === "/.well-known/oauth-protected-resource"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/os"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/read"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/write"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/simulate"
  )) {
    const resource = url.pathname.endsWith("/mcp/os")
      ? MCP_OS_RESOURCE_URL
      : url.pathname.endsWith("/mcp/read")
        ? MCP_READ_RESOURCE_URL
        : url.pathname.endsWith("/mcp/write")
          ? MCP_WRITE_RESOURCE_URL
          : url.pathname.endsWith("/mcp/simulate")
            ? MCP_SIMULATE_RESOURCE_URL
            : MCP_RESOURCE_URL;
    return jsonResponse({
      resource,
      authorization_servers: [origin],
    }, 200, cors);
  }

  if (request.method === "GET" && (
    url.pathname === "/.well-known/oauth-authorization-server"
    || url.pathname === "/.well-known/openid-configuration"
  )) {
    return jsonResponse({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [],
    }, 200, cors);
  }

  if (request.method === "POST" && url.pathname === "/oauth/register") {
    let body;
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!redirectUris.length) {
      return jsonResponse({ error: "invalid_redirect_uri", error_description: "redirect_uris is required" }, 400, cors);
    }
    for (const redirectUri of redirectUris) {
      try {
        const parsed = new URL(String(redirectUri));
        if (!["https:", "http:"].includes(parsed.protocol) || parsed.protocol === "http:" && parsed.hostname !== "localhost") {
          return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
        }
      } catch {
        return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
      }
    }
    const clientId = base64UrlEncode(crypto.getRandomValues(new Uint8Array(18)));
    return jsonResponse({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }, 201, cors);
  }

  if (url.pathname === "/oauth/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state") || "";
    const clientId = url.searchParams.get("client_id") || "";
    const codeChallenge = url.searchParams.get("code_challenge") || "";
    const codeChallengeMethod = url.searchParams.get("code_challenge_method") || "";

    if (request.method === "GET") {
      if (!redirectUri || !clientId || codeChallengeMethod !== "S256" || !codeChallenge) {
        return jsonResponse({ error: "invalid_request", error_description: "Authorization request requires redirect_uri, client_id, and S256 code_challenge" }, 400, cors);
      }
      const form = `<!doctype html><html><head><meta charset="utf-8"><title>Authorize Finance MCP</title></head><body>
<h1>Authorize Finance MCP</h1>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="redirect_uri" value="${htmlEscape(redirectUri)}">
<input type="hidden" name="state" value="${htmlEscape(state)}">
<input type="hidden" name="client_id" value="${htmlEscape(clientId)}">
<input type="hidden" name="code_challenge" value="${htmlEscape(codeChallenge)}">
<input type="hidden" name="code_challenge_method" value="S256">
<label>BRIDGE_API_TOKEN<br><input type="password" name="bridge_api_token" autocomplete="current-password" required></label>
<p><button type="submit">Authorize</button></p>
</form></body></html>`;
      return new Response(form, { status: 200, headers: { ...cors, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }

    if (request.method === "POST") {
      let form;
      try {
        form = await request.formData();
      } catch {
        return jsonResponse({ error: "invalid_request" }, 400, cors);
      }
      const postedRedirectUri = String(form.get("redirect_uri") || "");
      const postedState = String(form.get("state") || "");
      const postedChallenge = String(form.get("code_challenge") || "");
      const postedToken = String(form.get("bridge_api_token") || "");
      if (!bridgeToken || postedToken !== bridgeToken) {
        return jsonResponse({ error: "access_denied", error_description: "Invalid BRIDGE_API_TOKEN" }, 403, cors);
      }
      if (!postedRedirectUri || !postedChallenge) {
        return jsonResponse({ error: "invalid_request" }, 400, cors);
      }
      try {
        const redirect = new URL(postedRedirectUri);
        if (!["https:", "http:"].includes(redirect.protocol) || redirect.protocol === "http:" && redirect.hostname !== "localhost") {
          return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
        }
      } catch {
        return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
      }
      const code = await oauthSignCode({
        kind: "authorization_code",
        redirect_uri: postedRedirectUri,
        challenge: postedChallenge,
        client_id: String(form.get("client_id") || ""),
        exp: Date.now() + 5 * 60 * 1000,
      }, bridgeToken);
      const redirect = new URL(postedRedirectUri);
      redirect.searchParams.set("code", code);
      if (postedState) redirect.searchParams.set("state", postedState);
      return new Response(null, { status: 302, headers: { ...cors, Location: redirect.toString(), "Cache-Control": "no-store" } });
    }
  }

  if (request.method === "POST" && url.pathname === "/oauth/token") {
    let body;
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const form = await request.formData();
      body = Object.fromEntries(form.entries());
    } else {
      try { body = await request.json(); } catch { body = {}; }
    }
    if (body.grant_type !== "authorization_code" && body.grant_type !== "refresh_token") {
      return jsonResponse({ error: "unsupported_grant_type" }, 400, cors);
    }
    if (!bridgeToken) {
      return jsonResponse({ error: "server_error" }, 500, cors);
    }
    let clientId = String(body.client_id || "");
    if (body.grant_type === "authorization_code") {
      const data = await oauthVerifyCode(body.code, bridgeToken);
      if (!data) return jsonResponse({ error: "invalid_grant" }, 400, cors);
      if (body.redirect_uri && body.redirect_uri !== data.redirect_uri) {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      if (body.client_id && data.client_id && body.client_id !== data.client_id) {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      if (!body.code_verifier || await pkceS256(body.code_verifier) !== data.challenge) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid PKCE verifier" }, 400, cors);
      }
      clientId = data.client_id || clientId;
    } else {
      const data = await oauthVerifySignedToken(body.refresh_token, bridgeToken);
      if (!data || data.kind !== "refresh_token") {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      if (body.client_id && data.client_id && body.client_id !== data.client_id) {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      clientId = data.client_id || clientId;
    }
    const issued = await oauthIssueTokens(clientId, bridgeToken);
    return jsonResponse({
      ...issued,
      token_type: "Bearer",
      expires_in: 30 * 24 * 60 * 60,
      refresh_expires_in: 180 * 24 * 60 * 60,
      scope: "",
    }, 200, cors);
  }

  return null;
}
