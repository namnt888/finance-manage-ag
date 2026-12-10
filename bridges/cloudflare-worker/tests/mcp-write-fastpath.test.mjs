import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { callTool, mcpRequest, TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";
import { createBatchPruneHandler } from "../src/mcp/batch_prune.mjs";
import { runtimeConfig } from "../src/infrastructure/config.mjs";
import { oauthSignCode } from "../src/mcp/protocol.mjs";

const TXN_1 = "a1000000-0000-4000-8000-000000000001";
const TXN_2 = "a1000000-0000-4000-8000-000000000002";

test("batch prune requires a signed preview for the exact cycle and card", async () => {
  const calls = [];
  const syncBatchSheet = async (_env, month, options) => {
    calls.push({ month, options });
    if (options.preview_only) return { status: "preview", before: [{ key: "fixture", signature: "Ngân hàng thụ hưởng" }],
      after_preview: { removed_count: 1, remaining_count: 2 }, filtered_rows: [{ card_name: "Thẻ HDBank", eligible_for_sheet: false }], spreadsheet_url: "https://sheet.fixture" };
    return { status: "ok", removed_count: 1, remaining_count: 2, filtered_rows: options.reviewed_filtered_rows };
  };
  const prune = createBatchPruneHandler({
    syncBatchSheet,
    config: { batchPruneSigningKey: () => TEST_TOKEN },
  });
  const scope = { cycle_month: "2026-12", cycle_id: "a1000000-0000-4000-8000-000000000001", card_account_id: "a1000000-0000-4000-8000-000000000002" };
  await assert.rejects(() => prune({}, { ...scope, confirm: true }), /review_token/);
  assert.equal(calls.length, 0);
  const preview = await prune({}, { ...scope, cycle_month: "2026\u201112", cycle_id: scope.cycle_id.toUpperCase(), card_account_id: scope.card_account_id.toUpperCase() });
  assert.equal(preview.status, "confirmation_required");
  assert.ok(preview.review_token_expires_at - Date.now() > 14 * 60_000);
  assert.equal(preview.cycle_month, "2026-12");
  assert.equal(calls[0].options.preview_only, true);
  // v2 token is a compact opaque HMAC token: short, base64url payload+sig,
  // and NEVER embeds the long `before`/`signature` rows (that was the v1 bug).
  assert.equal(preview.review_token_version, 2);
  // v2 is a FIXED-SIZE opaque token (~720 chars: 3x64 hex hashes + scope +
  // HMAC). The v1 bug was embedding the full `before` rows, whose size grew
  // unboundedly with row count/signatures and broke LLM copy-through.
  assert.ok(preview.review_token.length < 800, `v2 review_token must stay fixed-size compact, got ${preview.review_token.length} chars`);
  assert.match(preview.review_token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const tokenClaims = JSON.parse(Buffer.from(preview.review_token.split(".")[0], "base64url").toString("utf8"));
  assert.equal(tokenClaims.version, 2);
  assert.equal(tokenClaims.kind, "batch_prune_review");
  assert.deepEqual(Object.keys(tokenClaims).sort(),
    ["before_hash", "exp", "filtered_rows_hash", "kind", "nonce", "scope", "spreadsheet_url_hash", "version"]);
  assert.match(tokenClaims.before_hash, /^[0-9a-f]{64}$/);
  await assert.rejects(() => prune({}, { ...scope, card_account_id: scope.cycle_id, confirm: true, review_token: preview.review_token }), /review_token/);
  assert.equal(calls.length, 1, "scope mismatch must be rejected before any Sheet call");
  const result = await prune({}, { ...scope, confirm: true, review_token: preview.review_token });
  assert.equal(result.status, "completed");
  assert.equal(result.sheet_sync.removed_count, 1);
  // Confirm flow: [0]=preview, [1]=fresh re-preview before delete, [2]=mutating call.
  assert.equal(calls.length, 3);
  assert.equal(calls[1].options.preview_only, true, "confirm must re-read live preview state before deleting");
  assert.deepEqual(calls[2].options.expected_before, preview.before);
  assert.deepEqual(calls[2].options.reviewed_filtered_rows, preview.filtered_rows);
  assert.equal(calls[2].options.expected_before_hash, tokenClaims.before_hash);
});

test("batch prune v2 refuses confirmation when Sheet state changed after preview (stale hash)", async () => {
  const calls = [];
  const syncBatchSheet = async (_env, month, options) => {
    calls.push({ month, options });
    if (options.preview_only) {
      // Second preview (the confirm re-read) sees a DIFFERENT before snapshot.
      const mutated = calls.filter((c) => c.options.preview_only).length > 1;
      return {
        status: "preview",
        before: mutated ? [{ key: "fixture", signature: "CHANGED AFTER PREVIEW" }] : [{ key: "fixture", signature: "Ngân hàng thụ hưởng" }],
        after_preview: { removed_count: 1, remaining_count: 2 },
        filtered_rows: [{ card_name: "Thẻ HDBank", eligible_for_sheet: false }],
        spreadsheet_url: "https://sheet.fixture",
      };
    }
    return { status: "ok", removed_count: 1, remaining_count: 2 };
  };
  const prune = createBatchPruneHandler({ syncBatchSheet, config: { batchPruneSigningKey: () => TEST_TOKEN } });
  const scope = { cycle_month: "2026-12", cycle_id: "a1000000-0000-4000-8000-000000000003", card_account_id: "a1000000-0000-4000-8000-000000000004" };
  const preview = await prune({}, scope);
  const result = await prune({}, { ...scope, confirm: true, review_token: preview.review_token });
  assert.equal(result.status, "sheet_sync_incomplete");
  assert.equal(result.sheet_sync.error, "BATCH_PRUNE_STALE_PREVIEW");
  assert.equal(calls.length, 2, "stale confirm must stop after the fresh preview, never reach the mutating call");
  assert.ok(calls.every((c) => c.options.preview_only === true));
});

test("batch prune v2 rejects legacy v1 tokens (embedded before/filtered_rows)", async () => {
  const calls = [];
  const syncBatchSheet = async (_env, month, options) => {
    calls.push({ month, options });
    return { status: "preview", before: [{ key: "fixture", signature: "Ngân hàng thụ hưởng" }],
      after_preview: { removed_count: 1, remaining_count: 2 }, filtered_rows: [{ card_name: "Thẻ HDBank", eligible_for_sheet: false }], spreadsheet_url: "https://sheet.fixture" };
  };
  const prune = createBatchPruneHandler({ syncBatchSheet, config: { batchPruneSigningKey: () => TEST_TOKEN } });
  const scope = { cycle_month: "2026-12", cycle_id: "a1000000-0000-4000-8000-000000000003", card_account_id: "a1000000-0000-4000-8000-000000000004" };
  // Forged/signed with the same secret but in the old v1 shape: no version,
  // embeds the full before/filtered_rows instead of hashes.
  const legacyToken = await oauthSignCode({
    kind: "batch_prune_review",
    scope,
    filtered_rows: [{ card_name: "Thẻ HDBank", eligible_for_sheet: false }],
    before: [{ key: "fixture", signature: "Ngân hàng thụ hưởng" }],
    spreadsheet_url: "https://sheet.fixture",
    nonce: crypto.randomUUID(),
    exp: Date.now() + 5 * 60_000,
  }, TEST_TOKEN);
  await assert.rejects(() => prune({}, { ...scope, confirm: true, review_token: legacyToken }), /review_token/);
  assert.equal(calls.length, 0, "legacy token must be rejected before any Sheet call");
});

test("prune simulator returns a fake preview without database or network access", async (t) => {
  const { db, env, binding } = createFastpathFixture();
  t.after(() => db.close());
  let fetchCount = 0;
  t.mock.method(globalThis, "fetch", async () => { fetchCount++; throw new Error("unexpected network"); });
  const result = await callTool(worker, env, "finance_simulate", { scenario: "batch_sheet_prune" }, { path: "/mcp/simulate" });
  assert.equal(result.result.operation, "prune_batch_sheet_rows");
  assert.equal(result.result.preview_only, true);
  assert.equal(result.result.database_touched, false);
  assert.equal(result.result.result.after_preview.removed_count, 1);
  assert.equal(binding.log.length, 0);
  assert.equal(fetchCount, 0);

  const confirmed = await callTool(worker, env, "finance_simulate",
    { scenario: "batch_sheet_prune", confirm: true, review_token: "sim-review-only" },
    { path: "/mcp/simulate" });
  assert.equal(confirmed.result.preview_only, false);
  assert.equal(confirmed.result.database_touched, false);
  assert.equal(confirmed.result.result.status, "completed");
  assert.equal(confirmed.result.result.removed_count, 1);
});
  test("prune simulator returns a fake preview without database or network access", async (t) => {
    const { db, env, binding } = createFastpathFixture();
    t.after(() => db.close());
    let fetchCount = 0;
    t.mock.method(globalThis, "fetch", async () => { fetchCount++; throw new Error("unexpected network"); });
    const result = await callTool(worker, env, "finance_simulate", { scenario: "batch_sheet_prune" }, { path: "/mcp/simulate" });
    assert.equal(result.result.operation, "prune_batch_sheet_rows");
    assert.equal(result.result.preview_only, true);
    assert.equal(result.result.database_touched, false);
    assert.equal(result.result.result.after_preview.removed_count, 1);
    assert.equal(binding.log.length, 0);
    assert.equal(fetchCount, 0);

    const confirmed = await callTool(worker, env, "finance_simulate",
      { scenario: "batch_sheet_prune", confirm: true, review_token: "sim-review-only" },
      { path: "/mcp/simulate" });
    assert.equal(confirmed.result.preview_only, false);
    assert.equal(confirmed.result.database_touched, false);
    assert.equal(confirmed.result.result.status, "completed");
    assert.equal(confirmed.result.result.removed_count, 1);
  });

test("batch prune rejects a signing-key rotation and normalizes preview scope", async () => {
  let signingKey = `${TEST_TOKEN}:review-1`;
  const syncBatchSheet = async (_env, _month, options) => options.preview_only
    ? { status: "preview", before: [{ row: 3 }], after_preview: { removed_count: 1, remaining_count: 0 },
        filtered_rows: [{ eligible_for_sheet: false }], spreadsheet_url: "https://sheet.fixture" }
    : { status: "ok", removed_count: 1, remaining_count: 0 };
  const prune = createBatchPruneHandler({
    syncBatchSheet,
    config: { bridgeToken: () => TEST_TOKEN, batchPruneSigningKey: () => signingKey },
  });
  const scope = {
    cycle_month: "2026-12",
    cycle_id: "A1000000-0000-4000-8000-000000000001",
    card_account_id: "A1000000-0000-4000-8000-000000000002",
  };
  const preview = await prune({}, scope);
  signingKey = `${TEST_TOKEN}:review-2`;
  await assert.rejects(() => prune({}, { ...scope, confirm: true, review_token: preview.review_token }), /review_token/);
});

test("batch prune signing key is dedicated when configured and otherwise keeps the live bridge key", () => {
  assert.equal(runtimeConfig.batchPruneSigningKey({ BRIDGE_API_TOKEN: "bridge-key" }), "bridge-key");
  assert.equal(runtimeConfig.batchPruneSigningKey({
    BRIDGE_API_TOKEN: "bridge-key",
    BATCH_PRUNE_REVIEW_SIGNING_KEY: "dedicated-key",
  }), "dedicated-key");
});

test("batch prune stops before confirmation when the exact Sheet row cannot be found", async () => {
  const prune = createBatchPruneHandler({
    syncBatchSheet: async () => ({
      status: "preview",
      before: [],
      after_preview: { removed_count: 0, remaining_count: 2 },
      filtered_rows: [{ card_name: "HDBank EzCard #Rei", eligible_for_sheet: false }],
      spreadsheet_url: "https://sheet.fixture",
    }),
    config: { batchPruneSigningKey: () => TEST_TOKEN },
  });
  const preview = await prune({}, {
    cycle_month: "2026-12",
    cycle_id: "A1000000-0000-4000-8000-000000000001",
    card_account_id: "A1000000-0000-4000-8000-000000000002",
  });
  assert.equal(preview.status, "sheet_row_not_found");
  assert.equal(preview.review_token, null);
});

test("finance_write prunes only a reviewed ineligible MBB row and fails closed on stale DB", async (t) => {
  const { db, env } = createFastpathFixture();
  t.after(() => db.close());
  const cycleId = "a1000000-0000-4000-8000-000000000003";
  const cardId = "a1000000-0000-4000-8000-000000000004";
  db.exec(`
    INSERT INTO accounts (id,name,type,is_active) VALUES ('${cardId}','Fixture Card','credit_card',1);
    INSERT INTO card_autopay_cycles (id,cycle_month,cluster_key,cluster_name,payment_due_day,due_date,status,export_bank)
      VALUES ('${cycleId}','2026-12','fixture','Fixture',5,'2026-12-05','completed','MBB');
    INSERT INTO card_autopay_items (id,cycle_id,card_account_id,statement_amount,status)
      VALUES ('item','${cycleId}','${cardId}',100,'manual_paid');
    INSERT INTO batch_export_profiles (bank_type,template_path,template_sha256,profile_version,target_sheet_xml,header_row,start_row,bank_name_field,columns_json,note_template,is_active)
      VALUES ('MBB','fixture','fixture',1,'fixture',1,3,'mbb_name','[{"field":"bank_number"},{"field":"note"}]','{card_name}',1);
    INSERT INTO batch_export_sheet_profiles (bank_type,sheet_name,data_start_row) VALUES ('MBB','eMB_BulkPayment',3);
  `);
  env.BATCH_SHEET_GAS_URL = "https://gas.fixture/sync";
  let version = 32;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push({ method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === "GET") return Response.json({ version, features: version >= 35 ? ["BATCH_PRUNE"] : [] });
    const record = JSON.parse(init.body).record;
    if (record.preview_only) return Response.json({ success: true, status: "preview", action: "batch_prune", tab: "eMB_BulkPayment", before: [{ row: 3, key: `${cycleId}:${cardId}` }], after_preview: { removed_count: 1, remaining_count: 0 } });
    return Response.json({ success: true, status: "ok", action: "batch_sync", tab: "eMB_BulkPayment", removed: 1, remaining_count: 0 });
  });
  const scope = { cycle_month: "2026-12", cycle_id: cycleId, card_account_id: cardId };
  const invoke = (confirm, extra = {}) => callTool(worker, env, "finance_write", {
    operation: "prune_autopay_sheet_rows", arguments: { ...scope, ...extra }, confirm,
  }, { path: "/mcp/write" });
  const beforePreview = stateFingerprint(db);
  const unsupported = await invoke(false);
  assert.equal(unsupported.result.error, "GAS_BATCH_SYNC_VERSION_UNSUPPORTED");
  assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  version = 35;
  const preview = await invoke(false);
  assert.equal(preview.preview_only, true);
  assert.equal(preview.result.status, "confirmation_required");
  assert.equal(preview.result.filtered_rows[0].eligible_for_sheet, false);
  assert.equal(calls.at(-1).body.record.preview_only, true);
  assert.equal(stateFingerprint(db), beforePreview);
  const nestedConfirm = await callTool(worker, env, "finance_write", {
    operation: "prune_autopay_sheet_rows",
    arguments: { ...scope, confirm: true, review_token: preview.result.review_token },
  }, { path: "/mcp/write" });
  assert.equal(nestedConfirm.preview_only, true);
  assert.equal(nestedConfirm.result.status, "confirmation_required");
  db.prepare("UPDATE card_autopay_items SET status='pending' WHERE id='item'").run();
  const stale = await invoke(true, { review_token: preview.result.review_token });
  assert.equal(stale.result.status, "sheet_sync_incomplete");
  assert.equal(stale.result.sheet_sync.error, "BATCH_PRUNE_ITEM_ELIGIBLE");
  // POSTs so far: initial preview + confirm's fresh re-preview (stopped by the
  // DB eligibility check inside it; no mutating POST).
  assert.equal(calls.filter((call) => call.method === "POST").length, 2);
  assert.ok(calls.filter((call) => call.method === "POST").every((call) => call.body.record.preview_only === true));
  db.prepare("UPDATE card_autopay_items SET status='manual_paid' WHERE id='item'").run();
  db.prepare("UPDATE card_autopay_items SET id='replacement-item' WHERE id='item'").run();
  const replaced = await invoke(true, { review_token: preview.result.review_token });
  // v2: DB drift is caught by the filtered_rows_hash comparison on the fresh
  // re-preview before syncBatchSheet's own STALE_DB guard can fire.
  assert.equal(replaced.result.sheet_sync.error, "BATCH_PRUNE_STALE_PREVIEW");
  // Stale-DB is detected inside the confirm path before any mutating POST.
  assert.equal(calls.filter((call) => call.method === "POST" && call.body.record.preview_only !== true).length, 0);
  db.prepare("UPDATE card_autopay_items SET id='item' WHERE id='replacement-item'").run();
  const confirmed = await invoke(true, { review_token: preview.result.review_token });
  assert.equal(confirmed.result.status, "completed");
  assert.equal(confirmed.result.sheet_sync.removed_count, 1);
  assert.equal(confirmed.result.sheet_sync.remaining_count, 0);
  assert.equal(calls.at(-1).body.record.prune_only, true);
  assert.equal(calls.at(-1).body.record.records.length, 0);
  assert.equal(calls.at(-1).body.record.replace_scope, null);
  // v2: the mutating payload carries the reviewed snapshot AND its signed hash.
  assert.deepEqual(calls.at(-1).body.record.expected_before, [{ row: 3, key: `${cycleId}:${cardId}` }]);
  assert.match(calls.at(-1).body.record.expected_before_hash, /^[0-9a-f]{64}$/);

  const topLevelToken = await callTool(worker, env, "finance_write", {
    operation: "prune_autopay_sheet_rows",
    arguments: scope,
    review_token: preview.result.review_token,
    confirm: true,
  }, { path: "/mcp/write" });
  assert.equal(topLevelToken.result.status, "completed");
});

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
    env: {
      DB: binding,
      DB_BACKEND: "d1",
      BRIDGE_API_TOKEN: TEST_TOKEN,
      BATCH_PRUNE_REVIEW_SIGNING_KEY: `${TEST_TOKEN}:batch-prune-review`,
    },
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
    if (init.method === "GET") return Response.json({ status: "ok", version: 32 });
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
