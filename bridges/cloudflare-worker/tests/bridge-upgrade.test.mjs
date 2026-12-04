import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runSubmissionPipeline } from "../src/submission_pipeline.mjs";
import { createAutopayCycleTools } from "../src/autopay/index.mjs";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";
import { MCP_CONTRACT, validateMcpToolRegistry } from "../src/mcp_contract.mjs";
import { extractTelegramClaimedBalance, formatTelegramBalanceCards, formatTelegramBalanceReconciliation, isTelegramBalanceReconciliation, resolveTelegramBalanceIntent } from "../src/telegram_balance.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const token = "finance-bridge-upgrade-test";
const port = Number(process.env.FINANCE_TEST_PORT || 8791);
const endpoint = `http://127.0.0.1:${port}/mcp`;
const fallbackPort = Number(process.env.FINANCE_TEST_FALLBACK_PORT || 8792);
const fallbackEndpoint = `http://127.0.0.1:${fallbackPort}/mcp`;
const EXPECTED_TOOL_COUNT = 47;
const FUTURE_FIXTURE_DATE = "2026-11-29";
const todayVietnam = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
const futureFixtureIsFuture = FUTURE_FIXTURE_DATE > todayVietnam();
let worker;
let fallbackWorker;
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "finance-ledger-d1-"));

function runWrangler(args) {
  const result = spawnSync("npx", ["wrangler", ...args, "--persist-to", fixtureDir], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `wrangler exited ${result.status}`);
}

function runWranglerAllowDuplicateColumns(args) {
  const result = spawnSync("npx", ["wrangler", ...args, "--persist-to", fixtureDir], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = `${result.stderr || ""}\n${result.stdout || ""}`;
  if (result.status !== 0 && !/duplicate column name|already exists/i.test(output)) {
    throw new Error(result.stderr || result.stdout || `wrangler exited ${result.status}`);
  }
}

async function waitForWorker(url = endpoint) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Wrangler dev did not become ready");
}

async function rpcTool(name, args = {}, url = endpoint) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ jsonrpc: "2.0", id: `${name}-${Date.now()}`, method: "tools/call", params: { name, arguments: args } }),
  });
  return await response.json();
}

async function rawSql(query, params = [], url = endpoint.replace("/mcp", "/api/sql")) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ query, params }),
  });
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  return body.rows || [];
}

async function callTool(name, args = {}, url = endpoint) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ jsonrpc: "2.0", id: `${name}-${Date.now()}`, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json();
  assert.equal(response.status, 200, body.error?.message);
  assert.equal(body.error, undefined, body.error?.message);
  return JSON.parse(body.result.content[0].text);
}

