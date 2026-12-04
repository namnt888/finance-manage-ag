import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { callTool, mcpRequest, TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";

const TXN_1 = "a1000000-0000-4000-8000-000000000001";
const TXN_2 = "a1000000-0000-4000-8000-000000000002";

function createFastpathFixture() {
  const db = createSchemaDatabase();
  db.exec(`
    INSERT INTO accounts (id, name, type, initial_balance, is_active)
    VALUES ('acc-vcb', 'Vcb Digi', 'bank', 5000000, 1);

    INSERT INTO categories (id, name, code, type)
    VALUES
      ('cat-food', 'Ăn uống', 'food', 'expense'),
      ('cat-shop', 'Mua sắm', 'shopping', 'expense');

    INSERT INTO people (id, name, sheet_mode, sheet_url, is_active)
    VALUES ('person-thao', 'Thảo', 'year', 'https://docs.google.com/spreadsheets/d/mock/edit', 1);

    INSERT INTO deploy_configs (id, type, person_id, sheet_url, spreadsheet_url, updated_at)
    VALUES ('cfg-thao', 'people_sync', 'person-thao', 'https://script.google.com/macros/s/mock/exec', 'https://docs.google.com/spreadsheets/d/mock/edit', datetime('now'));

    INSERT INTO transactions (
      id, account_id, category_id, person_id, occurred_at, type, subtype, amount, final_price,
      debt_cycle_tag, persisted_cycle_tag, is_sync_sheet, status, notes
    ) VALUES
      ('${TXN_1}', 'acc-vcb', 'cat-food', 'person-thao', '2026-11-01T09:00:00+07:00', 'expense', 'lent', 50000, 50000, '2026-11', '2026-11', 1, 'posted', 'Lunch 1'),
      ('${TXN_2}', 'acc-vcb', 'cat-food', 'person-thao', '2026-11-02T09:00:00+07:00', 'expense', 'lent', 75000, 75000, '2026-11', '2026-11', 1, 'posted', 'Lunch 2');
  `);
  const binding = createD1Binding(db);
  return {
    db,
    binding,
    env: { DB: binding, DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN },
  };
}

async function callWriteWithCtx(env, args, waitUntilTasks) {
  const request = new Request(`${TEST_ORIGIN}/mcp/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "fastpath-1",
      method: "tools/call",
      params: { name: "finance_write", arguments: args },
    }),
  });
  const ctx = { waitUntil: (promise) => waitUntilTasks.push(promise) };
  const response = await worker.fetch(request, env, ctx);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.error, undefined, `unexpected MCP error: ${JSON.stringify(body.error)}`);
  return JSON.parse(body.result.content[0].text);
}

test("update_finance_transaction accepts transaction_id alias + reason and returns fast via waitUntil when GAS is slow", async (t) => {
  const { db, env } = createFastpathFixture();
  const gasCalls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    gasCalls.push({ url, body: JSON.parse(init.body) });
    await new Promise((resolve) => setTimeout(resolve, 600));
    return Response.json({ success: true, action: "full_sync", count: 2 });
  });

  const bgTasks = [];
  const preview = await callWriteWithCtx(env, {
    operation: "update_finance_transaction",
    confirm: false,
    arguments: {
      transaction_id: TXN_1,
      changes: { notes: "Lunch 1 updated", category_name: "Mua sắm" },
      reason: "Fix category from statement",
    },
  }, bgTasks);
  assert.equal(preview.preview_only, true);
  assert.equal(preview.result.status, "confirmation_required");
  assert.equal(preview.result.txn_id, TXN_1);
  assert.equal(gasCalls.length, 0);

  const started = performance.now();
  const confirmed = await callWriteWithCtx(env, {
    operation: "update_finance_transaction",
    confirm: true,
    arguments: {
      transaction_id: TXN_1,
      changes: { notes: "Lunch 1 updated", category_name: "Mua sắm" },
      reason: "Fix category from statement",
    },
  }, bgTasks);
  const elapsedMs = performance.now() - started;

  assert.equal(confirmed.preview_only, false);
  assert.equal(confirmed.result.status, "updated");
  assert.equal(confirmed.result.txn_id, TXN_1);
  assert.equal(confirmed.result.sheet_sync[0].status, "queued");
  assert.equal(confirmed.result.sheet_sync[0].mode, "background");
  assert.ok(elapsedMs < 400, `expected fast non-blocking response (<400ms), got ${Math.round(elapsedMs)}ms`);
  assert.equal(bgTasks.length, 1);

  await Promise.all(bgTasks);
  assert.equal(gasCalls.length, 1);
  assert.equal(db.prepare("SELECT notes FROM transactions WHERE id = ?").get(TXN_1).notes, "Lunch 1 updated");
});

test("update_finance_transaction updates[] commits batch atomically with one deduplicated background GAS sync", async (t) => {
  const { db, env } = createFastpathFixture();
  const gasCalls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    gasCalls.push({ url, body: JSON.parse(init.body) });
    await new Promise((resolve) => setTimeout(resolve, 400));
    return Response.json({ success: true, action: "full_sync", count: 2 });
  });

  const bgTasks = [];
  const batchArgs = {
    updates: [
      { txn_id: TXN_1, changes: { notes: "Batch 1", category_name: "Mua sắm" } },
      { transaction_id: TXN_2, changes: { notes: "Batch 2", amount: 80000, final_price: 80000 } },
    ],
    reason: "Batch statement cleanup",
  };

  const preview = await callWriteWithCtx(env, {
    operation: "update_finance_transaction",
    confirm: false,
    arguments: batchArgs,
  }, bgTasks);
  assert.equal(preview.preview_only, true);
  assert.equal(preview.result.status, "confirmation_required");
  assert.equal(preview.result.batch_count, 2);
  assert.equal(preview.result.items.length, 2);
  assert.equal(gasCalls.length, 0);

  const started = performance.now();
  const confirmed = await callWriteWithCtx(env, {
    operation: "update_finance_transaction",
    confirm: true,
    arguments: batchArgs,
  }, bgTasks);
  const elapsedMs = performance.now() - started;

  assert.equal(confirmed.preview_only, false);
  assert.equal(confirmed.result.status, "updated");
  assert.equal(confirmed.result.batch_count, 2);
  assert.deepEqual(confirmed.result.updated_ids, [TXN_1, TXN_2]);
  assert.equal(confirmed.result.sheet_syncs.length, 1, "must deduplicate GAS targets across batch items");
  assert.equal(confirmed.result.sheet_syncs[0].status, "queued");
  assert.equal(confirmed.result.sheet_syncs[0].mode, "background");
  assert.ok(elapsedMs < 350, `expected fast non-blocking batch response, got ${Math.round(elapsedMs)}ms`);

  await Promise.all(bgTasks);
  assert.equal(gasCalls.length, 1, "must send only one consolidated GAS FULL_SYNC");
  assert.equal(db.prepare("SELECT notes FROM transactions WHERE id = ?").get(TXN_1).notes, "Batch 1");
  assert.equal(db.prepare("SELECT amount FROM transactions WHERE id = ?").get(TXN_2).amount, 80000);
});

test("update_finance_deploy_config honors confirm=true inside arguments when top-level confirm is omitted", async () => {
  const { db, env } = createFastpathFixture();
  const confirmed = await callWriteWithCtx(env, {
    operation: "update_finance_deploy_config",
    arguments: {
      config_id: "cfg-thao",
      changes: { config_json: { banks: ["MBB", "TCB"] } },
      reason: "Enable TCB in the MBB batch Sheet profile",
      confirm: true,
    },
  }, []);
  assert.equal(confirmed.preview_only, false);
  assert.equal(confirmed.result.status, "updated");
  assert.deepEqual(JSON.parse(db.prepare("SELECT config_json FROM deploy_configs WHERE id='cfg-thao'").get().config_json), {
    banks: ["MBB", "TCB"],
  });
});

test("upsert_card_autopay_batch waits for confirmed MBB/VIB Sheet sync and returns the result to Gemini", async (t) => {
  const db = createSchemaDatabase();
  db.exec(`
    INSERT INTO accounts (id,name,type,is_active,payment_due_day,account_number,receiver_name,bank_receive)
    VALUES
      ('bank-vib','VIB','bank',1,NULL,'111222','NGUYEN THANH NAM','VIB'),
      ('card-vib','VIB Online 2in1','credit_card',1,5,'111222','NGUYEN THANH NAM','VIB');
    INSERT INTO bank_mappings (bank_code,short_name,mbb_name,vib_name,aliases)
    VALUES ('VIB','VIB','Quốc tế (VIB)','Ngan hang Quoc Te (VIB)','[\"VIB\"]');
    INSERT INTO batch_export_bank_mappings (export_bank_type,bank_code,display_name)
    VALUES ('VIB','VIB','Ngan hang Quoc Te (VIB)');
    INSERT INTO batch_export_profiles (
      bank_type,template_path,template_sha256,profile_version,target_sheet_xml,header_row,start_row,bank_name_field,columns_json,note_template,is_active
    ) VALUES (
      'VIB','batches/templates/vib.xlsx','test',1,'xl/worksheets/sheet1.xml',4,5,'vib_name',
      '[{\"field\":\"index\",\"header\":\"STT\"},{\"field\":\"receiver_name\",\"header\":\"Tên người nhận\"},{\"field\":\"bank_number\",\"header\":\"Số tài khoản nhận\"},{\"field\":\"amount\",\"header\":\"Số tiền chuyển\"},{\"field\":\"note\",\"header\":\"Nội dung giao dịch\"},{\"field\":\"mapped_bank_name\",\"header\":\"Tên ngân hàng nhận\"}]',
      '{card_name} {cycle_month}',1
    );
    INSERT INTO batch_export_sheet_profiles (bank_type,sheet_name,data_start_row)
    VALUES ('VIB','Chuyển tiền nhanh 247',5);
    INSERT INTO deploy_configs (id,type,sheet_url,spreadsheet_url,config_json,updated_at)
    VALUES (
      'batch-vib','batch_sync','https://script.google.com/macros/s/test-vib/exec',
      'https://docs.google.com/spreadsheets/d/test-vib/edit',
      '{\"banks\":[\"VIB\"]}',datetime('now')
    );
  `);
  const env = { DB: createD1Binding(db), DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body || "{}") });
    if (init.method === "GET") return Response.json({ status: "ok", version: 31 });
    return Response.json({ success: true, status: "ok", count: 1, action: "batch_sync" });
  });

  const tasks = [];
  const result = await callWriteWithCtx(env, {
    operation: "upsert_card_autopay_batch",
    confirm: true,
    arguments: {
      cycle_month: "2026-12",
      account_name: "VIB Online 2in1",
      amount: 1500000,
      export_bank: "VIB",
      sync_sheet: true,
    },
  }, tasks);

  assert.equal(result.preview_only, false);
  assert.equal(result.result.status, "saved");
  assert.equal(result.result.sheet_sync.status, "ok");
  assert.equal(result.result.sheet_sync_complete, true);
  assert.equal(calls.filter((call) => call.url.includes("script.google.com") && call.body.type === "BATCH_SYNC").length, 1);
  assert.equal(calls.find((call) => call.url.includes("script.google.com") && call.body.type === "BATCH_SYNC").body.type, "BATCH_SYNC");
});

test("simulator slow_timeout aborts at MCP_TOOL_TIMEOUT_MS and write_guard_reject stays read-only", async () => {
  const { env, binding } = createFastpathFixture();
  env.MCP_TOOL_TIMEOUT_MS = "60";

  const timeoutResp = await mcpRequest(worker, env, {
    path: "/mcp/simulate",
    method: "tools/call",
    params: { name: "finance_simulate", arguments: { scenario: "slow_timeout" } },
  });
  assert.equal(timeoutResp.status, 200);
  assert.equal(timeoutResp.body.error.data.error_code, "MCP_TOOL_TIMEOUT");
  assert.equal(timeoutResp.body.error.data.retryable, false);

  const guardResp = await callTool(worker, env, "finance_simulate", { scenario: "write_guard_reject" }, { path: "/mcp/simulate" });
  assert.equal(guardResp.result.allowed, false);
  assert.equal(guardResp.result.database_touched, false);
  assert.equal(binding.log.length, 0);
});

test("unified /mcp/os exposes both finance_read and finance_write with OAuth discovery and guardrails", async () => {
  const { env } = createFastpathFixture();

  const discovery = await worker.fetch(
    new Request("https://finance-manage-ag-bridge.namnt05.workers.dev/.well-known/oauth-protected-resource/mcp/os"),
    env,
  );
  assert.equal(discovery.status, 200);
  assert.equal((await discovery.json()).resource, "https://finance-manage-ag-bridge.namnt05.workers.dev/mcp/os");

  const listResp = await mcpRequest(worker, env, { path: "/mcp/os", method: "tools/list", params: {} });
  assert.equal(listResp.status, 200);
  const names = listResp.body.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["finance_read", "finance_write"]);
  assert.equal(listResp.body.result._meta.connector, "os");
  assert.equal(listResp.body.result._meta.tool_count, 2);

  const readRes = await callTool(worker, env, "finance_read", {
    operations: [{ name: "ping", arguments: {} }],
  }, { path: "/mcp/os" });
  assert.equal(readRes.status, "ok");
  assert.equal(readRes.operation_count, 1);

  const previewRes = await callTool(worker, env, "finance_write", {
    operation: "submit_finance_transaction",
    confirm: false,
    arguments: {
      account_name: "Vcb Digi",
      type: "expense",
      amount: 1000,
      category_name: "Ăn uống",
      notes: "[E2E-OS] preview",
    },
  }, { path: "/mcp/os" });
  assert.equal(previewRes.preview_only, true);
  assert.equal(previewRes.result.status, "confirmation_required");
});
