/**
 * Phase 1 characterization: externally visible MCP/OAuth contract of the Worker, driven in-process against an
 * in-memory D1 double. Reviewed goldens in fixtures/phase1-golden.json detect drift in tool names/schemas,
 * fingerprints, headers, serverInfo, error shapes and OAuth behaviour.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { expectGolden, scrubVolatile } from "./helpers/golden.mjs";
import { installFetchRecorder } from "./helpers/network.mjs";
import { CONTRACT_HEADERS, TEST_ORIGIN, TEST_TOKEN, callTool, httpRequest, loadWorker, mcpRequest, pickHeaders } from "./helpers/worker.mjs";
import { createAiModelsRoute } from "../src/http/routes/ai_models.mjs";
import { createSamsungParser } from "../src/samsung/parser.mjs";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const seedSql = fs.readFileSync(path.join(fixturesDir, "phase1-telegram-seed.sql"), "utf8");
const PROFILES = { full: "/mcp", read: "/mcp/read", write: "/mcp/write", simulate: "/mcp/simulate" };
const RESOURCE_BASE = "https://finance-manage-ag-bridge.namnt05.workers.dev";

let worker;
let network;

beforeEach(async () => {
  worker = await loadWorker();
  network = installFetchRecorder([]);
});

afterEach(() => {
  network.restore();
});

function createFixtureEnv(overrides = {}) {
  const binding = createD1Binding(createSchemaDatabase([seedSql]));
  return { env: {
    BRIDGE_API_TOKEN: TEST_TOKEN,
    DB_BACKEND: "d1",
    DB: binding,
    TELEGRAM_BOT_TOKEN: `123456789:${"a".repeat(35)}`,
    TELEGRAM_WEBHOOK_SECRET: "fixture_webhook_secret",
    TELEGRAM_CHAT_ID: "424242",
    ...overrides,
  }, binding };
}

const sha256 = (value) => crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const base64url = (value) => Buffer.from(value).toString("base64url");
const scrub = scrubVolatile;

function signToken(payload, secret = TEST_TOKEN) {
  const body = base64url(JSON.stringify(payload));
  return `${body}.${crypto.createHmac("sha256", secret).update(body).digest("base64url")}`;
}

test("tools/list per profile keeps names, order, schemas, fingerprint and headers byte-identical", async () => {
  const { env } = createFixtureEnv();
  const snapshot = {};
  for (const [profile, route] of Object.entries(PROFILES)) {
    const response = await mcpRequest(worker, env, { path: route, method: "tools/list" });
    assert.equal(response.status, 200);
    const { tools, _meta } = response.body.result;
    snapshot[profile] = {
      headers: pickHeaders(response.headers),
      meta: _meta,
      tool_count: tools.length,
      tools_sha256: sha256(tools),
      tools: tools.map((tool) => [tool.name, sha256(tool).slice(0, 16)]),
    };
    assert.equal(snapshot[profile].headers["x-finance-tool-count"], String(tools.length));
    assert.equal(snapshot[profile].headers["x-finance-registry-fingerprint"], _meta.registry_fingerprint);
  }
  assert.equal(snapshot.full.tool_count, 47);
  expectGolden("contract.tools_list", snapshot);
});

test("initialize and ping per profile keep serverInfo, instructions and _meta", async () => {
  const { env } = createFixtureEnv();
  const snapshot = {};
  for (const [profile, route] of Object.entries(PROFILES)) {
    const initialize = await mcpRequest(worker, env, { path: route, method: "initialize", params: { protocolVersion: "2024-11-05" }, id: "init-1" });
    const ping = await mcpRequest(worker, env, { path: route, method: "ping", id: "ping-1" });
    assert.equal(initialize.body.id, "init-1");
    assert.equal(ping.body.id, "ping-1");
    assert.ok(!Number.isNaN(Date.parse(ping.body.result.server_time)), "ping server_time must be an ISO timestamp");
    snapshot[profile] = {
      initialize: { status: initialize.status, headers: pickHeaders(initialize.headers), body: initialize.body },
      ping: { status: ping.status, headers: pickHeaders(ping.headers), body: scrub(ping.body) },
    };
  }
  expectGolden("contract.initialize_ping", snapshot);
});

test("notifications are acknowledged without a body", async () => {
  const { env } = createFixtureEnv();
  const response = await mcpRequest(worker, env, { method: "notifications/initialized" });
  assert.equal(response.status, 202);
  assert.equal(response.text, "");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("structured MCP errors keep code, data and version headers", async () => {
  const { env } = createFixtureEnv();
  const snapshot = {};
  const record = (name, response) => {
    snapshot[name] = { status: response.status, headers: pickHeaders(response.headers, [...CONTRACT_HEADERS, "www-authenticate"]), body: response.body };
  };

  record("unauthorized_full", await mcpRequest(worker, env, { method: "tools/list", token: null }));
  record("unauthorized_read", await mcpRequest(worker, env, { path: "/mcp/read", method: "tools/list", token: "wrong" }));
  record("method_not_found", await mcpRequest(worker, env, { method: "does/not/exist" }));
  record("unknown_tool", await mcpRequest(worker, env, { method: "tools/call", params: { name: "no_such_tool", arguments: {} } }));
  record("unknown_tool_on_read_facade", await mcpRequest(worker, env, { path: "/mcp/read", method: "tools/call", params: { name: "get_finance_health", arguments: {} } }));
  record("read_facade_without_operations", await mcpRequest(worker, env, { path: "/mcp/read", method: "tools/call", params: { name: "finance_read", arguments: {} } }));
  record("read_facade_forbidden_operation", await mcpRequest(worker, env, { path: "/mcp/read", method: "tools/call", params: { name: "finance_read", arguments: { operations: [{ name: "submit_finance_transaction" }] } } }));
  record("write_facade_forbidden_operation", await mcpRequest(worker, env, { path: "/mcp/write", method: "tools/call", params: { name: "finance_write", arguments: { operation: "get_finance_health" } } }));
  record("simulate_unknown_scenario", await mcpRequest(worker, env, { path: "/mcp/simulate", method: "tools/call", params: { name: "finance_simulate", arguments: { scenario: "nope" } } }));

  const parseError = await worker.fetch(new Request(`${TEST_ORIGIN}/mcp`, { method: "POST", headers: { "X-Bridge-Token": TEST_TOKEN }, body: "{not json" }), env, { waitUntil() {} });
  record("parse_error", { status: parseError.status, headers: parseError.headers, body: await parseError.json() });

  assert.equal(snapshot.unknown_tool.body.error.data.error_code, "UNKNOWN_TOOL");
  assert.equal(snapshot.unknown_tool.body.error.data.reconnect_required, true);
  assert.equal(snapshot.read_facade_without_operations.body.error.data.error_code, "VALIDATION_ERROR");
  expectGolden("contract.errors", snapshot);
});

test("handshake chain initialize → tools/list → ping → database status → health", async () => {
  const { env } = createFixtureEnv();
  const initialize = await mcpRequest(worker, env, { method: "initialize" });
  const list = await mcpRequest(worker, env, { method: "tools/list" });
  const ping = await callTool(worker, env, "ping");
  const status = await callTool(worker, env, "get_finance_database_status");
  const health = await callTool(worker, env, "get_finance_health");

  assert.equal(initialize.body.result.serverInfo.version, list.body.result._meta.bridge_version);
  assert.equal(list.body.result.tools.length, 47);
  assert.equal(ping.tool_count, 47);
  assert.deepEqual(ping.tools, list.body.result.tools.map((tool) => tool.name));
  assert.equal(health.tool_count, 47);
  assert.equal(health.registry_fingerprint, list.body.result._meta.registry_fingerprint);
  assert.equal(health.release_ready, false, "D1 fixtures must not be production-release ready");
  assert.equal(health.integrations.telegram.status, "configured");
  expectGolden("contract.handshake_d1", { ping: scrub(ping), status: scrub(status), health: scrub(health) });
});

test("read facade batches status and health; write facade previews without touching the ledger", async () => {
  const { env, binding } = createFixtureEnv();
  const read = await callTool(worker, env, "finance_read", {
    operations: [{ name: "get_finance_database_status" }, { name: "get_finance_health" }],
  }, { path: "/mcp/read" });
  assert.equal(read.status, "ok");
  assert.equal(read.read_only, true);
  assert.deepEqual(read.results.map((entry) => entry.name), ["get_finance_database_status", "get_finance_health"]);

  const writesBefore = binding.log.filter((entry) => entry.write).length;
  const preview = await callTool(worker, env, "finance_write", {
    operation: "submit_finance_transaction",
    arguments: { amount: 1000, type: "expense", account_name: "VIB", category_name: "Uncategorized", notes: "phase1 preview" },
  }, { path: "/mcp/write" });
  assert.equal(preview.preview_only, true);
  assert.equal(binding.log.filter((entry) => entry.write).length, writesBefore, "confirm=false must not write");
  expectGolden("contract.facades", { read: scrub(read), write_preview_status: preview.result?.status ?? null });
});

test("sheet sync facade preview never contacts the database or GAS", async () => {
  const { env, binding } = createFixtureEnv();
  const preview = await callTool(worker, env, "finance_write", {
    operation: "sync_person_sheet",
    arguments: { person_name: "Nobody", cycle_tag: "2026-11", confirm: true },
    confirm: false,
  }, { path: "/mcp/write" });
  assert.equal(preview.preview_only, true);
  assert.equal(preview.result.status, "confirmation_required");
  assert.equal(preview.result.person_name, "Nobody");
  assert.equal(preview.result.cycle_tag, "2026-11");
  assert.equal(binding.log.length, 0);
  assert.equal(network.calls.length, 0);
  const legacyPreview = await callTool(worker, env, "sync_person_sheet", {
    person_name: "Nobody", cycle_tag: "2026-11", confirm: false,
  });
  assert.equal(legacyPreview.status, "confirmation_required");
  assert.equal(binding.log.length, 0);

  const confirmed = await callTool(worker, env, "finance_write", {
    operation: "sync_person_sheet",
    arguments: { person_name: "Nobody", cycle_tag: "2026-11" },
    confirm: true,
  }, { path: "/mcp/write" });
  assert.equal(confirmed.preview_only, false);
  assert.equal(confirmed.result.status, "skipped");
  assert.ok(binding.log.length > 0);
});

test("alias facade preview does not save even with a nested confirmation", async () => {
  const { env, binding } = createFixtureEnv();
  const args = { alias: "test-alias", target_name: "VIB", target_type: "account" };
  const preview = await callTool(worker, env, "finance_write", {
    operation: "save_learned_alias", arguments: { ...args, confirm: true }, confirm: false,
  }, { path: "/mcp/write" });
  assert.equal(preview.preview_only, true);
  assert.equal(preview.result.status, "confirmation_required");
  assert.equal(binding.log.filter((entry) => entry.write).length, 0);
  const confirmed = await callTool(worker, env, "finance_write", {
    operation: "save_learned_alias", arguments: args, confirm: true,
  }, { path: "/mcp/write" });
  assert.equal(confirmed.result.status, "saved");
  assert.ok(binding.log.some((entry) => entry.write));
});

test("finance_simulate scenarios never touch the database, network or providers", async () => {
  const { env, binding } = createFixtureEnv();
  const snapshot = {};
  for (const scenario of ["health", "read_batch", "write_preview", "autopay_batch", "batch_sheet_prune", "account_crud", "transaction_pair", "all"]) {
    snapshot[scenario] = await callTool(worker, env, "finance_simulate", { scenario }, { path: "/mcp/simulate" });
    assert.equal(snapshot[scenario].simulated, true);
  }
  assert.equal(binding.log.length, 0, "simulator must not issue a single SQL statement");
  assert.equal(network.calls.length, 0, "simulator must not perform outbound network calls");
  assert.equal(snapshot.autopay_batch.result.result.due_date, "2026-12-15");
  assert.equal(snapshot.autopay_batch.result.preview_only, true);
  assert.equal(snapshot.autopay_batch.result.result.due_date, "2026-12-15");
  expectGolden("contract.simulate", snapshot);
});

test("snapshot and transaction HTTP routes retain auth, shape and cache policy", async () => {
  const { env, binding } = createFixtureEnv();
  for (const route of ["/api/snapshot", "/api/transactions"]) {
    const denied = await httpRequest(worker, env, route);
    assert.equal(denied.status, 401);
  }
  const snapshot = await httpRequest(worker, env, "/api/snapshot", { headers: { "X-Bridge-Token": TEST_TOKEN } });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.headers.get("content-type"), "application/json");
  assert.equal(snapshot.headers.get("cache-control"), null);
  const data = JSON.parse(snapshot.text);
  assert.deepEqual(Object.keys(data), ["balances", "cashback", "debts", "volunteer"]);
  assert.ok(data.balances.some((account) => account.account_name === "VIB"));
  const transactions = await httpRequest(worker, env, "/api/transactions?account_name=VIB&limit=1", { headers: { "X-Bridge-Token": TEST_TOKEN } });
  assert.equal(transactions.status, 200);
  assert.equal(transactions.headers.get("cache-control"), "no-store");
  assert.equal(JSON.parse(transactions.text).transactions.length, 1);
  assert.ok(!binding.log.some((entry) => entry.write));
  assert.equal(network.calls.length, 0);
});

test("OpenAPI response remains byte-identical to the pre-Phase 3 contract", async () => {
  const response = await httpRequest(worker, createFixtureEnv().env, "/openapi.json");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(crypto.createHash("sha256").update(response.text).digest("hex"), "2d57f04ef6ce602c081917b506029ac85d02e780fc2ad5ec139b730d358f081b");
  assert.equal(network.calls.length, 0);
});

test("Samsung parsing and AI model discovery bound provider calls and report timeouts", async () => {
  const originalTimeout = AbortSignal.timeout;
  const limits = [];
  AbortSignal.timeout = (ms) => {
    limits.push(ms);
    return AbortSignal.abort(new DOMException("fixture timeout", "TimeoutError"));
  };
  try {
    const calls = [];
    const fetchApi = async (url, options) => {
      assert.ok(options.signal.aborted);
      calls.push(new URL(url).host);
      throw options.signal.reason;
    };
    const visionRouter = {
      callWithFallback: async (_env, input) => {
        assert.equal(input.perProviderTimeoutMs, 15000);
        assert.equal(input.totalBudgetMs, 22000);
        assert.equal(input.hedgeAfterMs, 7000);
        throw new Error("Vision provider request timed out");
      },
    };
    const parse = createSamsungParser({ visionRouter, loadContext: async () => ({ accounts: [], aliases: [] }) });
    await assert.rejects(parse({ MISTRAL_API_KEY: "fixture" }, { text: "fixture" }), {
      message: "Vision provider request timed out",
    });

    const handleModels = createAiModelsRoute({ fetch: fetchApi, config });
    const url = new URL(`${TEST_ORIGIN}/api/ai-models`);
    const env = {
      BRIDGE_API_TOKEN: TEST_TOKEN, OPENROUTER_API_KEY: "fixture", GROQ_API_KEY: "fixture",
      MISTRAL_API_KEY: "fixture", GEMINI_API_KEY: "fixture", NVIDIA_API_KEY: "fixture",
    };
    const denied = await handleModels(new Request(url), env, url, {});
    assert.equal(denied.status, 401);
    assert.equal(calls.length, 0, "an unauthorized request must not contact a provider");
    const response = await handleModels(new Request(url, { headers: { "X-Bridge-Token": TEST_TOKEN } }), env, url, {});
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(limits, [10000, 10000, 10000, 10000, 10000]);
    assert.equal(calls.length, 5);
    for (const name of ["openrouter", "groq", "mistral", "gemini", "nvidia"]) {
      assert.equal(body[`${name}_error`], "Provider request timed out after 10 seconds");
    }
    assert.ok(!JSON.stringify(body).includes("fixture timeout"));
    assert.equal(network.calls.length, 0);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

test("AI model discovery keeps the successful response shape and model filtering", async () => {
  const calls = [];
  const handleModels = createAiModelsRoute({
    config,
    fetch: async (url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      calls.push(new URL(url).host);
      return Response.json({
        data: [{ id: "fixture:free", supported_parameters: ["tools"] }, { id: "paid", supported_parameters: [] }],
        models: [{ name: "fixture-model" }],
      });
    },
  });
  const url = new URL(`${TEST_ORIGIN}/api/ai-models`);
  const env = {
    BRIDGE_API_TOKEN: TEST_TOKEN, OPENROUTER_API_KEY: "fixture", GROQ_API_KEY: "fixture",
    MISTRAL_API_KEY: "fixture", GEMINI_API_KEY: "fixture", NVIDIA_API_KEY: "fixture",
  };
  const response = await handleModels(new Request(url, { headers: { "X-Bridge-Token": TEST_TOKEN } }), env, url, {});
  assert.deepEqual(await response.json(), {
    openrouter_free_with_tools: ["fixture:free"],
    groq: ["fixture:free", "paid"],
    mistral: ["fixture:free", "paid"],
    gemini: ["fixture-model"],
    nvidia: ["fixture:free", "paid"],
  });
  assert.equal(calls.length, 5);
  assert.equal(network.calls.length, 0);
});

test("prompt parser awaits provider discovery and returns the structured provider result", async () => {
  network.restore();
  network = installFetchRecorder([{
    match: ({ host }) => host === "api.mistral.ai",
    respond: () => Response.json({ choices: [{ message: { content: "Converted fixture" } }] }),
  }]);
  const { env, binding } = createFixtureEnv({ MISTRAL_API_KEY: "fixture" });
  const body = JSON.stringify({ raw_text: "fixture", accounts: [], people: [], categories: [] });
  const denied = await httpRequest(worker, env, "/api/parse-prompt", {
    method: "POST", headers: { "Content-Type": "application/json" }, body,
  });
  assert.equal(denied.status, 401);
  assert.equal(network.calls.length, 0);
  const response = await httpRequest(worker, env, "/api/parse-prompt", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN }, body,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.text), {
    ok: true, parsed_prompt: "Converted fixture", provider: "mistral (mistral-small-latest)",
  });
  assert.equal(network.calls.length, 1);
  assert.ok(!binding.log.some((entry) => entry.write));
});

test("prompt parser falls back without exposing provider bodies or network errors", async () => {
  const sentinel = "PRIVATE_PROVIDER_ERROR_FIXTURE";
  network.restore();
  network = installFetchRecorder([{
    match: ({ host }) => ["api.groq.com", "api.mistral.ai", "generativelanguage.googleapis.com"].includes(host),
    respond: ({ host }) => {
      if (host === "generativelanguage.googleapis.com") throw new DOMException(sentinel, "TimeoutError");
      if (host === "api.mistral.ai") return new Response(sentinel, { status: 200 });
      return new Response(sentinel, { status: 429 });
    },
  }]);
  const { env, binding } = createFixtureEnv({
    GROQ_API_KEY: "fixture", GROQ_MODEL: "fixture-model", MISTRAL_API_KEY: "fixture",
    GEMINI_API_KEY: "fixture", GEMINI_MODEL: "fixture-model",
  });
  const response = await httpRequest(worker, env, "/api/parse-prompt", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
    body: JSON.stringify({ raw_text: "c 1tr", target: "telegram", accounts: [], people: [], categories: [] }),
  });
  const result = JSON.parse(response.text);
  assert.equal(response.status, 200);
  assert.match(result.parsed_prompt, /chuyển 1,000,000/);
  assert.match(result.provider, /groq: HTTP 429/);
  assert.match(result.provider, /mistral: request failed/);
  assert.match(result.provider, /gemini: timeout/);
  assert.ok(!response.text.includes(sentinel));
  assert.equal(network.calls.length, 3);
  assert.ok(!binding.log.some((entry) => entry.write));
});

test("OAuth discovery metadata and dynamic registration are unchanged", async () => {
  const { env } = createFixtureEnv();
  const snapshot = {};
  for (const pathname of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource/mcp/read",
    "/.well-known/oauth-protected-resource/mcp/write",
    "/.well-known/oauth-protected-resource/mcp/simulate",
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
  ]) {
    const response = await httpRequest(worker, env, pathname);
    snapshot[pathname] = { status: response.status, cache: response.headers.get("cache-control"), type: response.headers.get("content-type"), body: JSON.parse(response.text) };
  }
  for (const [name, body] of Object.entries({ missing: {}, insecure: { redirect_uris: ["http://example.com/cb"] }, invalid: { redirect_uris: ["not a url"] } })) {
    const response = await httpRequest(worker, env, "/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    snapshot[`register_${name}`] = { status: response.status, body: JSON.parse(response.text) };
  }
  const registered = await httpRequest(worker, env, "/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://client.example/cb"] }) });
  const registration = JSON.parse(registered.text);
  assert.equal(registered.status, 201);
  assert.match(registration.client_id, /^[A-Za-z0-9_-]{24}$/);
  snapshot.register_ok = { status: registered.status, body: { ...registration, client_id: "<random>", client_id_issued_at: "<now>" } };
  expectGolden("contract.oauth_discovery", snapshot);
});

test("OAuth authorize page escapes untrusted input and rejects incomplete requests", async () => {
  const { env } = createFixtureEnv();
  const incomplete = await httpRequest(worker, env, "/oauth/authorize?client_id=c1");
  const page = await httpRequest(worker, env, `/oauth/authorize?${new URLSearchParams({
    redirect_uri: 'https://client.example/cb?x="1"&y=<2>',
    state: 's"<t>&',
    client_id: "c1",
    code_challenge: "challenge",
    code_challenge_method: "S256",
  })}`);
  assert.equal(incomplete.status, 400);
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes('s"<t>&'), "state must be HTML-escaped");
  expectGolden("contract.oauth_authorize_page", { incomplete: JSON.parse(incomplete.text), page: page.text, type: page.headers.get("content-type") });
});

test("OAuth authorization code + PKCE flow issues tokens the MCP endpoint accepts", async () => {
  const { env } = createFixtureEnv();
  const verifier = "phase1-verifier-phase1-verifier-phase1-verifier";
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = "https://client.example/cb";

  const denied = await httpRequest(worker, env, "/oauth/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ redirect_uri: redirectUri, code_challenge: challenge, client_id: "c1", bridge_api_token: "wrong" }),
  });
  assert.equal(denied.status, 403);

  const authorize = await worker.fetch(new Request(`${TEST_ORIGIN}/oauth/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ redirect_uri: redirectUri, state: "abc", code_challenge: challenge, client_id: "c1", bridge_api_token: TEST_TOKEN }),
  }), env, { waitUntil() {} });
  assert.equal(authorize.status, 302);
  const location = new URL(authorize.headers.get("location"));
  assert.equal(location.searchParams.get("state"), "abc");
  const code = location.searchParams.get("code");

  const exchange = (body) => httpRequest(worker, env, "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const badVerifier = await exchange({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: "c1", code_verifier: "nope" });
  const badRedirect = await exchange({ grant_type: "authorization_code", code, redirect_uri: "https://evil.example/cb", client_id: "c1", code_verifier: verifier });
  const badGrant = await exchange({ grant_type: "password" });
  const forgedCode = await exchange({ grant_type: "authorization_code", code: signToken({ kind: "authorization_code", redirect_uri: redirectUri, challenge, client_id: "c1", exp: Date.now() + 60000 }, "other-secret"), code_verifier: verifier });
  const expiredCode = await exchange({ grant_type: "authorization_code", code: signToken({ kind: "authorization_code", redirect_uri: redirectUri, challenge, client_id: "c1", exp: Date.now() - 1 }), code_verifier: verifier });
  const good = await exchange({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: "c1", code_verifier: verifier });

  const rejected = {
    bad_verifier: { status: badVerifier.status, body: JSON.parse(badVerifier.text) },
    bad_redirect: { status: badRedirect.status, body: JSON.parse(badRedirect.text) },
    bad_grant: { status: badGrant.status, body: JSON.parse(badGrant.text) },
    forged_code: { status: forgedCode.status, body: JSON.parse(forgedCode.text) },
    expired_code: { status: expiredCode.status, body: JSON.parse(expiredCode.text) },
  };
  assert.equal(good.status, 200);
  const tokens = JSON.parse(good.text);
  const decode = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
  const access = decode(tokens.access_token);
  const refresh = decode(tokens.refresh_token);
  assert.equal(access.kind, "access_token");
  assert.equal(refresh.kind, "refresh_token");
  assert.equal(access.client_id, "c1");
  assert.ok(Math.abs(access.exp - (Date.now() + 30 * 86400000)) < 120000);
  assert.ok(Math.abs(refresh.exp - (Date.now() + 180 * 86400000)) < 120000);

  const refreshed = await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: "c1" });
  const refreshWithAccessToken = await exchange({ grant_type: "refresh_token", refresh_token: tokens.access_token });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshWithAccessToken.status, 400);

  const bearer = async (token) => (await mcpRequest(worker, env, { method: "ping", token: null, headers: { Authorization: `Bearer ${token}` } })).status;
  const header = async (token) => (await mcpRequest(worker, env, { method: "ping", token })).status;
  const query = async (token) => (await mcpRequest(worker, env, { path: `/mcp?token=${encodeURIComponent(token)}`, method: "ping", token: null })).status;
  const tampered = `${tokens.access_token.slice(0, -2)}xx`;
  const expiredAccess = signToken({ kind: "access_token", client_id: "c1", exp: Date.now() - 1000 });
  const futureAccess = signToken({ kind: "access_token", client_id: "c1", exp: Date.now() + 60000 });
  const acceptance = {
    raw_secret_header: await header(TEST_TOKEN),
    raw_secret_bearer: await bearer(TEST_TOKEN),
    raw_secret_query: await query(TEST_TOKEN),
    issued_access_bearer: await bearer(tokens.access_token),
    issued_access_header: await header(tokens.access_token),
    independently_signed_access: await bearer(futureAccess),
    refresh_token_as_access: await bearer(tokens.refresh_token),
    expired_access: await bearer(expiredAccess),
    tampered_access: await bearer(tampered),
    signed_with_other_secret: await bearer(signToken({ kind: "access_token", client_id: "c1", exp: Date.now() + 60000 }, "other-secret")),
    missing_token: await header(null),
  };
  assert.deepEqual(acceptance, {
    raw_secret_header: 200,
    raw_secret_bearer: 200,
    raw_secret_query: 200,
    issued_access_bearer: 200,
    issued_access_header: 200,
    independently_signed_access: 200,
    refresh_token_as_access: 401,
    expired_access: 401,
    tampered_access: 401,
    signed_with_other_secret: 401,
    missing_token: 401,
  });
  expectGolden("contract.oauth_flow", {
    denied: { status: denied.status, body: JSON.parse(denied.text) },
    rejected,
    token_shape: { ...tokens, access_token: "<signed>", refresh_token: "<signed>" },
    acceptance,
  });
});