before(async () => {
  runWrangler(["d1", "execute", "finance-manage-ag-db", "--local", "--file", "../../database/d1/01_schema.sql"]);
  runWrangler(["d1", "execute", "finance-manage-ag-db", "--local", "--file", "tests/fixtures/upgrade-schema.sql"]);
  for (const statement of [
    "ALTER TABLE transactions ADD COLUMN recon_status TEXT DEFAULT 'unreconciled'",
    "ALTER TABLE transactions ADD COLUMN reconciled_at TEXT",
    "ALTER TABLE transactions ADD COLUMN reconciled_by TEXT",
    "ALTER TABLE transactions ADD COLUMN recon_checkpoint_id TEXT",
  ]) {
    runWranglerAllowDuplicateColumns([
      "d1", "execute", "finance-manage-ag-db", "--local", "--command", statement,
    ]);
  }
  runWrangler([
    "d1", "execute", "finance-manage-ag-db", "--local",
    "--file", "tests/fixtures/reconciliation-tables.sql",
  ]);
  runWrangler([
    "d1", "execute", "finance-manage-ag-db", "--local",
    "--file", "../../database/d1/07_add_account_relationships.sql",
  ]);
  runWranglerAllowDuplicateColumns([
    "d1", "execute", "finance-manage-ag-db", "--local",
    "--command", "ALTER TABLE transactions ADD COLUMN idempotency_key TEXT",
  ]);
  runWrangler([
    "d1", "execute", "finance-manage-ag-db", "--local",
    "--command", "DROP INDEX IF EXISTS idx_transactions_idempotency_key",
  ]);
  runWrangler([
    "d1", "execute", "finance-manage-ag-db", "--local",
    "--command", "CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_idempotency_key ON transactions(idempotency_key)",
  ]);
  runWrangler([
    "d1", "execute", "finance-manage-ag-db", "--local",
    "--command", "CREATE INDEX IF NOT EXISTS idx_transactions_duplicate_guard ON transactions(account_id, type, amount, occurred_at, notes, status, created_at)",
  ]);
  worker = spawn(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--persist-to", fixtureDir, "--ip", "127.0.0.1", "--port", String(port),
    "--var", `BRIDGE_API_TOKEN:${token}`, "--var", "DB_BACKEND:d1",
  ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  await waitForWorker();
  fallbackWorker = spawn(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--persist-to", fixtureDir, "--ip", "127.0.0.1", "--port", String(fallbackPort),
    "--var", `BRIDGE_API_TOKEN:${token}`, "--var", "DB_BACKEND:turso",
    "--var", "TURSO_DATABASE_URL:http://127.0.0.1:9", "--var", "TURSO_AUTH_TOKEN:unreachable-test-token",
  ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  await waitForWorker(fallbackEndpoint);
});

after(() => {
  worker?.kill("SIGTERM");
  fallbackWorker?.kill("SIGTERM");
  fs.rmSync(fixtureDir, { recursive: true, force: true });
});

test("OAuth discovery and dynamic registration routes are exposed", async () => {
  for (const pathname of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource/mcp/read",
    "/.well-known/oauth-protected-resource/mcp/write",
    "/.well-known/oauth-protected-resource/mcp/simulate",
  ]) {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.resource, /^https:\/\/finance-manage-ag-bridge\.namnt05\.workers\.dev\/mcp(?:\/(?:read|write|simulate))?$/);
    assert.deepEqual(body.authorization_servers, [`http://127.0.0.1:${port}`]);
  }

  for (const pathname of [
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
  ]) {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.issuer, `http://127.0.0.1:${port}`);
    assert.equal(body.authorization_endpoint, `http://127.0.0.1:${port}/oauth/authorize`);
    assert.equal(body.token_endpoint, `http://127.0.0.1:${port}/oauth/token`);
    assert.ok(body.code_challenge_methods_supported.includes("S256"));
    assert.ok(body.grant_types_supported.includes("refresh_token"));
  }

  const response = await fetch(`http://127.0.0.1:${port}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["https://chatgpt.com/connector/oauth/callback"] }),
  });

  {
    const legacyList = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
      body: JSON.stringify({ jsonrpc: "2.0", id: "autopay-schema", method: "tools/list", params: {} }),
    });
    const legacyTools = await legacyList.json();
    const autopaySchema = legacyTools.result.tools.find((tool) => tool.name === "upsert_card_autopay_batch")?.inputSchema;
    assert.ok(autopaySchema.properties.card_account_id);
    assert.ok(autopaySchema.properties.items);
    assert.ok(autopaySchema.properties.entries);
    assert.equal(autopaySchema.additionalProperties, true);

    for (const [suffix, connector, facade] of [
      ["/read", "read", "finance_read"],
      ["/write", "write", "finance_write"],
      ["/simulate", "simulate", "finance_simulate"],
    ]) {
      const response = await fetch(endpoint + suffix, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
        body: JSON.stringify({ jsonrpc: "2.0", id: `list-${connector}`, method: "tools/list", params: {} }),
      });
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.result.tools.length, 1);
      assert.equal(body.result.tools[0].name, facade);
      assert.equal(body.result._meta.connector, connector);
      assert.equal(response.headers.get("x-finance-tool-count"), "1");
      assert.equal(body.result.tools[0].annotations.readOnlyHint, connector !== "write");
    }

    const simulateResponse = await fetch(endpoint + "/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "simulate-all",
        method: "tools/call",
        params: { name: "finance_simulate", arguments: { scenario: "all", delay_ms: 1 } },
      }),
    });
    const simulateBody = await simulateResponse.json();
    assert.equal(simulateResponse.status, 200);
    const simulateResult = JSON.parse(simulateBody.result.content[0].text);
    assert.equal(simulateResult.simulated, true);
    assert.equal(simulateResult.result.health.database_touched, false);
    assert.match(simulateResult.warning, /No Live DB/);

    const simulateAutopayResponse = await fetch(endpoint + "/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "simulate-autopay",
        method: "tools/call",
        params: { name: "finance_simulate", arguments: { scenario: "autopay_batch", delay_ms: 1 } },
      }),
    });
    const simulateAutopayBody = await simulateAutopayResponse.json();
    const simulateAutopay = JSON.parse(simulateAutopayBody.result.content[0].text);
    assert.equal(simulateAutopay.result.result.due_date, "2026-12-15");
    assert.equal(simulateAutopay.result.result.total_amount, 8608133);
    assert.equal(simulateAutopay.result.database_touched, false);

    const readResponse = await fetch(endpoint + "/read", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "batch-read",
        method: "tools/call",
        params: {
          name: "finance_read",
          arguments: {
            operations: [
              { name: "get_finance_health", arguments: {} },
              { name: "get_card_autopay_cycles", arguments: { cycle_month: "2028-11" } },
            ],
          },
        },
      }),
    });
    const readBody = await readResponse.json();
    assert.equal(readResponse.status, 200);
    const readResult = JSON.parse(readBody.result.content[0].text);
    assert.equal(readResult.operation_count, 2);
    assert.equal(readResult.read_only, true);
    assert.equal(readResult.results[0].name, "get_finance_health");

    const blockedRead = await fetch(endpoint + "/read", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "blocked-read",
        method: "tools/call",
        params: {
          name: "finance_read",
          arguments: { operations: [{ name: "delete_finance_transaction", arguments: {} }] },
        },
      }),
    });
    const blockedReadBody = await blockedRead.json();
    assert.equal(blockedRead.status, 200);
    assert.equal(blockedReadBody.error.data.error_code, "VALIDATION_ERROR");

    const writeResponse = await fetch(endpoint + "/write", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "write-preview",
        method: "tools/call",
        params: {
          name: "finance_write",
          arguments: {
            operation: "upsert_card_autopay_batch",
            arguments: {
              cycle_month: "2028-11",
              items: [{ card_name: "ACB Platinum", amount: 123000 }],
              confirm: true,
            },
            confirm: false,
          },
        },
      }),
    });
    const writeBody = await writeResponse.json();
    assert.equal(writeResponse.status, 200);
    const writeResult = JSON.parse(writeBody.result.content[0].text);
    assert.equal(writeResult.preview_only, true);
    assert.equal(writeResult.result.status, "confirmation_required");
  }
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.ok(body.client_id);
  assert.equal(body.token_endpoint_auth_method, "none");

  const browserLanding = await fetch(endpoint.replace("/mcp", "/mcp"), {
    headers: { Accept: "text/html" },
  });
  assert.equal(browserLanding.status, 200);
  assert.match(await browserLanding.text(), /Finance Manage Ag Bridge đang hoạt động/);
});

test("unauthenticated MCP challenge exposes OAuth resource metadata", async () => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "unauthorized-initialize", method: "initialize", params: {} }),
  });
  assert.equal(response.status, 401);
  assert.match(
    response.headers.get("www-authenticate") || "",
    /resource_metadata="https:\/\/finance-manage-ag-bridge\.namnt05\.workers\.dev\/\.well-known\/oauth-protected-resource\/mcp"/,
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type") || "", /^application\/json; charset=utf-8$/);
});

test("initialize and tools/list are direct in-memory JSON responses", async () => {
  for (const method of ["initialize", "tools/list"]) {
    const started = performance.now();
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bridge-Token": token,
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `transport-${method}`,
        method,
        params: method === "initialize"
          ? { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "transport-test", version: "1" } }
          : {},
      }),
    });
    const elapsed = performance.now() - started;
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /^application\/json; charset=utf-8$/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-finance-tool-count"), String(EXPECTED_TOOL_COUNT));
    assert.ok(response.headers.get("x-finance-registry-fingerprint"));
    assert.ok(body.result);
    assert.equal(body.result._meta.tool_count, EXPECTED_TOOL_COUNT);
    assert.ok(elapsed < 100, `${method} took ${Math.round(elapsed)}ms`);
  }
});

test("OAuth authorization and token exchange validate S256 PKCE without data writes", async () => {
  const verifier = "test-verifier-abcdefghijklmnopqrstuvwxyz-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789";
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = digest.toString("base64url");
  const redirectUri = "https://chatgpt.com/connector/oauth/callback";
  const authorizeUrl = new URL(`http://127.0.0.1:${port}/oauth/authorize`);
  authorizeUrl.searchParams.set("client_id", "test-client");
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("state", "test-state");
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");

  const authorizeGet = await fetch(authorizeUrl);
  assert.equal(authorizeGet.status, 200);
  assert.match(await authorizeGet.text(), /BRIDGE_API_TOKEN/);

  const form = new URLSearchParams({
    redirect_uri: redirectUri,
    state: "test-state",
    client_id: "test-client",
    code_challenge: challenge,
    code_challenge_method: "S256",
    bridge_api_token: token,
  });
  const authorizePost = await fetch(authorizeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
    redirect: "manual",
  });
  assert.equal(authorizePost.status, 302);
  const callback = new URL(authorizePost.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), "test-state");
  assert.ok(callback.searchParams.get("code"));

  const tokenResponse = await fetch(`http://127.0.0.1:${port}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code"),
      redirect_uri: redirectUri,
      client_id: "test-client",
      code_verifier: verifier,
    }),
  });
  assert.equal(tokenResponse.status, 200);
  const tokenBody = await tokenResponse.json();
  assert.notEqual(tokenBody.access_token, token);
  assert.ok(tokenBody.refresh_token);
  assert.equal(tokenBody.token_type, "Bearer");
  assert.equal(tokenBody.expires_in, 2592000);
  assert.equal(tokenBody.scope, "");

  const signedTokenMcp = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenBody.access_token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: "signed-token", method: "tools/list", params: {} }),
  });
  assert.equal(signedTokenMcp.status, 200);

  const refreshResponse = await fetch(`http://127.0.0.1:${port}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokenBody.refresh_token,
      client_id: "test-client",
    }),
  });
  assert.equal(refreshResponse.status, 200);
  const refreshed = await refreshResponse.json();
  assert.ok(refreshed.access_token);
  assert.ok(refreshed.refresh_token);
  assert.notEqual(refreshed.access_token, tokenBody.access_token);

  const badVerifier = await fetch(`http://127.0.0.1:${port}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code"),
      redirect_uri: redirectUri,
      client_id: "test-client",
      code_verifier: "wrong-verifier",
    }),
  });
  assert.equal(badVerifier.status, 400);
});

test("legacy 23 tool names and property surfaces remain present", async () => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  const body = await response.json();
  const tools = new Map(body.result.tools.map((tool) => [tool.name, tool]));
  const legacy = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/legacy-tools.json"), "utf8"));
  assert.equal(body.result.tools.length, EXPECTED_TOOL_COUNT);
  for (const tool of body.result.tools) {
    assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a description`);
    assert.equal(tool.inputSchema?.type, "object", `${tool.name} needs an object inputSchema`);
    assert.doesNotMatch(tool.description, /Neon/i, `${tool.name} still mentions Neon`);
  }
  assert.equal(new Set(body.result.tools.map((tool) => tool.name)).size, EXPECTED_TOOL_COUNT, "duplicate tool names");
  const contract = validateMcpToolRegistry(body.result.tools);
  assert.equal(contract.ok, true, contract.problems.join("; "));
  assert.deepEqual(contract.missing_names, []);
  for (const requiredName of MCP_CONTRACT.requiredToolNames) assert.ok(tools.has(requiredName), `missing ${requiredName}`);
  for (const [name, properties] of Object.entries(legacy)) {
    assert.ok(tools.has(name), `missing legacy tool ${name}`);
    const current = tools.get(name).inputSchema.properties || {};
    for (const property of properties) assert.ok(property in current, `${name} lost ${property}`);
  }
});

test("transaction pagination, total count, exact matching and order", async () => {
  const page = await callTool("get_finance_transactions", { limit: 2, offset: 1, order: "asc" });
  assert.equal(page.total_count, 6);
  assert.equal(page.count, 2);
  assert.equal(page.offset, 1);
  assert.equal(page.has_more, true);
  assert.equal(page.order, "asc");

  const exact = await callTool("get_finance_transactions", { account_name: "ACB Platinum", exact_match: true });
  const fuzzy = await callTool("get_finance_transactions", { account_name: "ACB Platinum" });
  assert.equal(exact.total_count, 3);
  assert.equal(fuzzy.total_count, 5);
  assert.ok(exact.transactions.every((row) => row.account_name === "ACB Platinum"));
});

test("consecutive health, context and transaction calls remain isolated", async () => {
  const sequence = [
    ["ping", {}],
    ["get_finance_context", {}],
    ["get_finance_health", {}],
    ["get_finance_database_status", {}],
    ["get_finance_transactions", { account_name: "ACB Platinum", exact_match: true, limit: 1 }],
    ["ping", {}],
  ];
  for (const [name, args] of sequence) {
    const result = await callTool(name, args);
    assert.ok(result && typeof result === "object", `${name} must return an object`);
  }
  const parallel = await Promise.all(Array.from({ length: 8 }, (_, index) =>
    callTool(index % 2 ? "ping" : "get_finance_database_status")));
  assert.equal(parallel.length, 8);
  assert.ok(parallel.filter((entry) => entry.bridge_version).every((entry) => entry.bridge_version >= "2026.11.23.1"));
  assert.ok(parallel.filter((entry) => entry.duration_ms !== undefined).every((entry) => Number.isFinite(entry.duration_ms)));

  const skippedSheet = await callTool("sync_person_sheet", { person_name: "Lam", cycle_tag: "2026-01" });
  assert.equal(skippedSheet.status, "skipped");
  assert.match(skippedSheet.reason, /No GAS Web App URL/);
});

test("transaction diagnostics explain final_price and future dates", async () => {
  const result = await callTool("get_finance_transactions", { account_id: "a0000000-0000-4000-8000-000000000002", limit: 10 });
  const mismatch = result.transactions.find((row) => row.id.endsWith("0004"));
  assert.equal(mismatch.amount_final_difference, 20000);
  assert.equal(mismatch.difference_reason, "fee_discount_or_unclassified_adjustment");
  assert.ok(mismatch.warnings.includes("amount_final_price_mismatch"));

  const future = await callTool("get_finance_transactions", { account_id: "a0000000-0000-4000-8000-000000000003", limit: 10 });
  assert.equal(future.transactions[0].warnings.includes("future_occurred_at"), futureFixtureIsFuture);
});

