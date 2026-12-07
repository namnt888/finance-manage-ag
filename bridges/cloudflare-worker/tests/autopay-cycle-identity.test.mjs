import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createSchemaDatabase, createD1Binding } from "./helpers/d1.mjs";
import { callTool, httpRequest, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";
import { installFetchRecorder, telegramRoute } from "./helpers/network.mjs";
import { createCycleResolver } from "../src/autopay/cycle_resolver.mjs";
import { createCycleService } from "../src/autopay/cycle_service.mjs";
import { formatClusterDetailCard } from "../src/autopay/telegram.mjs";
import { translatePgToSqlite } from "../src/sql_compat.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const card = "f1000000-0000-4000-8000-000000000007";
const bank = "f1000000-0000-4000-8000-000000000006";
const paymentBank = "f1000000-0000-4000-8000-000000000008";
const oldKey = `STANDALONE_${card}_DUE15`;
const newKey = `${bank}_DUE15`;
const oldId = "a0000000-0000-4000-8000-000000000001";
const newId = "a0000000-0000-4000-8000-000000000002";
const tx1 = "b0000000-0000-4000-8000-000000000001";
const tx2 = "b0000000-0000-4000-8000-000000000002";

async function fixture(t, { oldBatch = true, oldStage = "none", sheet = false, sheetFailure = false } = {}) {
  const db = createSchemaDatabase([seed]);
  const env = { DB: createD1Binding(db), DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN,
    TELEGRAM_BOT_TOKEN: "fixture", TELEGRAM_CHAT_ID: "424242", TELEGRAM_WEBHOOK_SECRET: "fixture-webhook" };
  if (sheet) {
    env.BATCH_SHEET_GAS_URL = "https://gas.fixture/sync";
    db.exec(`INSERT INTO batch_export_profiles
      (bank_type,template_path,template_sha256,profile_version,target_sheet_xml,header_row,start_row,bank_name_field,columns_json,note_template,is_active)
      VALUES ('MBB','fixture','fixture',1,'fixture',1,3,'mbb_name','[]','{card_name}',1);
      INSERT INTO batch_export_sheet_profiles (bank_type,sheet_name,data_start_row) VALUES ('MBB','eMB_BulkPayment',3);`);
  }
  const network = installFetchRecorder([
    telegramRoute(),
    { match: (call) => call.host === "gas.fixture", respond: (call) => call.method === "GET"
      ? Response.json({ version: 32 })
      : (sheetFailure ? Response.json({ error: "failure" }, { status: 500 }) : Response.json({ success: true, removed: 1 })) },
  ]);
  t.after(() => { network.restore(); db.close(); });
  db.prepare(`INSERT INTO card_autopay_cycles
    (id,cycle_month,cluster_key,cluster_name,source_bank_id,payment_due_day,due_date,status,total_amount,export_bank)
    VALUES (?,'2026-12',?,'Fixture Card',?,15,'2026-12-15',?,?,?)`)
    .run(newId, newKey, bank, "missing_batch", 0, null);
  if (oldBatch) {
    db.prepare(`INSERT INTO card_autopay_cycles
      (id,cycle_month,cluster_key,cluster_name,source_bank_id,payment_due_day,due_date,status,total_amount,export_bank)
      VALUES (?,'2026-12',?,'Fixture Card',?,15,'2026-12-15','batch_ready',495000,'MBB')`).run(oldId, oldKey, paymentBank);
    db.prepare("INSERT INTO card_autopay_items (id,cycle_id,card_account_id,statement_amount,status) VALUES ('old-item',?,?,495000,'pending')")
      .run(oldId, card);
  }
  const insert = db.prepare(`INSERT INTO transactions
    (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, settlement_stage)
    VALUES (?,495000,495000,'income',?,'ed446973-11f5-5274-b53d-63b05bebde4c',?,?,'posted',?)`);
  insert.run(tx1, card, "2026-12-10T10:00:00+07:00", "fixture first", oldStage);
  insert.run(tx2, card, "2026-12-11T10:00:00+07:00", "fixture second", "none");
  const queryPrimary = async (_env, sql, params = []) => {
    const translated = translatePgToSqlite(sql, params);
    return db.prepare(translated.sql).all(...translated.params);
  };
  const worker = await loadWorker();
  const resolver = createCycleResolver({ queryPrimary });
  const cycles = createCycleService({ queryPrimary, resolver, assertPrimaryWritable: async () => {} });
  return { db, env, resolver, cycles, worker, network, tool: (name, args) => callTool(worker, env, name, args) };
}

test("reuses the exact saved card cycle after bank linking and updates it in place", async (t) => {
  const { db, tool } = await fixture(t, { oldStage: "disbursed_pending_paid" });
  const result = await tool("get_card_autopay_cycles", { cycle_month: "2026-12", cluster_filter: "VCB Visa Signature" });
  const cycle = result.clusters[0];
  assert.equal(cycle.cluster_key, newKey);
  assert.equal(cycle.persisted_cluster_key, oldKey);
  assert.equal(cycle.cycle_id, oldId);
  assert.equal(cycle.export_bank, "MBB");
  assert.equal(cycle.source_bank_id, paymentBank);
  assert.equal(cycle.status, "batch_ready");
  assert.equal(cycle.cards[0].statement_amount, 495000);
  assert.equal(cycle.cards[0].disbursed_pending_paid_amount, 495000);
  assert.equal(cycle.cards[0].zero_debt_reminder, null);
  const args = { cycle_month: "2026-12", cluster_key: newKey, account_name: "VCB Visa Signature", amount: 495000 };
  assert.equal((await tool("upsert_card_autopay_batch", { ...args, confirm: false })).status, "confirmation_required");
  const saved = await tool("upsert_card_autopay_batch", { ...args, confirm: true });
  assert.equal(saved.cycle_id, oldId);
  assert.equal(saved.export_bank, "MBB");
  assert.equal(db.prepare("SELECT source_bank_id FROM card_autopay_cycles WHERE id=?").get(oldId).source_bank_id, paymentBank);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM card_autopay_items WHERE card_account_id=?").get(card).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM card_autopay_items WHERE cycle_id=?").get(newId).n, 0);
});

