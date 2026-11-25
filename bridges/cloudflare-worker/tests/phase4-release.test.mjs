/** Release gates exercised with a loopback-only fake MCP server, never a live database. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { VERSION_INFO } from "../src/core/version.mjs";
import { registryFingerprint } from "../src/mcp_contract.mjs";
import { loadWorker, mcpRequest, TEST_TOKEN } from "./helpers/worker.mjs";

test("workflow requires tests and the read-only schema gate before a main-only deployment", () => {
  const workflow = fs.readFileSync(new URL("../../../.github/workflows/deploy-finance-bridge.yml", import.meta.url), "utf8");
  assert.match(workflow, /pull_request:\s*\n\s+paths:/);
  assert.match(workflow, /deploy:\s*\n\s+needs:\s*test\s*\n\s+if:\s*github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /run:\s*pnpm --dir bridges\/cloudflare-worker test/);
  const gate = workflow.indexOf("run: node scripts/schema_gate.mjs");
  const deploy = workflow.indexOf("pnpm exec wrangler deploy --secrets-file /dev/stdin");
  const smoke = workflow.indexOf("node scripts/mcp_smoke.mjs");
  assert.ok(gate > 0 && gate < deploy && deploy < smoke);
  const gateStep = workflow.slice(workflow.indexOf("- name: Verify primary Turso"), workflow.indexOf("- name: Deploy Worker"));
  const deployStep = workflow.slice(workflow.indexOf("- name: Deploy Worker"), workflow.indexOf("- name: Verify production"));
  for (const name of ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"]) {
    const binding = `${name}: \${{ secrets.${name} }}`;
    assert.ok(gateStep.includes(binding) && deployStep.includes(binding), `${name} must be the same gated deployment secret`);
  }
  assert.match(deployStep, /set -o pipefail/);
  assert.match(deployStep, /--define "__FINANCE_BUILD_ID__/);
  assert.match(workflow, /EXPECTED_BUILD_ID: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(workflow, /wrangler secret put/);
  assert.doesNotMatch(workflow, /continue-on-error:\s*true/);
});

test("release smoke accepts healthy contracts and blocks unsafe, stale or malformed responses", async (t) => {
  const worker = await loadWorker();
  const list = await mcpRequest(worker, { BRIDGE_API_TOKEN: TEST_TOKEN }, { method: "tools/list" });
  const tools = list.body.result.tools;
  const fingerprint = registryFingerprint(tools);
  assert.equal(fingerprint, "fnv1a-729ebfd6");

  let scenario = "ok";
  const requests = [];
  let badBuildResponses = 0;
  let badFacadeBuildResponses = 0;
  const privateBody = "PRIVATE_MCP_ERROR_BODY";
  const expectedBuild = "a".repeat(40);
  const server = http.createServer(async (req, res) => {
    if (req.url === "/api/telegram-webhook" && req.method === "GET") {
      requests.push({ path: req.url, method: req.method });
      res.writeHead(scenario === "telegram_webhook_error" ? 502 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        status: scenario === "telegram_webhook_error" ? "verification_failed" : "ok",
        expected_url: `http://127.0.0.1:${server.address().port}/webhook/telegram`,
        webhook: {
          url: scenario === "telegram_webhook_error" ? "https://wrong.example/webhook/telegram"
            : `http://127.0.0.1:${server.address().port}/webhook/telegram`,
          pending_update_count: 0,
          last_error_message: null,
        },
      }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const rpc = JSON.parse(raw);
    requests.push({ path: req.url, method: rpc.method, name: rpc.params?.name, args: rpc.params?.arguments });
    const version = scenario === "old_version" ? "2026.11.23.3" : "2026.11.23.10";
    const meta = { bridge_version: version, schema_version: VERSION_INFO.schema_version, registry_fingerprint: fingerprint };
    const status = { active_database: "turso", connection_status: "connected", is_fallback_active: scenario === "fallback",
      is_primary_connected: scenario !== "primary_disconnected",
      bridge_version: scenario === "bad_status_version" ? "2026.11.23.9" : version,
      schema_version: scenario === "bad_status_schema" ? "old-schema" : VERSION_INFO.schema_version,
      migration_target: VERSION_INFO.migration_version,
      migration_version: scenario === "bad_migration" ? "old-migration" : VERSION_INFO.migration_version };
    if (scenario === "missing_fallback_flag") delete status.is_fallback_active;
    const health = { backend: "turso", status: scenario === "degraded_health" ? "degraded" : "ok",
      connection_status: "connected", fallback_active: false, bridge_version: version, schema_version: VERSION_INFO.schema_version,
      release_ready: scenario !== "telegram_misconfigured",
      integrations: { telegram: { status: scenario === "telegram_misconfigured" ? "misconfigured" : "configured" } } };
    let result;
    if (rpc.method === "initialize") {
      result = { serverInfo: { version }, _meta: { ...meta, registry_fingerprint: scenario === "bad_fingerprint" ? "fnv1a-00000000" : fingerprint } };
    } else if (rpc.method === "tools/list") {
      result = { tools, _meta: meta };
    } else {
      const { name, arguments: args } = rpc.params;
      let payload;
      if (name === "ping") payload = { bridge_version: version, tool_count: tools.length, tools: tools.map((tool) => tool.name) };
      else if (name === "get_finance_database_status") payload = status;
      else if (name === "get_finance_health") payload = health;
      else if (name === "finance_read") payload = { status: "ok", operation_count: 2, results: [
        { name: "get_finance_database_status", result: status },
        { name: "get_finance_health", result: scenario === "bad_facade_schema" ? { ...health, schema_version: "old-schema" } : health },
      ] };
      else if (name === "finance_simulate") {
        const autopay = { simulated: true, preview_only: true, database_touched: scenario === "unsafe_simulator" };
        payload = { simulated: true, scenario: args.scenario,
          result: args.scenario === "all" ? { health: { database_touched: false }, autopay_batch: autopay } : autopay };
      } else if (name === "get_card_autopay_cycles") {
        payload = { clusters: [{ due_date: "2026-12-15", cards: [{ card_name: "Fixture card" }] }] };
      } else if (name === "upsert_card_autopay_batch") {
        payload = { status: scenario === "bad_preview" ? "ok" : "confirmation_required" };
      } else {
        throw new Error("Unexpected fake MCP operation");
      }
      result = { content: [{ type: "text", text: JSON.stringify(payload) }] };
    }
    const headers = {
      "content-type": "application/json", "cache-control": "no-store",
      "x-finance-bridge-version": version,
      "x-finance-schema-version": scenario === "bad_header_schema" ? "old-schema" : VERSION_INFO.schema_version,
      "x-finance-tool-count": String(tools.length), "x-finance-registry-fingerprint": fingerprint,
    };
    if (scenario !== "missing_build") {
      headers["x-finance-build-id"] = scenario === "bad_build"
        || (scenario === "bad_facade_build" && req.url === "/mcp/read")
        || (scenario === "rollout_facade_build" && req.url === "/mcp/read" && badFacadeBuildResponses++ === 0)
        || (scenario === "write_build" && rpc.params?.name === "upsert_card_autopay_batch")
        || (scenario === "rollout_build" && badBuildResponses++ === 0)
        ? "b".repeat(40) : expectedBuild;
    }
    res.writeHead(scenario === "build_http_failure" ? 500 : 200, headers);
    if (scenario === "malformed" && rpc.params?.name === "get_finance_health") res.end(`${privateBody} ${TEST_TOKEN}`);
    else res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const endpoint = `http://127.0.0.1:${server.address().port}/mcp`;
  const runSmoke = (overrides = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/mcp_smoke.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: { MCP_ENDPOINT: endpoint, BRIDGE_API_TOKEN: TEST_TOKEN, EXPECTED_BUILD_ID: expectedBuild, MCP_ROLLOUT_WINDOW_MS: "0", ...overrides },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });

  for (const variant of ["ok", "old_version", "bad_fingerprint", "fallback", "primary_disconnected", "missing_fallback_flag",
    "degraded_health", "telegram_misconfigured", "telegram_webhook_error", "unsafe_simulator", "bad_preview", "malformed", "bad_build", "missing_build", "bad_facade_build",
    "rollout_build", "rollout_facade_build", "build_http_failure", "write_build",
    "bad_status_version", "bad_status_schema", "bad_header_schema", "bad_facade_schema", "bad_migration"]) {
    scenario = variant;
    requests.length = 0;
    badBuildResponses = 0;
    badFacadeBuildResponses = 0;
    const result = await runSmoke(["rollout_build", "rollout_facade_build"].includes(variant) ? { MCP_ROLLOUT_WINDOW_MS: "2500" } : {});
    assert.equal(result.code, ["ok", "rollout_build", "rollout_facade_build"].includes(variant) ? 0 : 1, `${variant}: ${result.stderr}`);
    assert.ok(!result.stdout.includes(TEST_TOKEN) && !result.stderr.includes(TEST_TOKEN));
    assert.ok(!result.stdout.includes(privateBody) && !result.stderr.includes(privateBody));
    assert.ok(requests.every((request) => request.args?.confirm !== true));
    if (variant === "ok") {
      assert.deepEqual(JSON.parse(result.stdout).simulator.scenarios, ["all", "autopay_batch"]);
      assert.equal(requests.filter((request) => request.name === "upsert_card_autopay_batch").length, 1);
      assert.equal(requests.find((request) => request.name === "upsert_card_autopay_batch").args.confirm, false);
    }
    if (variant === "write_build") {
      assert.equal(requests.filter((request) => request.name === "upsert_card_autopay_batch").length, 1);
    }
  }
  for (const id of ["", "local"]) {
    const invalidExpected = await runSmoke({ MCP_ENDPOINT: "https://fixture.invalid/mcp", EXPECTED_BUILD_ID: id });
    assert.equal(invalidExpected.code, 1);
    assert.match(invalidExpected.stderr, /EXPECTED_BUILD_ID must be the full 40-character release SHA/);
    assert.ok(!invalidExpected.stderr.includes(TEST_TOKEN));
  }
  scenario = "ok";
  for (const window of ["not-a-number", "2500ms"]) {
    const invalidWindow = await runSmoke({ MCP_ROLLOUT_WINDOW_MS: window });
    assert.equal(invalidWindow.code, 0, `${window}: ${invalidWindow.stderr}`);
  }
});