test("health, statement, credit coverage, data quality and stale cashback", async () => {
  const health = await callTool("get_finance_health");
  assert.equal(health.backend, "d1");
  assert.equal(health.fallback_active, true);
  assert.equal(health.counts.transactions.count, 6);
  assert.equal(health.tool_count, EXPECTED_TOOL_COUNT);
  assert.equal(health.connection_status, "degraded_fallback");
  assert.equal(health.active_database, "d1");
  assert.ok(Number.isFinite(health.db_ms));
  assert.ok(Number.isFinite(health.duration_ms));

  const statement = await callTool("get_finance_statement", {
    account_name: "VIB mom", from_date: "2026-01-01", to_date: "2026-01-31", order: "asc",
  });
  assert.equal(statement.opening_balance, 100000);
  assert.equal(statement.closing_balance, 80000);
  assert.equal(statement.transactions[0].seq, 1);
  assert.equal(statement.transactions[0].running_balance, 80000);

  const [todayYear, todayMonth] = todayVietnam().slice(0, 7).split("-").map(Number);
  const monthsSinceAugust = Math.max(4, (todayYear - 2026) * 12 + todayMonth - 8 + 1);
  const coverage = await callTool("get_finance_credit_pay_coverage", { months: Math.min(24, monthsSinceAugust) });
  const momAugust = coverage.coverage.find((row) => row.account_id.endsWith("0003") && row.period === "2026-08");
  assert.equal(momAugust.has_credit_pay, false);
  assert.equal(momAugust.misclassified_income_count, 1);
  assert.ok(Number.isFinite(momAugust.ending_debt));

  const quality = await callTool("get_finance_data_quality", { limit: 20 });
  assert.equal(quality.summary.future_date_count, futureFixtureIsFuture ? 1 : 0);
  assert.equal(quality.summary.mismatch_count, 2);
  assert.ok(quality.summary.stale_cashback_cycle_count > 0);
});

test("transaction research filters, sort and applied_filters", async () => {
  const income = await callTool("get_finance_transactions", { type: "income" });
  assert.equal(income.total_count, 2);
  assert.deepEqual(income.applied_filters, { type: "income" });

  const credit = await callTool("get_finance_transactions", { category_name: "credit_pay", exact_match: true });
  assert.equal(credit.total_count, 1);

  const keyword = await callTool("get_finance_transactions", { keyword: "mismatch" });
  assert.equal(keyword.total_count, 1);
  const shop = await callTool("get_finance_transactions", { shop_source: "shopee" });
  assert.equal(shop.total_count, 1);

  const byAmount = await callTool("get_finance_transactions", { sort_by: "amount", sort_order: "asc", limit: 1, start_date: "2026-01-01", end_date: "2026-12-31" });
  assert.equal(byAmount.transactions[0].amount, 100);
  assert.equal(byAmount.next_offset, 1);
  assert.equal(byAmount.sort_by, "amount");

  const capped = await callTool("get_finance_transactions", { limit: 500 });
  assert.equal(capped.limit, 100);

  const invalid = await rpcTool("get_finance_transactions", { sort_by: "notes" });
  assert.equal(invalid.error.data.error_code, "VALIDATION_ERROR");
});

test("full-power read-only tools aggregate in DB and never change data", async () => {
  const before = await callTool("get_finance_statistics");
  assert.equal(before.transactions.total_count, 6);
  assert.equal(before.table_counts.transaction_audit_log, 0);

  const status = await callTool("get_finance_database_status");
  assert.equal(status.configured_primary, "turso");
  assert.equal(status.active_database, "d1");
  assert.equal(status.migration_version, "20_add_autopay_settlement_stage");
  assert.equal(status.migration_target, "20_add_autopay_settlement_stage");
  assert.ok(Number.isFinite(status.db_ms));
  assert.ok(Number.isFinite(status.duration_ms));
  assert.equal(status.runtime_dependencies.supabase, false);
  assert.equal(status.connection_status, "degraded_fallback");
  assert.doesNotMatch(JSON.stringify(status), new RegExp(token));

  const ping = await callTool("ping");
  assert.equal(ping.tool_count, EXPECTED_TOOL_COUNT);
  assert.ok(Number.isFinite(ping.duration_ms));
  assert.equal(ping.db_ms, 0);

  const monthly = await callTool("get_finance_monthly_summary", { start_date: "2026-01-01", end_date: "2026-12-31" });
  assert.equal(monthly.currency, "VND");
  assert.equal(monthly.total_expense, 220100);
  assert.equal(monthly.total_income, 0);
  assert.equal(monthly.net_cash_flow, -220100);
  assert.equal(monthly.transaction_count, 4);
  assert.equal(monthly.data_completeness.excluded_transaction_count, 2);
  assert.equal(monthly.data_completeness.future_dated_count, futureFixtureIsFuture ? 1 : 0);

  const internal = await callTool("get_finance_monthly_summary", { start_date: "2026-01-01", end_date: "2026-12-31", include_internal: true });
  assert.equal(internal.total_income, 10000);

  const categories = await callTool("get_finance_category_summary", { start_date: "2026-01-01", end_date: "2026-12-31" });
  assert.equal(categories.breakdown[0].category_name, "Uncategorized");
  assert.equal(categories.breakdown[0].share_percent, 100);

  const accounts = await callTool("get_finance_account_summary", { start_date: "2026-01-01", end_date: "2026-12-31", account_name: "ACB" });
  assert.equal(accounts.breakdown.length, 2);

  const trends = await callTool("get_finance_spending_trends", { start_date: "2026-01-01", end_date: "2026-12-31", group_by: "account" });
  assert.equal(trends.total_expense, 220100);

  const debts = await callTool("get_finance_person_debts", { person_name: "Lam" });
  assert.equal(debts.total_outstanding_debt, 20000);

  const cashback = await callTool("get_finance_cashback_summary", { cycle_tag: "2026-10" });
  assert.equal(cashback.breakdown.length, 1);

  const reconciliation = await callTool("get_finance_reconciliation", { include_ok: true });
  assert.equal(reconciliation.summary.accounts_checked, 3);
  assert.equal(reconciliation.summary.ledger_recompute_mismatches, 0);

  const categoryList = await callTool("get_finance_categories", { category_name: "credit" });
  assert.equal(categoryList.categories[0].transaction_count, 1);
  const shops = await callTool("get_finance_shops");
  assert.equal(shops.shop_sources[0].shop_source, "Shopee HCM");
  const aliases = await callTool("get_finance_aliases", { alias: "acb" });
  assert.equal(aliases.aliases[0].target_name, "ACB Platinum");
  const audit = await callTool("get_finance_audit_logs", { source: "all" });
  assert.equal(audit.transaction_audit.total_count, 0);

  const after = await callTool("get_finance_statistics");
  assert.deepEqual(after.table_counts, before.table_counts);
});

test("Full snapshot exposes explicit payment-bank relationships for UI navigation", async () => {
  await rawSql(`
    INSERT OR IGNORE INTO accounts (
      id, name, type, is_active, account_number, credit_limit, receiver_name, image_url
    ) VALUES
      ('qa-ui-payment-bank', 'QA UI Payment Bank', 'bank', 1, '90009991', 0, 'QA OWNER', 'https://example.com/bank.png'),
      ('qa-ui-card', 'QA UI Independent Card', 'credit_card', 1, '90009991', 25000000, 'QA OWNER', 'https://example.com/card.png')
  `);
  await rawSql(`
    INSERT OR IGNORE INTO account_relationships (
      id, account_id, related_account_id, relation_type, label
    ) VALUES (
      'payment-bank:qa-ui-card:qa-ui-payment-bank',
      'qa-ui-card',
      'qa-ui-payment-bank',
      'payment_bank',
      'Payment bank'
    )
  `);

  const response = await fetch(`http://127.0.0.1:${port}/api/full-snapshot`, {
    headers: { "X-Bridge-Token": token },
  });
  assert.equal(response.status, 200);
  const snapshot = await response.json();
  assert.ok(Array.isArray(snapshot.batches));
  assert.ok(Array.isArray(snapshot.autopay_cycles));
  const card = snapshot.balances.find((row) => row.account_name === "QA UI Independent Card");
  const bank = snapshot.balances.find((row) => row.account_name === "QA UI Payment Bank");

  assert.equal(card.payment_bank_id, "qa-ui-payment-bank");
  assert.equal(card.payment_bank_name, "QA UI Payment Bank");
  assert.equal(card.is_family, false);
  assert.deepEqual(bank.linked_cards, ["QA UI Independent Card"]);
});

test("Turso outage: reads fall back to D1, writes fail closed", async () => {
  const status = await callTool("get_finance_database_status", {}, fallbackEndpoint);
  assert.equal(status.active_database, "d1");
  assert.equal(status.is_fallback_active, true);
  assert.equal(status.is_primary_connected, false);
  assert.ok(status.last_error?.code);

  const page = await callTool("get_finance_transactions", { limit: 5 }, fallbackEndpoint);
  assert.equal(page.served_by, "d1");
  assert.equal(page.total_count, 6);

  const write = await rpcTool("submit_finance_transaction", {
    amount: 1000, type: "expense", account_name: "VIB mom", category_name: "Uncategorized", notes: "must not reach D1", confirm: true,
  }, fallbackEndpoint);
  assert.ok(write.error, "write must fail while Turso is down");
  const stats = await callTool("get_finance_statistics");
  assert.equal(stats.transactions.total_count, 6);
});

