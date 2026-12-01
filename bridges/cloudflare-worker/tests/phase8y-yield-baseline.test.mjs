import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { installFetchRecorder } from "./helpers/network.mjs";
import { callTool, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";
import { unpackPrepared } from "../src/ledger/prepare.mjs";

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
  return {
    db,
    call: (args) => callTool(worker, env, "submit_finance_transaction", args),
    read: (name, args = {}) => callTool(worker, env, name, args),
  };
}

function balance(db, id) {
  return db.prepare("SELECT own_balance, available_balance FROM v_account_available_balance WHERE account_id=?").get(id);
}

test("yield identity is consistent across context, accounts, and filtered and unfiltered snapshots", async (t) => {
  const { read } = await fixture(t);
  const [context, admin, filtered, all] = await Promise.all([
    read("get_finance_context"),
    read("get_finance_accounts", { account_name: "Fixture pocket" }),
    read("get_finance_snapshot", { account_name: "Fixture pocket" }),
    read("get_finance_snapshot"),
  ]);
  assert.equal(context.accounts.find((row) => row.account_name === "Fixture pocket").is_yield_pocket, true);
  assert.equal(context.accounts.find((row) => row.account_name === "VIB").is_yield_pocket, false);
  assert.match(context.conventions.yield_withdraw, /transfer/);
  assert.equal(admin.accounts.find((row) => row.id === pocket).is_yield_pocket, true);
  assert.equal(filtered.balances.find((row) => row.account_id === pocket).is_yield_pocket, true);
  assert.equal(all.balances.find((row) => row.account_id === pocket).is_yield_pocket, true);
  assert.equal(all.balances.find((row) => row.account_id === bank).is_yield_pocket, false);
});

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
  const { db } = await fixture(t);
  const before = balance(db, bank).available_balance;
  const expenseId = "e8000000-0000-4000-8000-000000000002";
  const insert = db.prepare(`INSERT INTO transactions
    (id, type, amount, account_id, category_id, status, occurred_at, idempotency_key)
    VALUES (?, ?, 125, ?, (SELECT id FROM categories WHERE name=?), 'posted', '2026-06-01T10:00:00Z', ?)`);
  insert.run("e8000000-0000-4000-8000-000000000003", "expense", pocket, "Internal Transfer", "phase8y-real-expense:yield-out");
  insert.run("e8000000-0000-4000-8000-000000000004", "income", bank, "Internal Transfer", "phase8y-real-expense:yield-in");
  insert.run(expenseId, "expense", bank, "Uncategorized", "phase8y-real-expense");
  const rows = db.prepare(`SELECT t.id, t.type, t.account_id, c.name AS category
    FROM transactions t JOIN categories c ON c.id=t.category_id
    WHERE t.id=? OR t.idempotency_key IN (?,?)`).all(
    expenseId, "phase8y-real-expense:yield-out", "phase8y-real-expense:yield-in",
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find((row) => row.id === expenseId).category, "Uncategorized");
  assert.equal(balance(db, bank).available_balance, before - 125);
  db.exec("SAVEPOINT proof");
  db.prepare("DELETE FROM transactions WHERE id=?").run(expenseId);
  assert.equal(balance(db, bank).available_balance, before);
  db.exec("ROLLBACK TO proof; RELEASE proof");
  assert.equal(balance(db, bank).available_balance, before - 125);
});

test("pocket expense must be preceded by an explicit transfer and leaves the ledger unchanged", async (t) => {
  const { db, call } = await fixture(t);
  const before = stateFingerprint(db);
  await assert.rejects(call({
    account_name: "Fixture pocket", type: "expense", category_name: "Uncategorized",
    amount: 125, notes: "external expense fixture", occurred_at: "2026-06-01T10:00:00Z",
    idempotency_key: "phase8y-real-expense", confirm: false,
  }), /Transfer from the yield pocket/);
  assert.equal(stateFingerprint(db), before);
});

test("withdrawal and real external expense are reviewed separately without changing family balance twice", async (t) => {
  const { db, call } = await fixture(t);
  const familyBefore = balance(db, bank).available_balance;
  const withdrawal = {
    account_name: "Fixture pocket", target_account_name: "VIB", type: "transfer", category_name: "Internal Transfer",
    amount: 125, notes: "withdraw for purchase", occurred_at: "2026-06-01T10:00:00Z",
    idempotency_key: "phase8y-separate-withdrawal",
  };
  assert.equal((await call({ ...withdrawal, confirm: false })).ledger_insert_count, 2);
  await call({ ...withdrawal, confirm: true });
  assert.equal(balance(db, bank).available_balance, familyBefore);
  const expense = {
    account_name: "VIB", type: "expense", category_name: "Uncategorized",
    amount: 125, notes: "actual purchase", occurred_at: "2026-06-01T10:00:01Z",
    idempotency_key: "phase8y-separate-purchase",
  };
  assert.equal((await call({ ...expense, confirm: false })).ledger_insert_count, 1);
  await call({ ...expense, confirm: true });
  assert.equal(balance(db, bank).available_balance, familyBefore - 125);
});

test("confirmed interest income retains its explicit subtype for reporting", async (t) => {
  const { db, call } = await fixture(t);
  const request = {
    account_name: "Fixture pocket", type: "income", subtype: "interest", category_name: "Uncategorized",
    amount: 25, notes: "interest fixture", occurred_at: "2026-06-01T10:00:00Z",
    idempotency_key: "phase8y-interest-fixture",
  };
  assert.equal((await call({ ...request, confirm: false })).ledger_insert_count, 1);
  const receipt = await call({ ...request, confirm: true });
  assert.equal(db.prepare("SELECT subtype FROM transactions WHERE id=?").get(receipt.id).subtype, "interest");
});

test("old signed yield-helper previews cannot be committed", () => {
  for (const kind of ["yield_out", "yield_in"]) {
    assert.throws(() => unpackPrepared({ legs: [{ kind, params: [] }] }), /old yield workflow/);
  }
});
