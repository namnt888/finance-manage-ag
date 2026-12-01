import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { installFetchRecorder } from "./helpers/network.mjs";
import { createLedgerService } from "../src/ledger/service.mjs";
import { runIdempotent } from "../src/analytics/index.mjs";
import { syncPersonSheet } from "../src/infrastructure/gas.mjs";
import { executeSqlTransaction, queryNeon, queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { getTursoClient, resetTursoClient } from "../src/infrastructure/database/turso.mjs";
import { runSubmissionPipeline } from "../src/submission_pipeline.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const single = "submit_finance_transaction", batch = "submit_finance_transactions_batch";
const account = "f1000000-0000-4000-8000-000000000001", target = "f1000000-0000-4000-8000-000000000008";
const txn = "e1000000-0000-4000-8000-000000000001";
const sample = { type: "expense", amount: 17, category_name: "Uncategorized", account_name: "VIB", notes: "fixture", occurred_at: "2026-01-01" };
const transfer = { ...sample, type: "transfer", target_account_name: "TPBank", category_name: "Internal Transfer" };

function fixture(t) {
  const db = createSchemaDatabase([seed, `INSERT INTO categories(id,name) VALUES ('xfer','Internal Transfer');
    INSERT INTO accounts(id,name,parent_id,type) VALUES ('pocket','Pot','${account}','savings');
    INSERT INTO shops(id,name) VALUES ('shop','Shop');
    INSERT INTO people(id,name) VALUES ('p','Person');
    INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES ('g','p','people_sync','https://approved.fixture/sync');`]);
  const DB = createD1Binding(db), env = { DB_BACKEND: "d1", DB };
  const network = installFetchRecorder([{ match: c => c.host.endsWith(".fixture"), respond: () => Response.json({ ok: true }) }]);
  t.after(() => { db.close(); network.restore(); });
  const service = createLedgerService({
    queryPrimary, queryNeon, executeSqlTransaction, runIdempotent, runSubmissionPipeline,
    syncPersonSheet: (...args) => syncPersonSheet({ queryPrimary, parseJsonObject: () => ({}) }, ...args),
    gasSyncTimeoutMs: () => 1000, getDbBackend: () => "d1",
    normalizeOccurredAt: s => s, foldVietnameseText: s => String(s).toLowerCase(), uuid: () => crypto.randomUUID(),
    clock: { todayVietnam: () => "2026-01-01", now: () => 1 },
  });
  return {
    db, DB, network, env, service,
    run: (op, args) => service.executeOperation(env, op, { ...args, confirm: true }),
    plan: async args => (await service.prepareBoundSubmit(env, args)).plan,
    count: () => db.prepare("SELECT COUNT(*) n FROM transactions").get().n,
    claim: key => db.prepare("SELECT state FROM finance_idempotency WHERE idempotency_key=?").get(key)?.state,
  };
}

test("legacy yield plans cannot commit but completed signed requests still replay", async t => {
  const f = fixture(t);
  const args = { ...transfer, idempotency_key: "phase8y-signed-replay", confirm: true };
  const plan = await f.plan(args);
  const receipt = await f.service.submitBound(f.env, args, plan);
  const legacyPlan = { ...plan, preparation_version: undefined, legs: [{ ...plan.legs[0], kind: "yield_out" }] };
  const replay = await f.service.submitBound(f.env, args, legacyPlan);
  assert.equal(replay.id, receipt.id);
  assert.equal(replay.idempotent_replay, true);

  const newArgs = { ...transfer, idempotency_key: "phase8y-signed-uncommitted", confirm: true };
  const newPlan = await f.plan(newArgs);
  const oldPlan = { ...newPlan, preparation_version: undefined, legs: [{ ...newPlan.legs[0], kind: "yield_in" }] };
  const count = f.count();
  await assert.rejects(f.service.submitBound(f.env, newArgs, oldPlan), /old yield workflow/);
  assert.equal(f.count(), count);
  assert.equal(f.claim(newArgs.idempotency_key), undefined);
});

test("non-yield child account retains its existing signed expense workflow", async t => {
  const f = fixture(t);
  f.db.prepare("INSERT INTO accounts(id,name,parent_id,type) VALUES ('investment-child','Investment child',?,'investment')").run(account);
  const args = { ...sample, account_name: "Investment child", idempotency_key: "phase8y-non-yield", confirm: true };
  const plan = await f.plan(args);
  assert.equal(plan.legs.length, 3);
  const before = f.count();
  const receipt = await f.service.submitBound(f.env, args, plan);
  assert.ok(receipt.id);
  assert.equal(f.count(), before + 3);
});

for (const mixed of [false, true]) {
  test(`transaction-local duplicate receipt survives deletion immediately after ${mixed ? "mixed batch" : "single"} commit`, async t => {
    const f = fixture(t);
    const original = await f.run(single, transfer);
    const actual = f.DB.batch.bind(f.DB);
    f.DB.batch = async statements => {
      const results = await actual(statements);
      f.db.prepare("DELETE FROM transactions WHERE id IN (?,?)").run(original.id, original.paired_transaction_id);
      return results;
    };
    const op = mixed ? batch : single, key = "capture-key";
    const other = { ...sample, notes: "new expense" };
    const args = { ...(mixed ? { transactions: [other, transfer, other] } : transfer), idempotency_key: key };
    const receipt = await f.run(op, args);
    const duplicate = mixed ? receipt.results[1].transaction : receipt;
    assert.equal(duplicate.id, original.id);
    assert.equal(duplicate.paired_transaction_id, original.paired_transaction_id);
    assert.equal(duplicate.original_transaction.id, original.id);
    if (mixed) {
      assert.deepEqual([receipt.inserted_count, receipt.duplicate_skipped_count], [1, 2]);
      assert.equal(receipt.results[0].transaction.id, receipt.results[2].transaction.id);
    }
    assert.equal(f.claim(key), "completed");
    const log = f.DB.log.length;
    assert.deepEqual(await f.run(op, args), { ...receipt, idempotent_replay: true });
    assert.ok(!f.DB.log.slice(log).some(r => r.write));
  });
}

const mutations = [
  [single, sample, "INSERT"],
  [batch, { transactions: [sample, { ...sample, notes: "second" }] }, "INSERT"],
  ["update_finance_transaction", { txn_id: txn, changes: { amount: 417 } }, "UPDATE"],
  ["delete_finance_transaction", { txn_id: txn }, "DELETE"],
  ["delete_finance_transaction", { txn_ids: [txn] }, "DELETE"],
];

test("partial receipt acknowledgement after a mixed commit cannot release the batch key", async t => {
  const f = fixture(t), key = "incomplete-receipt";
  const actual = f.DB.batch.bind(f.DB);
  f.DB.batch = async statements => {
    const results = await actual(statements);
    // Transport lost the original ID of the second (skipped) item; do not manufacture it.
    results[statements.findLastIndex(s => s.sql.includes("AS captured_pair"))].results = [];
    return results;
  };
  const args = { transactions: [sample, sample], idempotency_key: key }, before = f.count();
  await assert.rejects(f.run(batch, args), { code: "WRITE_OUTCOME_UNKNOWN" });
  assert.equal(f.count(), before + 1);
  assert.equal(f.claim(key), "processing");
  await assert.rejects(f.run(batch, args), { code: "IDEMPOTENCY_IN_PROGRESS" });
});

for (const [op, payload, verb] of mutations) {
  test(`${op} (${Object.keys(payload)[0]}): lost acknowledgement holds claim; retry cannot issue DML`, async t => {
    const f = fixture(t);
    const dml = new RegExp(`\\b${verb}\\s+(?:INTO\\s+|FROM\\s+)?transactions\\b`, "i");
    const actualBatch = f.DB.batch.bind(f.DB), actualPrepare = f.DB.prepare.bind(f.DB);
    let lost = 0;
    function dropAck() { lost++; throw new Error("connection closed after fixture commit"); }
    f.DB.batch = async statements => {
      const ack = await actualBatch(statements);
      if (statements.some(s => dml.test(s.sql))) dropAck();
      return ack;
    };
    f.DB.prepare = sql => {
      const stmt = actualPrepare(sql);
      if (!dml.test(sql)) return stmt;
      const bind = stmt.bind;
      stmt.bind = (...args) => {
        const s = bind(...args), all = s.all;
        s.all = async () => { await all(); dropAck(); };
        return s;
      };
      return stmt;
    };
    const key = "lost-ack-key", args = { ...payload, idempotency_key: key }, before = f.count();
    await assert.rejects(f.run(op, args), { code: "WRITE_OUTCOME_UNKNOWN" });
    assert.equal(f.claim(key), "processing");
    if (verb === "UPDATE") assert.equal(f.db.prepare("SELECT amount FROM transactions WHERE id=?").get(txn).amount, 417);
    else assert.equal(f.count() - before, verb === "DELETE" ? -1 : op === batch ? 2 : 1);
    const log = f.DB.log.length;
    await assert.rejects(f.run(op, args), { code: "IDEMPOTENCY_IN_PROGRESS" });
    assert.ok(!f.DB.log.slice(log).some(r => r.write));
    assert.equal(lost, 1);
  });

  test(`${op} (${Object.keys(payload)[0]}): proven database rejection releases processing claim`, async t => {
    const f = fixture(t), key = "rejected-write", args = { ...payload, idempotency_key: key };
    f.db.exec(`CREATE TRIGGER deny BEFORE ${verb} ON transactions BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END`);
    const count = f.count();
    await assert.rejects(f.run(op, args), /fixture rejection/);
    assert.equal(f.count(), count);
    assert.equal(f.claim(key), undefined);
    f.db.exec("DROP TRIGGER deny");
    assert.equal((await f.run(op, args)).idempotent_replay, false);
    assert.equal(f.claim(key), "completed");
  });
}

test("driver dispatch distinguishes libSQL rejection, lost acknowledgement, and preparation failure (no network)", async t => {
  const f = fixture(t);
  const env = { DB_BACKEND: "turso", TURSO_DATABASE_URL: "http://unused.invalid", TURSO_AUTH_TOKEN: "fixture" };
  t.after(resetTursoClient);
  for (const multi of [false, true]) {
    const send = () => multi ? executeSqlTransaction(env, [{ sql: "DELETE FROM transactions" }])
      : queryPrimary(env, "UPDATE transactions SET notes='edited' RETURNING id");
    for (const code of ["SQLITE_CONSTRAINT_UNIQUE", "SQL_INPUT_ERROR", "HRANA_PROTO_ERROR"]) {
      getTursoClient(env)[multi ? "batch" : "execute"] = async () => { throw Object.assign(new Error("server response"), { code }); };
      const key = `driver-${multi}-${code}`;
      await assert.rejects(runIdempotent(queryNeon, f.env, "fixture", { idempotency_key: key }, send));
      assert.equal(f.claim(key), code === "HRANA_PROTO_ERROR" ? "processing" : undefined);
    }
  }
  await assert.rejects(f.run(single, { ...sample, account_name: "missing", idempotency_key: "invalid-plan" }), /not found/);
  assert.equal(f.claim("invalid-plan"), undefined);
  assert.equal(f.network.calls.length, 0);
});

test("removed legacy Postgres backend fails closed and releases idempotency claim", async t => {
  const f = fixture(t), env = { DB_BACKEND: "postgres" };
  const key = "postgres-removed";
  await assert.rejects(
    runIdempotent(queryNeon, f.env, "fixture", { idempotency_key: key }, () =>
      queryNeon(env, "UPDATE transactions SET notes='edit' RETURNING id")),
    /UNSUPPORTED_DATABASE_BACKEND/,
  );
  assert.equal(f.claim(key), undefined);
});

for (const [description, table, id, item] of [
  ["source", "accounts", account, transfer], ["target", "accounts", target, transfer],
  ["person", "people", "p", { ...transfer, person_name: "Person" }],
  ["shop", "shops", "shop", { ...sample, shop_source: "Shop" }],
  ["category", "categories", "650df87e-4c0a-447a-b7a9-34d258862a51", sample],
  ["yield category", "categories", "xfer", { ...sample, account_name: "Pot", type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" }],
  ["yield pocket", "accounts", "pocket", { ...sample, account_name: "Pot", type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" }],
  ["yield parent", "accounts", account, { ...sample, account_name: "Pot", type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" }],
]) {
  test(`missing frozen ${description} aborts all legs and releases claim`, async t => {
    const f = fixture(t), key = "frozen-reference";
    const preceding = { ...sample, account_name: "Vcb Salad", category_name: "Credit Pay" };
    const args = { ...item, idempotency_key: key, confirm: true };
    const plan = await f.plan(args), first = await f.plan(preceding);
    const actualBatch = f.DB.batch.bind(f.DB);
    f.DB.batch = async statements => {
      // Last-moment deletion after *any* application-level existence check.
      f.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
      return actualBatch(statements);
    };
    const count = f.count();
    await assert.rejects(f.service.submitBound(f.env, args, plan), /FROZEN_REFERENCE_MISSING/);
    assert.equal(f.count(), count);
    assert.equal(f.claim(key), undefined);
    await assert.rejects(f.service.submitBoundBatch(f.env, { confirm: true, transactions: [preceding, item],
      idempotency_key: key }, [first, plan]), /FROZEN_REFERENCE_MISSING/);
    assert.equal(f.count(), count);
    assert.equal(f.claim(key), undefined);
    assert.equal(f.network.calls.length, 0);
  });
}

test("bound batch uses reviewed IDs for receipt attachment, account/debt rollups and one GAS per person/cycle", async t => {
  const f = fixture(t), trx = { ...transfer, person_name: "Person", debt_cycle_tag: "2026-01" };
  const expense = { ...sample, notes: "withdraw", person_name: "Person", debt_cycle_tag: "2026-01", account_name: "Pot",
    type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" };
  const unknown = { ...sample, notes: "unresolved", person_name: "Unknown" };
  const items = [trx, expense, unknown], plans = await Promise.all(items.map(f.plan));
  f.db.exec(`UPDATE accounts SET name=name || ' renamed' WHERE id IN ('${account}','${target}','pocket');
    INSERT INTO accounts(id,type,name) VALUES ('other','bank','VIB'),('other-t','bank','TPBank'),('other-p','savings','Pot');
    UPDATE people SET name='Renamed' WHERE id='p';
    INSERT INTO people(id,name) VALUES ('other','Person'),('new','Unknown');
    INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES
      ('bad','other','people_sync','https://wrong.fixture/sync'),('bad2','new','people_sync','https://wrong.fixture/sync');`);
  const receipt = await f.service.submitBoundBatch(f.env, { confirm: true, transactions: items, idempotency_key: "rename-batch" }, plans);
  const [a, b, c] = receipt.results.map(r => r.transaction);
  assert.deepEqual([a.updated_account.account_id, a.updated_target_account.account_id, b.updated_account.account_id], [account, target, "pocket"]);
  assert.deepEqual(new Set(receipt.updated_accounts.map(r => r.account_id)), new Set([account, target, "pocket"]));
  assert.deepEqual([a.updated_debt.person_id, b.updated_debt.person_id, c.updated_debt], ["p", "p", null]);
  assert.equal(receipt.updated_debts.length, 1);
  assert.deepEqual(f.network.calls.map(c => c.host), ["approved.fixture"]);
});

test("server batch fence surrounds receipt capture and writes in one transaction, including rollback on late rejection", async t => {
  const f = fixture(t);
  f.db.exec("CREATE TABLE fixture_fence(id TEXT PRIMARY KEY, step TEXT NOT NULL)");
  const args = { confirm: true, transactions: [sample, sample], idempotency_key: "fenced-batch" };
  const plans = await Promise.all(args.transactions.map(f.plan));
  const before = [{ sql: "INSERT INTO fixture_fence VALUES ('f', 'before')" }];
  const after = [{ sql: "UPDATE fixture_fence SET step='after' WHERE EXISTS (SELECT 1 FROM transactions WHERE id=$1)", params: [plans[0].result.id] }];
  const count = f.count();
  await assert.rejects(f.service.submitBoundBatch(f.env, args, plans, { before, after: [...after, ...before] }), /UNIQUE/);
  assert.equal(f.count(), count);
  assert.deepEqual(f.db.prepare("SELECT step FROM fixture_fence").all(), []);
  assert.equal(f.claim(args.idempotency_key), undefined);
  const receipt = await f.service.submitBoundBatch(f.env, args, plans, { before, after });
  assert.equal(f.db.prepare("SELECT step FROM fixture_fence").get().step, "after");
  assert.deepEqual(receipt.results.map(r => [r.transaction.id, r.transaction.inserted]), [[plans[0].result.id, true], [plans[0].result.id, false]]);
});
