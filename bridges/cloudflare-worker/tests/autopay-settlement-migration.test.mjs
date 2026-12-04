import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateSettlementStage } from "../scripts/apply_autopay_settlement_stage.mjs";

test("settlement schema migration previews, applies idempotently and does not backfill ledger rows", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE transactions (id TEXT PRIMARY KEY, amount REAL, final_price REAL); CREATE TABLE transaction_audit_log (id TEXT PRIMARY KEY, operation TEXT, transaction_id TEXT, before_json TEXT, after_json TEXT); INSERT INTO transactions VALUES ('old', 123, 121)");
  const client = {
    execute: async (sql) => ({ rows: db.prepare(sql).all() }),
    batch: async (statements) => {
      db.exec("BEGIN");
      try {
        for (const statement of statements) db.exec(statement.sql);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  assert.equal((await migrateSettlementStage(client)).missing_columns.length, 3);
  assert.equal(db.prepare("PRAGMA table_info(transactions)").all().length, 3);
  assert.equal((await migrateSettlementStage(client, { apply: true })).missing_columns.length, 3);
  assert.equal((await migrateSettlementStage(client, { apply: true })).missing_columns.length, 0);
  const row = db.prepare("SELECT amount, final_price, settlement_stage, confirmed_paid_at, settlement_ref FROM transactions").get();
  assert.deepEqual({ ...row }, { amount: 123, final_price: 121, settlement_stage: "none", confirmed_paid_at: null, settlement_ref: null });
  assert.throws(() => db.exec("UPDATE transactions SET settlement_stage='invalid'"));
  db.close();
});
