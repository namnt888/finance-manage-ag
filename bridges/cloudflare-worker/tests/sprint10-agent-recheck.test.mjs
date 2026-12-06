import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createSchemaDatabase, createD1Binding } from "./helpers/d1.mjs";
import { callTool, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";
import { installFetchRecorder } from "./helpers/network.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const card = "f1000000-0000-4000-8000-000000000007";
const txn = "e4000000-0000-4000-8000-000000000001";

async function fixture(t) {
  const db = createSchemaDatabase([seed]);
  const env = { DB: createD1Binding(db), DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN };
  const network = installFetchRecorder([]);
  t.after(() => { network.restore(); db.close(); });
  const worker = await loadWorker();
  const tool = (name, args) => callTool(worker, env, name, args);
  const cycle = await tool("upsert_card_autopay_batch", {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 495000, confirm: true,
  });
  db.prepare(`INSERT INTO transactions
    (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, settlement_stage)
    VALUES (?,495000,495000,'income',?,'ed446973-11f5-5274-b53d-63b05bebde4c',
      '2026-12-15T10:00:00+07:00','fixture payment','posted','disbursed_pending_paid')`).run(txn, card);
  return { db, tool, cycle };
}

test("Agent confirmation rechecks persisted and displayed Auto-Pay without a second ledger row", async (t) => {
  const { db, tool, cycle } = await fixture(t);
  const args = { txn_id: txn, changes: { settlement_stage: "confirmed_paid", settlement_ref: "fixture receipt" },
    idempotency_key: "agent-recheck-fixture" };
  const before = db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  const preview = await tool("update_finance_transaction", { ...args, confirm: false });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle.cycle_id).status, "batch_ready");
  const result = await tool("update_finance_transaction", { ...args, confirm: true });
  assert.equal(result.txn_id, txn);
  assert.equal(result.autopay_recheck.status, "ok");
  assert.equal(result.autopay_recheck.cycles[0].cycle.status, "completed");
  assert.equal(result.autopay_recheck.cycles[0].cluster.status, "completed");
  assert.equal(db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(cycle.cycle_id).status, "manual_paid");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, before);
  await tool("update_finance_transaction", { ...args, confirm: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE action='ledger_match'").get().n, 2);
});

test("a newly submitted confirmed Credit Pay immediately rechecks its cycle", async (t) => {
  const { db, tool, cycle } = await fixture(t);
  const result = await tool("submit_finance_transaction", {
    account_name: "VCB Visa Signature", category_name: "Credit Pay", type: "income", amount: 495000,
    occurred_at: "2026-12-17T10:00:00+07:00", notes: "fixture confirmed payment",
    settlement_stage: "confirmed_paid", settlement_ref: "fixture receipt",
    idempotency_key: "agent-confirmed-submission", confirm: true,
  });
  assert.ok(result.id);
  assert.equal(result.autopay_recheck.status, "ok");
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle.cycle_id).status, "completed");
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(txn).settlement_stage, "disbursed_pending_paid");
});

test("recheck and splash place a UTC-boundary payment in its Vietnam-local month", async (t) => {
  const { db, tool, cycle } = await fixture(t);
  const result = await tool("submit_finance_transaction", {
    account_name: "VCB Visa Signature", category_name: "Credit Pay", type: "income", amount: 495000,
    occurred_at: "2026-12-01T00:01:00+07:00", notes: "fixture local month boundary",
    settlement_stage: "confirmed_paid", settlement_ref: "fixture receipt", confirm: true,
  });
  assert.equal(result.autopay_recheck.status, "ok");
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle.cycle_id).status, "completed");
  const cardDetails = result.autopay_recheck.cycles[0].cluster.cards.find((item) => item.card_account_id === card);
  assert.equal(cardDetails.confirmed_paid_amount, 495000);
  assert.equal(cardDetails.item_status, "paid");
});

test("ambiguous cycles report post-commit recheck failure without settling either cycle", async (t) => {
  const { db, tool, cycle } = await fixture(t);
  db.prepare(`INSERT INTO card_autopay_cycles
    (id,cycle_month,cluster_key,cluster_name,payment_due_day,due_date,status)
    VALUES ('ambiguous-cycle','2026-12','fixture-second','Fixture second',15,'2026-12-15','batch_ready')`).run();
  db.prepare(`INSERT INTO card_autopay_items (id,cycle_id,card_account_id,statement_amount,status)
    VALUES ('ambiguous-item','ambiguous-cycle',?,495000,'pending')`).run(card);
  const result = await tool("update_finance_transaction", {
    txn_id: txn, changes: { settlement_stage: "confirmed_paid", settlement_ref: "fixture receipt" }, confirm: true,
  });
  assert.equal(result.status, "updated");
  assert.equal(result.txn_id, txn);
  assert.equal(result.autopay_recheck.status, "error");
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(txn).settlement_stage, "confirmed_paid");
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle.cycle_id).status, "batch_ready");
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id='ambiguous-cycle'").get().status, "batch_ready");
});