test("two same-amount posted transactions can be classified separately without creating a ledger row", async (t) => {
  const { db, tool } = await fixture(t);
  const count = db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  for (const [id, stage] of [[tx1, "disbursed_pending_paid"], [tx2, "confirmed_paid"]]) {
    const args = { txn_id: id, changes: { settlement_stage: stage, ...(stage === "confirmed_paid" ? { settlement_ref: "fixture evidence" } : {}) } };
    assert.equal((await tool("update_finance_transaction", { ...args, confirm: false })).status, "confirmation_required");
    assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(id).settlement_stage, "none");
    const saved = await tool("update_finance_transaction", { ...args, confirm: true });
    assert.equal(saved.txn_id, id);
    if (stage === "confirmed_paid") assert.equal(saved.autopay_recheck.cycles[0].cycle.id, oldId);
  }
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(tx1).settlement_stage, "disbursed_pending_paid");
  assert.ok(db.prepare("SELECT confirmed_paid_at FROM transactions WHERE id=?").get(tx2).confirmed_paid_at);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, count);
});

for (const sheetFailure of [false, true]) {
  test(`confirmed Credit Pay updates cycle and reports scoped Sheet ${sheetFailure ? "failure" : "removal"}`, async (t) => {
    const { db, env, worker, network, tool } = await fixture(t, { oldStage: "disbursed_pending_paid", sheet: true, sheetFailure });
    const beforeCount = db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
    const simulation = await callTool(worker, env, "finance_simulate", { scenario: "write_guard_reject" }, { path: "/mcp/simulate" });
    assert.equal(simulation.result.database_touched, false);
    const args = { txn_id: tx1, changes: { settlement_stage: "confirmed_paid", settlement_ref: "fixture receipt" } };
    const preview = await tool("update_finance_transaction", { ...args, confirm: false });
    assert.equal(preview.status, "confirmation_required");
    assert.equal(network.calls.filter((call) => call.host === "gas.fixture").length, 0);
    assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(tx1).settlement_stage, "disbursed_pending_paid");

    const confirmed = await tool("update_finance_transaction", { ...args, confirm: true });
    assert.equal(confirmed.status, "updated");
    const checked = confirmed.autopay_recheck.cycles[0];
    assert.equal(checked.cycle.id, oldId);
    assert.equal(checked.cycle.status, "completed");
    assert.equal(checked.persistedItems[0].status, "manual_paid");
    assert.equal(checked.sheet_sync.status, sheetFailure ? "error" : "ok");
    if (sheetFailure) assert.equal(checked.sheet_sync.error, "GAS_BATCH_SYNC_FAILED");
    const posts = network.calls.filter((call) => call.host === "gas.fixture" && call.method === "POST");
    assert.equal(posts.length, 1);
    const payload = JSON.parse(posts[0].body).record;
    assert.equal(payload.replace_scope.cycle_id, oldId);
    assert.equal(payload.records.length, 0);
    assert.equal(payload.remove_records.length, 1);
    assert.equal(payload.remove_records[0].card_account_id, card);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, beforeCount);
  });
}

