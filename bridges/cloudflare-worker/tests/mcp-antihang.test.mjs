import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { createMcpRoute } from "../src/http/routes/mcp.mjs";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { callTool, mcpRequest, TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";

function createFixtureEnv() {
  const db = createSchemaDatabase();
  const binding = createD1Binding(db);
  return {
    db,
    binding,
    env: { DB: binding, DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN },
  };
}

test("simulator slow_timeout aborts at MCP_TOOL_TIMEOUT_MS without touching DB or network", async () => {
  const { env, binding } = createFixtureEnv();
  env.MCP_TOOL_TIMEOUT_MS = "60";
  const started = performance.now();
  const response = await mcpRequest(worker, env, {
    path: "/mcp/simulate",
    method: "tools/call",
    params: { name: "finance_simulate", arguments: { scenario: "slow_timeout" } },
  });
  const elapsedMs = performance.now() - started;

  assert.equal(response.status, 200);
  assert.equal(response.body.error.code, -32000);
  assert.equal(response.body.error.data.error_code, "MCP_TOOL_TIMEOUT");
  assert.equal(response.body.error.data.retryable, false);
  assert.equal(response.body.error.data.timeout_ms, 60);
  assert.match(response.body.error.data.hint, /Stop waiting; do not retry in a loop/);
  assert.equal(binding.log.length, 0, "simulator slow_timeout must not touch DB");
  assert.ok(elapsedMs < 1000, `expected fast abort, got ${Math.round(elapsedMs)}ms`);
});

test("simulator write_guard_reject returns deterministic refusal without touching DB", async () => {
  const { env, binding } = createFixtureEnv();
  const payload = await callTool(worker, env, "finance_simulate", { scenario: "write_guard_reject" }, { path: "/mcp/simulate" });

  assert.equal(payload.simulated, true);
  assert.equal(payload.scenario, "write_guard_reject");
  assert.equal(payload.result.allowed, false);
  assert.equal(payload.result.database_touched, false);
  assert.match(payload.result.reason, /Telegram|GitHub|finance_write/);
  assert.equal(binding.log.length, 0);
});

test("finance_write tool description guards against read-only, GitHub/CI, and Telegram E2E calls", async () => {
  const { env } = createFixtureEnv();
  const listed = await mcpRequest(worker, env, { path: "/mcp/write", method: "tools/list" });
  const writeTool = listed.body.result.tools[0];

  assert.equal(writeTool.name, "finance_write");
  assert.equal(writeTool.annotations.title, "Finance guarded mutation facade");
  assert.equal(writeTool.annotations.readOnlyHint, false);
  assert.equal(writeTool.annotations.destructiveHint, true);
  assert.match(writeTool.description, /NEVER call for read-only checks.*GitHub\/CI\/PR.*Telegram/i);
});

test("finance_read enforces shared batch deadline and reports MCP_TOOL_TIMEOUT for remaining ops", async () => {
  const handleMcp = createMcpRoute({
    BRIDGE_TOOLS: [
      { name: "ping", description: "Ping health check tool for testing", inputSchema: { type: "object" } },
      { name: "get_finance_health", description: "Health status tool for testing", inputSchema: { type: "object" } },
    ],
    executeBridgeTool: async (_env, name) => {
      if (name === "ping") return { status: "ok" };
      await new Promise((resolve) => setTimeout(resolve, 250));
      return { status: "late" };
    },
    config: {
      bridgeToken: () => TEST_TOKEN,
      mcpToolTimeoutMs: () => 50,
      sensitiveValues: () => [],
    },
    observer: { failure() {} },
  });

  const request = new Request(`${TEST_ORIGIN}/mcp/read`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "batch-timeout-1",
      method: "tools/call",
      params: {
        name: "finance_read",
        arguments: {
          operations: [
            { name: "ping" },
            { name: "get_finance_health" },
            { name: "ping" },
          ],
        },
      },
    }),
  });

  const started = performance.now();
  const response = await handleMcp(request, { MCP_TOOL_TIMEOUT_MS: "50" }, {});
  const elapsedMs = performance.now() - started;
  const body = await response.json();
  const payload = JSON.parse(body.result.content[0].text);

  assert.equal(payload.status, "partial");
  assert.equal(payload.results[0].result.status, "ok");
  assert.equal(payload.results[1].error.code, "MCP_TOOL_TIMEOUT");
  assert.equal(payload.results[2].error.code, "MCP_TOOL_TIMEOUT");
  assert.ok(elapsedMs < 1000, `expected bounded batch deadline, got ${Math.round(elapsedMs)}ms`);
});
