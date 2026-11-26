import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { createSummaries } from "../src/ledger/summaries.mjs";
import { foldVietnameseText } from "../src/core/text.mjs";
import { queryNeon, queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { applyPerfIndexesMigration } from "../scripts/apply_perf_indexes.mjs";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { callTool, TEST_TOKEN } from "./helpers/worker.mjs";

function seedParityFixture() {
  const db = createSchemaDatabase();
  db.exec(`
    INSERT INTO accounts (id, name, type, is_active, parent_id, initial_balance, credit_limit, billing_day, payment_due_day) VALUES
      ('bank-vp', 'VPBank', 'bank', 1, NULL, 10000000, 0, NULL, NULL),
      ('yield-vp', 'VPBank Yield', 'investment', 1, 'bank-vp', 5000000, 0, NULL, NULL),
      ('yield-off', 'VPBank Old Yield', 'investment', 0, 'bank-vp', 2000000, 0, NULL, NULL),
      ('card-vib-root', 'Vib Max', 'credit_card', 1, NULL, 0, 100000000, 20, 15),
      ('card-vib-sub', 'VIB Super Card', 'credit_card', 1, 'card-vib-root', 0, 100000000, 20, 15);

    INSERT INTO people (id, name, label, is_active) VALUES
      ('p-thao', 'Thảo', 'Thao', 1),
      ('p-other', 'Khác', 'Other', 1);

    INSERT INTO cashback_cycles (id, account_id, cycle_tag, spent_amount, virtual_profit, real_awarded, cb_min_spend, cb_max_budget) VALUES
      ('cc-vib-11', 'card-vib-root', '2026-11', 5000000, 250000, 0, 10000000, 600000);

    INSERT INTO transactions (
      id, account_id, person_id, occurred_at, type, subtype, amount, final_price,
      cashback_share_percent, cashback_share_fixed, persisted_cycle_tag, debt_cycle_tag,
      status, not_calculate_balance, cancelled_at, notes
    ) VALUES
      ('t1', 'bank-vp', NULL, '2026-11-01T10:00:00+07:00', 'income', NULL, 3000000, 3000000, 0, 0, '2026-11', NULL, 'posted', 0, NULL, 'salary'),
      ('t2', 'bank-vp', NULL, '2026-11-02T10:00:00+07:00', 'expense', NULL, 1000000, 1000000, 0, 0, '2026-11', NULL, 'posted', 0, NULL, 'bill'),
      ('t3', 'bank-vp', NULL, '2026-11-02T11:00:00+07:00', 'expense', NULL, 999999, 999999, 0, 0, '2026-11', NULL, 'posted', 1, NULL, 'excluded from balance'),
      ('t4', 'yield-vp', NULL, '2026-11-03T10:00:00+07:00', 'income', NULL, 500000, 500000, 0, 0, '2026-11', NULL, 'posted', 0, NULL, 'interest'),
      ('t5', 'card-vib-root', 'p-thao', '2026-11-05T10:00:00+07:00', 'expense', 'lent', 4000000, 3800000, 5, 0, '2026-11', '2026-11', 'posted', 0, NULL, 'order 1'),
      ('t6', 'card-vib-sub', 'p-thao', '2026-11-06T10:00:00+07:00', 'expense', 'lent', 2000000, 1950000, 0, 50000, '2026-11', '2026-11', 'posted', 0, NULL, 'order 2'),
      ('t7', 'bank-vp', 'p-thao', '2026-11-10T10:00:00+07:00', 'income', 'repayment', 1500000, 1500000, 0, 0, '2026-11', '2026-11', 'posted', 0, NULL, 'repay'),
      ('t8', 'card-vib-root', 'p-thao', '2026-11-11T10:00:00+07:00', 'expense', 'lent', 777777, 777777, 0, 0, '2026-11', '2026-11', 'posted', 0, '2026-11-12T00:00:00Z', 'cancelled'),
      ('t9', 'card-vib-root', 'p-other', '2026-11-12T10:00:00+07:00', 'expense', 'lent', 1000000, 1000000, 0, 0, '2026-11', '2026-11', 'draft', 0, NULL, 'draft ignored');
  `);
  const binding = createD1Binding(db);
  return { db, binding, env: { DB: binding, DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN } };
}

test("indexed summaries match SQL views 1:1 and never touch full-table views", async () => {
  const { db, binding, env } = seedParityFixture();
  const summaries = createSummaries({ queryNeon, queryPrimary, foldVietnameseText });

  binding.log.length = 0;
  const vpSummary = await summaries.getAccountCardSummary(env, "VPBank", true, "bank-vp");
  const vibSummary = await summaries.getAccountCardSummary(env, "Vib Max", true, "card-vib-root");
  const thaoDebt = await summaries.getPersonDebtSummary(env, "Thảo", "2026-11", true, "p-thao");

  assert.ok(!binding.log.some((q) => /v_account_available_balance|v_person_cycle_debt|v_card_cycle_cashback/i.test(q.sql)),
    "summaries must not query full-table views");

  const vpView = db.prepare("SELECT own_balance, available_balance FROM v_account_available_balance WHERE account_id = 'bank-vp'").get();
  const vibView = db.prepare("SELECT own_balance, available_balance, effective_credit_limit FROM v_account_available_balance WHERE account_id = 'card-vib-root'").get();
  const cbView = db.prepare("SELECT spent_amount, remaining_cb_cap FROM v_card_cycle_cashback WHERE account_id = 'card-vib-root' AND cycle_tag = '2026-11'").get();
  const thaoView = db.prepare("SELECT total_original, total_cashback, total_final_price, total_repaid, net_debt, txn_count FROM v_person_cycle_debt WHERE person_id = 'p-thao' AND debt_cycle_tag = '2026-11'").get();

  assert.equal(vpSummary.own_balance, vpView.own_balance);
  assert.equal(vpSummary.available_balance, vpView.available_balance);
  assert.equal(vpSummary.yield_balance, 5500000);
  assert.equal(vibSummary.own_balance, vibView.own_balance);
  assert.equal(vibSummary.available_balance, vibView.available_balance);
  assert.equal(vibSummary.utilized_debt, vibView.effective_credit_limit - vibView.available_balance);
  assert.equal(vibSummary.cycle_tag, "2026-11");
  assert.equal(vibSummary.spent_amount, cbView.spent_amount);
  assert.equal(vibSummary.remaining_cb_cap, cbView.remaining_cb_cap);

  assert.equal(thaoDebt.total_original, thaoView.total_original);
  assert.equal(thaoDebt.total_cashback, thaoView.total_cashback);
  assert.equal(thaoDebt.total_final_price, thaoView.total_final_price);
  assert.equal(thaoDebt.total_repaid, thaoView.total_repaid);
  assert.equal(thaoDebt.net_debt, thaoView.net_debt);
  assert.equal(thaoDebt.txn_count, thaoView.txn_count);
});

test("filtered get_finance_snapshot uses indexed queries (0 view scans) and matches SQL views 1:1", async () => {
  const { db, binding, env } = seedParityFixture();
  binding.log.length = 0;

  const snap = await callTool(worker, env, "get_finance_snapshot", {
    account_name: "Vib Max",
    person_name: "Thảo",
    cycle_tag: "2026-11",
    include_debts: true,
  });

  assert.ok(!binding.log.some((q) => /v_account_available_balance|v_person_cycle_debt|v_card_cycle_cashback/i.test(q.sql)),
    "filtered get_finance_snapshot must not scan full-table views");

  const vibView = db.prepare("SELECT own_balance, available_balance, effective_credit_limit FROM v_account_available_balance WHERE account_id = 'card-vib-root'").get();
  const cbView = db.prepare("SELECT spent_amount FROM v_card_cycle_cashback WHERE account_id = 'card-vib-root' AND cycle_tag = '2026-11'").get();
  const thaoView = db.prepare("SELECT total_original, total_cashback, total_final_price, total_repaid, net_debt FROM v_person_cycle_debt WHERE person_id = 'p-thao' AND debt_cycle_tag = '2026-11'").get();

  assert.equal(snap.balances.length, 1);
  assert.equal(snap.balances[0].own_balance, vibView.own_balance);
  assert.equal(snap.balances[0].available_balance, vibView.available_balance);
  assert.equal(snap.cashback.length, 1);
  assert.equal(snap.cashback[0].spent_amount, cbView.spent_amount);
  assert.equal(snap.debts.length, 1);
  assert.equal(snap.debts[0].net_debt, thaoView.net_debt);
});

test("SQLite EXPLAIN QUERY PLAN uses composite indexes on transactions (no full SCAN)", () => {
  const { db } = seedParityFixture();
  const acctPlan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT account_id, SUM(amount) FROM transactions
    WHERE status = 'posted' AND account_id IN ('card-vib-root') AND COALESCE(not_calculate_balance, 0) = 0
    GROUP BY account_id
  `).all().map((r) => r.detail).join(" | ");
  const personPlan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT person_id, SUM(amount) FROM transactions
    WHERE status = 'posted' AND person_id IN ('p-thao') AND cancelled_at IS NULL
    GROUP BY person_id
  `).all().map((r) => r.detail).join(" | ");

  assert.match(acctPlan, /USING INDEX idx_txn_status_account/i);
  assert.match(personPlan, /USING INDEX idx_txn_status_person/i);
});

test("applyPerfIndexesMigration is idempotent and applies all indexes and view", async () => {
  const { db } = seedParityFixture();
  const events = [];
  const options = {
    env: { TURSO_DATABASE_URL: "libsql://fixture.invalid", TURSO_AUTH_TOKEN: "fixture" },
    clientFactory: () => ({
      execute: async ({ sql }) => { db.exec(sql); return { rows: [] }; },
      close: () => {},
    }),
    logger: { log: (e) => events.push(JSON.parse(e)), error: (e) => events.push(JSON.parse(e)) },
  };
  assert.equal(await applyPerfIndexesMigration(options), true);
  assert.equal(await applyPerfIndexesMigration(options), true);
  assert.equal(events.length, 2);
  assert.equal(events[0].status, "ok");
  assert.equal(events[1].status, "ok");
});