test("five posted disbursements are previewed and classified independently", async (t) => {
  const { db, tool } = await fixture(t);
  const ids = [tx1, tx2];
  for (let i = 3; i <= 5; i++) {
    const id = `b0000000-0000-4000-8000-00000000000${i}`;
    ids.push(id);
    db.prepare(`INSERT INTO transactions (id,amount,final_price,type,account_id,category_id,occurred_at,notes,status,settlement_stage)
      VALUES (?,495000,495000,'income',?,'ed446973-11f5-5274-b53d-63b05bebde4c',?,?,'posted','none')`)
      .run(id, card, `2026-12-${10 + i}T10:00:00+07:00`, `fixture ${i}`);
  }
  const count = db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  for (const id of ids) {
    const args = { txn_id: id, changes: { settlement_stage: "disbursed_pending_paid" } };
    assert.equal((await tool("update_finance_transaction", { ...args, confirm: false })).status, "confirmation_required");
    assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(id).settlement_stage, "none");
    assert.equal((await tool("update_finance_transaction", { ...args, confirm: true })).txn_id, id);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE settlement_stage='disbursed_pending_paid'").get().n, 5);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, count);
  await assert.rejects(() => tool("update_finance_transaction", {
    txn_id: tx1, changes: { settlement_stage: "confirmed_paid" }, confirm: false,
  }), /settlement_ref is required/);
});

test("a disbursement without a saved batch requires review, not a zero-debt reminder", async (t) => {
  const { db, env, resolver, cycles, tool } = await fixture(t, { oldBatch: false, oldStage: "disbursed_pending_paid" });
  const cluster = (await resolver.discoverCardClusters(env, "2026-12")).find((c) => c.cluster_key === newKey);
  assert.equal(cluster.status, "income_review_required");
  assert.equal(cluster.cards[0].has_statement, false);
  assert.equal(cluster.cards[0].zero_debt_reminder, null);
  const rendered = formatClusterDetailCard(cluster);
  assert.match(rendered.text, /Đã rải/);
  assert.doesNotMatch(rendered.text, /Không có dư nợ kỳ này/);
  assert.doesNotMatch(JSON.stringify(rendered.replyMarkup), /autopay_skip/);
  await assert.rejects(() => cycles.markSkippedZero(env, newId), /requires review/);
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(newId).status, "missing_batch");
  await assert.rejects(() => tool("upsert_card_autopay_batch", {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 0, confirm: false,
  }), /Cannot mark/);
  db.prepare("UPDATE card_autopay_cycles SET status='batch_ready' WHERE id=?").run(newId);
  const updated = (await resolver.discoverCardClusters(env, "2026-12")).find((c) => c.cluster_key === newKey);
  assert.equal(updated.status, "income_review_required");
});

