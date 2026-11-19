import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const token = "finance-bridge-upgrade-test";
const port = 8791;
const endpoint = `http://127.0.0.1:${port}/mcp`;
let worker;

function runWrangler(args) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `wrangler exited ${result.status}`);
}

async function waitForWorker() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(endpoint, {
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

async function callTool(name, args = {}) {
  const response = await fetch(endpoint, {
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
  worker = spawn("npx", [
    "wrangler", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--var", `BRIDGE_API_TOKEN:${token}`, "--var", "DB_BACKEND:d1",
  ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  await waitForWorker();
});

after(() => {
  worker?.kill("SIGTERM");
});

test("legacy 18 tool names and property surfaces remain present", async () => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  const body = await response.json();
  const tools = new Map(body.result.tools.map((tool) => [tool.name, tool]));
  const legacy = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/legacy-tools.json"), "utf8"));
  assert.equal(body.result.tools.length, 23);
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

test("transaction diagnostics explain final_price and future dates", async () => {
  const result = await callTool("get_finance_transactions", { account_id: "a0000000-0000-4000-8000-000000000002", limit: 10 });
  const mismatch = result.transactions.find((row) => row.id.endsWith("0004"));
  assert.equal(mismatch.amount_final_difference, 20000);
  assert.equal(mismatch.difference_reason, "fee_discount_or_unclassified_adjustment");
  assert.ok(mismatch.warnings.includes("amount_final_price_mismatch"));

  const future = await callTool("get_finance_transactions", { account_id: "a0000000-0000-4000-8000-000000000003", limit: 10 });
  assert.ok(future.transactions[0].warnings.includes("future_occurred_at"));
});

test("health, statement, credit coverage, data quality and stale cashback", async () => {
  const health = await callTool("get_finance_health");
  assert.equal(health.backend, "d1");
  assert.equal(health.fallback_active, true);
  assert.equal(health.counts.transactions.count, 6);
  assert.equal(health.tool_count, 23);

  const statement = await callTool("get_finance_statement", {
    account_name: "VIB mom", from_date: "2026-01-01", to_date: "2026-01-31", order: "asc",
  });
  assert.equal(statement.opening_balance, 100000);
  assert.equal(statement.closing_balance, 80000);
  assert.equal(statement.transactions[0].seq, 1);
  assert.equal(statement.transactions[0].running_balance, 80000);

  const coverage = await callTool("get_finance_credit_pay_coverage", { months: 4 });
  const momAugust = coverage.coverage.find((row) => row.account_id.endsWith("0003") && row.period === "2026-08");
  assert.equal(momAugust.has_credit_pay, false);
  assert.equal(momAugust.misclassified_income_count, 1);
  assert.ok(Number.isFinite(momAugust.ending_debt));

  const quality = await callTool("get_finance_data_quality", { limit: 20 });
  assert.equal(quality.summary.future_date_count, 1);
  assert.equal(quality.summary.mismatch_count, 2);
  assert.ok(quality.summary.stale_cashback_cycle_count > 0);
});

test("opening balance dry-run and isolated confirmed write stay append-only and audited", async () => {
  const preview = await callTool("set_account_opening_balance", {
    account_name: "VIB mom", opening_date: "2026-01-01", occurred_at: "2026-01-01T06:59:00+07:00",
    target_balance: 90000, confirm: false,
  });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.adjustment.type, "expense");
  assert.equal(preview.adjustment.amount, 10000);
  assert.equal(preview.projected_balance, 90000);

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
