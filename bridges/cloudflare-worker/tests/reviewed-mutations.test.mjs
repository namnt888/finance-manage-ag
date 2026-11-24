import assert from "node:assert/strict";
import { test } from "node:test";
import { createSchemaDatabase, createD1Binding } from "./helpers/d1.mjs";
import { createLedgerService } from "../src/ledger/service.mjs";
import { createTelegramApprovals } from "../src/telegram/approvals.mjs";
import { queryPrimary, executeSqlTransaction } from "../src/infrastructure/database/repository.mjs";
import { runSubmissionPipeline } from "../src/submission_pipeline.mjs";
import { runIdempotent, validateWriteArgs } from "../src/analytics/index.mjs";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";

function fixture(t) {
  const db = createSchemaDatabase();
  t.after(() => db.close());
  const DB = createD1Binding(db);
  const env = { DB, DB_BACKEND: "d1", TELEGRAM_WEBHOOK_SECRET: "fixture-only" };
  const ledger = createLedgerService({
    queryPrimary, executeSqlTransaction, queryNeon: () => assert.fail("must read primary"),
    getDbBackend: () => "d1", runIdempotent, runSubmissionPipeline, gasSyncTimeoutMs: () => 200,
    normalizeOccurredAt: (s) => s, foldVietnameseText: (s) => s.toLowerCase(),
    clock: { now: () => performance.now(), todayVietnam: () => "2026-06-01" },
    syncPersonSheet: () => assert.fail("unexpected sheet sync"),
  });
  const approvals = createTelegramApprovals({ ledger, queryPrimary, config, validate: (...args) => validateWriteArgs(queryPrimary, ...args) });
  async function issue(type, args) {
    const reviewed = await (type === "update_txn" ? ledger.previewUpdate : ledger.previewDelete)(env, args);
    const pending = await approvals.issue(env, 42, { type, args, reviewed });
    db.prepare("INSERT OR REPLACE INTO telegram_sessions(chat_id,pending_action) VALUES ('42',?)").run(JSON.stringify(pending));
    return approvals.inspect(env, 42, pending.id, type);
  }
  function insert({ id = crypto.randomUUID(), type = "expense", notes = "ordinary", key = null,
    account = null, from = null, at = "2026-06-01T10:00:00Z" } = {}) {
    db.prepare(`INSERT INTO transactions(id,amount,type,notes,idempotency_key,account_id,from_account_id,occurred_at)
      VALUES (?,123,?,?,?,?,?,?)`).run(id, type, notes, key, account, from, at);
    return id;
  }
  const state = () => db.prepare("SELECT * FROM transactions ORDER BY id").all();
  return { db, env, ledger, approvals, issue, insert, state, confirm: (p) => approvals.confirm(env, 42, p) };
}

for (const operation of ["update", "delete", "batch"]) {
  for (const race of ["row version", "group membership"]) {
    test(`${operation}: ${race} changes at DML, not at preflight`, async (t) => {
      const { db, env, insert, issue, confirm, state } = fixture(t);
      const root = insert();
      const other = insert();
      const helper = operation !== "update" && insert({ notes: `Rút A -> B [txn:${root}]` });
      const updating = operation === "update";
      const pending = await issue(updating ? "update_txn" : "delete_txn", updating
        ? { txn_id: root, changes: { amount: 456 } }
        : operation === "batch" ? { txn_ids: [root, other] } : { txn_id: root });
      let expected;
      const prepare = env.DB.prepare;
      env.DB.prepare = (sql) => {
        if (!expected && /^(UPDATE transactions SET|DELETE FROM transactions WHERE)/i.test(sql)) {
          if (race === "row version") {
            // The change is not a lock or a field in the public backup.
            db.prepare("UPDATE transactions SET raw_input='concurrent' WHERE id=?").run(helper || root);
          } else if (updating) {
            db.prepare(`INSERT INTO card_autopay_items(id,cycle_id,card_account_id,bank_out_txn_id,card_in_txn_id)
              VALUES ('i','c','card',?,?)`).run(other, root);
          } else {
            // Every reviewed UUID still exists. COUNT(id IN reviewed) alone would pass.
            // For the batch, detach (don't delete) the old helper and replace it: even the size is unchanged.
            if (operation === "batch") db.prepare("UPDATE transactions SET notes='detached' WHERE id=?").run(helper);
            insert({ notes: `Từ A chuyển sang [txn:${root}]` });
          }
          expected = state();
        }
        return prepare(sql);
      };
      await assert.rejects(confirm(pending), { code: "REVIEWED_MUTATION_CHANGED" });
      assert.ok(expected, "must reach the guarded SQL statement");
      assert.deepEqual(state(), expected);
      assert.equal(db.prepare("SELECT COUNT(*) n FROM finance_idempotency WHERE state='completed'").get().n, 0);
    });
  }
}