test("Mark Paid preview detects unconfirmed Credit Pay at the Vietnam month boundary", async (t) => {
  const { db, env, cycles } = await fixture(t, { oldStage: "disbursed_pending_paid" });
  db.prepare("UPDATE transactions SET occurred_at='2026-11-30T18:00:00Z' WHERE id=?").run(tx1);
  db.prepare("DELETE FROM transactions WHERE id=?").run(tx2);
  const preview = await cycles.previewSettlement(env, oldId, "mark_paid");
  assert.equal(preview.status, "payment_evidence_required");
  assert.equal(preview.items[0].unconfirmed_credit_pay_transactions[0].id, tx1);
  await assert.rejects(() => cycles.settleItems(env, {
    cycleId: oldId, action: "mark_paid", note: "fixture receipt", confirm: true, reviewedPreview: preview,
  }), /Credit Pay chưa xác nhận/);
  assert.equal(db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(oldId).status, "pending");
});

test("a stored statement takes precedence over an incorrect missing-batch status", async (t) => {
  const { db, env, resolver } = await fixture(t);
  db.prepare("UPDATE card_autopay_cycles SET status='missing_batch' WHERE id=?").run(oldId);
  const cluster = (await resolver.discoverCardClusters(env, "2026-12")).find((c) => c.cluster_key === newKey);
  assert.equal(cluster.status, "batch_ready");
  assert.equal(cluster.cards[0].statement_amount, 495000);
});

test("zero-debt skip remains available without disbursement and rejects stale approvals", async (t) => {
  const { db, env, cycles } = await fixture(t, { oldBatch: false });
  await cycles.markSkippedZero(env, newId);
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(newId).status, "skipped_zero");
  db.prepare("UPDATE transactions SET settlement_stage='disbursed_pending_paid' WHERE id=?").run(tx1);
  assert.equal(await cycles.markSkippedZeroIfEmpty(env, newId), false);
  const cluster = (await cycles.handleGetCycles(env, { cycle_month: "2026-12", cluster_filter: "VCB Visa Signature" })).clusters[0];
  assert.equal(cluster.status, "income_review_required");
});

test("Telegram rejects stale controls for the superseded empty cycle", async (t) => {
  const { db, env, worker, network } = await fixture(t);
  for (const [index, action] of ["autopay_input", "autopay_funded"].entries()) {
    const response = await httpRequest(worker, env, "/webhook/telegram", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "fixture-webhook" },
      body: JSON.stringify({ update_id: 800 + index, callback_query: {
        id: `fixture-${index}`, data: `${action}:${newId}`, message: { message_id: 77, chat: { id: 424242 } },
      } }),
    });
    assert.equal(response.status, 200);
    const edit = network.calls.filter((call) => call.url.endsWith("/editMessageText")).map((call) => JSON.parse(call.body)).at(-1);
    assert.match(edit.text, /Cycle đã thay đổi/);
  }
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(newId).status, "missing_batch");
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(oldId).status, "batch_ready");
});

test("multiple or partially overlapping saved cycles fail closed instead of picking an arbitrary batch", async (t) => {
  const { db, env, resolver } = await fixture(t);
  db.prepare(`INSERT INTO card_autopay_cycles (id,cycle_month,cluster_key,cluster_name,payment_due_day,due_date,status)
    VALUES ('other-cycle','2026-12','other-key','Other',15,'2026-12-15','batch_ready')`).run();
  db.prepare("INSERT INTO card_autopay_items (id,cycle_id,card_account_id,statement_amount,status) VALUES ('other-item','other-cycle',?,495000,'pending')").run(card);
  await assert.rejects(() => resolver.discoverCardClusters(env, "2026-12"), /Conflicting Auto-Pay cycles/);
});

test("a partial old-card match is not silently assigned to a larger current cluster", async (t) => {
  const { db, env, resolver } = await fixture(t);
  db.prepare("UPDATE accounts SET account_number='9389191959', payment_due_day=15 WHERE id='f1000000-0000-4000-8000-000000000002'").run();
  await assert.rejects(() => resolver.discoverCardClusters(env, "2026-12"), /Conflicting Auto-Pay cycles/);
});