test("GAS timeout preserves committed transaction and post-commit summaries", async () => {
  const marker = `gas-timeout-preserves-db-${Date.now()}`;
  let checkpoint = null;
  const result = await runSubmissionPipeline({
    commit: async () => await callTool("submit_finance_transaction", {
      amount: 4321,
      type: "expense",
      account_name: "VIB mom",
      category_name: "Uncategorized",
      person_name: "Lam",
      notes: marker,
      occurred_at: "2026-11-20T09:00:00+07:00",
      is_sync_sheet: false,
      confirm: true,
    }),
    readCommitted: async (committed) => ({
      updated_account: committed.updated_account,
      updated_debt: committed.updated_debt,
    }),
    onCommitted: async (committed) => { checkpoint = committed; },
    syncSheet: async () => await new Promise(() => {}),
    sheetTimeoutMs: 25,
  });

  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.ok(result.updated_account);
  assert.ok(result.updated_debt);
  assert.equal(checkpoint.id, result.id);
  assert.equal(checkpoint.sheet_sync.status, "pending");
  assert.ok(checkpoint.updated_account);
  assert.equal(result.sheet_sync.status, "timeout");
  assert.match(result.sheet_sync.message, /DB đã được lưu/);
  assert.ok(result.db_ms >= 0);
  assert.ok(result.duration_ms >= result.sheet_ms);

  const persisted = await callTool("get_finance_transactions", { keyword: marker, exact_match: true });
  assert.equal(persisted.total_count, 1);
  assert.equal(persisted.transactions[0].id, result.id);
  const deleted = await callTool("delete_finance_transaction", { txn_id: result.id, confirm: true });
  assert.equal(deleted.status, "deleted");
});

test("disabled Sheet sync performs no GAS work", async () => {
  let calls = 0;
  const result = await runSubmissionPipeline({
    commit: async () => ({ id: "committed-id" }),
    readCommitted: async () => ({ updated_account: { account_name: "VIB mom" } }),
    syncSheet: async () => { calls += 1; throw new Error("must not run"); },
    sheetEnabled: false,
  });
  assert.equal(calls, 0);
  assert.equal(result.sheet_sync, null);
  assert.equal(result.sheet_ms, 0);
  assert.equal(result.id, "committed-id");
});

test("write validation and idempotency keys prevent duplicates", async () => {
  const badCategory = await rpcTool("submit_finance_transaction", { amount: 1000, type: "expense", account_name: "VIB mom", category_name: "Nope" });
  assert.equal(badCategory.error.data.error_code, "CATEGORY_NOT_FOUND");
  const badAmount = await rpcTool("submit_finance_transaction", { amount: -5, type: "expense", account_name: "VIB mom", category_name: "Uncategorized" });
  assert.equal(badAmount.error.data.error_code, "VALIDATION_ERROR");
  const badBatchCategory = await rpcTool("submit_finance_transactions_batch", {
    transactions: [{ amount: 1000, type: "expense", account_name: "VIB mom", notes: "missing category" }],
  });
  assert.equal(badBatchCategory.error.data.error_code, "VALIDATION_ERROR");

  const separateFinal = await callTool("update_finance_transaction", {
    txn_id: "t0000000-0000-4000-8000-000000000004",
    final_price: 210288,
    confirm: true,
  });
  assert.equal(separateFinal.before.amount, 100000);
  assert.equal(separateFinal.after.amount, 100000);
  assert.equal(separateFinal.after.final_price, 210288);

  const preview = await callTool("update_finance_transaction", {
    txn_id: "t0000000-0000-4000-8000-000000000004",
    amount: 210288,
  });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.before.amount, 100000);
  assert.equal(preview.after_preview.amount, 210288);
  assert.equal(preview.after_preview.final_price, preview.before.final_price);

  const amountOnly = await callTool("update_finance_transaction", {
    txn_id: "t0000000-0000-4000-8000-000000000002",
    amount: 210288,
    confirm: true,
  });
  assert.equal(amountOnly.status, "updated");
  assert.equal(amountOnly.before.amount, 100000);
  assert.equal(amountOnly.after.amount, 210288);
  assert.equal(amountOnly.after.final_price, 100000);

  const combined = await callTool("update_finance_transaction", {
    txn_id: "t0000000-0000-4000-8000-000000000002",
    changes: {
      notes: "updated note",
      shop_source: "Updated Shop",
      account_name: "VIB mom",
      target_account_name: "ACB Platinum",
      person_name: "Lam",
      occurred_at: "2026-11-18T16:58:00+07:00",
      persisted_cycle_tag: "2026-11",
      debt_cycle_tag: "2026-11",
      category_name: "Uncategorized",
      subtype: "lent",
      type: "expense",
      is_sync_sheet: true,
      cashback_share_fixed: 123,
    },
    confirm: true,
  });
  assert.equal(combined.status, "updated");
  assert.equal(combined.after.notes, "updated note");
  assert.equal(combined.after.shop_source, "Updated Shop");
  assert.equal(combined.after.target_account_name, "ACB Platinum");
  assert.equal(combined.after.persisted_cycle_tag, "2026-11");
  assert.equal(combined.after.debt_cycle_tag, "2026-11");
  assert.equal(combined.after.subtype, "lent");
  assert.equal(combined.after.is_sync_sheet, 1);
  assert.equal(combined.after.account_name, "VIB mom");
  assert.equal(combined.after.person_name, "Lam");
  assert.equal(combined.after.category_name, "Uncategorized");
  assert.equal(combined.after.type, "expense");
  assert.equal(combined.after.cashback_share_fixed, 123);

  const smart = await callTool("update_finance_transaction", {
    person_name: "Lam",
    notes: "fixture opening flow",
    amount: 20000,
    account_name: "VIB mom",
    changes: { final_price: 210288 },
    confirm: true,
  });
  assert.equal(smart.status, "updated");
  assert.equal(smart.before.amount, 20000);
  assert.equal(smart.after.final_price, 210288);

  const smartDeletePreview = await callTool("delete_finance_transaction", {
    person_name: "Lam",
    notes: "fixture opening flow",
    amount: 20000,
    account_name: "VIB mom",
    confirm: false,
  });
  assert.equal(smartDeletePreview.status, "confirmation_required");

  const payload = { amount: 1234, type: "expense", account_name: "VIB mom", category_name: "Uncategorized", notes: "idempotency fixture", occurred_at: "2026-02-01T10:00:00+07:00", is_sync_sheet: false, idempotency_key: "test-key-0001", confirm: true };
  const submitPreview = await callTool("submit_finance_transaction", { ...payload, confirm: false });
  assert.equal(submitPreview.status, "confirmation_required");
  assert.equal(submitPreview.preview_only, true);
  assert.equal((await rawSql("SELECT COUNT(*) AS count FROM transactions WHERE idempotency_key = $1", ["test-key-0001"]))[0].count, 0);
  const first = await callTool("submit_finance_transaction", payload);
  const second = await callTool("submit_finance_transaction", payload);
  assert.equal(first.idempotent_replay, false);
  assert.equal(second.idempotent_replay, true);
  assert.equal(second.id, first.id);
  const keyedRow = await rawSql("SELECT idempotency_key FROM transactions WHERE id = $1", [first.id]);
  assert.equal(keyedRow[0].idempotency_key, "test-key-0001");
  const reused = await rpcTool("submit_finance_transaction", { ...payload, amount: 999 });
  assert.equal(reused.error.data.error_code, "IDEMPOTENCY_KEY_REUSED");
  assert.ok(Number.isFinite(first.db_ms));
  assert.ok(Number.isFinite(first.duration_ms));

  const stats = await callTool("get_finance_statistics");
  assert.equal(stats.transactions.total_count, 7);
  const audit = await callTool("get_finance_audit_logs", { transaction_id: first.id });
  assert.ok(audit.transaction_audit.total_count >= 1);
  assert.ok(audit.transaction_audit.entries.some((entry) => entry.operation === "insert" && entry.after_json.amount === 1234));

  const deletePreview = await callTool("delete_finance_transaction", { txn_id: first.id, confirm: false });
  assert.equal(deletePreview.status, "confirmation_required");
  const deleted = await callTool("delete_finance_transaction", { txn_id: first.id, confirm: true, idempotency_key: "test-del-0001" });
  assert.equal(deleted.status, "deleted");
  const deletedAgain = await callTool("delete_finance_transaction", { txn_id: first.id, confirm: true, idempotency_key: "test-del-0001" });
  assert.equal(deletedAgain.idempotent_replay, true);
  const finalStats = await callTool("get_finance_statistics");
  assert.equal(finalStats.transactions.total_count, 6);
});

