/** Isolated end-to-end webhook and cron corpus: SQLite and every outbound API are test doubles. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, ledgerWrites, stateFingerprint } from "./helpers/d1.mjs";
import { installFetchRecorder, isProviderCall, isTelegramCall, telegramRoute } from "./helpers/network.mjs";
import { callTool, loadWorker, mcpRequest, TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";

const seed = fs.readFileSync(new URL("./fixtures/phase1-telegram-seed.sql", import.meta.url), "utf8");
const chat = 424242;
const txnId = "e1000000-0000-4000-8000-000000000001";
const sample = { account_name: "VIB", category_name: "Uncategorized", type: "expense", amount: 123,
  notes: "phase4 simulator", occurred_at: "2026-06-01", is_sync_sheet: false };
const text = (value, chatId = chat) => ({ message: { message_id: 78, chat: { id: chatId }, text: value } });
const callback = (value, chatId = chat) => ({
  callback_query: { id: "fixture-callback", data: value, message: { message_id: 77, chat: { id: chatId } } },
});

function strictContext() {
  const pending = [];
  return {
    waitUntil: (promise) => pending.push(promise),
    async settle() { while (pending.length) await Promise.all(pending.splice(0)); },
  };
}

async function fixture(t, routes = []) {
  const db = createSchemaDatabase([seed,
    "INSERT INTO categories (id, name, code) VALUES ('phase4-internal', 'Internal Transfer', 'internal_transfer');"]);
  const DB = createD1Binding(db);
  const network = installFetchRecorder([...routes, telegramRoute()]);
  t.after(() => { network.restore(); db.close(); });
  const worker = await loadWorker();
  const env = {
    DB, DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN, TELEGRAM_BOT_TOKEN: "fixture-bot",
    TELEGRAM_CHAT_ID: String(chat), TELEGRAM_WEBHOOK_SECRET: "fixture-webhook",
    MISTRAL_API_KEY: "fixture-model-key", SAMSUNG_DRAFT_SIGNING_KEY: "fixture-signing-key-with-32-characters",
  };
  const post = async (path, body, secret = "fixture-webhook") => {
    const ctx = strictContext();
    const request = new Request(`${TEST_ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN,
        ...(secret ? { "X-Telegram-Bot-Api-Secret-Token": secret } : {}),
      },
      body: JSON.stringify(body),
    });
    const response = await worker.fetch(request, env, ctx);
    await ctx.settle();
    return { status: response.status, text: await response.text() };
  };
  return { db, DB, env, network, worker, post, tool: (name, args) => callTool(worker, env, name, args) };
}

const telegramPayloads = (network) => network.calls.filter((call) => isTelegramCall(call) && call.body).map((call) => ({
  method: new URL(call.url).pathname.split("/").pop(),
  ...JSON.parse(call.body),
}));
const buttons = (network) => telegramPayloads(network).findLast((payload) => payload.reply_markup)?.reply_markup.inline_keyboard.flat();
const noExternalServices = (network) => {
  assert.ok(network.calls.every((call) => isTelegramCall(call) || isProviderCall(call)), "only mocked Telegram/provider calls are allowed");
};
const nonSessionWrites = (binding) => ledgerWrites(binding).filter((entry) => !/CREATE TABLE IF NOT EXISTS/i.test(entry.sql));
const claims = (db) => db.prepare("SELECT operation, idempotency_key, state FROM finance_idempotency ORDER BY operation").all();

for (const [command, expected, keyboard] of [
  ["/batch vcb visa", /VCB Visa Signature/, false],
  ["/autopay", /Fast-Path \(0 token/, false],
  ["/balance VIB", /VIB/, false],
  ["/trace VIB 224284848", /VIB/, false],
  ["/debts", /công nợ/i, false],
  ["/today", /giao dịch gần nhất/i, false],
  ["/recent", /giao dịch gần nhất/i, false],
  ["/undo", /Xác nhận|hoàn tác/i, true],
]) {
  test(`simulator: ${command} is deterministic and ledger-read-only`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T10:00:00+07:00") });
    const { db, DB, network, post } = await fixture(t);
    const before = db.prepare("SELECT * FROM transactions ORDER BY id").all();
    const response = await post("/webhook/telegram", text(command));
    assert.equal(response.status, 200);
    const replies = telegramPayloads(network).filter((item) => item.method === "sendMessage");
    assert.ok(replies.some((item) => expected.test(item.text)), command);
    if (keyboard) assert.ok(buttons(network).some((item) => /^del_ok:/.test(item.callback_data || "")));
    assert.equal(network.calls.filter(isProviderCall).length, 0);
    assert.deepEqual(nonSessionWrites(DB), []);
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), before);
    assert.deepEqual(claims(db), []);
    noExternalServices(network);
  });
}

for (const [name, secret, chatId] of [
  ["missing secret", null, chat], ["wrong secret", "wrong", chat], ["unauthorized chat", "fixture-webhook", 99],
]) {
  test(`simulator: ${name} is rejected before SQL or outbound traffic`, async (t) => {
    const { db, DB, network, post } = await fixture(t);
    const before = stateFingerprint(db);
    const result = await post("/webhook/telegram", text("/undo", chatId), secret);
    assert.equal(result.status, 403);
    assert.equal(stateFingerprint(db), before);
    assert.equal(DB.log.length, 0);
    assert.equal(network.calls.length, 0);
  });
}

for (const action of ["show_log", "undo_ask"]) {
  test(`simulator: ${action} reports database failure instead of claiming no data`, async (t) => {
    const sentinel = "PRIVATE_DATABASE_ERROR";
    const { db, DB, network, post } = await fixture(t);
    const before = stateFingerprint(db);
    DB.prepare = () => { throw new Error(sentinel); };
    await post("/webhook/telegram", callback(`${action}:${txnId}`));
    const replies = telegramPayloads(network);
    assert.ok(replies.some((item) => /kiểm tra Live DB/i.test(item.text || "")));
    assert.ok(replies.every((item) => !/Không tìm thấy/.test(item.text || "") && !JSON.stringify(item).includes(sentinel)));
    assert.equal(stateFingerprint(db), before);
    assert.deepEqual(claims(db), []);
    assert.equal(network.calls.filter(isProviderCall).length, 0);
    noExternalServices(network);
  });
}

function providerTool(name, args) {
  return {
    match: (call) => call.host === "api.mistral.ai",
    respond: () => Response.json({ choices: [{ message: { role: "assistant", tool_calls: [{
      id: "fixture-tool", type: "function", function: { name, arguments: JSON.stringify({ ...args, confirm: true }) },
    }] } }] }),
  };
}

function providerImageDraft(args = sample) {
  return {
    match: (call) => call.host === "api.mistral.ai",
    respond: () => Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify({
      kind: "transaction", confidence: 0.96, matched_account_id: "f1000000-0000-4000-8000-000000000001", ...args,
    }) } }] }),
  };
}

for (const [mime, signature] of [
  ["jpeg", [0xff, 0xd8, 0xff, 0xe0]],
  ["png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ["webp", [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]],
]) test(`simulator: Telegram ${mime} photos reach the provider as bounded token-free data`, async (t) => {
  const bytes = Uint8Array.from([...signature, 1, 2, 3, 4, 5, 6, 7]);
  const routes = [
    { match: (call) => isTelegramCall(call) && call.url.includes("/getFile?"),
      respond: () => Response.json({ ok: true, result: { file_path: "photos/file_0.jpg", file_size: bytes.length } }) },
    { match: (call) => isTelegramCall(call) && call.url.includes("/file/bot"),
      respond: () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2, 7));
        controller.enqueue(bytes.slice(7));
        controller.close();
      } })) },
    providerImageDraft(),
  ];
  const { db, DB, env, network, post } = await fixture(t, routes);
  const before = db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  await post("/webhook/telegram", { message: { message_id: 78, chat: { id: chat }, caption: "Hóa đơn",
    photo: [{ file_id: "fixture-photo", file_size: bytes.length }] } });
  const providerCalls = network.calls.filter(isProviderCall);
  assert.equal(providerCalls.length, 1);
  const message = JSON.parse(providerCalls[0].body).messages.at(-1);
  const image = message.content.find((part) => part.type === "image_url").image_url.url;
  assert.ok(image.startsWith(`data:image/${mime};base64,`));
  assert.deepEqual(Buffer.from(image.split(",")[1], "base64"), Buffer.from(bytes));
  assert.ok(!providerCalls[0].body.includes(env.TELEGRAM_BOT_TOKEN));
  assert.ok(!providerCalls[0].body.includes("photos/file_0.jpg"));
  assert.ok(network.calls.filter((call) => isTelegramCall(call) && !call.body).every((call) => call.redirect === "follow"));
  assert.deepEqual(nonSessionWrites(DB), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, before);
});

test("Telegram image documents use structured vision parsing and ask for an account when OCR has no match", async (t) => {
  const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const routes = [
    { match: (call) => isTelegramCall(call) && call.url.includes("/getFile?"),
      respond: () => Response.json({ ok: true, result: { file_path: "documents/file_1.png", file_size: bytes.length } }) },
    { match: (call) => isTelegramCall(call) && call.url.includes("/file/bot"), respond: () => new Response(bytes) },
    { match: (call) => isProviderCall(call), respond: () => Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify({
      kind: "transaction", amount: 123, type: "expense", account_name: null, matched_account_id: null,
      category_name: "Uncategorized", confidence: 0.96, notes: "receipt without visible account",
    }) } }] }) },
  ];
  const { db, DB, network, post } = await fixture(t, routes);
  const beforeTransactions = db.prepare("SELECT * FROM transactions ORDER BY id").all();
  await post("/webhook/telegram", { message: { message_id: 78, chat: { id: chat }, caption: "Bill",
    document: { file_id: "fixture-document", file_size: bytes.length, mime_type: "image/png", file_name: "receipt.png" } } });

  const providerCalls = network.calls.filter(isProviderCall);
  assert.equal(providerCalls.length, 1, "structured image parsing must not require a second tool-calling round");
  const reply = telegramPayloads(network).findLast((payload) => payload.method === "editMessageText");
  assert.match(reply.text, /Xác nhận tài khoản\/thẻ/i);
  assert.ok(reply.reply_markup.inline_keyboard.flat().some((button) => button.callback_data?.startsWith("draft_acc:")));
  assert.deepEqual(nonSessionWrites(DB), []);
  assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), beforeTransactions);
});

test("Telegram getFile retries transient metadata failures with a fresh abort signal", async (t) => {
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const signals = [];
  let metadataAttempts = 0;
  const routes = [
    { match: (call) => isTelegramCall(call) && call.url.includes("/getFile?"),
      respond: (_call, _callNumber, options) => {
        signals.push(options.signal);
        metadataAttempts++;
        if (metadataAttempts === 1) throw new DOMException("temporary timeout", "TimeoutError");
        return Response.json({ ok: true, result: { file_path: "photos/retried.jpg", file_size: bytes.length } });
      } },
    { match: (call) => isTelegramCall(call) && call.url.includes("/file/bot"), respond: () => new Response(bytes) },
    providerImageDraft(),
  ];
  const { network, post } = await fixture(t, routes);
  await post("/webhook/telegram", { message: { message_id: 78, chat: { id: chat }, caption: "Bill",
    photo: [{ file_id: "fixture-photo", file_size: bytes.length }] } });

  assert.equal(metadataAttempts, 2);
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  assert.ok(signals.every((signal) => !signal.aborted));
  assert.equal(network.calls.filter(isProviderCall).length, 1);
});

for (const mode of ["metadata", "unsafe_path", "too_large", "oversized_header", "oversized_stream", "invalid_image", "network"]) {
  test(`simulator: photo ${mode} fails visibly without calling a provider or writing the ledger`, async (t) => {
    const privateText = "PRIVATE_TELEGRAM_RESPONSE";
    const max = 20 * 1024 * 1024;
    let cancelled = false;
    const routes = [
      { match: (call) => isTelegramCall(call) && call.url.includes("/getFile?"),
        respond: () => {
          if (mode === "network") throw new Error(privateText);
          if (mode === "metadata") return Response.json({ ok: false, description: privateText });
          return Response.json({ ok: true, result: {
            file_path: mode === "unsafe_path" ? "../escape.jpg" : "photos/file_0.jpg",
            file_size: mode === "too_large" ? max + 1 : 8,
          } });
        } },
      { match: (call) => isTelegramCall(call) && call.url.includes("/file/bot"),
        respond: () => mode === "oversized_header"
          ? new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-length": String(max + 1) } })
          : new Response(mode === "oversized_stream" ? new Uint8Array(max + 1) : new Uint8Array([0, 1, 2])) },
    ];
    const { db, DB, env, network, post } = await fixture(t, routes);
    const before = stateFingerprint(db);
    await post("/webhook/telegram", { message: { message_id: 78, chat: { id: chat }, caption: "Hóa đơn",
      photo: [{ file_id: "fixture-photo", file_size: 8 }] } });
    const replies = telegramPayloads(network);
    assert.ok(replies.some((item) => /ảnh Telegram/i.test(item.text || "")));
    assert.ok(!JSON.stringify(replies).includes(privateText) && !JSON.stringify(replies).includes(env.TELEGRAM_BOT_TOKEN));
    assert.equal(network.calls.filter(isProviderCall).length, 0);
    if (mode === "oversized_header") assert.equal(cancelled, true);
    assert.deepEqual(nonSessionWrites(DB), []);
    assert.equal(stateFingerprint(db), before);
  });
}

test("MCP reports an unkeyed lost write acknowledgement as unknown after one fixture commit", async (t) => {
  const { db, DB, env, worker, network } = await fixture(t);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  const before = count();
  const batch = DB.batch.bind(DB);
  let lost = 0;
  DB.batch = async (statements) => {
    const result = await batch(statements);
    if (statements.some((statement) => /\bINSERT\s+INTO\s+transactions\b/i.test(statement.sql))) {
      lost++;
      throw new Error("PRIVATE_DRIVER_ERROR");
    }
    return result;
  };
  const response = await mcpRequest(worker, env, { method: "tools/call", params: {
    name: "submit_finance_transaction", arguments: { ...sample, confirm: true },
  } });
  assert.equal(response.body.error.data.error_code, "WRITE_OUTCOME_UNKNOWN");
  assert.match(response.body.error.message, /may have committed.*before retrying/i);
  assert.ok(!JSON.stringify(response.body).includes("PRIVATE_DRIVER_ERROR"));
  assert.equal(count(), before + 1);
  assert.equal(lost, 1);
  assert.equal(network.calls.length, 0);
});

for (const scenario of [
  { name: "submit", command: "chi 123 VIB", tool: "submit_finance_transaction", args: sample, prefix: "draft",
    outcome: (db) => db.prepare("SELECT id FROM transactions WHERE notes=?").get(sample.notes)?.id },
  { name: "update", command: "sửa giao dịch 456", tool: "update_finance_transaction",
    args: { txn_id: txnId, changes: { amount: 456 } }, prefix: "upd",
    outcome: (db) => db.prepare("SELECT amount FROM transactions WHERE id=?").get(txnId)?.amount === 456 },
  { name: "delete", command: `delete txn ${txnId}`, prefix: "del",
    outcome: (db) => !db.prepare("SELECT id FROM transactions WHERE id=?").get(txnId) },
]) {
  test(`simulator: ${scenario.name} preview, stale button and double click`, async (t) => {
    const routes = scenario.tool ? [providerTool(scenario.tool, scenario.args)] : [];
    const { db, DB, network, post } = await fixture(t, routes);
    const ledgerBefore = db.prepare("SELECT * FROM transactions ORDER BY id").all();
    const preview = async () => {
      assert.equal((await post("/webhook/telegram", text(scenario.command))).status, 200);
      return buttons(network)?.find((item) => item.callback_data?.startsWith(`${scenario.prefix}_ok:`))?.callback_data;
    };
    const old = await preview();
    const current = await preview();
    assert.ok(old && current && old !== current);
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), ledgerBefore);
    assert.deepEqual(nonSessionWrites(DB), []);
    assert.deepEqual(claims(db), []);
    await post("/webhook/telegram", callback(old));
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), ledgerBefore);
    assert.deepEqual(claims(db), []);
    await Promise.all([
      post("/webhook/telegram", callback(current)),
      post("/webhook/telegram", callback(current)),
    ]);
    assert.ok(scenario.outcome(db), `${scenario.name} applies the reviewed decision`);
    const after = db.prepare("SELECT * FROM transactions ORDER BY id").all();
    const recordedClaims = claims(db);
    assert.equal(recordedClaims.length, 1);
    assert.equal(recordedClaims[0].state, "completed");
    assert.equal(recordedClaims[0].idempotency_key, `telegram-draft:${current.split(":")[1]}`);
    await post("/webhook/telegram", callback(current));
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), after);
    assert.deepEqual(claims(db), recordedClaims);
    assert.ok(telegramPayloads(network).some((item) => /đã hết hạn|đã thay đổi|đã được xử lý/i.test(item.text || "")));
    assert.equal(network.calls.filter(isProviderCall).length, scenario.tool ? 2 : 0);
    noExternalServices(network);
  });
}

for (const failure of ["429", "503", "timeout"]) {
  test(`simulator: provider ${failure} is compact and redacted`, async (t) => {
    const sentinel = "PRIVATE_PROVIDER_BODY";
    const { db, DB, network, post } = await fixture(t, [{
      match: isProviderCall,
      respond: () => {
        if (failure === "timeout") throw new DOMException(sentinel, "TimeoutError");
        return new Response(sentinel, { status: Number(failure) });
      },
    }]);
    const before = db.prepare("SELECT * FROM transactions ORDER BY id").all();
    await post("/webhook/telegram", text("chi 50k an trua"));
    const traffic = telegramPayloads(network);
    assert.match(traffic.at(-1).text, /AI Agent đang tạm quá tải/);
    assert.ok(traffic.every((payload) => !JSON.stringify(payload).includes(sentinel)));
    assert.equal(network.calls.filter(isProviderCall).length, 1);
    assert.deepEqual(nonSessionWrites(DB), []);
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), before);
    assert.deepEqual(claims(db), []);
    noExternalServices(network);
  });
}

for (const scenario of ["tamper", "expiry", "confirm_and_replay"]) {
  test(`simulator: Samsung ${scenario} keeps signed-preview and replay guarantees`, async (t) => {
    const { db, DB, network, post } = await fixture(t, [{
      match: isProviderCall,
      respond: () => Response.json({ choices: [{ message: { content: JSON.stringify(sample) } }] }),
    }]);
    const previewResponse = await post("/webhook/samsung", { text: "fixture" });
    assert.equal(previewResponse.status, 200);
    const preview = JSON.parse(previewResponse.text);
    assert.equal(preview.inserted.status, "confirmation_required");
    assert.deepEqual(nonSessionWrites(DB), []);
    assert.deepEqual(claims(db), []);
    const before = stateFingerprint(db);
    const confirm = { confirm: true, confirmation_token: preview.confirmation_token };
    if (scenario === "tamper" || scenario === "expiry") {
      if (scenario === "expiry") t.mock.method(Date, "now", () => new Date().getTime() + 300_001);
      const body = scenario === "tamper" ? { ...confirm, parsed: { ...preview.parsed, amount: 999 } } : confirm;
      const rejected = await post("/webhook/samsung", body);
      assert.equal(rejected.status, 400);
      assert.equal(JSON.parse(rejected.text).error_code, scenario === "tamper" ? "PREVIEW_MISMATCH" : "EXPIRED_CONFIRMATION_TOKEN");
      assert.equal(stateFingerprint(db), before);
      assert.deepEqual(claims(db), []);
    } else {
      const first = JSON.parse((await post("/webhook/samsung", confirm)).text).inserted;
      assert.ok(first.id);
      const after = stateFingerprint(db);
      const replay = JSON.parse((await post("/webhook/samsung", confirm)).text).inserted;
      assert.equal(replay.id, first.id);
      assert.equal(replay.idempotent_replay, true);
      assert.equal(stateFingerprint(db), after);
      assert.equal(claims(db).length, 1);
    }
    assert.equal(network.calls.filter(isProviderCall).length, 1);
    noExternalServices(network);
  });
}

for (const stage of [
  { name: "08:00", now: "2026-12-14T01:00:00Z", cron: "0 1 * * *", button: "autopay_funded:", expected: /Nhắc trước 1 ngày/ },
  { name: "17:00", now: "2026-12-15T10:00:00Z", cron: "0 10 * * *", button: "autopay_exec:", expected: /17:00 - Kiểm tra Auto-Pay/ },
]) {
  test(`simulator: Auto-Pay ${stage.name} reminder cannot post without a reviewed decision`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date(stage.now) });
    const { db, DB, env, network, worker, post, tool } = await fixture(t);
    await tool("upsert_card_autopay_batch", {
      confirm: true, due_date: "2026-12-15", items: [{ card_name: "VCB Visa Signature", amount: 1234 }],
    });
    const cycle = db.prepare("SELECT cycle_id FROM card_autopay_items WHERE statement_amount=1234").get().cycle_id;
    const before = db.prepare("SELECT * FROM transactions ORDER BY id").all();
    DB.log.length = 0;
    network.calls.length = 0;
    const context = strictContext();
    await worker.scheduled({ cron: stage.cron }, env, context);
    await context.settle();
    const reminder = telegramPayloads(network).find((item) =>
      stage.expected.test(item.text || "") && item.text.includes("VCB Visa Signature"));
    assert.ok(reminder, `expected ${stage.name} reminder`);
    const button = reminder.reply_markup.inline_keyboard.flat().find((item) => item.callback_data === `${stage.button}${cycle}`);
    assert.ok(button);
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), before);
    assert.deepEqual(claims(db), []);
    assert.ok(!DB.log.some((entry) => entry.write && /\b(?:INSERT|UPDATE|DELETE)\s+(?:INTO\s+)?(?:public\.)?transactions\b/i.test(entry.sql)));
    await post("/webhook/telegram", callback(button.callback_data));
    assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), before);
    if (stage.name === "08:00") {
      assert.equal(db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(cycle).status, "funded_ready");
      assert.deepEqual(claims(db), []);
    } else {
      const approvalButton = buttons(network)?.find((item) => item.callback_data?.startsWith("batch_ok:"));
      assert.ok(approvalButton, JSON.stringify(telegramPayloads(network).map((item) => ({ method: item.method, text: item.text }))));
      const approval = approvalButton.callback_data;
      assert.deepEqual(claims(db), []);
      await post("/webhook/telegram", callback(approval));
      const after = db.prepare("SELECT * FROM transactions ORDER BY id").all();
      assert.equal(after.length, before.length + 2);
      assert.equal(claims(db).length, 1);
      await post("/webhook/telegram", callback(approval));
      assert.deepEqual(db.prepare("SELECT * FROM transactions ORDER BY id").all(), after);
    }
    assert.equal(network.calls.filter(isProviderCall).length, 0);
    noExternalServices(network);
  });
}
