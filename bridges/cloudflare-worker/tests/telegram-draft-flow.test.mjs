/** End-to-end Telegram draft flow for a shared image: smart defaults, edit buttons and a single confirmed write. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, ledgerWrites } from "./helpers/d1.mjs";
import { installFetchRecorder, isProviderCall, isTelegramCall, telegramRoute } from "./helpers/network.mjs";
import { loadWorker, TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";
import { canonicalImageData, imageIdempotencyKey } from "../src/core/image_hash.mjs";
import { createTelegramReads } from "../src/finance/telegram_reads.mjs";
import { translatePgToSqlite } from "../src/sql_compat.mjs";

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
  const shareImage = (caption = "") => send({ message: { message_id: 78, chat: { id: chat }, caption, photo: [{ file_id: "f", file_size: png.length }] } });
  const postSamsung = async (body) => worker.fetch(new Request(`${TEST_ORIGIN}/webhook/samsung`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
    body: JSON.stringify(body),
  }), env, { waitUntil: () => {} });
  const pushImage = (body = {}) => postSamsung({ push_telegram: true, image_base64: `data:image/png;base64,${Buffer.from(png).toString("base64")}`, ...body });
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
  const lastText = () => network.calls.filter((call) => isTelegramCall(call) && call.body)
    .map((call) => ({ method: new URL(call.url).pathname.split("/").pop(), ...JSON.parse(call.body) }))
    .filter((payload) => ["sendMessage", "editMessageText"].includes(payload.method)).at(-1)?.text;
  return { db, DB, network, send, shareImage, pushImage, postSamsung, press, last, lastText, find, pressButton, txns, available };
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

test("the same image retains its key through editing and replays its receipt without another write or provider call", async (t) => {
  const flow = await setup(t, notification);
  await flow.shareImage();
  await flow.pressButton("draft_pick_cat:");
  await flow.press(flow.find("draft_cat:").callback_data);
  const pending = JSON.parse(flow.db.prepare("SELECT pending_action FROM telegram_sessions").get().pending_action);
  assert.match(pending.imageKey, /^img:[0-9a-f]{64}$/);
  assert.equal(pending.draft.idempotency_key, pending.imageKey);
  assert.ok(!JSON.stringify(pending).includes("data:image/"));
  await flow.pressButton("draft_ok:");
  const [first] = flow.txns();
  assert.equal(first.idempotency_key, pending.imageKey);
  const calls = flow.network.calls.filter(isProviderCall).length;
  await flow.shareImage();
  assert.match(flow.lastText(), /đã được ghi trước đó/);
  assert.ok(flow.lastText().includes(first.id));
  assert.equal(flow.txns().length, 1);
  assert.equal(flow.network.calls.filter(isProviderCall).length, calls);
});

test("balance-only image compares a verified exact account without ledger, audit or sheet writes", async (t) => {
  const flow = await setup(t, (available) => ({
    kind: "balance_snapshot", matched_account_id: "f1000000-0000-4000-8000-000000000001",
    account_name: "VIB", balance_after: available("VIB"), confidence: 0.95,
  }));
  await flow.shareImage();
  assert.match(flow.lastText(), /Khớp số dư/);
  assert.match(flow.lastText(), /số dư riêng/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
  assert.equal(flow.network.calls.filter((call) => call.host.endsWith(".fixture")).length, 0);
});

test("mismatch evidence and correction draft stay read-only until category selection and explicit confirmation", async (t) => {
  const flow = await setup(t, (available) => ({
    kind: "balance_snapshot", matched_account_id: "f1000000-0000-4000-8000-000000000001",
    account_name: "VIB", balance_after: available("VIB") - 18000, confidence: 0.95,
  }));
  await flow.shareImage();
  assert.match(flow.lastText(), /Lệch số dư/);
  assert.ok(flow.find("bal_draft:"));
  assert.deepEqual(ledgerWrites(flow.DB), []);
  await flow.press(flow.find("bal_draft:").callback_data);
  assert.match(flow.last().text, /Chọn category/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
  const category = flow.last().reply_markup.inline_keyboard.flat().find((button) => /Food & Dining/.test(button.text));
  await flow.press(category.callback_data);
  assert.match(flow.last().text, /Xác nhận ghi giao dịch/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
  await flow.pressButton("draft_ok:");
  assert.equal(flow.txns().length, 1);
});

test("snapshot fails closed for ambiguous family scope", async (t) => {
  const flow = await setup(t, () => ({
    kind: "balance_snapshot", matched_account_id: "f1000000-0000-4000-8000-000000000001",
    account_name: "VIB", balance_after: 8000000, confidence: 0.95,
  }));
  flow.db.exec(`INSERT INTO accounts (id, name, type, initial_balance, is_active, parent_id)
    VALUES ('pocket-snapshot', 'Fixture Pocket', 'savings', 2000, 1, 'f1000000-0000-4000-8000-000000000001')`);
  await flow.shareImage();
  assert.match(flow.lastText(), /riêng.*tổng gồm hũ/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
  await flow.shareImage("số dư riêng");
  assert.match(flow.lastText(), /Khớp số dư/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
  await flow.shareImage("tổng gồm hũ");
  assert.match(flow.lastText(), /Lệch số dư/);
  await flow.press(flow.find("bal_draft:").callback_data);
  assert.match(flow.lastText(), /chưa xác định tài khoản gây lệch/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("credit-card snapshots compare the shared available balance and reject own-only scope", async (t) => {
  const flow = await setup(t, (available) => ({
    kind: "balance_snapshot", account_name: "VIB Online 2in1",
    balance_after: available("VIB Online 2in1"), confidence: 0.95,
  }));
  await flow.shareImage();
  assert.match(flow.lastText(), /Khớp số dư/);
  assert.match(flow.lastText(), /khả dụng thẻ/);
  await flow.shareImage("số dư riêng");
  assert.match(flow.lastText(), /hạn mức chung/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("snapshot rejects a missing balance rather than treating it as zero", async (t) => {
  const flow = await setup(t, () => ({
    kind: "balance_snapshot", account_name: "VIB", balance_after: null, confidence: 0.95,
  }));
  await flow.shareImage();
  assert.match(flow.lastText(), /Không đọc được/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("a real zero balance is reconciled as zero", async (t) => {
  const flow = await setup(t, () => ({
    kind: "balance_snapshot", account_name: "VIB", balance_after: 0, confidence: 0.95,
  }));
  const own = flow.db.prepare("SELECT own_balance FROM v_account_available_balance WHERE account_name = ?").get("VIB").own_balance;
  flow.db.prepare("UPDATE accounts SET initial_balance = initial_balance - ? WHERE name = ?").run(own, "VIB");
  await flow.shareImage();
  assert.match(flow.lastText(), /Khớp số dư/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("snapshot rejects conflicting account identities", async (t) => {
  const flow = await setup(t, () => ({
    kind: "balance_snapshot", account_name: "VIB Online 2in1",
    matched_account_id: "f1000000-0000-4000-8000-000000000001", balance_after: 8000000, confidence: 0.95,
  }));
  await flow.shareImage();
  assert.match(flow.lastText(), /chưa xác định duy nhất/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("a stale balance snapshot cannot create a correction draft", async (t) => {
  const flow = await setup(t, (available) => ({
    kind: "balance_snapshot", account_name: "VIB", balance_after: available("VIB") - 18000, confidence: 0.95,
  }));
  await flow.shareImage();
  const callback = flow.find("bal_draft:").callback_data;
  flow.db.prepare("UPDATE accounts SET initial_balance = initial_balance + 1 WHERE name = ?").run("VIB");
  await flow.press(callback);
  assert.match(flow.lastText(), /Số dư đã thay đổi/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("a balance change after correction preview prevents confirmation", async (t) => {
  const flow = await setup(t, (available) => ({
    kind: "balance_snapshot", account_name: "VIB", balance_after: available("VIB") - 18000, confidence: 0.95,
  }));
  await flow.shareImage();
  await flow.press(flow.find("bal_draft:").callback_data);
  const category = flow.last().reply_markup.inline_keyboard.flat().find((button) => /Food & Dining/.test(button.text));
  await flow.press(category.callback_data);
  const confirm = flow.find("draft_ok:").callback_data;
  flow.db.prepare("UPDATE accounts SET initial_balance = initial_balance + 1 WHERE name = ?").run("VIB");
  await flow.press(confirm);
  assert.match(flow.lastText(), /hết hạn|đã thay đổi/i);
  assert.deepEqual(flow.txns(), []);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("a processing image key blocks another parse or write", async (t) => {
  const flow = await setup(t, notification);
  const data = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const key = await imageIdempotencyKey(data);
  assert.equal(key, await imageIdempotencyKey(data.replace("image/png", "image/jpeg")));
  flow.db.prepare("INSERT INTO finance_idempotency (operation, idempotency_key, state) VALUES (?, ?, ?)")
    .run("submit_finance_transaction", key, "processing");
  await flow.shareImage();
  assert.match(flow.lastText(), /đang được xử lý hoặc chưa rõ kết quả/);
  assert.equal(flow.network.calls.filter(isProviderCall).length, 0);
  assert.deepEqual(flow.txns(), []);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("image keys hash decoded bytes independently of MIME and base64 padding", async () => {
  const bytes = Buffer.concat([Buffer.from(png), Buffer.from([9])]);
  const encoded = bytes.toString("base64");
  const expected = `img:${createHash("sha256").update(bytes).digest("hex")}`;
  assert.equal(await imageIdempotencyKey(`data:image/png;base64,${encoded}`), expected);
  assert.equal(await imageIdempotencyKey(`data:image/jpeg;base64,${encoded.replace(/=+$/, "")}`), expected);
  assert.equal((await canonicalImageData(`data:image/jpeg;base64,${encoded}`)).dataUri, `data:image/png;base64,${encoded}`);
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 1;
  assert.notEqual(await imageIdempotencyKey(`data:image/png;base64,${changed.toString("base64")}`), expected);
  await assert.rejects(canonicalImageData("data:image/png;base64,YWJj"), /Invalid image data/);
});

test("HTTP raw PNG is sent to the vision provider with its detected media type", async (t) => {
  const flow = await setup(t, notification);
  const response = await flow.pushImage({ image_base64: Buffer.from(png).toString("base64") });
  assert.equal(response.status, 200);
  const request = flow.network.calls.find(isProviderCall);
  assert.ok(request.body.includes(`data:image/png;base64,${Buffer.from(png).toString("base64")}`));
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("HTTP image push uses Telegram approval and shares image idempotency across transports", async (t) => {
  const flow = await setup(t, notification);
  const response = await flow.pushImage();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "sent");
  assert.ok(flow.find("draft_ok:"));
  assert.deepEqual(flow.txns(), []);
  await flow.pressButton("draft_ok:");
  assert.equal(flow.txns().length, 1);
  const providerCalls = flow.network.calls.filter(isProviderCall).length;
  await flow.shareImage();
  assert.match(flow.lastText(), /đã được ghi trước đó/);
  const replay = await flow.pushImage({ push_telegram: false });
  assert.equal((await replay.json()).status, "duplicate");
  assert.equal(flow.network.calls.filter(isProviderCall).length, providerCalls);
  assert.equal(flow.txns().length, 1);
});

test("HTTP image push delivers a balance snapshot to Telegram without writing the ledger", async (t) => {
  const flow = await setup(t, (available) => ({
    kind: "balance_snapshot", matched_account_id: "f1000000-0000-4000-8000-000000000001",
    account_name: "VIB", balance_after: available("VIB"), confidence: 0.95,
  }));
  const response = await flow.pushImage();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "sent");
  assert.match(flow.lastText(), /Khớp số dư/);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("HTTP image push refuses remote URLs without fetching them", async (t) => {
  const flow = await setup(t, notification);
  const response = await flow.pushImage({ image_url: "https://example.test/receipt.png" });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error_code, "IMAGE_BASE64_REQUIRED");
  assert.equal(flow.network.calls.filter(isProviderCall).length, 0);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("legacy HTTP preview rejects remote image URLs rather than bypassing idempotency", async (t) => {
  const flow = await setup(t, notification);
  const response = await flow.postSamsung({ image_url: "https://example.test/receipt.png" });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error_code, "IMAGE_BASE64_REQUIRED");
  assert.equal(flow.network.calls.filter(isProviderCall).length, 0);
  assert.deepEqual(ledgerWrites(flow.DB), []);
});

test("HTTP signed image confirmation is replayed by Telegram without a second write", async (t) => {
  const flow = await setup(t, (available) => ({ ...notification(available), account_name: "VIB" }));
  const preview = await (await flow.pushImage({ push_telegram: false })).json();
  assert.match(preview.parsed.idempotency_key, /^img:[0-9a-f]{64}$/);
  assert.deepEqual(flow.txns(), []);
  const response = await flow.postSamsung({ confirm: true, parsed: preview.parsed, confirmation_token: preview.confirmation_token });
  assert.equal(response.status, 200);
  assert.equal(flow.txns().length, 1);
  const providerCalls = flow.network.calls.filter(isProviderCall).length;
  await flow.shareImage();
  assert.match(flow.lastText(), /đã được ghi trước đó/);
  assert.equal(flow.network.calls.filter(isProviderCall).length, providerCalls);
  assert.equal(flow.txns().length, 1);
});

test("a confirmed transfer image is replayed without creating additional legs", async (t) => {
  const flow = await setup(t, (available) => ({
    ...notification(available), type: "transfer", account_name: "VIB", target_account_name: "Vcb Salad",
    category_name: "Internal Transfer", balance_after: null,
  }));
  const previewResponse = await flow.pushImage({ push_telegram: false });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.deepEqual(flow.txns(), []);
  const confirm = { confirm: true, parsed: preview.parsed, confirmation_token: preview.confirmation_token };
  assert.equal((await flow.postSamsung(confirm)).status, 200);
  const rows = flow.txns();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.type).sort(), ["expense", "income"]);
  await flow.shareImage();
  assert.match(flow.lastText(), /đã được ghi trước đó/);
  assert.equal(flow.txns().length, 2);
});

test("simultaneous confirmations for one image cannot create two transactions", async (t) => {
  const flow = await setup(t, (available) => ({ ...notification(available), account_name: "VIB" }));
  const first = await (await flow.pushImage({ push_telegram: false })).json();
  const second = await (await flow.pushImage({ push_telegram: false })).json();
  const confirmation = (preview) => ({ confirm: true, parsed: preview.parsed, confirmation_token: preview.confirmation_token });
  const responses = await Promise.all([flow.postSamsung(confirmation(first)), flow.postSamsung(confirmation(second))]);
  assert.ok(responses.some((response) => response.status === 200));
  assert.equal(flow.txns().length, 1);
});

test("snapshot evidence respects cluster checkpoint, offsets, status and the seven-day window", async (t) => {
  const flow = await setup(t, notification);
  const accountId = flow.db.prepare("SELECT id FROM accounts WHERE name = ?").get("VIB").id;
  const checkpointMs = Date.now() - 3 * 86400_000;
  const checkpoint = new Date(checkpointMs).toISOString();
  flow.db.prepare("INSERT INTO reconciliation_checkpoints (id, account_id, cluster_key, checkpoint_at, reconciled_by) VALUES (?, ?, ?, ?, ?)")
    .run("checkpoint", accountId, `account:${accountId}`, checkpoint, "fixture");
  const insert = flow.db.prepare("INSERT INTO transactions (id, account_id, type, amount, status, occurred_at) VALUES (?, ?, 'expense', ?, ?, ?)");
  insert.run("after", accountId, 18001, "posted", new Date(checkpointMs + 86400_000).toISOString());
  insert.run("before-offset", accountId, 18001, "posted", new Date(checkpointMs + 6 * 3600_000).toISOString().replace("Z", "+07:00"));
  insert.run("too-old", accountId, 18001, "posted", new Date(Date.now() - 8 * 86400_000).toISOString());
  insert.run("future", accountId, 18001, "posted", new Date(Date.now() + 86400_000).toISOString());
  insert.run("pending", accountId, 18001, "pending", new Date().toISOString());
  const queryPrimary = async (_env, sql, params) => {
    const translated = translatePgToSqlite(sql, params);
    return flow.db.prepare(translated.sql).all(...translated.params);
  };
  const reads = createTelegramReads({ queryPrimary });
  const evidence = await reads.getSnapshotEvidence({}, { accountId, rootId: accountId, accountType: "bank", family: false, gap: 18001 });
  assert.equal(evidence.checkpointAt, checkpoint);
  assert.ok(evidence.recent.some((row) => row.id === "after"));
  assert.ok(!evidence.recent.some((row) => row.id === "before-offset"));
  assert.ok(evidence.pending.some((row) => row.id === "pending"));
  assert.deepEqual(evidence.matching.map((row) => row.id).sort(), ["after", "before-offset"]);
});