test("batch submit is atomic and idempotent", async () => {
  const payload = {
    transactions: [
      { amount: 1111, type: "expense", account_name: "VIB mom", category_name: "Uncategorized", notes: "batch atomic 1", occurred_at: "2026-03-01T10:00:00+07:00", is_sync_sheet: false },
      { amount: 2222, type: "expense", account_name: "VIB mom", category_name: "Uncategorized", notes: "batch atomic 2", occurred_at: "2026-03-02T10:00:00+07:00", is_sync_sheet: false },
    ],
    sync_sheet: false,
    idempotency_key: "batch-atomic-0001",
    confirm: true,
  };
  const first = await callTool("submit_finance_transactions_batch", payload);
  const replay = await callTool("submit_finance_transactions_batch", payload);
  assert.equal(first.count, 2);
  assert.equal(first.idempotent_replay, false);
  assert.equal(replay.idempotent_replay, true);
  assert.deepEqual(
    replay.results.map((entry) => entry.transaction.id),
    first.results.map((entry) => entry.transaction.id),
  );
  const reused = await rpcTool("submit_finance_transactions_batch", {
    ...payload,
    transactions: [{ ...payload.transactions[0], amount: 9999 }],
  });
  assert.equal(reused.error.data.error_code, "IDEMPOTENCY_KEY_REUSED");
  assert.ok(Number.isFinite(first.db_commit_ms));
  assert.ok(Number.isFinite(first.db_ms));
  assert.equal(first.sheet_ms, 0);
  assert.ok(Number.isFinite(first.duration_ms));
  for (const entry of first.results) {
    assert.ok(entry.transaction.updated_account);
    const deleted = await callTool("delete_finance_transaction", { txn_id: entry.transaction.id, confirm: true });
    assert.equal(deleted.status, "deleted");
  }
});

test("submit preview is side-effect free and batch retries are fingerprint-deduplicated", async () => {
  const marker = `dedupe-batch-${Date.now()}`;
  const payload = {
    transactions: [{
      amount: 7654,
      type: "expense",
      account_name: "VIB mom",
      category_name: "Uncategorized",
      notes: marker,
      occurred_at: "2026-05-05T10:00:00+07:00",
      is_sync_sheet: false,
    }],
    sync_sheet: false,
  };

  const preview = await callTool("submit_finance_transactions_batch", payload);
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.preview_only, true);
  const afterPreview = await rawSql("SELECT COUNT(*) AS count FROM transactions WHERE notes = $1", [marker]);
  assert.equal(Number(afterPreview[0].count), 0);

  const before = await rawSql("SELECT COUNT(*) AS count FROM transactions");
  const first = await callTool("submit_finance_transactions_batch", { ...payload, confirm: true });
  assert.equal(first.inserted_count, 1);
  assert.equal(first.duplicate_skipped_count, 0);
  const firstId = first.results[0].transaction.id;

  const retry = await callTool("submit_finance_transactions_batch", { ...payload, confirm: true });
  assert.equal(retry.inserted_count, 0);
  assert.equal(retry.duplicate_skipped_count, 1);
  assert.equal(retry.results[0].transaction.warning_code, "DUPLICATE_TRANSACTION_SKIPPED");
  assert.equal(retry.results[0].transaction.id, firstId);

  const afterRetry = await rawSql("SELECT COUNT(*) AS count FROM transactions");
  assert.equal(Number(afterRetry[0].count), Number(before[0].count) + 1);

  const allowed = await callTool("submit_finance_transactions_batch", {
    ...payload,
    allow_duplicate: true,
    confirm: true,
  });
  assert.equal(allowed.inserted_count, 1);
  const allowedId = allowed.results[0].transaction.id;

  await callTool("delete_finance_transaction", { txn_id: firstId, confirm: true });
  await callTool("delete_finance_transaction", { txn_id: allowedId, confirm: true });
});

test("batch delete previews and removes UUIDs in one atomic transaction", async () => {
  const created = await callTool("submit_finance_transactions_batch", {
    transactions: [
      { amount: 3333, type: "expense", account_name: "VIB mom", category_name: "Uncategorized", notes: "batch delete 1", occurred_at: "2026-04-01T10:00:00+07:00", is_sync_sheet: false },
      { amount: 4444, type: "expense", account_name: "VIB mom", category_name: "Uncategorized", notes: "batch delete 2", occurred_at: "2026-04-02T10:00:00+07:00", is_sync_sheet: false },
    ],
    sync_sheet: false,
    confirm: true,
  });
  const ids = created.results.map((entry) => entry.transaction.id);
  const routingRows = [
    { amount: 3333, occurred: "2026-04-01T10:00:00+07:00", notes: `Rút batch-pocket -> VIB mom [txn:${ids[0]}]`, type: "expense" },
    { amount: 3333, occurred: "2026-04-01T10:00:00+07:00", notes: `Từ batch-pocket chuyển sang VIB mom [txn:${ids[0]}]`, type: "income" },
    { amount: 4444, occurred: "2026-04-02T10:00:00+07:00", notes: `Rút batch-pocket -> VIB mom 2 [txn:${ids[1]}]`, type: "expense" },
    { amount: 4444, occurred: "2026-04-02T10:00:00+07:00", notes: `Từ batch-pocket chuyển sang VIB mom 2 [txn:${ids[1]}]`, type: "income" },
  ];
  for (const row of routingRows) {
    await rawSql(
      `INSERT INTO transactions
       (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, persisted_cycle_tag, is_sync_sheet)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, 'posted', '2026-04', 0)`,
      [
        crypto.randomUUID(),
        row.amount,
        row.type,
        "a0000000-0000-4000-8000-000000000001",
        "e2443534-cf57-4e0b-a8f7-d797af865094",
        row.occurred,
        row.notes,
      ]
    );
  }
  const preview = await callTool("delete_finance_transaction", { txn_ids: ids, confirm: false });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.backup.length, 2);
  assert.equal(preview.cascade_backup.length, 4);
  assert.equal(preview.deleted_preview_ids.length, 6);
  assert.deepEqual(preview.missing_ids, []);

  const partial = await callTool("delete_finance_transaction", {
    txn_ids: [ids[0], "11111111-1111-4111-8111-111111111111"],
    confirm: true,
  });
  assert.equal(partial.status, "not_found");
  const stillThere = await callTool("get_finance_transactions", { keyword: "batch delete 1", exact_match: true });
  assert.equal(stillThere.total_count, 1);

  const confirmed = await callTool("delete_finance_transaction", {
    txn_ids: ids,
    confirm: true,
    idempotency_key: "batch-delete-0001",
  });
  assert.equal(confirmed.status, "deleted");
  assert.equal(confirmed.deleted_ids.length, 6);
  assert.ok(ids.every((id) => confirmed.deleted_ids.includes(id)));
  assert.equal(confirmed.cascade_deleted_ids.length, 4);
  assert.ok(confirmed.updated_accounts.length >= 1);
  assert.equal(confirmed.sheet_ms, 0);
  assert.ok(Number.isFinite(confirmed.db_commit_ms));
  assert.ok(Number.isFinite(confirmed.db_ms));
  assert.ok(Number.isFinite(confirmed.duration_ms));

  const replay = await callTool("delete_finance_transaction", {
    txn_ids: ids,
    confirm: true,
    idempotency_key: "batch-delete-0001",
  });
  assert.equal(replay.idempotent_replay, true);
  assert.equal(replay.deleted_ids.length, 6);
  const remainingRouting = await callTool("get_finance_transactions", { keyword: "batch-pocket", exact_match: true });
  assert.equal(remainingRouting.total_count, 0);
});

test("opening balance dry-run and isolated confirmed write stay append-only and audited", async () => {
  const openingPreview = await callTool("set_account_opening_balance", {
    account_name: "VIB mom", opening_date: "2026-01-01", occurred_at: "2026-01-01T06:59:00+07:00",
    target_balance: 90000, confirm: false,
  });
  assert.equal(openingPreview.status, "confirmation_required");
  assert.equal(openingPreview.adjustment.type, "expense");
  assert.equal(openingPreview.adjustment.amount, 10000);
  assert.equal(openingPreview.projected_balance, 90000);

  const created = await callTool("set_account_opening_balance", {
    account_name: "VIB mom", opening_date: "2026-01-01", occurred_at: "2026-01-01T12:00:00+07:00",
    target_balance: 90000, confirm: true, reason: "isolated local integration test",
  });
  assert.equal(created.status, "created");
  assert.match(created.id, /^[0-9a-f-]{36}$/i);
  assert.equal(created.transaction.type, "income");
  assert.equal(created.transaction.category_name, "Balance Adjustment");
  const audit = await callTool("get_finance_admin_audit", { resource: "balance_adjustment", record_id: created.id });
  assert.equal(audit.count, 1);
  assert.equal(audit.entries[0].reason, "isolated local integration test");
});

