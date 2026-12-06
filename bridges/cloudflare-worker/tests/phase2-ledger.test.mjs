/** Exercise the wired Worker with real SQLite rollback and no live services. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { callTool, httpRequest, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";
import { installFetchRecorder, telegramRoute } from "./helpers/network.mjs";
import { createLedgerService } from "../src/ledger/service.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const txnId = "e1000000-0000-4000-8000-000000000001";
const sample = { account_name: "VIB", category_name: "Uncategorized", type: "expense", amount: 123, notes: "phase2 fixture", occurred_at: "2026-06-01" };
const single = "submit_finance_transaction";
const batch = "submit_finance_transactions_batch";

test("Credit Pay defaults pending, requires reviewed confirmation, and preserves amount on confirmation", async (t) => {
  const { db, tool } = await fixture(t);
  const txn = { account_name: "VCB Visa Signature", category_name: "Credit Pay", type: "income", amount: 495000,
    notes: "settlement fixture", occurred_at: "2026-12-01T10:00:00+07:00", idempotency_key: "settlement-test-1" };
  await tool("upsert_card_autopay_batch", { cycle_month: "2026-12", account_name: txn.account_name, amount: txn.amount, confirm: true });
  const preview = await tool(single, { ...txn, confirm: false });
  assert.equal(preview.transaction.settlement_stage, "disbursed_pending_paid");
  await assert.rejects(() => tool(single, { ...txn, settlement_stage: "confirmed_paid", confirm: false }),
    /settlement_ref is required/);
  const receipt = await tool(single, { ...txn, confirm: true });
  assert.ok(receipt.id);
  const before = db.prepare("SELECT amount, final_price, settlement_stage, confirmed_paid_at FROM transactions WHERE id=?").get(receipt.id);
  assert.equal(before.settlement_stage, "disbursed_pending_paid");
  assert.equal(before.confirmed_paid_at, null);
  await assert.rejects(() => tool("update_finance_transaction", {
    txn_id: receipt.id, changes: { settlement_stage: "confirmed_paid" }, confirm: false,
  }), /settlement_ref is required/);
  await assert.rejects(() => tool("update_finance_transaction", {
    amount: txn.amount, account_name: txn.account_name,
    changes: { settlement_stage: "confirmed_paid", settlement_ref: "bank receipt" }, confirm: false,
  }), /exact transaction UUID/);
  const pendingCycle = await tool("get_card_autopay_cycles", { cycle_month: "2026-12", cluster_filter: txn.account_name });
  assert.equal(pendingCycle.clusters[0].status, "batch_ready");
  assert.equal(pendingCycle.clusters[0].cards[0].item_status, "disbursed_pending_paid");
  const duplicate = await tool(single, { ...txn, idempotency_key: "settlement-test-duplicate", settlement_stage: "confirmed_paid",
    settlement_ref: "bank receipt", confirm: true });
  assert.equal(duplicate.duplicate_skipped, true);
  assert.equal(duplicate.id, receipt.id);
  assert.equal(duplicate.settlement_stage, "disbursed_pending_paid");
  const changes = { settlement_stage: "confirmed_paid", settlement_ref: "bank receipt" };
  const updatePreview = await tool("update_finance_transaction", { txn_id: receipt.id, changes, confirm: false });
  assert.equal(updatePreview.after_preview.settlement_stage, "confirmed_paid");
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(receipt.id).settlement_stage, "disbursed_pending_paid");
  const updated = await tool("update_finance_transaction", { txn_id: receipt.id, changes, confirm: true, idempotency_key: "settlement-test-update" });
  assert.equal(updated.status, "updated");
  assert.equal(updated.txn_id, receipt.id);
  assert.ok(updated.updated_account);
  const after = db.prepare("SELECT amount, final_price, settlement_stage, confirmed_paid_at, settlement_ref FROM transactions WHERE id=?").get(receipt.id);
  assert.equal(after.amount, before.amount);
  assert.equal(after.final_price, before.final_price);
  assert.equal(after.settlement_stage, "confirmed_paid");
  assert.ok(after.confirmed_paid_at);
  assert.equal(after.settlement_ref, "bank receipt");
  const confirmedCycle = await tool("get_card_autopay_cycles", { cycle_month: "2026-12", cluster_filter: txn.account_name });
  assert.equal(confirmedCycle.clusters[0].status, "completed");
  assert.equal(confirmedCycle.clusters[0].cards[0].confirmed_paid_amount, txn.amount);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE notes=?").get(txn.notes).n, 1);
  const audit = db.prepare("SELECT before_json, after_json FROM transaction_audit_log WHERE transaction_id=? AND operation='update' AND json_extract(after_json, '$.settlement_stage') IS NOT NULL").get(receipt.id);
  assert.equal(JSON.parse(audit.before_json).settlement_stage, "disbursed_pending_paid");
  assert.equal(JSON.parse(audit.after_json).settlement_stage, "confirmed_paid");
  const replay = await tool("update_finance_transaction", { txn_id: receipt.id, changes, confirm: true, idempotency_key: "settlement-test-update" });
  assert.equal(replay.status, "updated");
  assert.equal(db.prepare("SELECT confirmed_paid_at FROM transactions WHERE id=?").get(receipt.id).confirmed_paid_at, after.confirmed_paid_at);
  await assert.rejects(() => tool("update_finance_transaction", { txn_id: receipt.id, changes: { settlement_stage: "disbursed_pending_paid" }, confirm: true }));
  await assert.rejects(() => tool("update_finance_transaction", { txn_id: txnId, changes, confirm: true }));
  await assert.rejects(() => tool("update_finance_transaction", { txn_id: receipt.id, changes: { ...changes, amount: 1 }, confirm: true }));
});

test("legacy none settlement requires exact UUID, then pending and evidenced confirmed previews", async (t) => {
  const { db, tool } = await fixture(t);
  const id = "e2000000-0000-4000-8000-000000000001";
  await tool("upsert_card_autopay_batch", {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 250000, confirm: true,
  });
  db.prepare(`INSERT INTO transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status)
    VALUES (?, 250000, 250000, 'income', 'f1000000-0000-4000-8000-000000000007',
      (SELECT id FROM categories WHERE name='Credit Pay'), '2026-12-15T10:00:00+07:00', 'legacy settlement', 'posted')`).run(id);
  const sameAmountId = "e2000000-0000-4000-8000-000000000002";
  db.prepare(`INSERT INTO transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status)
    VALUES (?, 250000, 250000, 'income', 'f1000000-0000-4000-8000-000000000007',
      (SELECT id FROM categories WHERE name='Credit Pay'), '2026-12-15T11:00:00+07:00', 'same amount but separate payment', 'posted')`).run(sameAmountId);
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(id).settlement_stage, "none");
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(sameAmountId).settlement_stage, "none");

  const pendingChanges = { settlement_stage: "disbursed_pending_paid" };
  await assert.rejects(() => tool("update_finance_transaction", {
    amount: 250000, changes: pendingChanges, confirm: false,
  }), /exact transaction UUID/);
  const pendingPreview = await tool("update_finance_transaction", {
    txn_id: id, changes: pendingChanges, confirm: false,
  });
  assert.equal(pendingPreview.after_preview.settlement_stage, "disbursed_pending_paid");
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(id).settlement_stage, "none");
  const pendingWrite = await tool("update_finance_transaction", {
    txn_id: id, changes: pendingChanges, confirm: true, idempotency_key: "legacy-pending-stage",
  });
  assert.equal(pendingWrite.txn_id, id);
  const pendingCycle = await tool("get_card_autopay_cycles", { cycle_month: "2026-12", cluster_filter: "VCB Visa Signature" });
  assert.equal(pendingCycle.clusters[0].status, "batch_ready");
  assert.equal(pendingCycle.clusters[0].cards[0].item_status, "disbursed_pending_paid");

  const confirmedChanges = { settlement_stage: "confirmed_paid", settlement_ref: "statement receipt SR-1" };
  const confirmedPreview = await tool("update_finance_transaction", {
    txn_id: id, changes: confirmedChanges, confirm: false,
  });
  assert.equal(confirmedPreview.after_preview.settlement_stage, "confirmed_paid");
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(id).settlement_stage, "disbursed_pending_paid");
  const countBefore = db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  const confirmedWrite = await tool("update_finance_transaction", {
    txn_id: id, changes: confirmedChanges, confirm: true, idempotency_key: "legacy-confirmed-stage",
  });
  assert.equal(confirmedWrite.txn_id, id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, countBefore);
  const txn = db.prepare("SELECT settlement_stage, settlement_ref FROM transactions WHERE id=?").get(id);
  assert.equal(txn.settlement_stage, "confirmed_paid");
  assert.equal(txn.settlement_ref, "statement receipt SR-1");
  const confirmedCycle = await tool("get_card_autopay_cycles", { cycle_month: "2026-12", cluster_filter: "VCB Visa Signature" });
  assert.equal(confirmedCycle.clusters[0].status, "completed");
  assert.equal(confirmedCycle.clusters[0].cards[0].item_status, "paid");
  assert.equal(confirmedCycle.clusters[0].cards[0].confirmed_paid_amount, 250000);
  assert.equal(confirmedCycle.clusters[0].cards[0].unclassified_income_amount, 250000);
  assert.equal(db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(sameAmountId).settlement_stage, "none");
  const audit = db.prepare(`SELECT COUNT(*) AS n FROM transaction_audit_log
    WHERE transaction_id=? AND operation='update'`).get(id).n;
  assert.ok(audit >= 2);
});

async function fixture(t, routes = []) {
  const db = createSchemaDatabase([seed, `
    INSERT INTO categories (id, name, code) VALUES ('int', 'Internal Transfer', 'internal_transfer');
    INSERT INTO accounts (id, name, type, parent_id) VALUES ('pocket', 'Fixture pocket','savings','f1000000-0000-4000-8000-000000000001');
  `]);
  const DB = createD1Binding(db);
  const env = { DB, DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN, TELEGRAM_BOT_TOKEN: "fixture", MISTRAL_API_KEY: "fixture",
    TELEGRAM_CHAT_ID: "424242", TELEGRAM_WEBHOOK_SECRET: "fixture-webhook",
    SAMSUNG_DRAFT_SIGNING_KEY: crypto.randomUUID() };
  const network = installFetchRecorder(routes);
  t.after(() => { network.restore(); db.close(); });
  const worker = await loadWorker();
  return {
    db, DB, network, env,
    tool: (name, args, options) => callTool(worker, env, name, args, options),
    async post(path, body, status = 200, webhookSecret = "fixture-webhook") {
      const res = await httpRequest(worker, env, path, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN,
          ...(path === "/webhook/telegram" && webhookSecret ? { "X-Telegram-Bot-Api-Secret-Token": webhookSecret } : {}) }, body: JSON.stringify(body),
      });
      assert.equal(res.status, status, res.text);
      return path === "/webhook/telegram" ? res.text : JSON.parse(res.text);
    },
  };
}

test("all ledger commands preview without a key claim, DML or outbound side effect", async (t) => {
  const { db, DB, network, tool } = await fixture(t);
  const before = stateFingerprint(db);
  for (const [name, args] of [[single, sample], [batch, { transactions: [sample] }],
    ["update_finance_transaction", { txn_id: txnId, changes: { amount: 200 } }],
    ["delete_finance_transaction", { txn_id: txnId }], ["delete_finance_transaction", { txn_ids: [txnId] }]]) {
    for (const confirm of [undefined, false, "true", 1]) {
      const out = await tool(name, { ...args, idempotency_key: "phase2-preview", confirm });
      assert.equal(out.status, "confirmation_required", name);
    }
  }
  assert.equal(stateFingerprint(db), before);
  assert.ok(!DB.log.some((s) => s.write));
  assert.equal(network.calls.length, 0);
});

test("date changes require explicit cycle handling when stored tag provenance is unknown", async (t) => {
  const { db, tool } = await fixture(t);
  db.exec(`INSERT INTO people (id, name, label) VALUES ('cycle-person', 'Cycle Person', 'Cycle Person');
    UPDATE transactions SET occurred_at='2026-06-01T04:00:00.000Z', person_id='cycle-person',
      persisted_cycle_tag='2026-06', debt_cycle_tag='2026-05', is_sync_sheet=0 WHERE id='${txnId}';`);
  const changes = { occurred_at: "2026-07-01T01:00:00+07:00" };
  await assert.rejects(() => tool("update_finance_transaction", { txn_id: txnId, changes, confirm: false }), /provenance/i);
  await assert.rejects(() => tool("update_finance_transaction", { txn_id: txnId,
    changes: { ...changes, account_name: "VIB", persisted_cycle_tag: "2026-07" }, confirm: false }), /separately/i);
  await assert.rejects(() => tool("update_finance_transaction", { txn_id: txnId,
    changes: { occurred_at: "2026-02-30", cycle_update_mode: "recalculate" }, confirm: false }), /valid date/i);
  const preview = await tool("update_finance_transaction", { txn_id: txnId,
    changes: { ...changes, cycle_update_mode: "recalculate" }, confirm: false });
  assert.equal(preview.after_preview.persisted_cycle_tag, "2026-07");
  assert.equal(preview.after_preview.debt_cycle_tag, "2026-07");
  assert.equal(db.prepare("SELECT debt_cycle_tag FROM transactions WHERE id=?").get(txnId).debt_cycle_tag, "2026-05");
  const result = await tool("update_finance_transaction", { txn_id: txnId,
    changes: { ...changes, cycle_update_mode: "recalculate" }, confirm: true });
  assert.equal(result.status, "updated");
  assert.deepEqual({ ...db.prepare("SELECT persisted_cycle_tag, debt_cycle_tag FROM transactions WHERE id=?").get(txnId) },
    { persisted_cycle_tag: "2026-07", debt_cycle_tag: "2026-07" });
  const batchResult = await tool("update_finance_transaction", { updates: [{ txn_id: txnId,
    changes: { occurred_at: "2026-08-02", cycle_update_mode: "preserve" } }], confirm: true });
  assert.equal(batchResult.status, "updated");
  assert.deepEqual({ ...db.prepare("SELECT persisted_cycle_tag, debt_cycle_tag FROM transactions WHERE id=?").get(txnId) },
    { persisted_cycle_tag: "2026-07", debt_cycle_tag: "2026-07" });
  const rootPreview = await tool("update_finance_transaction", { txn_id: txnId,
    occurred_at: "2026-09-01", cycle_update_mode: "recalculate", confirm: false });
  assert.equal(rootPreview.after_preview.persisted_cycle_tag, "2026-09");
  assert.equal(rootPreview.after_preview.debt_cycle_tag, "2026-09");
});

test("batch date recalculation respects credit-card billing day and Vietnam timezone", async (t) => {
  const { db, tool } = await fixture(t);
  const id = "e1000000-0000-4000-8000-000000000099";
  db.prepare(`INSERT INTO transactions (id, account_id, type, amount, occurred_at, persisted_cycle_tag)
    VALUES (?, 'f1000000-0000-4000-8000-000000000007', 'expense', 1, '2026-06-18T17:00:00Z', '2026-06')`).run(id);
  const updates = [{ txn_id: id, changes: { occurred_at: "2026-06-20T00:00:00+07:00", cycle_update_mode: "recalculate" } }];
  const preview = await tool("update_finance_transaction", { updates, confirm: false });
  assert.equal(preview.items[0].after_preview.persisted_cycle_tag, "2026-07");
  await tool("update_finance_transaction", { updates, confirm: true });
  assert.equal(db.prepare("SELECT persisted_cycle_tag FROM transactions WHERE id=?").get(id).persisted_cycle_tag, "2026-07");
});

test("shop correction syncs committed data once; a failed FULL_SYNC can be explicitly repeated", async (t) => {
  const gasCalls = [];
  const { db, network, tool } = await fixture(t, [{
    match: ({ host }) => host === "gas.fixture",
    respond: (call) => {
      gasCalls.push(JSON.parse(call.body));
      return gasCalls.length === 1
        ? new Response("unavailable", { status: 503 })
        : Response.json({ success: true, action: "full_sync" });
    },
  }]);
  db.exec(`
    INSERT INTO people (id, name, label) VALUES ('sheet-person', 'Sheet Person', 'Sheet Person');
    INSERT INTO deploy_configs (id, person_id, type, sheet_url, spreadsheet_url)
      VALUES ('sheet-config', 'sheet-person', 'people_sync', 'https://gas.fixture/sync', 'https://sheet.fixture/doc');
    INSERT INTO shops (id, name) VALUES ('sheet-shop', 'Fixture shop');
    UPDATE transactions SET person_id='sheet-person', is_sync_sheet=NULL WHERE id='${txnId}';
    UPDATE transactions SET person_id='sheet-person', is_sync_sheet=0, persisted_cycle_tag='2026-11'
      WHERE id='e1000000-0000-4000-8000-000000000002';
  `);

  const update = await tool("update_finance_transaction", {
    txn_id: txnId,
    changes: { shop_name: "Fixture shop" },
    confirm: true,
  });
  assert.equal(update.status, "updated");
  assert.equal(update.sheet_sync[0].status, "error");
  assert.equal(gasCalls.length, 1, "the failed FULL_SYNC is not automatically retried");
  assert.equal(gasCalls[0].record.records[0].shop_source, "Fixture shop");

  const retry = await tool("sync_person_sheet", {
    person_name: "Sheet Person",
    cycle_tag: "2026-11",
    confirm: true,
  });
  assert.equal(retry.status, "ok");
  assert.equal(gasCalls.length, 2);
  assert.equal(gasCalls[1].record.records[0].shop_source, "Fixture shop");
  assert.equal(gasCalls[1].record.records.length, 1, "is_sync_sheet=false rows are excluded from the FULL_SYNC payload");
  assert.equal(network.calls.filter(({ host }) => host === "gas.fixture").length, 2);
});

test("Samsung provider failures return compact errors without provider content or ledger writes", async (t) => {
  let attempts = 0;
  const { db, DB, network, post } = await fixture(t, [{
    match: ({ host }) => host === "api.mistral.ai",
    respond: () => ++attempts === 1
      ? new Response("private provider body", { status: 503, headers: { "X-Private": "private provider header" } })
      : Response.json({ choices: [{ message: { content: "private provider body" } }] }),
  }]);
  const before = stateFingerprint(db);
  const response = await post("/webhook/samsung", { text: "fixture" }, 500);
  assert.deepEqual(response, { error: "Tất cả AI provider đều lỗi (mistral:503)." });
  assert.ok(!JSON.stringify(response).includes("private provider"));
  const invalid = await post("/webhook/samsung", { text: "fixture" }, 500);
  assert.deepEqual(invalid, { error: "Tất cả AI provider đều lỗi (mistral:invalid_json)." });
  assert.equal(stateFingerprint(db), before);
  assert.ok(!DB.log.some((entry) => entry.write));
  assert.equal(network.calls.length, 2);
});

for (const path of ["/api/submit-txn", "/webhook/samsung"]) {
  test(`${path}: only explicit request confirmation can produce a receipt`, async (t) => {
    // Parsed fields, even a model-generated confirm:true, are never authorization.
    const { db, DB, post, network } = await fixture(t, [{
      match: ({ host }) => host === "api.mistral.ai",
      respond: () => Response.json({ choices: [{ message: { content: JSON.stringify({ ...sample, confirm: true }) } }] }),
    }]);
    const before = stateFingerprint(db);
    const body = path === "/api/submit-txn" ? sample : { text: "fixture" };
    const receipt = (res) => res.result ?? res.inserted;
    let confirmation_token;
    for (const confirm of [undefined, false, "true", 1]) {
      const response = await post(path, { ...body, confirm });
      confirmation_token = response.confirmation_token;
      const out = receipt(response);
      assert.equal(out.status, "confirmation_required");
      assert.ok(!out.transaction.id);
    }
    assert.equal(stateFingerprint(db), before);
    assert.ok(!DB.log.some((s) => s.write));
    assert.ok(network.calls.every(({ host }) => host === "api.mistral.ai"));
    if (confirmation_token) await post(path, { ...body, confirm: true }, 400);
    const callsBeforeConfirm = network.calls.length;
    const out = receipt(await post(path, confirmation_token ? { confirmation_token, confirm: true } : { ...body, confirm: true }));
    assert.equal(network.calls.length, callsBeforeConfirm, "confirm must not parse again");
    assert.equal(db.prepare("SELECT notes FROM transactions WHERE id=?").get(out.id).notes, sample.notes);
  });
}

test("Samsung confirms only the signed preview and replays its stored receipt", async (t) => {
  const path = "/webhook/samsung";
  const reviewed = { ...sample, notes: "reviewed 123", shop_source: "Cà phê" };
  const { env, db, DB, network, post } = await fixture(t, [{
    match: ({ host }) => host === "api.mistral.ai",
    respond: () => Response.json({ choices: [{ message: { content: JSON.stringify(reviewed) } }] }),
  }]);
  const { parsed, confirmation_token } = await post(path, { text: "fixture" });
  assert.ok(confirmation_token);
  const before = stateFingerprint(db);
  const calls = network.calls.length;
  const sql = DB.log.length;
  const confirm = { confirm: true, confirmation_token };
  const reject = async (body, code) => assert.equal((await post(path, body, 400)).error_code, code);
  await reject({ confirm: true, parsed }, "INVALID_CONFIRMATION_TOKEN");
  await reject({ ...confirm, confirmation_token: "not-a-token" }, "INVALID_CONFIRMATION_TOKEN");
  await reject({ ...confirm, amount: 999999 }, "PREVIEW_MISMATCH");
  for (const change of [
    { amount: 999999, notes: "not what was reviewed" }, { notes: "different" }, { final_price: 1 },
    { account_id: "other" }, { account_name: "other" }, { target_account_name: "other" }, { to_account_id: "other" },
    { category: "other" }, { category_name: "other" }, { person_name: "other" }, { type: "income" }, { subtype: "lent" },
    { occurred_at: "2026-07-01" }, { persisted_cycle_tag: "2026-07" }, { debt_cycle_tag: "2026-07" },
    { shop_source: null }, { is_sync_sheet: false }, { cashback_share_percent: 5 }, { cashback_share_fixed: 20 },
    { idempotency_key: "different-key" },
  ]) {
    await reject({ ...confirm, parsed: { ...parsed, ...change } }, "PREVIEW_MISMATCH");
  }
  const secret = env.SAMSUNG_DRAFT_SIGNING_KEY;
  env.SAMSUNG_DRAFT_SIGNING_KEY = crypto.randomUUID();
  await reject(confirm, "INVALID_CONFIRMATION_TOKEN");
  delete env.SAMSUNG_DRAFT_SIGNING_KEY;
  assert.equal((await post(path, { text: "fixture" }, 503)).error_code, "DRAFT_SIGNING_UNAVAILABLE");
  env.SAMSUNG_DRAFT_SIGNING_KEY = secret;
  const clock = t.mock.method(Date, "now", () => new Date().getTime() + 300_001);
  await reject(confirm, "EXPIRED_CONFIRMATION_TOKEN");
  clock.mock.restore();
  assert.equal(DB.log.length, sql, "no SQL including no key claim");
  assert.equal(network.calls.length, calls, "no provider/GAS/Telegram traffic");
  assert.equal(stateFingerprint(db), before);

  const echo = Object.fromEntries(Object.entries(parsed).reverse());
  const first = (await post(path, { ...confirm, parsed: echo })).inserted;
  const row = db.prepare("SELECT amount,notes,idempotency_key FROM transactions WHERE id=?").get(first.id);
  assert.deepEqual({ ...row }, { amount: 123, notes: "reviewed 123", idempotency_key: parsed.idempotency_key });
  const after = stateFingerprint(db);
  const replay = (await post(path, confirm)).inserted;
  assert.equal(replay.id, first.id);
  assert.equal(replay.idempotent_replay, true);
  assert.equal(stateFingerprint(db), after);
  assert.equal(network.calls.length, calls);
});

test("Samsung pins row, receipt and sheet identities after account/person names change", async (t) => {
  const path = "/webhook/samsung";
  const draft = { ...sample, account_name: "VIB Online 2in1", person_name: "Test One", subtype: "lent", occurred_at: "2026-06-19" };
  const { db, post, network } = await fixture(t, [{
    match: ({ host }) => host === "api.mistral.ai",
    respond: () => Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] }),
  }, { match: ({ host }) => host.endsWith(".fixture"), respond: () => Response.json({ ok: true }) }]);
  db.exec(`INSERT INTO people(id,name) VALUES ('p1','Test One'),('p2','Test Two');
    INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES
      ('gas1','p1','people_sync','https://first.fixture/sync'),('gas2','p2','people_sync','https://second.fixture/sync');`);
  const account = db.prepare("SELECT id FROM accounts WHERE name=?").get(draft.account_name);
  const approved = await post(path, { text: "fixture" });
  const cycle = approved.inserted.transaction.persisted_cycle_tag;
  db.prepare("UPDATE accounts SET billing_day=1, name='renamed card' WHERE id=?").run(account.id);
  db.prepare("UPDATE accounts SET name=? WHERE name='TPBank'").run(draft.account_name);
  db.exec("UPDATE people SET name='Renamed One' WHERE id='p1'; UPDATE people SET name='Test One' WHERE id='p2';");
  const { inserted } = await post(path, { confirm: true, confirmation_token: approved.confirmation_token });
  const stored = db.prepare("SELECT account_id,persisted_cycle_tag FROM transactions WHERE id=?").get(inserted.id);
  assert.deepEqual({ ...stored }, { account_id: account.id, persisted_cycle_tag: cycle });
  assert.equal(inserted.updated_account.account_id, account.id);
  assert.equal(inserted.updated_debt.person_id, "p1");
  assert.deepEqual(network.calls.filter((c) => c.host.endsWith(".fixture")).map((c) => c.host), ["first.fixture"]);
});

test("update and delete receipts/sheets stay on frozen entity IDs through name reuse", async (t) => {
  const { db, network, tool } = await fixture(t, [
    { match: ({ host }) => host === "first.fixture", respond: () => Response.json({ ok: true }) },
    { match: ({ host }) => host === "second.fixture", respond: () => Response.json({ ok: true }) },
  ]);
  db.exec(`INSERT INTO people(id,name) VALUES ('p1','Review One'),('p2','Review Two');
    INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES
      ('gas1','p1','people_sync','https://first.fixture/sync'),
      ('gas2','p2','people_sync','https://second.fixture/sync')`);
  const submitted = await tool(single, {
    ...sample,
    person_name: "Review One",
    subtype: "lent",
    debt_cycle_tag: "2026-06",
    notes: "frozen receipt identities",
    confirm: true,
  });
  const submitSheetCalls = network.calls.filter((call) => call.host.endsWith(".fixture")).length;
  const originalAccount = db.prepare("SELECT id FROM accounts WHERE name='VIB'").get();
  const renameNames = () => db.exec(`
    UPDATE accounts SET name='VIB renamed' WHERE name='VIB';
    UPDATE accounts SET name='VIB' WHERE name='TPBank';
    UPDATE people SET name='Review One renamed' WHERE name='Review One';
    UPDATE people SET name='Review One' WHERE name='Review Two';
  `);
  db.exec(`CREATE TRIGGER rename_before_update BEFORE UPDATE OF amount ON transactions
    WHEN NEW.id='${submitted.id}'
    BEGIN
      UPDATE accounts SET name='VIB renamed' WHERE id='${originalAccount.id}';
      UPDATE accounts SET name='VIB' WHERE name='TPBank';
      UPDATE people SET name='Review One renamed' WHERE id='p1';
      UPDATE people SET name='Review One' WHERE id='p2';
    END;`);
  const changed = await tool("update_finance_transaction", {
    txn_id: submitted.id,
    changes: { amount: 456 },
    confirm: true,
  });
  assert.equal(changed.after.account_id, originalAccount.id);
  assert.equal(changed.updated_account.account_id, originalAccount.id);
  assert.equal(changed.updated_debt.person_id, "p1");
  assert.deepEqual(
    network.calls.filter((call) => call.host.endsWith(".fixture")).map((call) => call.host).slice(submitSheetCalls),
    ["first.fixture"],
  );

  const beforeDelete = stateFingerprint(db);
  renameNames();
  db.exec("DELETE FROM deploy_configs; INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES ('gas3','p1','people_sync','https://first.fixture/sync')");
  const deleted = await tool("delete_finance_transaction", { txn_id: submitted.id, confirm: true });
  assert.equal(deleted.deleted_backup.account_name, "VIB renamed");
  assert.equal(deleted.updated_account.account_id, originalAccount.id);
  assert.notEqual(stateFingerprint(db), beforeDelete);
  assert.deepEqual(network.calls.filter((call) => call.host.endsWith(".fixture")).map((call) => call.host).slice(-1), ["first.fixture"]);
});

test("disabling sheet sync still FULL_SYNCs the previous person/cycle", async (t) => {
  const { db, tool, network } = await fixture(t, [
    { match: ({ host }) => host === "first.fixture", respond: () => Response.json({ ok: true }) },
  ]);
  db.exec(`INSERT INTO people(id,name) VALUES ('p1','Sync Person');
    INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES ('gas1','p1','people_sync','https://first.fixture/sync')`);
  const submitted = await tool(single, {
    ...sample,
    person_name: "Sync Person",
    subtype: "lent",
    debt_cycle_tag: "2026-06",
    notes: "disable sheet fixture",
    confirm: true,
  });
  const callsBefore = network.calls.filter((call) => call.host === "first.fixture").length;
  const disabled = await tool("update_finance_transaction", {
    txn_id: submitted.id,
    changes: { is_sync_sheet: false },
    confirm: true,
  });
  assert.equal(disabled.after.is_sync_sheet, 0);
  assert.equal(network.calls.filter((call) => call.host === "first.fixture").length, callsBefore + 1);
});

test("Samsung never issues approval for a transfer with a price its legs cannot store", async (t) => {
  const draft = { ...sample, type: "transfer", category_name: "Internal Transfer", target_account_name: "TPBank", cashback_share_fixed: 5 };
  const { DB, post } = await fixture(t, [{
    match: ({ host }) => host === "api.mistral.ai",
    respond: () => Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] }),
  }]);
  const out = await post("/webhook/samsung", { text: "fixture" }, 400);
  assert.deepEqual(out, { error_code: "UNSUPPORTED_TRANSFER_ADJUSTMENT" });
  assert.ok(!DB.log.some((s) => s.write));
});

test("legacy unmarked yield needs explicit confirmation of the entire group", async (t) => {
  const { db, DB, tool } = await fixture(t);
  const ids = Array.from({ length: 3 }, () => crypto.randomUUID());
  const bank = db.prepare("SELECT id FROM accounts WHERE name='VIB'").get().id;
  const stmt = db.prepare("INSERT INTO transactions(id,account_id,type,amount,notes,occurred_at) VALUES (?,?,?,100,?,?)");
  stmt.run(ids[0], "pocket", "expense", "Rút Fixture pocket -> VIB (legacy)", "2026-06-01T10:00:00Z");
  stmt.run(ids[1], bank, "income", "Từ Fixture pocket chuyển sang (legacy)", "2026-06-01T10:00:00Z");
  stmt.run(ids[2], bank, "expense", "legacy", "2026-06-01T10:00:01Z");
  const other = Array.from({ length: 3 }, () => crypto.randomUUID());
  const otherBank = db.prepare("SELECT id FROM accounts WHERE name='TPBank'").get().id;
  db.prepare("INSERT INTO accounts(id,name,type,parent_id) VALUES ('pot','Other pot','savings',?)").run(otherBank);
  stmt.run(other[0], "pot", "expense", "Rút Other pot -> TPBank (other)", "2026-06-01T10:00:00Z");
  stmt.run(other[1], otherBank, "income", "Từ Other pot chuyển sang (other)", "2026-06-01T10:00:00Z");
  stmt.run(other[2], otherBank, "expense", "other", "2026-06-01T10:00:01Z");
  db.exec("UPDATE accounts SET name='Renamed pocket' WHERE id='pocket'; UPDATE accounts SET name='Renamed parent' WHERE name='VIB';");
  const before = stateFingerprint(db);
  for (const selector of [{ txn_id: ids[2] }, { txn_ids: ids.slice(0, 2) }]) {
    await assert.rejects(tool("delete_finance_transaction", { ...selector, confirm: true }), /legacy yield/i);
  }
  for (const id of ids) {
    await assert.rejects(tool("update_finance_transaction", { txn_id: id, changes: { notes: "edited" }, confirm: true }), /legacy yield/i);
  }
  assert.equal(stateFingerprint(db), before);
  assert.equal((await tool("delete_finance_transaction", { txn_ids: ids, confirm: true })).deleted_ids.length, 3);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE id IN (?,?,?)").get(...other).n, 3);
  const many = Array.from({ length: 100 }, () => crypto.randomUUID());
  await tool("delete_finance_transaction", { txn_ids: many, confirm: false });
  assert.equal(DB.log.findLast((s) => /WITH selected AS/.test(s.sql)).params.length, 100);
});

test("injected late failures roll back transfer, yield transfer and mixed batches", async (t) => {
  const { db, tool, network } = await fixture(t);
  const yieldItem = { ...sample, account_name: "Fixture pocket", type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" };
  const transfer = { ...sample, type: "transfer", target_account_name: "TPBank", category_name: "Internal Transfer" };
  const out = await tool(single, { ...yieldItem, confirm: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE id=? OR notes LIKE ?").get(out.id, `%[txn:${out.id}]%`).n, 2);
  db.exec(`CREATE TRIGGER stop_last BEFORE INSERT ON transactions WHEN NEW.notes='abort primary'
           BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;`);
  const before = stateFingerprint(db);
  for (const item of [yieldItem, transfer]) {
    const fail = { ...item, notes: "abort primary" };
    for (const [operation, args] of [[single, fail], [batch, { transactions: [{ ...sample, notes: "batch first" }, fail] }]]) {
      await assert.rejects(tool(operation, { ...args, confirm: true }), /DATABASE_CONSTRAINT_VIOLATION/);
      assert.equal(stateFingerprint(db), before);
    }
  }
  assert.equal(network.calls.length, 0);
});

test("every transfer/yield leg rejects structural and notes-only edits; ordinary notes remain editable", async (t) => {
  const { db, tool } = await fixture(t);
  for (const item of [{ ...sample, type: "transfer", category_name: "Internal Transfer", target_account_name: "TPBank" },
    { ...sample, notes: "yield edit fixture", account_name: "Fixture pocket", type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" }]) {
    const root = await tool(single, { ...item, confirm: true });
    const legs = db.prepare("SELECT id FROM transactions WHERE id=? OR notes LIKE ?").all(root.id, `%[txn:${root.id}]`);
    assert.equal(legs.length, 2);
    const before = stateFingerprint(db);
    for (const { id } of legs) {
      for (const changes of [{ amount: 71 }, { account_name: "TPBank" }, { type: "income" }, { occurred_at: "2026-06-08" },
        { persisted_cycle_tag: "2026-07" }, { notes: "erase marker" }]) {
        await assert.rejects(tool("update_finance_transaction", { txn_id: id, changes, confirm: true }), /edit a transfer\/yield leg/i);
      }
    }
    assert.equal(stateFingerprint(db), before);
  }
  assert.equal((await tool("update_finance_transaction", { txn_id: txnId, changes: { notes: "ordinary" }, confirm: true })).after.notes, "ordinary");
});

for (const [name, args, failure] of [
  ["update_finance_transaction", { txn_id: txnId, changes: { amount: 781 } }, "summary"],
  ["delete_finance_transaction", { txn_id: txnId }, "GAS"],
  ["delete_finance_transaction", { txn_ids: [txnId] }, "summary"],
]) {
  test(`${name} (${Object.keys(args)[0]}): ${failure} failure sees completed receipt and cannot repeat committed DML`, async (t) => {
    let checkCheckpoint, attempts = 0;
    const { db, DB, tool } = await fixture(t, [{ match: ({ host }) => host === "gas.fixture", respond: () => {
      checkCheckpoint();
      return new Response("offline", { status: 503 });
    } }]);
    const key = "fixture-checkpoint";
    const state = () => db.prepare("SELECT state, response_json FROM finance_idempotency WHERE idempotency_key=?").get(key);
    const observed = [];
    checkCheckpoint = () => { attempts++; observed.push(state()?.state); };
    if (failure === "summary") {
      const prepare = DB.prepare.bind(DB);
      DB.prepare = (sql) => {
        if (/SELECT b\.account_id, b\.account_name|SELECT id, name, type, is_active, parent_id, initial_balance/.test(sql)) {
          checkCheckpoint();
          throw new Error("injected post-commit summary failure");
        }
        return prepare(sql);
      };
    } else {
      db.exec("INSERT INTO people(id,name) VALUES ('person','Fixture Person'); INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES ('g','person','people_sync','https://gas.fixture/sync')");
      db.prepare("UPDATE transactions SET person_id='person', is_sync_sheet=1 WHERE id=?").run(txnId);
    }
    const command = { ...args, idempotency_key: key, confirm: true };
    const receipt = await tool(name, command);
    assert.deepEqual(observed, ["completed"]);
    assert.ok(receipt.post_commit_warnings?.length);
    assert.equal(state().state, "completed");
    assert.equal(JSON.parse(state().response_json).response.status, receipt.status);
    assert.deepEqual(db.prepare("SELECT amount FROM transactions WHERE id=?").all(txnId).map((r) => r.amount),
      name === "update_finance_transaction" ? [781] : []);
    const n = DB.log.length;
    const replay = await tool(name, command);
    assert.deepEqual(replay, { ...receipt, idempotent_replay: true });
    assert.ok(!DB.log.slice(n).some((q) => q.write));
    assert.equal(attempts, 1);
  });
}

test("pre-existing derived key cannot silently drop a transfer leg", async (t) => {
  const { db, tool } = await fixture(t);
  for (const [suffix, args] of [[":paired", { ...sample, type: "transfer", category_name: "Internal Transfer", target_account_name: "TPBank" }],
    [":paired", { ...sample, account_name: "Fixture pocket", type: "transfer", target_account_name: "VIB", category_name: "Internal Transfer" }]]) {
    db.prepare("UPDATE transactions SET idempotency_key=? WHERE id=?").run(`fixture-key${suffix}`, txnId);
    const before = stateFingerprint(db);
    await assert.rejects(tool(single, { ...args, confirm: true, idempotency_key: "fixture-key" }), /DATABASE_CONSTRAINT_VIOLATION/);
    assert.equal(stateFingerprint(db), before);
  }
});

test("legacy recovery refuses non-atomic submissions before claiming a replay key or calling SQL", () => {
  const service = createLedgerService({ getDbBackend: () => "postgres" });
  for (const op of [single, batch]) {
    assert.throws(() => service.executeOperation({}, op, { confirm: true, idempotency_key: "fixture-key" }), { code: "ATOMIC_WRITE_UNAVAILABLE" });
  }
});

test("mixed batch keeps duplicate UUID, exact counts and one sync per person/cycle", async (t) => {
  const { db, tool, network } = await fixture(t, [{
    match: ({ host }) => host === "gas.fixture", respond: () => Response.json({ ok: true }),
  }]);
  db.exec(`INSERT INTO people(id,name) VALUES ('person','Fixture Person');
    INSERT INTO deploy_configs(id,person_id,type,sheet_url) VALUES ('gas','person','people_sync','https://gas.fixture/sync');`);
  const item = { ...sample, person_name: "Fixture Person", debt_cycle_tag: "2026-06" };
  const first = await tool(batch, { transactions: [item], confirm: true, sync_sheet: false });
  const mixed = await tool(batch, { transactions: [item, { ...item, notes: "second" }, { ...item, notes: "third" }], confirm: true });
  assert.equal(mixed.inserted_count, 2);
  assert.equal(mixed.duplicate_skipped_count, 1);
  assert.equal(mixed.results[0].transaction.id, first.results[0].transaction.id);
  assert.equal(mixed.results[0].transaction.warning_code, "DUPLICATE_TRANSACTION_SKIPPED");
  assert.equal(mixed.updated_debts.length, 1);
  assert.equal(mixed.sheet_syncs.length, 1);
  assert.equal(network.calls.length, 1);
});

test("same amount/time/note for different people creates two distinct UUIDs", async (t) => {
  const { db, tool } = await fixture(t);
  db.exec(`INSERT INTO people(id,name) VALUES ('person-a','Person A'), ('person-b','Person B');`);
  const base = {
    ...sample,
    notes: "Shared monthly bonus",
    occurred_at: "2026-11-25T07:00:00+07:00",
  };
  const receipt = await tool(batch, {
    transactions: [
      { ...base, person_name: "Person A", idempotency_key: "shared-bonus-a" },
      { ...base, person_name: "Person B", idempotency_key: "shared-bonus-b" },
    ],
    confirm: true,
    sync_sheet: false,
  });
  assert.deepEqual([receipt.inserted_count, receipt.duplicate_skipped_count], [2, 0]);
  assert.notEqual(receipt.results[0].transaction.id, receipt.results[1].transaction.id);
  assert.deepEqual(
    db.prepare("SELECT person_id FROM transactions WHERE id IN (?, ?) ORDER BY person_id").all(
      receipt.results[0].transaction.id,
      receipt.results[1].transaction.id,
    ).map((row) => row.person_id),
    ["person-a", "person-b"],
  );
});

test("key replay chooses persisted primary/paired UUIDs even after a newer intentional duplicate", async (t) => {
  const { db, tool } = await fixture(t);
  const transfer = { ...sample, type: "transfer", target_account_name: "TPBank", category_name: "Internal Transfer", idempotency_key: "first-root" };
  const insert = async (item) => (await tool(batch, { transactions: [item], confirm: true })).results[0].transaction;
  const original = await insert(transfer);
  const later = await insert({ ...transfer, allow_duplicate: true, idempotency_key: "later-root" });
  db.prepare("UPDATE transactions SET notes='edited memo' WHERE id=?").run(original.paired_transaction_id);
  db.prepare("UPDATE transactions SET created_at=datetime('now','+1 second') WHERE id=?").run(later.id);
  const replay = await insert(transfer);
  assert.deepEqual([replay.id, replay.paired_transaction_id], [original.id, original.paired_transaction_id]);

  const preview = await tool("delete_finance_transaction", { txn_id: original.id });
  assert.deepEqual(preview.cascade_deleted_ids, [original.paired_transaction_id]);
  await tool("delete_finance_transaction", { txn_id: original.id, confirm: true });
  const exists = (id) => Boolean(db.prepare("SELECT id FROM transactions WHERE id=?").get(id));
  assert.deepEqual([original.id, original.paired_transaction_id, later.id, later.paired_transaction_id].map(exists), [false, false, true, true]);
});

const callback = (data) => ({ callback_query: { id: "cb", data, message: { message_id: 77, chat: { id: 424242 } } } });
const message = (text) => ({ message: { message_id: 78, chat: { id: 424242 }, text } });

const tgPath = "/webhook/telegram";
function providerTool(fn) {
  return { match: ({ host }) => host === "api.mistral.ai", respond: () => {
    const [name, args] = fn();
    return Response.json({ choices: [{ message: { role: "assistant", tool_calls: [{ id: "tool", type: "function",
      function: { name, arguments: JSON.stringify({ ...args, confirm: true }) } }] } }] });
  } };
}
const lastKeyboard = (net) => net.calls.filter((c) => c.host === "api.telegram.org")
  .map((c) => JSON.parse(c.body)).findLast((r) => r.reply_markup).reply_markup;

test("Telegram rejects unauthenticated or disallowed chats before any SQL or outbound API", async (t) => {
  const { env, db, DB, post, network } = await fixture(t);
  const before = stateFingerprint(db);
  const update = callback(`del_ok:${txnId}`);
  for (const secret of [null, "wrong"]) await post(tgPath, update, 403, secret);
  await post(tgPath, { ...update, callback_query: { ...update.callback_query, message: { chat: { id: 99 } } } }, 403);
  delete env.TELEGRAM_CHAT_ID;
  await post(tgPath, message("/undo"), 403);
  env.TELEGRAM_ALLOWED_CHAT_IDS = "99,424242";
  delete env.TELEGRAM_WEBHOOK_SECRET;
  await post(tgPath, update, 403);
  assert.equal(stateFingerprint(db), before);
  assert.equal(DB.log.length + network.calls.length, 0);
});

test("Telegram submit/update/delete bind the reviewed action; stale, forged, cross-chat and reused decisions do not write", async (t) => {
  let toolCall = [single, sample];
  const { db, DB, post, network, env } = await fixture(t, [telegramRoute(), providerTool(() => toolCall)]);
  const telegram = (update) => post(tgPath, update);
  await telegram(message("chi 123 VIB"));
  const button = () => lastKeyboard(network).inline_keyboard.flat().find((b) => b.callback_data)?.callback_data;
  const first = button();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE notes=?").get(sample.notes).n, 0);
  await Promise.all([telegram(callback(first)), telegram(callback(first))]);
  const { id } = db.prepare("SELECT id FROM transactions WHERE notes=?").get(sample.notes);
  toolCall = ["update_finance_transaction", { txn_id: id, changes: { amount: 456 } }];
  await telegram(message("sửa 456"));
  const oldUpdate = button();
  await telegram(message("sửa 456"));
  const current = button();
  assert.notEqual(oldUpdate, current);
  assert.match(current, /^upd_ok:/);
  const reject = async (update) => {
    const before = stateFingerprint(db);
    const n = DB.log.length;
    await telegram(update);
    assert.equal(stateFingerprint(db), before);
    assert.ok(!DB.log.slice(n).some((q) => q.write));
  };
  await reject(callback(oldUpdate));
  await reject(callback("upd_ok"));
  await reject(callback(`del_ok:${id}`));
  env.TELEGRAM_ALLOWED_CHAT_IDS = "123456";
  const other = callback(current);
  other.callback_query.message.chat.id = 123456;
  await reject(other);
  const reply = message("ok");
  reply.message.reply_to_message = { reply_markup: lastKeyboard(network) };
  await telegram(reply);
  assert.equal(db.prepare("SELECT amount FROM transactions WHERE id=?").get(id).amount, 456);
  await reject(callback(current));
  await telegram(callback(`undo_ask:${id}`));
  const oldDelete = button();
  await telegram(message(`delete txn ${id}`));
  const approved = button();
  assert.match(approved, /^del_ok:/);
  assert.notEqual(approved, oldDelete);
  await reject(callback(oldDelete));
  const clock = t.mock.method(Date, "now", () => new Date().getTime() + 300_001);
  await reject(callback(approved));
  clock.mock.restore();
  await telegram(callback(approved));
  assert.ok(!db.prepare("SELECT id FROM transactions WHERE id=?").get(id), JSON.parse(network.calls.at(-1).body).text);
  await reject(callback(approved));
});

test("17:00 Auto-Pay confirmation records both ledger receipts; replay does not create more", async (t) => {
  const { db, post, tool, network } = await fixture(t, [telegramRoute()]);
  await tool("upsert_card_autopay_batch", { confirm: true, due_date: "2026-12-15", items: [{ card_name: "VCB Visa Signature", amount: 1234 }] });
  const { cycle_id } = db.prepare("SELECT cycle_id FROM card_autopay_items WHERE statement_amount=1234").get();
  const rows = () => db.prepare("SELECT t.id, t.amount, t.type FROM transactions t JOIN card_autopay_items i ON t.id IN (i.bank_out_txn_id,i.card_in_txn_id)").all();
  await post("/webhook/telegram", callback(`autopay_exec:${cycle_id}`));
  assert.deepEqual(rows(), []);
  const decision = () => lastKeyboard(network).inline_keyboard.flat().find((b) => b.callback_data?.startsWith("batch_ok:")).callback_data;
  const stale = decision();
  db.prepare("UPDATE card_autopay_items SET statement_amount=4321 WHERE cycle_id=? AND statement_amount=1234").run(cycle_id);
  const changed = stateFingerprint(db);
  await post(tgPath, callback(stale));
  assert.equal(stateFingerprint(db), changed);
  await post(tgPath, callback(`autopay_exec:${cycle_id}`));
  const current = decision();
  assert.notEqual(current, stale);
  await post(tgPath, callback(current));
  assert.deepEqual(rows().map((r) => [r.type, r.amount]).sort(), [["expense", 4321], ["income", 4321]]);
  const before = stateFingerprint(db);
  await post(tgPath, callback(current));
  await post("/webhook/telegram", callback(`autopay_exec:${cycle_id}`));
  assert.equal(stateFingerprint(db), before);
});

test("salary, custom salary and service reminders show a fresh decision rather than posting immediately", async (t) => {
  const { db, post, network } = await fixture(t, [telegramRoute()]);
  db.exec(`INSERT INTO categories(id,name,code) VALUES ('sal','Salary','salary'), ('util','Bills & Utilities','util');
      INSERT INTO accounts(id,name,type) VALUES ('digi','Vcb Digi','bank');`);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  const start = count();
  const decision = () => lastKeyboard(network).inline_keyboard.flat().find((b) => b.callback_data?.startsWith("draft_ok:")).callback_data;
  await post(tgPath, callback("sal_ok:2026-12:1000"));
  const old = decision();
  await post(tgPath, callback("sal_custom:2026-12"));
  await post(tgPath, message("2000"));
  const current = decision();
  await post(tgPath, callback(old));
  assert.equal(count(), start);
  await post(tgPath, callback(current));
  await post(tgPath, callback(current));
  assert.equal(db.prepare("SELECT amount FROM transactions WHERE idempotency_key='salary:2026-12'").get().amount, 2000);
  await post(tgPath, callback("svc_pay_ok:icloud:2026-12"));
  assert.equal(count(), start + 1);
  const service = decision();
  await post(tgPath, callback(service));
  await post(tgPath, callback(service));
  assert.equal(count(), start + 2);
});

test("Auto-Pay rolls back both legs and item receipts if closing the cycle fails", async (t) => {
  const { db, post, tool, network } = await fixture(t, [telegramRoute()]);
  await tool("upsert_card_autopay_batch", { confirm: true, due_date: "2026-12-15", items: [{ card_name: "VCB Visa Signature", amount: 777 }] });
  const { cycle_id } = db.prepare("SELECT cycle_id FROM card_autopay_items WHERE statement_amount=777").get();
  await post(tgPath, callback(`autopay_exec:${cycle_id}`));
  const confirm = lastKeyboard(network).inline_keyboard.flat().find((b) => b.callback_data?.startsWith("batch_ok:")).callback_data;
  db.exec(`CREATE TRIGGER fail_cycle_close BEFORE UPDATE OF status ON card_autopay_cycles
    WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT, 'fixture cycle close failed'); END`);
  const rowIds = () => db.prepare("SELECT id FROM transactions ORDER BY id").all();
  const before = rowIds();
  await post(tgPath, callback(confirm));
  assert.deepEqual(rowIds(), before);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM card_autopay_items WHERE cycle_id=? AND (bank_out_txn_id IS NOT NULL OR card_in_txn_id IS NOT NULL)").get(cycle_id).n, 0);
  assert.notEqual(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle_id).status, "completed");
});

test("Auto-Pay skips a fully covered card and rechecks manual payments inside the final batch", async (t) => {
  const { db, DB, post, tool, network } = await fixture(t, [telegramRoute()]);
  await tool("upsert_card_autopay_batch", { confirm: true, due_date: "2026-12-05",
    items: [{ card_name: "VIB Super Card", amount: 111 }, { card_name: "VIB Travel Elite", amount: 222 }] });
  const items = db.prepare("SELECT cycle_id, card_account_id FROM card_autopay_items WHERE statement_amount IN (111,222) ORDER BY statement_amount").all();
  const pay = (id, amount) => db.prepare("INSERT INTO transactions(id,amount,type,account_id,occurred_at,status) VALUES (?,?,'income',?,'2026-12-02','posted')").run(crypto.randomUUID(), amount, id);
  pay(items[0].card_account_id, 111);
  const preview = () => post(tgPath, callback(`autopay_exec:${items[0].cycle_id}`));
  await preview();
  const text = JSON.parse(network.calls.at(-1).body).text;
  assert.match(text, /VIB Travel Elite/);
  assert.doesNotMatch(text, /VIB Super Card/);
  const button = lastKeyboard(network).inline_keyboard.flat().find((b) => b.callback_data?.startsWith("batch_ok:")).callback_data;
  const batch = DB.batch.bind(DB);
  DB.batch = async statements => { pay(items[1].card_account_id, 20); return batch(statements); };
  await post(tgPath, callback(button));
  assert.equal(db.prepare("SELECT count(*) n FROM transactions WHERE idempotency_key LIKE 'autopay:%'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM card_autopay_items WHERE bank_out_txn_id IS NOT NULL").get().n, 0);
});

test("Telegram transfer preview displays the actual frozen destination when the supplied name and ID differ", async (t) => {
  const args = { ...sample, type: "transfer", category_name: "Internal Transfer", target_account_name: "Vcb Salad",
    to_account_id: "f1000000-0000-4000-8000-000000000008" };
  const { db, post, network } = await fixture(t, [telegramRoute(), providerTool(() => [single, args])]);
  await post(tgPath, message("chuyển 123 từ VIB"));
  const preview = JSON.parse(network.calls.at(-1).body);
  assert.match(preview.text, /VIB → TPBank/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE notes=?").get(sample.notes).n, 0);
  await post(tgPath, callback(preview.reply_markup.inline_keyboard.flat().find((b) => b.callback_data?.startsWith("draft_ok:")).callback_data));
  assert.equal(db.prepare("SELECT from_account_id FROM transactions WHERE notes=?").get(sample.notes).from_account_id, args.to_account_id);
});

test("a mixed cycle reopens only the manually paid card after its repayment is reversed", async (t) => {
  const { db, post, tool, network } = await fixture(t, [telegramRoute()]);
  await tool("upsert_card_autopay_batch", { confirm: true, due_date: "2026-12-05",
    items: [{ card_name: "VIB Super Card", amount: 111 }, { card_name: "VIB Travel Elite", amount: 222 }] });
  const { cycle_id, card_account_id } = db.prepare("SELECT cycle_id,card_account_id FROM card_autopay_items WHERE statement_amount=111").get();
  const manual = crypto.randomUUID();
  db.prepare("INSERT INTO transactions(id,amount,type,account_id,occurred_at,status) VALUES (?,111,'income',?,'2026-12-02','posted')").run(manual, card_account_id);
  const preview = () => post(tgPath, callback(`autopay_exec:${cycle_id}`));
  await preview();
  const decide = () => post(tgPath, callback(lastKeyboard(network).inline_keyboard.flat().find((b) => b.callback_data?.startsWith("batch_ok:")).callback_data));
  await decide();
  assert.equal(db.prepare("SELECT count(*) n FROM transactions WHERE idempotency_key LIKE 'autopay:%'").get().n, 2);
  await tool("delete_finance_transaction", { confirm: true, txn_id: manual });
  await preview();
  const text = JSON.parse(network.calls.at(-1).body).text;
  assert.match(text, /VIB Super Card/);
  assert.doesNotMatch(text, /VIB Travel Elite/);
  await decide();
  assert.equal(db.prepare("SELECT count(*) n FROM transactions WHERE idempotency_key LIKE 'autopay:%'").get().n, 4);
  assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle_id).status, "completed");
});

test("direct REST ledger writes fail closed when the bridge token is unconfigured", async (t) => {
  const { env, db, DB, post } = await fixture(t);
  const before = stateFingerprint(db);
  delete env.BRIDGE_API_TOKEN;
  await post("/api/submit-txn", { ...sample, confirm: true }, 401);
  assert.equal(DB.log.length, 0);
  assert.equal(stateFingerprint(db), before);
});

test("account picker rotates reviewed IDs; changed persisted draft, stale button and bare text cannot approve", async (t) => {
  const { db, post } = await fixture(t, [telegramRoute(), providerTool(() => [single, sample])]);
  const load = () => JSON.parse(db.prepare("SELECT pending_action FROM telegram_sessions WHERE chat_id='424242'").get().pending_action);
  const telegram = (update) => post("/webhook/telegram", update);
  await telegram(message("chi 123 VIB"));
  const original = load();
  db.prepare("UPDATE telegram_sessions SET pending_action=?").run(JSON.stringify({ ...original, draft: { ...original.draft, amount: 8123 } }));
  const before = stateFingerprint(db);
  await telegram(callback(`draft_ok:${original.id}`));
  assert.equal(stateFingerprint(db), before);
  await telegram(message("chi 123 VIB"));
  await telegram(callback(`draft_pick_acc:${load().id}`));
  const picker = load();
  assert.ok(picker.id && picker.awaitingAccountChoice);
  await telegram(message("ok"));
  await telegram(callback(`draft_ok:${picker.id}`));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE notes=?").get(sample.notes).n, 0);
  await telegram(callback(`draft_acc:${picker.id}:0`));
  const selected = load();
  assert.notEqual(selected.id, picker.id);
  await telegram(message("ok"));
  await telegram(callback(`draft_ok:${picker.id}`));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE notes=?").get(sample.notes).n, 0);
  await telegram(callback(`draft_ok:${selected.id}`));
  assert.deepEqual(db.prepare("SELECT idempotency_key FROM transactions WHERE notes=?").all(sample.notes).map((r) => r.idempotency_key), [`telegram-draft:${selected.id}`]);
});

test("/undo selects the root and shows both UUIDs even when the paired row sorts last", async (t) => {
  const { db, post, network, tool } = await fixture(t, [telegramRoute()]);
  const pair = await tool(single, { ...sample, notes: "invoice 17\ninstallment 2", type: "transfer", category_name: "Internal Transfer", target_account_name: "TPBank", confirm: true });
  db.prepare("UPDATE transactions SET created_at='2099-01-01' WHERE id=?").run(pair.paired_transaction_id);
  await post("/webhook/telegram", message("/undo"));
  const preview = network.calls.map((c) => JSON.parse(c.body)).find((body) => body.text?.includes("Hoàn tác giao dịch gần nhất"));
  assert.ok(preview.text.includes(pair.id) && preview.text.includes(pair.paired_transaction_id));
  const decision = preview.reply_markup.inline_keyboard[0][0].callback_data;
  assert.notEqual(decision, `del_ok:${pair.id}`);
  await post("/webhook/telegram", callback(decision));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE id IN (?,?)").get(pair.id, pair.paired_transaction_id).n, 0);
});
