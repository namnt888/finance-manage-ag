/** End-to-end Telegram draft flow for a shared image: smart defaults, edit buttons and a single confirmed write. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, ledgerWrites } from "./helpers/d1.mjs";
import { installFetchRecorder, isProviderCall, isTelegramCall, telegramRoute } from "./helpers/network.mjs";
import { loadWorker, TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const chat = 424242;
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function imageRoutes(draft) {
  return [
    { match: (call) => isTelegramCall(call) && call.url.includes("/getFile?"),
      respond: () => Response.json({ ok: true, result: { file_path: "photos/noti.png", file_size: png.length } }) },
    { match: (call) => isTelegramCall(call) && call.url.includes("/file/bot"), respond: () => new Response(png) },
    { match: isProviderCall,
      respond: () => Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify(draft) } }] }) },
  ];
}

async function setup(t, draftFor) {
  const db = createSchemaDatabase([seed,
    `INSERT INTO categories (id, name, code, type, is_active) VALUES
       ('c-int', 'Internal Transfer', 'internal_transfer', 'expense', 1),
       ('c-food', 'Food & Dining', 'food', 'expense', 1),
       ('c-rep', 'Repayment', 'repayment', 'income', 1);
     INSERT INTO people (id, name, label) VALUES ('p-tuan', 'Tuấn', 'Tuấn'), ('p-mom', 'Mom', 'Mom');`]);
  const DB = createD1Binding(db);
  const available = (name) => db.prepare("SELECT available_balance AS b FROM v_account_available_balance WHERE account_name = ?").get(name).b;
  const network = installFetchRecorder([...imageRoutes(draftFor(available)), telegramRoute()]);
  t.after(() => { network.restore(); db.close(); });
  const worker = await loadWorker();
  const env = {
    DB, DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN, TELEGRAM_BOT_TOKEN: "fixture-bot",
    TELEGRAM_CHAT_ID: String(chat), TELEGRAM_WEBHOOK_SECRET: "fixture-webhook",
    MISTRAL_API_KEY: "fixture-model-key", SAMSUNG_DRAFT_SIGNING_KEY: "fixture-signing-key-with-32-characters",
  };
  const send = async (body) => {
    const pending = [];
    const ctx = { waitUntil: (promise) => pending.push(promise) };
    const response = await worker.fetch(new Request(`${TEST_ORIGIN}/webhook/telegram`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "fixture-webhook" },
      body: JSON.stringify(body),
    }), env, ctx);
    while (pending.length) await Promise.all(pending.splice(0));
    assert.equal(response.status, 200);
  };
  const shareImage = () => send({ message: { message_id: 78, chat: { id: chat }, photo: [{ file_id: "f", file_size: png.length }] } });
  const press = (data) => send({ callback_query: { id: "cb", data, message: { message_id: 77, chat: { id: chat } } } });
  const last = () => {
    const calls = network.calls.filter((call) => isTelegramCall(call) && call.body)
      .map((call) => ({ method: new URL(call.url).pathname.split("/").pop(), ...JSON.parse(call.body) }))
      .filter((payload) => ["sendMessage", "editMessageText"].includes(payload.method) && payload.reply_markup);
    return calls.at(-1);
  };
  const find = (prefix) => last().reply_markup.inline_keyboard.flat().find((button) => button.callback_data?.startsWith(prefix));
  const pressButton = (prefix, suffix = "") => press(`${find(prefix).callback_data.split(":").slice(0, 2).join(":")}${suffix}`);
  const txns = () => db.prepare("SELECT * FROM transactions WHERE amount = 18000").all();
  return { db, DB, send, shareImage, press, last, find, pressButton, txns, available };
}

const notification = (available) => ({
  kind: "transaction", amount: 18000, type: "expense", account_name: null, matched_account_id: null, category_name: "Food & Dining",
  shop_source: "7ELEVEN_1163", notes: "GIAO DICH TAI 7ELEVEN_1163, VNM", confidence: 0.95,
  balance_after: available("VIB") - 18000,
});

test("a notification image picks the account from its remaining balance and renders a clean bold card", async (t) => {
  const flow = await setup(t, notification);
  await flow.shareImage();
  const card = flow.last();
  assert.match(card.text, /Xác nhận ghi giao dịch/);
  assert.ok(card.text.includes("*18.000 ₫*"), card.text);
  assert.ok(card.text.includes("*VIB*"), "the account is chosen by balance evidence");
  assert.ok(card.text.includes("7ELEVEN\\_1163"), "underscores are escaped so Markdown does not fall back to plain text");
  assert.match(card.text, /khớp số dư Live DB/);
  assert.equal(card.parse_mode, "Markdown");
  const unescaped = (char) => card.text.replace(/\\./g, "").split(char).length - 1;
  assert.equal(unescaped("*") % 2, 0, "bold markers are balanced");
  assert.equal(unescaped("_") % 2, 0, "italic markers are balanced");
  assert.equal(unescaped("`") % 2, 0, "code markers are balanced");
  for (const prefix of ["draft_ok:", "draft_pick_acc:", "draft_pick_cat:", "draft_pick_ppl:", "draft_typ:", "draft_cancel:"]) {
    assert.ok(flow.find(prefix), `${prefix} button`);
  }
  assert.deepEqual(flow.txns(), [], "nothing is written until the confirm button");
});

test("category, person and direction can be edited and only the final confirm writes the ledger", async (t) => {
  const flow = await setup(t, notification);
  await flow.shareImage();

  await flow.pressButton("draft_pick_cat:");
  assert.match(flow.last().text, /Chọn category/);
  const names = flow.last().reply_markup.inline_keyboard.flat().map((button) => button.text);
  assert.ok(names.some((name) => name.includes("Food & Dining")) && !names.some((name) => name.includes("Uncategorized")));
  await flow.press(flow.find("draft_cat:").callback_data);
  assert.match(flow.last().text, /Xác nhận ghi giao dịch/);
  assert.ok(flow.last().text.includes("bạn chọn"), "a category the user picked is labelled as such");

  await flow.pressButton("draft_pick_ppl:");
  assert.match(flow.last().text, /Chọn người/);
  assert.ok(flow.find("draft_ppl:"));
  assert.ok(flow.last().reply_markup.inline_keyboard.flat().some((button) => button.callback_data.endsWith(":x")));
  const tuan = flow.last().reply_markup.inline_keyboard.flat().find((button) => /Tuấn/.test(button.text));
  await flow.press(tuan.callback_data);
  assert.ok(flow.last().text.includes("*Tuấn*") && flow.last().text.includes("chi hộ"));
  assert.ok(flow.find("draft_sub:"), "an expense with a person offers the lent toggle");
  assert.deepEqual(flow.txns(), [], "editing never writes");

  await flow.pressButton("draft_ok:");
  const rows = flow.txns();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, "expense");
  assert.equal(rows[0].person_id, "p-tuan");
  assert.equal(rows[0].shop_source, "7ELEVEN_1163");
  assert.equal(flow.db.prepare("SELECT name FROM categories WHERE id = ?").get(rows[0].category_id).name.length > 0, true);
});

test("flipping the direction produces an income and the repayment link for a person", async (t) => {
  const flow = await setup(t, notification);
  await flow.shareImage();
  await flow.pressButton("draft_typ:", ":income");
  assert.match(flow.last().text, /\(thu\)/);
  await flow.pressButton("draft_pick_ppl:");
  const tuan = flow.last().reply_markup.inline_keyboard.flat().find((button) => /Tuấn/.test(button.text));
  await flow.press(tuan.callback_data);
  assert.ok(flow.last().text.includes("thu nợ"));
  assert.ok(flow.last().text.includes("*Repayment*"), flow.last().text);
  await flow.pressButton("draft_ok:");
  const [row] = flow.txns();
  assert.deepEqual([row.type, row.subtype, row.person_id], ["income", "repayment", "p-tuan"]);
});

test("without balance evidence the picker lists recently used accounts first and offers the full list", async (t) => {
  const flow = await setup(t, (available) => ({ ...notification(available), balance_after: null }));
  await flow.shareImage();
  assert.match(flow.last().text, /Chọn thẻ\/tài khoản/);
  const labels = flow.last().reply_markup.inline_keyboard.flat().map((button) => button.text);
  const first = labels.findIndex((label) => label.endsWith("VIB"));
  const second = labels.findIndex((label) => label.endsWith("VIB Online 2in1"));
  assert.ok(first >= 0 && second > first, `VIB (latest use) precedes VIB Online 2in1: ${labels.join(" | ")}`);
  assert.ok(flow.find("draft_pick_acc:"), "a button reaches every other account");

  await flow.pressButton("draft_pick_acc:");
  const all = flow.last().reply_markup.inline_keyboard.flat().map((button) => button.text);
  assert.ok(all.some((label) => label.endsWith("Vcb Salad")) && all.some((label) => label.includes("Quay lại")));
  await flow.pressButton("draft_back:");
  assert.match(flow.last().text, /Chọn thẻ\/tài khoản/);

  await flow.pressButton("draft_pick_acc:");
  await flow.press(flow.find("draft_acc:").callback_data);
  assert.match(flow.last().text, /Xác nhận ghi giao dịch/);
  assert.deepEqual(flow.txns(), []);
});

test("a stale or forged edit button cannot change a draft or reach the ledger", async (t) => {
  const flow = await setup(t, notification);
  await flow.shareImage();
  const stale = flow.find("draft_pick_cat:").callback_data;
  await flow.press(stale);
  const before = flow.db.prepare("SELECT pending_action FROM telegram_sessions").get().pending_action;
  await flow.press(stale);
  assert.equal(flow.db.prepare("SELECT pending_action FROM telegram_sessions").get().pending_action, before);
  await flow.press("draft_cat:00000000-0000-4000-8000-000000000000:0");
  await flow.press("draft_typ:00000000-0000-4000-8000-000000000000:income");
  assert.equal(flow.db.prepare("SELECT pending_action FROM telegram_sessions").get().pending_action, before);
  assert.deepEqual(flow.txns(), []);
  assert.ok(ledgerWrites(flow.DB).every((entry) => !/INSERT\s+INTO\s+transactions/i.test(entry.sql)));
});