test("create finance tools validate, preview, create and reject duplicates", async () => {
  const invalidCard = await rpcTool("create_finance_account", {
    name: "QA Invalid Card",
    type: "credit_card",
  });
  assert.equal(invalidCard.error.data.error_code, "VALIDATION_ERROR");
  assert.match(invalidCard.error.message, /credit_limit.*billing_day.*payment_due_day|credit_limit is required/);
  const unknownField = await rpcTool("create_finance_shop", {
    name: "QA Strict Shop",
    unsupported: true,
  });
  assert.equal(unknownField.error.data.error_code, "VALIDATION_ERROR");
  assert.match(unknownField.error.message, /Unrecognized key/);

  const accountPreview = await callTool("create_finance_account", {
    name: "QA Parent Bank",
    type: "bank",
    initial_balance: 250000,
    account_number: "QA-001",
  });
  assert.equal(accountPreview.status, "confirmation_required");
  assert.equal(accountPreview.insert_payload.name, "QA Parent Bank");
  const existingBefore = await rawSql("SELECT id FROM accounts WHERE name = 'QA Parent Bank'");
  assert.equal(existingBefore.length, 0);

  const account = await callTool("create_finance_account", {
    name: "QA Parent Bank",
    type: "bank",
    initial_balance: 250000,
    account_number: "QA-001",
    confirm: true,
    reason: "create tool integration test",
  });
  assert.equal(account.status, "created");
  assert.match(account.id, /^[0-9a-f-]{36}$/i);
  assert.equal(account.record.name, "QA Parent Bank");
  assert.equal(account.record.cashback_type, "standard");
  assert.ok(Number.isFinite(account.db_ms));
  assert.ok(Number.isFinite(account.duration_ms));

  const duplicateAccount = await rpcTool("create_finance_account", {
    name: "QA Parent Bank",
    type: "bank",
    confirm: true,
  });
  assert.equal(duplicateAccount.error.data.error_code, "DUPLICATE_RESOURCE");

  const pocketPreview = await callTool("create_finance_account", {
    name: "QA Yield Pocket",
    type: "investment",
    parent_name: "QA Parent Bank",
  });
  assert.equal(pocketPreview.status, "confirmation_required");
  assert.equal(pocketPreview.resolved.parent_id, account.id);
  const pocket = await callTool("create_finance_account", {
    name: "QA Yield Pocket",
    type: "investment",
    parent_name: "QA Parent Bank",
    confirm: true,
  });
  assert.equal(pocket.record.parent_id, account.id);

  const personPreview = await callTool("create_finance_person", {
    name: "QA Person",
    label: "QA",
    repay_account_id: account.id,
  });
  assert.equal(personPreview.resolved.repay_account_id, account.id);
  const person = await callTool("create_finance_person", {
    name: "QA Person",
    label: "QA",
    repay_account_id: account.id,
    confirm: true,
  });
  assert.equal(person.record.name, "QA Person");
  assert.equal(person.record.sheet_mode, "cycle");

  const category = await callTool("create_finance_category", {
    name: "QA Category",
    code: "qa_category",
    type: "expense",
    confirm: true,
  });
  assert.equal(category.record.code, "qa_category");

  const shop = await callTool("create_finance_shop", {
    name: "QA Merchant",
    image_url: null,
    confirm: true,
  });
  assert.equal(shop.record.name, "QA Merchant");

  const rulePreview = await callTool("create_finance_cashback_rule", {
    account_name: "QA Parent Bank",
    category_name: "QA Category",
    rate: 0.01,
    max_budget: 10000,
    merchant_match: "QA",
  });
  assert.equal(rulePreview.status, "confirmation_required");
  assert.equal(rulePreview.resolved.account_id, account.id);
  assert.equal(rulePreview.resolved.category_id, category.id);
  const rule = await callTool("create_finance_cashback_rule", {
    account_name: "QA Parent Bank",
    category_name: "QA Category",
    rate: 0.01,
    max_budget: 10000,
    merchant_match: "QA",
    confirm: true,
  });
  assert.equal(rule.record.account_id, account.id);
  assert.equal(rule.record.category_id, category.id);
  const duplicateRule = await rpcTool("create_finance_cashback_rule", {
    account_id: account.id,
    category_id: category.id,
    rate: 0.02,
    merchant_match: "QA",
    confirm: true,
  });
  assert.equal(duplicateRule.error.data.error_code, "DUPLICATE_RESOURCE");

  const audit = await callTool("get_finance_admin_audit", { resource: "account", record_id: account.id });
  assert.equal(audit.entries[0].action, "create");
  assert.match(audit.entries[0].reason, /create tool integration test/);
});

