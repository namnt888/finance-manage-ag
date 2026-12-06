import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createSchemaDatabase, createD1Binding } from "./helpers/d1.mjs";
import { callTool, httpRequest, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";
import { installFetchRecorder, telegramRoute } from "./helpers/network.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const account = "f1000000-0000-4000-8000-000000000007";
const ids = ["e3000000-0000-4000-8000-000000000001", "e3000000-0000-4000-8000-000000000002"];

async function fixture(t) {
  const db = createSchemaDatabase([seed]);
  const env = { DB: createD1Binding(db), DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN,
    TELEGRAM_BOT_TOKEN: "fixture", TELEGRAM_CHAT_ID: "424242", TELEGRAM_WEBHOOK_SECRET: "fixture-webhook" };
  const network = installFetchRecorder([telegramRoute()]);
  t.after(() => { network.restore(); db.close(); });
  const worker = await loadWorker();
  const saved = await callTool(worker, env, "upsert_card_autopay_batch", {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 495000, confirm: true,
  });
  const insert = db.prepare(`INSERT INTO transactions
    (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, settlement_stage)
    VALUES (?,495000,495000,'income',?,'ed446973-11f5-5274-b53d-63b05bebde4c',?,'separate payment','posted',?)`);
  insert.run(ids[0], account, "2026-12-15T10:00:00+07:00", "disbursed_pending_paid");
  insert.run(ids[1], account, "2026-12-15T11:00:00+07:00", "none");
  let updateId = 100;
  const send = async (update) => {
    const response = await httpRequest(worker, env, "/webhook/telegram", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "fixture-webhook" },
      body: JSON.stringify({ update_id: ++updateId, ...update }),
    });
    assert.equal(response.status, 200, response.text);
  };
  const press = (data) => send({ callback_query: { id: `c${updateId}`, data, message: { message_id: 77, chat: { id: 424242 } } } });
  const text = (value) => send({ message: { message_id: 78, chat: { id: 424242 }, text: value } });
  const session = () => {
    const value = db.prepare("SELECT pending_action FROM telegram_sessions WHERE chat_id='424242'").get()?.pending_action;
    return value ? JSON.parse(value) : null;
  };
  const edit = () => network.calls.filter((call) => call.url.endsWith("/editMessageText"))
    .map((call) => JSON.parse(call.body)).at(-1);
  const select = async (index) => {
    await press(`autopay_settle_preview:mark_paid:${saved.cycle_id}`);
    const picker = session();
    assert.equal(picker.type, "autopay_credit_pay");
    await press(`autopay_pick:${picker.id}:${index}`);
    return picker;
  };
  return { db, env, worker, saved, network, press, text, session, edit, select };
}

test("Telegram chooses an exact UUID, previews evidence, confirms once and rechecks persisted and projected status", async (t) => {
  const f = await fixture(t);
  const count = f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n;
  const picker = await f.select(1);
  assert.deepEqual(picker.candidates.map((row) => row.id), ids);
  assert.equal(f.session().selected.id, ids[1]);
  assert.equal(f.db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(ids[1]).settlement_stage, "none");
  await f.text("Bank receipt #42");
  const approval = f.session();
  assert.equal(approval.type, "update_txn");
  assert.equal(approval.args.txn_id, ids[1]);
  assert.match(f.edit().text, /Bank receipt #42/);
  assert.match(f.edit().text, /chưa ghi DB/);
  assert.equal(f.db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(ids[1]).settlement_stage, "none");
  await f.press(`upd_ok:${approval.id}`);
  assert.equal(f.db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(ids[1]).settlement_stage, "confirmed_paid");
  assert.equal(f.db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(ids[0]).settlement_stage, "disbursed_pending_paid");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n, count);
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(f.saved.cycle_id).status, "manual_paid");
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(f.saved.cycle_id).status, "completed");
  assert.match(f.edit().text, /DB item: `manual_paid`.*cycle: `completed`/);
  assert.match(f.edit().text, /Hiển thị item: `paid`.*cycle: `completed`/);
  assert.ok(f.db.prepare("SELECT COUNT(*) n FROM transaction_audit_log WHERE transaction_id=?").get(ids[1]).n > 0);
  assert.ok(f.db.prepare("SELECT COUNT(*) n FROM admin_audit_log WHERE action='ledger_match'").get().n >= 2);
  await f.press(`upd_ok:${approval.id}`);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n, count);
});

test("Telegram refuses stale or locked payment approvals without changing ledger or cycle", async (t) => {
  const f = await fixture(t);
  await f.select(0);
  await f.text("Bank receipt #43");
  const approval = f.session();
  f.db.prepare("UPDATE transactions SET recon_status='locked' WHERE id=?").run(ids[0]);
  await f.press(`upd_ok:${approval.id}`);
  assert.equal(f.db.prepare("SELECT settlement_stage FROM transactions WHERE id=?").get(ids[0]).settlement_stage, "disbursed_pending_paid");
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(f.saved.cycle_id).status, "pending");
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(f.saved.cycle_id).status, "batch_ready");
});
