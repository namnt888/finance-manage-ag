/**
 * Phase 1 characterization: Turso primary outage at Worker level (in-process, unreachable Turso URL, in-memory D1 double).
 * Invariants: reads fall back to D1 only for read-only SQL, writes fail closed and D1 never receives a write,
 * diagnostics keep reporting the primary error, and DB_READ_FALLBACK_ENABLED=false disables the fallback entirely.
 * Runs in its own process because the database runtime state is a per-isolate singleton.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { expectGolden, scrubVolatile } from "./helpers/golden.mjs";
import { TEST_TOKEN, callTool, createContext, loadWorker, mcpRequest } from "./helpers/worker.mjs";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const seedSql = fs.readFileSync(path.join(fixturesDir, "phase1-telegram-seed.sql"), "utf8");

function createOutageEnv(overrides = {}) {
  const binding = createD1Binding(createSchemaDatabase([seedSql]));
  return {
    binding,
    env: {
      BRIDGE_API_TOKEN: TEST_TOKEN,
      DB_BACKEND: "turso",
      TURSO_DATABASE_URL: "http://127.0.0.1:9",
      TURSO_AUTH_TOKEN: "unreachable-test-token",
      DB: binding,
      ...overrides,
    },
  };
}

test("Turso outage: reads fall back to D1, writes fail closed and D1 never receives a write", async () => {
  const worker = await loadWorker();
  const { env, binding } = createOutageEnv();

  const status = await callTool(worker, env, "get_finance_database_status");
  assert.equal(status.active_database, "d1");
  assert.equal(status.is_fallback_active, true);
  assert.equal(status.is_primary_connected, false);
  assert.equal(status.configured_primary, "turso");
  assert.equal(status.last_error.code, "database_unavailable");

  const page = await callTool(worker, env, "get_finance_transactions", { limit: 5 });
  assert.equal(page.served_by, "d1");
  assert.equal(page.total_count, 2);

  const write = await mcpRequest(worker, env, {
    method: "tools/call",
    params: {
      name: "submit_finance_transaction",
      arguments: { amount: 1000, type: "expense", account_name: "VIB", category_name: "Uncategorized", notes: "must not reach D1", confirm: true },
    },
  });
  assert.ok(write.body.error, "write must fail while Turso is down");
  assert.equal(write.body.error.data.error_code, "WRITE_OUTCOME_UNKNOWN");
  assert.match(write.body.error.message, /may have committed.*before retrying/i);
  assert.equal(binding.log.filter((entry) => entry.write).length, 0, "D1 must never receive a write while Turso is primary");

  const health = await callTool(worker, env, "get_finance_health");
  assert.equal(health.status, "degraded");
  assert.equal(health.primary_error, "database_unavailable");

  expectGolden("outage.turso_down", {
    status: scrubVolatile(status),
    page: { served_by: page.served_by, total_count: page.total_count },
    write_error: { code: write.body.error.code, error_code: write.body.error.data.error_code },
    health: { status: health.status, connection_status: health.connection_status, primary_error: health.primary_error, fallback_error: health.fallback_error },
  });
});

test("Turso outage with DB_READ_FALLBACK_ENABLED=false rejects reads without touching D1", async () => {
  const worker = await loadWorker();
  const { env, binding } = createOutageEnv({ DB_READ_FALLBACK_ENABLED: "false" });
  const response = await mcpRequest(worker, env, { method: "tools/call", params: { name: "get_finance_transactions", arguments: { limit: 5 } } });
  assert.equal(response.body.error.data.error_code, "DATABASE_UNAVAILABLE");
  assert.equal(response.body.error.message, "DATABASE_UNAVAILABLE: Turso is unavailable; writes are not sent to D1 fallback");
  assert.equal(binding.log.length, 0, "fallback disabled: D1 must not be queried");
  expectGolden("outage.fallback_disabled", { code: response.body.error.code, message: response.body.error.message, data: response.body.error.data });
});

test("scheduled keepalive only pings Turso, swallows failures and never touches D1", async () => {
  const worker = await loadWorker();
  const { env, binding } = createOutageEnv();
  const ctx = createContext();
  let registered = 0;
  const waitUntil = ctx.waitUntil.bind(ctx);
  ctx.waitUntil = (promise) => { registered += 1; waitUntil(promise); };
  await worker.scheduled({ cron: "0 0 */3 * *" }, env, ctx);
  await ctx.settle();
  assert.equal(registered, 1, "exactly one keepalive task is scheduled");
  assert.equal(binding.log.length, 0, "keepalive must not fall back to D1");

  const d1Only = createOutageEnv({ DB_BACKEND: "d1" });
  const idleCtx = createContext();
  let idleRegistered = 0;
  idleCtx.waitUntil = () => { idleRegistered += 1; };
  await worker.scheduled({ cron: "0 0 */3 * *" }, d1Only.env, idleCtx);
  assert.equal(idleRegistered, 0, "non-Turso backends have nothing to keep alive");
  assert.equal(d1Only.binding.log.length, 0);
});