test("obsidian_sync builds dataviewjs notes and commits new or empty files via GitHub API", async () => {
  const { buildObsidianNote, syncObsidianNoteToGitHub } = await import("../src/obsidian_sync.mjs");
  const bankNote = buildObsidianNote({
    resource: "account",
    record: { id: "11111111-1111-4111-8111-111111111111", name: "ACB Test", type: "bank", account_number: "123456" },
  });
  assert.equal(bankNote.path, "accounts/banks/acb-test.md");
  assert.match(bankNote.content, /account_id: "11111111-1111-4111-8111-111111111111"/);
  assert.match(bankNote.content, /```dataviewjs/);
  assert.match(bankNote.content, /mode: "bank", name: "ACB Test"/);

  const cardNote = buildObsidianNote({
    resource: "account",
    record: { id: "22222222-2222-4222-8222-222222222222", name: "ACB Visa", type: "credit_card", credit_limit: 50000000, billing_day: 24, payment_due_day: 19 },
  });
  assert.equal(cardNote.path, "accounts/cards/acb-visa.md");
  assert.match(cardNote.content, /mode: "card", name: "ACB Visa"/);

  const pocketNote = buildObsidianNote({
    resource: "account",
    record: { id: "33333333-3333-4333-8333-333333333333", name: "ACB Saving", type: "bank", parent_id: "11111111-1111-4111-8111-111111111111" },
    parentAccountName: "ACB Test",
  });
  assert.equal(pocketNote.path, "accounts/yield-pockets/acb-saving.md");
  assert.match(pocketNote.content, /parent_bank: "ACB Test"/);

  const personNote = buildObsidianNote({
    resource: "person",
    record: { id: "44444444-4444-4444-8444-444444444444", name: "Minh Test", label: "Minh" },
    repayAccountName: "ACB Test",
  });
  assert.equal(personNote.path, "people/minh-test.md");
  assert.match(personNote.content, /mode: "person", name: "Minh Test"/);

  const skippedNoToken = await syncObsidianNoteToGitHub({}, bankNote);
  assert.equal(skippedNoToken.status, "skipped");

  const calls = [];
  const committed = await syncObsidianNoteToGitHub(
    config.github({ FINANCE_GITHUB_TOKEN: "ghp_test_token", GITHUB_REPO: "namnt888/finance-manage-ag", GITHUB_BRANCH: "main" }),
    bankNote,
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
        if (init.method === "GET") return new Response("Not Found", { status: 404 });
        return new Response(JSON.stringify({ commit: { sha: "abc123" }, content: { html_url: "https://github.com/example/acb-test.md" } }), { status: 201 });
      },
    },
  );
  assert.equal(committed.status, "committed");
  assert.equal(committed.commit_sha, "abc123");
  assert.equal(calls[1].method, "PUT");
  assert.match(Buffer.from(calls[1].body.content, "base64").toString("utf8"), /# 🏦 ACB Test/);

  const skippedExisting = await syncObsidianNoteToGitHub(
    config.github({ FINANCE_GITHUB_TOKEN: "ghp_test_token", GITHUB_REPO: "namnt888/finance-manage-ag", GITHUB_BRANCH: "main" }),
    bankNote,
    {
      fetchImpl: async () => new Response(JSON.stringify({ sha: "oldsha", size: 512, html_url: "https://github.com/example/acb-test.md" }), { status: 200 }),
    },
  );
  assert.equal(skippedExisting.status, "skipped");
  assert.equal(skippedExisting.reason, "file_already_exists");

  const { deleteObsidianNoteFromGitHub } = await import("../src/obsidian_sync.mjs");
  const deletedNote = await deleteObsidianNoteFromGitHub(
    config.github({ FINANCE_GITHUB_TOKEN: "ghp_test_token", GITHUB_REPO: "namnt888/finance-manage-ag", GITHUB_BRANCH: "main" }),
    "accounts/banks/acb-test.md",
    {
      fetchImpl: async (_url, init) => {
        if (init.method === "GET") return new Response(JSON.stringify({ sha: "delsha" }), { status: 200 });
        return new Response(JSON.stringify({ commit: { sha: "delcommit123" } }), { status: 200 });
      },
    },
  );
  assert.equal(deletedNote.status, "deleted");
  assert.equal(deletedNote.commit_sha, "delcommit123");

  // delete_finance_account: preview + hard-delete unused account, and block account with child/rules if dependencies exist
  const tempAcc = await callTool("create_finance_account", {
    name: "QA Temp Delete",
    type: "bank",
    confirm: true,
  });
  const delPreview = await callTool("delete_finance_account", {
    account_id: tempAcc.id,
    confirm: false,
  });
  assert.equal(delPreview.status, "confirmation_required");
  assert.equal(delPreview.obsidian_path, "accounts/banks/qa-temp-delete.md");
  const delConfirmed = await callTool("delete_finance_account", {
    account_id: tempAcc.id,
    confirm: true,
    reason: "cleanup test",
  });
  assert.equal(delConfirmed.status, "deleted");
  assert.equal(delConfirmed.id, tempAcc.id);
});

test("card autopay cycle tools preview, upsert batch, keep 0-debt cards visible, and round topup", async () => {
  const { roundUpTopup } = await import("../src/autopay/index.mjs");
  assert.equal(roundUpTopup(0), 0);
  assert.equal(roundUpTopup(42100), 50000);
  assert.equal(roundUpTopup(2999000), 3000000);

  const testMonth = "2028-11";
  const initial = await callTool("get_card_autopay_cycles", { cycle_month: testMonth });
  assert.equal(initial.cycle_month, testMonth);
  assert.ok(initial.cluster_count >= 1);
  const firstCluster = initial.clusters[0];
  const firstCard = firstCluster.cards[0];

  // Explicitly save 0-debt first to verify No-Silent-Card reminder is deterministic across repeated runs
  const zeroSaved = await callTool("upsert_card_autopay_batch", {
    cycle_month: testMonth,
    items: [{ card_name: firstCard.card_name, amount: 0 }],
    confirm: true,
  });

  test("autopay preview is read-only and confirmation is required before DDL/DML", async () => {
    let writeCalls = 0;
    let primaryChecks = 0;
    const queries = async (_env, sql) => {
      if (/FROM public\.accounts WHERE type = 'credit_card'/i.test(sql)) {
        return [{ id: "card-1", name: "QA Card", parent_id: null, billing_day: 1, payment_due_day: 10, account_number: null }];
      }
      if (/FROM public\.accounts WHERE type = 'bank'/i.test(sql)) {
        return [{ id: "bank-1", name: "QA Bank", parent_id: null, account_number: null }];
      }
      if (/v_account_available_balance/i.test(sql)) {
        return [
          { account_id: "card-1", account_name: "QA Card", type: "credit_card", own_balance: 0, available_balance: 0, effective_credit_limit: 1000000 },
          { account_id: "bank-1", account_name: "QA Bank", type: "bank", own_balance: 5000000, available_balance: 5000000, effective_credit_limit: null },
        ];
      }
      return [];
    };
    const cycleTools = createAutopayCycleTools({
      config,
      queryPrimary: queries,
      executeSqlTransaction: async () => { writeCalls += 1; return []; },
      assertPrimaryWritable: async () => { primaryChecks += 1; },
      submitRepayLeg: async () => null,
      sendTgText: async () => null,
      editTgText: async () => null,
    });

    const preview = await cycleTools.handlers.upsert_card_autopay_batch({}, {
      cycle_month: "2028-12",
      items: [{ card_name: "QA Card", amount: 100000 }],
      confirm: false,
    });
    assert.equal(preview.status, "confirmation_required");
    assert.equal(writeCalls, 0);
    assert.equal(primaryChecks, 0);
  });
  assert.equal(zeroSaved.status, "saved");
  assert.ok(zeroSaved.items[0].zero_debt_reminder, "0-debt card must include check-app reminder");

  const preview = await callTool("upsert_card_autopay_batch", {
    cycle_month: testMonth,
    items: [{ card_name: firstCard.card_name, amount: 2500000 }],
    confirm: false,
  });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.total_amount, 2500000);

  const saved = await callTool("upsert_card_autopay_batch", {
    cycle_month: testMonth,
    items: [{ card_name: firstCard.card_name, amount: 2500000 }],
    confirm: true,
  });
  assert.equal(saved.status, "saved");
  assert.equal(saved.total_amount, 2500000);

  const after = await callTool("get_card_autopay_cycles", { cycle_month: testMonth });
  const updatedCluster = after.clusters.find((c) => c.cluster_key === saved.cluster_key);
  assert.equal(updatedCluster.status, "batch_ready");
  assert.equal(updatedCluster.total_amount, 2500000);

  const aliasPreview = await callTool("upsert_card_autopay_batch", {
    account_name: firstCard.card_name,
    due_date: firstCluster.due_date,
    statement_amount: 2500000,
    notes: "MCP-friendly alias contract",
    confirm: false,
  });
  assert.equal(aliasPreview.status, "confirmation_required");
  assert.equal(aliasPreview.cluster_key, firstCluster.cluster_key);
  assert.equal(aliasPreview.total_amount, 2500000);

  const upcoming = await callTool("get_card_autopay_cycles", {
    from_due_date: `${testMonth}-01`,
    cluster_filter: firstCard.card_name,
  });
  assert.ok(upcoming.clusters.some((cluster) =>
    cluster.cluster_key === saved.cluster_key
    && cluster.cycle_month === testMonth
    && cluster.total_amount === 2500000));
});

test("autopay aliases share upcoming due-date semantics for MCP and Telegram", async () => {
  const card = {
    id: "vcb-signature",
    name: "VCB Visa Signature",
    parent_id: null,
    billing_day: 20,
    payment_due_day: 15,
    account_number: "9389191959",
  };
  const bank = {
    id: "vcb-salad",
    name: "Vcb Salad",
    parent_id: null,
    account_number: "9389191959",
  };
  const queryPrimary = async (_env, sql) => {
    if (/FROM public\.accounts\s+WHERE type = 'credit_card'/i.test(sql)) return [card];
    if (/FROM public\.accounts\s+WHERE type = 'bank'/i.test(sql)) return [bank];
    if (/v_account_available_balance/i.test(sql)) {
      return [
        { account_id: card.id, account_name: card.name, type: "credit_card", own_balance: 0, available_balance: 141391867, effective_credit_limit: 150000000 },
        { account_id: bank.id, account_name: bank.name, type: "bank", own_balance: 20000000, available_balance: 20000000, effective_credit_limit: 0 },
      ];
    }
    return [];
  };
  const cycleTools = createAutopayCycleTools({
    config,
    queryPrimary,
    executeSqlTransaction: async () => [],
    assertPrimaryWritable: async () => {},
    submitRepayLeg: async () => null,
    sendTgText: async () => null,
    editTgText: async () => null,
  });

  const upcoming = await cycleTools.handlers.get_card_autopay_cycles({}, {
    from_due_date: "2026-11-23",
    cluster_filter: "VCB Visa",
  });
  assert.equal(upcoming.cluster_count, 1);
  assert.equal(upcoming.clusters[0].cycle_month, "2026-12");
  assert.equal(upcoming.clusters[0].due_date, "2026-12-15");

  const preview = await cycleTools.handlers.upsert_card_autopay_batch({}, {
    account_name: "VCB Visa Signature",
    due_date: "2026-12-15",
    statement_amount: 8608133,
    source_account_name: "Vcb Salad",
    confirm: false,
  });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.cycle_month, "2026-12");
  assert.equal(preview.due_date, "2026-12-15");
  assert.equal(preview.total_amount, 8608133);
  assert.equal(preview.source_bank_name, "Vcb Salad");

  const rootIdPreview = await cycleTools.handlers.upsert_card_autopay_batch({}, {
    card_account_id: card.id,
    due_date: "2026-12-15",
    statement_amount: 8608133,
    source_account: "Vcb Salad",
    confirm: false,
  });
  assert.equal(rootIdPreview.total_amount, 8608133);
  assert.equal(rootIdPreview.items[0].card_account_id, card.id);
  const nullAliasPreview = await cycleTools.handlers.upsert_card_autopay_batch({}, {
    card_account_id: card.id,
    cycle_month: null,
    due_date: "2026-12-15",
    statement_amount: 8608133,
    confirm: false,
  });
  assert.equal(nullAliasPreview.cycle_month, "2026-12");

  await assert.rejects(
    cycleTools.handlers.upsert_card_autopay_batch({}, {
      card_account_id: card.id,
      due_date: "2026-12-15",
      statement_amount: "8608133",
    }),
    /statement_amount: .*expected=number.*received=string/i,
  );
});

test("system settings API persists ON/OFF service toggles and recalculates active total", async () => {
  const settingsUrl = `http://127.0.0.1:${port}/api/settings`;
  const getRes = await fetch(settingsUrl, {
    method: "GET",
    headers: { "X-Bridge-Token": token },
  });
  assert.equal(getRes.status, 200);
  const initial = await getRes.json();
  assert.equal(initial.settings.services_digi.items.length, 3);

  // Toggle YouTube OFF and update morning hour to 9
  const updatedPayload = JSON.parse(JSON.stringify(initial.settings));
  updatedPayload.autopay.morning_hour_vn = 9;
  for (const it of updatedPayload.services_digi.items) {
    it.enabled = it.key !== "youtube";
  }

  const postRes = await fetch(settingsUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ settings: updatedPayload }),
  });
  assert.equal(postRes.status, 200);
  const saved = await postRes.json();
  assert.equal(saved.status, "saved");
  assert.equal(saved.settings.autopay.morning_hour_vn, 9);
  const newSum = saved.settings.services_digi.items.filter((i) => i.enabled).reduce((s, i) => s + i.amount, 0);
  assert.equal(newSum, 454356);

  // Restore defaults so local test DB stays clean
  const resetPayload = JSON.parse(JSON.stringify(saved.settings));
  resetPayload.autopay.morning_hour_vn = 8;
  for (const it of resetPayload.services_digi.items) it.enabled = true;
  const resetRes = await fetch(settingsUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ settings: resetPayload }),
  });
  assert.equal(resetRes.status, 200);
});

test("logical transfer writes linked expense and income legs atomically", async () => {
  const missingTarget = await rpcTool("submit_finance_transaction", {
    amount: 12345,
    type: "transfer",
    account_name: "ACB Platinum",
    category_name: "Internal Transfer",
    notes: "QA transfer without target",
  });

  assert.equal(missingTarget.error.data.error_code, "VALIDATION_ERROR");

  const result = await callTool("submit_finance_transaction", {
    amount: 12345,
    type: "transfer",
    account_name: "ACB Platinum",
    target_account_name: "VIB mom",
    category_name: "internal_transfer",
    notes: "QA linked transfer",
    is_sync_sheet: false,
    idempotency_key: "linked-transfer-test-20261121",
    confirm: true,
  });
  assert.ok(result.id);
  assert.ok(result.paired_transaction_id);
  assert.notEqual(result.id, result.paired_transaction_id);
  assert.equal(result.type, "transfer");
  assert.equal(result.target_account_name, "VIB mom");
  assert.equal(result.ledger_source_type, "expense");
  assert.equal(result.ledger_target_type, "income");
  assert.ok(result.updated_account);
  assert.ok(result.updated_target_account);

  try {
    const legs = await rawSql(
      `SELECT id, type, account_id, from_account_id
       FROM public.transactions
       WHERE id IN ($1, $2)
       ORDER BY type`,
      [result.id, result.paired_transaction_id],
    );
    assert.equal(legs.length, 2);
    assert.equal(legs.find((leg) => leg.id === result.id).type, "expense");
    assert.equal(legs.find((leg) => leg.id === result.paired_transaction_id).type, "income");
    assert.notEqual(
      legs.find((leg) => leg.id === result.id).from_account_id,
      legs.find((leg) => leg.id === result.paired_transaction_id).from_account_id,
    );
  } finally {
    await rawSql(
      "DELETE FROM public.transactions WHERE id IN ($1, $2)",
      [result.id, result.paired_transaction_id],
    );
    await rawSql(
      "DELETE FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2",
      ["submit_finance_transaction", "linked-transfer-test-20261121"],
    );
  }
});

