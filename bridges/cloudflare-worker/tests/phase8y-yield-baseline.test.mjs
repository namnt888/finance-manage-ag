import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { installFetchRecorder } from "./helpers/network.mjs";
import { callTool, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const bank = "f1000000-0000-4000-8000-000000000001";
const pocket = "e8000000-0000-4000-8000-000000000001";

async function fixture(t) {
  const db = createSchemaDatabase([seed, `
    INSERT INTO categories(id, name, code) VALUES ('phase8y-internal', 'Internal Transfer', 'internal_transfer');
    INSERT INTO accounts(id, name, type, parent_id, initial_balance)
      VALUES ('${pocket}', 'Fixture pocket', 'savings', '${bank}', 1000);
  `]);
  const network = installFetchRecorder([]);
  t.after(() => { network.restore(); db.close(); });
  const worker = await loadWorker();
  const env = { DB: createD1Binding(db), DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN };
  return { db, call: (args) => callTool(worker, env, "submit_finance_transaction", args) };
}

function balance(db, id) {
  return db.prepare("SELECT own_balance, available_balance FROM v_account_available_balance WHERE account_id=?").get(id);
}

for (const [source, target] of [["VIB", "Fixture pocket"], ["Fixture pocket", "VIB"]]) {
  test(`bank-yield transfer ${source} to ${target} previews and commits one reciprocal pair`, async (t) => {
    const { db, call } = await fixture(t);
    const request = {
      account_name: source, target_account_name: target, type: "transfer", category_name: "Internal Transfer",
      amount: 125, notes: "phase8y transfer fixture", occurred_at: "2026-06-01T10:00:00Z",
      idempotency_key: `phase8y-${source === "VIB" ? "deposit" : "withdrawal"}`,
    };
    const before = stateFingerprint(db);
    const familyBefore = balance(db, bank).available_balance;
    const preview = await call({ ...request, confirm: false });
    assert.equal(preview.status, "confirmation_required");
    assert.equal(preview.ledger_insert_count, 2);
    assert.equal(stateFingerprint(db), before);

    const receipt = await call({ ...request, confirm: true });
    const rows = db.prepare(`SELECT t.id, t.type, t.account_id, t.from_account_id, t.amount, t.occurred_at,
      t.idempotency_key, c.name AS category FROM transactions t JOIN categories c ON c.id=t.category_id
      WHERE t.id IN (?,?) ORDER BY t.type`).all(receipt.id, receipt.paired_transaction_id);
    assert.equal(rows.length, 2);
    const outgoing = rows.find((row) => row.type === "expense");
    const incoming = rows.find((row) => row.type === "income");
    assert.ok(outgoing && incoming);
    assert.equal(outgoing.account_id, incoming.from_account_id);
    assert.equal(incoming.account_id, outgoing.from_account_id);
    assert.equal(outgoing.amount, incoming.amount);
    assert.equal(outgoing.occurred_at, incoming.occurred_at);
    assert.equal(outgoing.category, "Internal Transfer");
    assert.equal(incoming.category, "Internal Transfer");
    assert.equal(incoming.idempotency_key, `${outgoing.idempotency_key}:paired`);
    assert.equal(balance(db, bank).available_balance, familyBefore);
    const committed = stateFingerprint(db);
    const replay = await call({ ...request, confirm: true });
    assert.equal(replay.id, receipt.id);
    assert.equal(replay.paired_transaction_id, receipt.paired_transaction_id);
    assert.equal(stateFingerprint(db), committed);
  });
}

test("legacy yield expense includes a real external expense that cannot be removed as an extra transfer leg", async (t) => {
  const { db, call } = await fixture(t);
  const before = balance(db, bank).available_balance;
  const receipt = await call({
    account_name: "Fixture pocket", type: "expense", category_name: "Uncategorized",
    amount: 125, notes: "external expense fixture", occurred_at: "2026-06-01T10:00:00Z",
    idempotency_key: "phase8y-real-expense", confirm: true,
  });
  const rows = db.prepare(`SELECT t.id, t.type, t.account_id, c.name AS category
    FROM transactions t JOIN categories c ON c.id=t.category_id
    WHERE t.id=? OR t.idempotency_key IN (?,?)`).all(
    receipt.id, "phase8y-real-expense:yield-out", "phase8y-real-expense:yield-in",
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find((row) => row.id === receipt.id).category, "Uncategorized");
  assert.equal(balance(db, bank).available_balance, before - 125);
  db.exec("SAVEPOINT proof");
  db.prepare("DELETE FROM transactions WHERE id=?").run(receipt.id);
  assert.equal(balance(db, bank).available_balance, before);
  db.exec("ROLLBACK TO proof; RELEASE proof");
  assert.equal(balance(db, bank).available_balance, before - 125);
});