test("issuance requires the original server preview; signed versions survive session consumption", async (t) => {
  const { db, env, insert, ledger, approvals, confirm, issue } = fixture(t);
  const id = insert();
  const args = { txn_id: id, changes: { notes: "reviewed" } };
  const reviewed = await ledger.previewUpdate(env, args);
  await assert.rejects(approvals.issue(env, 42, { type: "update_txn", args, reviewed: structuredClone(reviewed), mutationReview: {} }));
  const pending = await issue("update_txn", args);
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    if (/^UPDATE telegram_sessions SET pending_action/i.test(sql)) {
      db.prepare("UPDATE transactions SET status='pending' WHERE id=?").run(id);
    }
    return prepare(sql);
  };
  await assert.rejects(confirm(pending), { code: "REVIEWED_MUTATION_CHANGED" });
  assert.deepEqual({ ...db.prepare("SELECT notes,status FROM transactions WHERE id=?").get(id) },
    { notes: "ordinary", status: "pending" });
});

test("stale hidden fields reject before consuming the approval; unchanged resolved edits use primary IDs", async (t) => {
  const { db, env, insert, confirm, issue } = fixture(t);
  const id = insert();
  db.exec("INSERT INTO accounts(id,name,type) VALUES ('old','Named','bank'),('new','Other','bank')");
  const args = { txn_id: id, changes: { account_name: "Named" } };
  const pending = await issue("update_txn", args);
  db.exec("UPDATE accounts SET name='Renamed' WHERE id='old'; UPDATE accounts SET name='Named' WHERE id='new'");
  const n = env.DB.log.length;
  await assert.rejects(confirm(pending));
  assert.ok(!env.DB.log.slice(n).some((q) => q.write));
  const next = await issue("update_txn", args);
  const out = await confirm(next);
  assert.equal(out.status, "updated");
  assert.equal(out.after.account_id, "new");
});

for (const kind of ["marker", "derived yield key", "reciprocal", "recorded AutoPay", "reparented legacy yield"]) {
  test(`${kind}: reject member-only writes; preserve statement receipts on full delete`, async (t) => {
    const { db, env, ledger, insert, state, issue, confirm } = fixture(t);
    const reciprocal = kind === "reciprocal";
    const legacy = kind === "reparented legacy yield";
    const root = insert({ key: "root-key", account: "a", from: reciprocal ? "b" : null,
      at: legacy ? "2026-06-01T10:00:01Z" : "2026-06-01T10:00:00Z" });
    const helper = insert({ type: "income", account: legacy ? "a" : "b", from: reciprocal ? "a" : null,
      notes: kind === "marker" ? `Từ A chuyển sang [txn:${root}]` : legacy ? "Từ Old %_pot chuyển sang (ordinary)" : "edited",
      key: kind === "derived yield key" ? "root-key:yield-in" : null });
    const ids = [root, helper];
    if (legacy) {
      db.exec("INSERT INTO accounts(id,name,type,parent_id) VALUES ('p','Renamed','savings','other-parent')");
      ids.push(insert({ account: "p", notes: "Rút Old %_pot -> Old parent (ordinary)" }));
    }
    if (kind === "recorded AutoPay") db.prepare(`INSERT INTO card_autopay_items
      (id,cycle_id,card_account_id,bank_out_txn_id,card_in_txn_id) VALUES ('i','c','b',?,?)`).run(root, helper);
    const other = insert();
    const before = state();
    const automatic = kind === "marker";
    for (const id of ids) {
      await assert.rejects(ledger.update(env, { txn_id: id, changes: { amount: 321 }, confirm: true }), /LINKED_TRANSACTION|LEGACY_YIELD/);
      if (automatic && id === root) continue;
      for (const selector of [{ txn_id: id }, { txn_ids: [other, id] }]) {
        await assert.rejects(ledger.executeOperation(env, "delete_finance_transaction", { ...selector, confirm: true }),
          /LINKED_TRANSACTION|LEGACY_YIELD/);
      }
    }
    assert.deepEqual(state(), before);
    if (kind === "recorded AutoPay") {
      await assert.rejects(ledger.deleteBatch(env, { txn_ids: ids, confirm: true }), /without reversing its paid statement/);
      assert.deepEqual(state(), before);
      return;
    }
    const out = await confirm(await issue("delete_txn", { txn_ids: automatic ? [root] : ids }));
    assert.equal(out.status, "deleted");
    assert.deepEqual([...out.deleted_ids].sort(), [...ids].sort());
    assert.deepEqual(state().map((r) => r.id), [other]);
  });
}
