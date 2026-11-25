/** Error-boundary tests use only synthetic credentials, responses and in-memory dependencies. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BridgeError, PublicError, publicErrorCode, publicErrorMessage } from "../src/core/errors.mjs";
import { createBridgeObserver } from "../src/core/observability.mjs";
import { VERSION_INFO } from "../src/core/version.mjs";
import { runIdempotent } from "../src/analytics/index.mjs";
import { createMcpRoute } from "../src/http/routes/mcp.mjs";
import { createTelegramWebhook } from "../src/http/routes/telegram_webhook.mjs";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";
import { syncPersonSheet } from "../src/infrastructure/gas.mjs";
import { finishMutation } from "../src/ledger/mutation_receipt.mjs";
import { registryFingerprint } from "../src/mcp_contract.mjs";
import { deleteObsidianNoteFromGitHub, syncObsidianNoteToGitHub } from "../src/obsidian_sync.mjs";
import { runSubmissionPipeline } from "../src/submission_pipeline.mjs";
import { createTelegramAgent } from "../src/telegram/agent/runner.mjs";

const secret = "fixture-secret-value";
const body = "PRIVATE_UPSTREAM_BODY";
const tools = [{ name: "fixture_tool", inputSchema: { type: "object" } }];

function observerFixture() {
  const events = [];
  const observer = createBridgeObserver({
    tools, fingerprint: () => registryFingerprint(tools),
    sink: (event) => events.push(JSON.parse(event)),
  });
  return { observer, events };
}

test("structured failure metadata allowlists labels and never serializes errors or credentials", () => {
  const { observer, events } = observerFixture();
  observer.failure({
    route: body, operation: secret, phase: body,
    error: Object.assign(new Error(`${body} ${secret}`), { code: secret }),
    startedAt: performance.now() - 12,
  });
  assert.deepEqual({ ...events[0], duration_ms: undefined }, {
    event: "bridge_error", ...VERSION_INFO, registry_fingerprint: registryFingerprint(tools),
    route: "http", operation: "unknown_operation", phase: "request",
    error_code: "TOOL_EXECUTION_ERROR", duration_ms: undefined,
  });
  assert.ok(events[0].duration_ms >= 10);
  assert.ok(!JSON.stringify(events).includes(secret));
  assert.ok(!JSON.stringify(events).includes(body));

  const upstream = Object.assign(new Error(`VALIDATION_ERROR: ${body}`), { code: "VALIDATION_ERROR" });
  assert.equal(publicErrorCode(upstream), "TOOL_EXECUTION_ERROR");
  assert.equal(publicErrorMessage(upstream), "Internal server error");
  const secrets = config.sensitiveValues({ BRIDGE_API_TOKEN: secret, AI_PROVIDERS_JSON: JSON.stringify([{ key: body }]) });
  assert.equal(publicErrorMessage(new PublicError(`Bad ${secret} ${body} https://example.test/a?token=x`), secrets),
    "Bad [redacted] [redacted] [redacted-url]");
  const primaryFailure = new Error("DATABASE_TIMEOUT: Turso is unavailable; stale fallback reads are disabled for post-commit sync");
  assert.equal(publicErrorCode(primaryFailure), "DATABASE_TIMEOUT");
  assert.equal(publicErrorMessage(primaryFailure), primaryFailure.message);
  const unknown = Object.assign(new Error(`${body} ${secret}`), { writeOutcomeUnknown: true });
  assert.equal(publicErrorCode(unknown), "WRITE_OUTCOME_UNKNOWN");
  assert.match(publicErrorMessage(unknown), /may have committed.*primary database.*before retrying/i);
  assert.ok(!publicErrorMessage(unknown).includes(secret) && !publicErrorMessage(unknown).includes(body));
});

test("MCP preserves domain errors but redacts secrets and suppresses arbitrary upstream errors", async () => {
  const { observer, events } = observerFixture();
  let failure = Object.assign(new Error(`VALIDATION_ERROR: ${body} ${secret}`), { code: "VALIDATION_ERROR" });
  const route = createMcpRoute({
    BRIDGE_TOOLS: tools, config, observer,
    executeBridgeTool: async () => { throw failure; },
  });
  const env = { BRIDGE_API_TOKEN: secret };
  const call = () => route(new Request("https://bridge.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": secret },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture_tool", arguments: {} } }),
  }), env, {});

  const unsafe = await (await call()).json();
  assert.equal(unsafe.error.message, "Internal server error");
  assert.equal(unsafe.error.data.error_code, "TOOL_EXECUTION_ERROR");
  failure = new BridgeError("VALIDATION_ERROR", `Invalid value ${secret}`);
  const validation = await (await call()).json();
  assert.equal(validation.error.message, "VALIDATION_ERROR: Invalid value [redacted]");
  assert.equal(validation.error.data.error_code, "VALIDATION_ERROR");
  assert.equal(events[1].route, "mcp");
  assert.equal(events[1].operation, "fixture_tool");
  assert.equal(events[1].phase, "tool");
  assert.ok(!JSON.stringify([unsafe, validation, events]).includes(secret));
  assert.ok(!JSON.stringify([unsafe, validation, events]).includes(body));
});

test("asynchronous Telegram failure is reported without exposing exception content", async () => {
  const { observer, events } = observerFixture();
  const notifications = [];
  const pending = [];
  const route = createTelegramWebhook({
    config, observer,
    claimTgUpdate: async () => true,
    sendTgText: async (_env, _chat, text) => notifications.push(text),
    handleTelegramUpdate: async (_env, _update, ctx) => {
      ctx.waitUntil(Promise.reject(new Error(`${body} ${secret}`)));
      return new Response("OK");
    },
  });
  const env = { TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_CHAT_ID: "42" };
  const response = await route(new Request("https://bridge.test/webhook/telegram", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({ message: { chat: { id: 42 }, text: "fixture" } }),
  }), env, { waitUntil: (promise) => pending.push(promise) });
  assert.equal(response.status, 200);
  await Promise.all(pending);
  assert.match(notifications[0], /kiểm tra Live DB/i);
  assert.equal(events[0].route, "telegram");
  assert.ok(!JSON.stringify([notifications, events]).includes(secret));
  assert.ok(!JSON.stringify([notifications, events]).includes(body));
});

test("failed synchronous Telegram delivery releases its durable update claim", async () => {
  const calls = [];
  const route = createTelegramWebhook({
    config,
    observer: { failure() {} },
    claimTgUpdate: async (_env, id) => { calls.push(["claim", id]); return true; },
    completeTgUpdate: async () => calls.push(["complete"]),
    releaseTgUpdate: async (_env, id) => calls.push(["release", id]),
    sendTgText: async () => null,
    handleTelegramUpdate: async () => { throw new Error("fixture"); },
  });
  const request = new Request("https://bridge.test/webhook/telegram", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({ update_id: 77, message: { chat: { id: 42 }, text: "fixture" } }),
  });
  await assert.rejects(route(request, { TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_CHAT_ID: "42" }, { waitUntil() {} }), /fixture/);
  assert.deepEqual(calls, [["claim", 77], ["release", 77]]);
});

for (const mode of ["http", "invalid_json", "network"]) {
  test(`Telegram agent suppresses ${mode} provider details even before webhook handling`, async () => {
    const fetch = async () => {
      if (mode === "network") throw new Error(`${body} ${secret}`);
      return new Response(body, { status: mode === "http" ? 503 : 200 });
    };
    const { runTelegramAgent } = createTelegramAgent({
      BRIDGE_TOOLS: [], LEDGER: {}, executeBridgeTool: async () => {},
      buildTelegramProviderList: async () => [{ name: "fixture", model: "fixture", key: secret, url: "https://provider.test" }],
      reads: { getAgentCatalog: async () => ({ aliases: [], accounts: [], people: [], categories: [] }) },
      fetch, config,
    });
    await assert.rejects(runTelegramAgent({}, { text: "hello" }), (error) =>
      !error.message.includes(body) && !error.message.includes(secret) && /provider/i.test(error.message));
  });
}

test("GAS logical errors and malformed responses fail explicitly without exposing bodies", async (t) => {
  const responses = [
    Response.json({ error: `${body} ${secret}` }),
    new Response(`${body} ${secret}`, { status: 502 }),
    new Response(`${body} ${secret}`, { status: 200 }),
    Response.json({ message: `${body} ${secret}` }),
    Response.json({ success: true, action: "full_sync", count: 0, debug: `${body} ${secret}` }),
  ];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => responses[calls++]);
  const deps = {
    queryPrimary: async (_env, sql) => sql.includes("FROM public.people")
      ? [{ id: "p", name: "Fixture", gas_url: "https://script.google.com/fixture", sheet_receipt_info: "{}" }] : [],
    parseJsonObject: (value) => JSON.parse(value),
  };
  for (let i = 0; i < responses.length; i++) {
    const result = await syncPersonSheet(deps, {}, "Fixture", "2026-01");
    assert.equal(result.status, i === 4 ? "ok" : "error");
    if (i === 4) assert.deepEqual(result.gas, { success: true, action: "full_sync", count: 0 });
    assert.ok(!JSON.stringify(result).includes(body));
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  assert.equal(calls, 5);
});

test("post-commit failures keep receipts and safe warnings without retrying", async () => {
  let commits = 0, syncs = 0;
  const fail = async () => { throw new Error(`${body} ${secret}`); };
  const result = await runSubmissionPipeline({
    commit: async () => { commits++; return { id: "fixture-receipt" }; },
    readCommitted: fail, onCommitted: fail,
    syncSheet: async () => { syncs++; return fail(); }, sheetTimeoutMs: 100,
  });
  assert.equal(result.id, "fixture-receipt");
  assert.equal(result.sheet_sync.status, "error");
  assert.ok(result.post_commit_warnings.includes("post_commit_summary_failed"));
  assert.ok(result.post_commit_warnings.includes("idempotency_checkpoint_failed"));
  const mutation = await finishMutation({ id: "fixture-receipt" }, fail, fail);
  assert.deepEqual(mutation.post_commit_warnings, ["idempotency_checkpoint_failed", "post_commit_enrichment_failed"]);
  assert.deepEqual([commits, syncs], [1, 1]);
  assert.ok(!JSON.stringify([result, mutation]).includes(body));
  assert.ok(!JSON.stringify([result, mutation]).includes(secret));
});

test("idempotency checkpoint failures retain the receipt without exposing driver text", async () => {
  let executions = 0, attempts = 0;
  const query = async (_env, sql) => {
    if (/^\s*SELECT\b/i.test(sql)) return [];
    if (/^\s*INSERT\b/i.test(sql)) return [{ operation: "fixture" }];
    if (/^\s*UPDATE\b/i.test(sql)) {
      attempts++;
      throw new Error(`${body} ${secret}`);
    }
    throw new Error("Unexpected fixture SQL");
  };
  const result = await runIdempotent(query, {}, "fixture", { idempotency_key: "fixture-key" }, async (checkpoint) => {
    executions++;
    await checkpoint({ id: "fixture-receipt" });
    return { id: "fixture-receipt" };
  });
  assert.equal(result.id, "fixture-receipt");
  assert.equal(result.idempotency_persisted, false);
  assert.deepEqual(result.post_commit_warnings, ["post_commit_failed"]);
  assert.match(result.warning, /reconcile the original key/i);
  assert.deepEqual([executions, attempts], [1, 3]);
  assert.ok(!JSON.stringify(result).includes(body) && !JSON.stringify(result).includes(secret));
});

test("GitHub synchronization failures expose status, not response bodies", async () => {
  const fetchImpl = async () => new Response(`${body} ${secret}`, { status: 503 });
  const created = await syncObsidianNoteToGitHub({ token: secret, repo: "namnt888/finance-manage-ag", branch: "main" }, { path: "fixture.md", content: "fixture" }, { fetchImpl });
  const deleted = await deleteObsidianNoteFromGitHub({ token: secret, repo: "namnt888/finance-manage-ag", branch: "main" }, "fixture.md", { fetchImpl });
  assert.equal(created.error, "GitHub GET 503");
  assert.equal(deleted.error, "GitHub GET 503");
  assert.ok(!JSON.stringify([created, deleted]).includes(body));
  assert.ok(!JSON.stringify([created, deleted]).includes(secret));
});