test("logical transfer retry skips both linked legs as one duplicate operation", async () => {
  const payload = {
    amount: 54321,
    type: "transfer",
    account_name: "ACB Platinum",
    target_account_name: "VIB mom",
    category_name: "Internal Transfer",
    notes: `QA transfer duplicate guard ${Date.now()}`,
    occurred_at: "2026-11-21T11:30:00+07:00",
    is_sync_sheet: false,
    confirm: true,
  };
  const first = await callTool("submit_finance_transaction", payload);
  const retry = await callTool("submit_finance_transaction", payload);
  assert.equal(first.duplicate_skipped, false);
  assert.equal(retry.warning_code, "DUPLICATE_TRANSACTION_SKIPPED");
  assert.equal(retry.id, first.id);
  const rows = await rawSql(
    "SELECT id FROM transactions WHERE id IN ($1, $2) OR notes LIKE $3",
    [first.id, first.paired_transaction_id, `%${payload.notes}%`],
  );
  assert.equal(rows.length, 2);
  await rawSql("DELETE FROM transactions WHERE id = $1 OR id = $2", [first.id, first.paired_transaction_id]);
});

test("Telegram balance intent resolves exact scopes without AI providers", () => {
  const accounts = [
    { name: "VIB", type: "bank" },
    { name: "VIB Online 2in1", type: "credit_card" },
    { name: "VIB Super Card", type: "credit_card" },
    { name: "VIB Travel Elite", type: "credit_card" },
    { name: "Vib Max", type: "credit_card" },
    { name: "VIB Online 2in1 - Mom", type: "credit_card" },
    { name: "TPBank", type: "bank" },
    { name: "Sacombank", type: "bank" },
  ];

  const personalVib = resolveTelegramBalanceIntent("Số dư thẻ vib của tui không phải mom", accounts);
  assert.equal(personalVib.ambiguous, false);
  assert.deepEqual(
    personalVib.matchedAccounts.map((account) => account.name),
    ["VIB Online 2in1", "VIB Super Card", "VIB Travel Elite", "Vib Max"],
  );

  const genericVib = resolveTelegramBalanceIntent("Số dư thẻ VIB", accounts);
  assert.equal(genericVib.ambiguous, false);
  assert.ok(genericVib.matchedAccounts.every((account) => !/mom/i.test(account.name)));

  const twoBanks = resolveTelegramBalanceIntent("Số dư tài khoản TPBank và Sacombank", accounts);
  assert.equal(twoBanks.ambiguous, false);
  assert.deepEqual(twoBanks.matchedAccounts.map((account) => account.name), ["TPBank", "Sacombank"]);

  const ambiguous = resolveTelegramBalanceIntent("Số dư thẻ", accounts);
  assert.equal(ambiguous.ambiguous, true);
  assert.match(ambiguous.reason, /tài khoản|thẻ/i);

  const formatted = formatTelegramBalanceCards([
    {
      account_name: "VIB Online 2in1",
      type: "credit_card",
      available_balance: 1000000,
      utilized_debt: 2000000,
      effective_credit_limit: 3000000,
      remaining_cb_cap: 50000,
    },
    {
      account_name: "TPBank",
      type: "bank",
      own_balance: 4000000,
      available_balance: 4500000,
    },
  ], 42);
  assert.match(formatted, /🏦 \*Tài khoản ngân hàng\*/);
  assert.match(formatted, /💳 \*Thẻ tín dụng\*/);
  assert.match(formatted, /1\.000\.000 ₫/);
  assert.match(formatted, /0 token/);

  const reconciliationText = "balance real cụm thẻ Vib đang = 224,284,848 vì sao lệch DB";
  assert.equal(isTelegramBalanceReconciliation(reconciliationText), true);
  assert.equal(extractTelegramClaimedBalance(reconciliationText), 224284848);
  const reconciliation = formatTelegramBalanceReconciliation({
    claimedBalance: 224284848,
    dbBalance: 204302278,
    gap: 19982570,
    recentPayments: 16454479,
    residualGap: 3528091,
    excludedInstallmentExpenses: 1707500,
    latestTransactions: [],
    elapsedMs: 25,
  });
  assert.match(reconciliation, /19\.982\.570 ₫/);
  assert.match(reconciliation, /3\.528\.091 ₫/);
  assert.match(reconciliation, /Chưa đủ evidence/);
});

test("reconciliation seal locks historical transactions and supports explicit override", async () => {
  const accountName = "QA Reconciliation Lock";
  const created = await callTool("create_finance_account", {
    name: accountName,
    type: "bank",
    initial_balance: 1000000,
    confirm: true,
  });
  const submitted = await callTool("submit_finance_transaction", {
    amount: 100000,
    type: "expense",
    account_name: accountName,
    category_name: "Uncategorized",
    notes: "QA reconciliation transaction",
    occurred_at: "2026-11-22T10:00:00+07:00",
    is_sync_sheet: false,
    confirm: true,
  });

  try {
    const preview = await callTool("seal_account_reconciliation", {
      account_name: accountName,
      verified_available_balance: 900000,
      verified_own_balance: 900000,
      as_of_at: "2026-11-23T09:00:00+07:00",
      reconciled_by: "bridge-test",
      lock_existing_txns: true,
      notes: "QA checkpoint",
      confirm: false,
    });
    assert.equal(preview.status, "confirmation_required");
    assert.equal(preview.transaction_count_to_lock, 1);
    assert.equal(preview.anchor_transaction.id, submitted.id);

    const sealed = await callTool("seal_account_reconciliation", {
      account_name: accountName,
      verified_available_balance: 900000,
      verified_own_balance: 900000,
      as_of_at: "2026-11-23T09:00:00+07:00",
      reconciled_by: "bridge-test",
      lock_existing_txns: true,
      notes: "QA checkpoint",
      confirm: true,
      idempotency_key: "qa-reconciliation-checkpoint-20261123",
    });
    assert.equal(sealed.status, "sealed");
    assert.equal(sealed.locked_transaction_count, 1);
    assert.ok(sealed.id);

    const blocked = await rpcTool("update_finance_transaction", {
      txn_id: submitted.id,
      changes: { notes: "blocked QA update" },
      confirm: true,
    });
    assert.equal(blocked.error.data.error_code, "LOCKED_RECONCILED_TXN");
    const blockedDelete = await rpcTool("delete_finance_transaction", {
      txn_id: submitted.id,
      confirm: true,
    });
    assert.equal(blockedDelete.error.data.error_code, "LOCKED_RECONCILED_TXN");

    const lockedRows = await callTool("get_finance_transactions", {
      account_name: accountName,
      exact_match: true,
      recon_status: "locked",
      limit: 20,
    });
    assert.equal(lockedRows.total_count, 1);
    assert.equal(lockedRows.transactions[0].id, submitted.id);
    assert.equal(lockedRows.transactions[0].recon_status, "locked");

    const afterCheckpoint = await callTool("get_finance_transactions", {
      account_name: accountName,
      exact_match: true,
      after_checkpoint: true,
      limit: 20,
    });
    assert.equal(afterCheckpoint.total_count, 0);
    assert.ok(afterCheckpoint.applied_filters.checkpoint_id);

    const snapshot = await callTool("get_finance_snapshot", { account_name: accountName });
    assert.equal(snapshot.last_reconciliation.id, sealed.id);
    assert.equal(snapshot.last_reconciliation.unreconciled_txn_count_since, 0);

    const overridden = await callTool("update_finance_transaction", {
      txn_id: submitted.id,
      changes: { notes: "reviewed locked QA update" },
      override_lock: true,
      confirm: true,
    });
    assert.equal(overridden.status, "updated");
    assert.equal(overridden.after.recon_status, "unreconciled");
    assert.equal(overridden.after.recon_checkpoint_id, null);
  } finally {
    await callTool("delete_finance_transaction", {
      txn_id: submitted.id,
      override_lock: true,
      confirm: true,
    });
    await rawSql("DELETE FROM public.reconciliation_checkpoints WHERE account_id = $1", [created.id]);
    await callTool("delete_finance_account", {
      account_id: created.id,
      reason: "cleanup reconciliation QA account",
      confirm: true,
    });
    await rawSql(
      "DELETE FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2",
      ["seal_account_reconciliation", "qa-reconciliation-checkpoint-20261123"],
    );
  }

  assert.equal(isTelegramBalanceReconciliation("Trace đối soát VIB 224284848, loại Mom"), true);
  assert.equal(extractTelegramClaimedBalance("Trace đối soát VIB 224284848, loại Mom"), 224284848);
});
