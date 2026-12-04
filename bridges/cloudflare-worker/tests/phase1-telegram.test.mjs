/**
 * Phase 1 characterization: Telegram webhook fixtures driven in-process (no real Telegram, AI provider, GAS or Turso).
 * Proves the deterministic slash fast paths never reach an AI provider, that provider outages degrade to a compact
 * message, and that callback double-clicks stay idempotent. Expected texts are goldens captured before the refactor.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createD1Binding, createSchemaDatabase, ledgerWrites } from "./helpers/d1.mjs";
import { expectGolden } from "./helpers/golden.mjs";
import { installFetchRecorder, isProviderCall, isTelegramCall, telegramRoute } from "./helpers/network.mjs";
import { TEST_TOKEN, createContext, httpRequest, loadWorker, TEST_ORIGIN } from "./helpers/worker.mjs";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const seedSql = fs.readFileSync(path.join(fixturesDir, "phase1-telegram-seed.sql"), "utf8");
const CHAT_ID = 424242;
const PROVIDER_SENTINEL = "RAW_PROVIDER_PAYLOAD_SENTINEL";
const FIXTURE_UUID = /^(?:f1000000|e1000000)-/;

let worker;
let network;
let updateSequence = 0;

before(async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T10:00:00+07:00") });
  worker = await loadWorker();
});

test("duplicate Telegram update_id is acknowledged without replaying the command", async () => {
  const { env, db } = createFixtureEnv();
  const update = textUpdate("/autopay");
  await sendUpdate(env, update);
  await sendUpdate(env, update);
  assert.equal(network.calls.filter(isTelegramCall).filter((call) => call.url.endsWith("/sendMessage")).length, 1);
  assert.equal(db.prepare("SELECT state FROM finance_idempotency WHERE operation='telegram_update' AND idempotency_key=?")
    .get(String(update.update_id)).state, "completed");
});

test("Telegram webhook temporarily accepts the previous secret during rotation", async () => {
  const { env } = createFixtureEnv({ TELEGRAM_WEBHOOK_SECRET_PREVIOUS: "previous-webhook" });
  const ctx = createContext();
  const response = await worker.fetch(new Request(`${TEST_ORIGIN}/webhook/telegram`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "previous-webhook" },
    body: JSON.stringify(textUpdate("/help")),
  }), env, ctx);
  await ctx.settle();
  assert.equal(response.status, 200);
  assert.ok(!(await response.text()).includes("previous-webhook"));
  const rejected = await worker.fetch(new Request(`${TEST_ORIGIN}/webhook/telegram`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "unrecognized-webhook" },
    body: JSON.stringify(textUpdate("/help")),
  }), env, createContext());
  assert.equal(rejected.status, 403);
});

after(() => {
  mock.timers.reset();
});

beforeEach(() => {
  updateSequence = 0;
  network = installFetchRecorder([telegramRoute()]);
});

afterEach(() => {
  network.restore();
});

function createFixtureEnv(overrides = {}) {
  const db = createSchemaDatabase([seedSql]);
  const binding = createD1Binding(db, { onStatement: () => mock.timers.tick(1) });
  const env = {
    DB_BACKEND: "d1",
    DB: binding,
    BRIDGE_API_TOKEN: TEST_TOKEN,
    TELEGRAM_BOT_TOKEN: `123456789:${"a".repeat(35)}`,
    TELEGRAM_CHAT_ID: String(CHAT_ID),
    TELEGRAM_WEBHOOK_SECRET: "fixture-webhook",
    GROQ_API_KEY: "groq-test-key",
    GROQ_MODEL: "groq-test-model",
    MISTRAL_API_KEY: "mistral-test-key",
    GEMINI_API_KEY: "gemini-test-key",
    GEMINI_MODEL: "gemini-test-model",
    ...overrides,
  };
  return { env, db, binding };
}

async function sendUpdate(env, update) {
  const ctx = createContext();
  const response = await worker.fetch(new Request(`${TEST_ORIGIN}/webhook/telegram`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "fixture-webhook" },
    body: JSON.stringify(update),
  }), env, ctx);
  await ctx.settle();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "OK");
}

const textUpdate = (text) => ({ update_id: ++updateSequence, message: { message_id: 10, chat: { id: CHAT_ID }, text } });
const callbackUpdate = (data) => ({
  update_id: ++updateSequence,
  callback_query: { id: "cb-1", data, message: { message_id: 77, chat: { id: CHAT_ID }, text: "fixture card" } },
});

function normalizeText(text) {
  return String(text ?? "")
    .replace(/\d+ms/g, "Nms")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (id) => (FIXTURE_UUID.test(id) ? id : "<uuid>"));
}

function telegramTraffic(calls) {
  return calls.filter(isTelegramCall).map((call) => {
    const payload = call.body ? JSON.parse(call.body) : {};
    return {
      method: call.url.split("/").pop(),
      text: payload.text === undefined ? undefined : normalizeText(payload.text),
      reply_markup: payload.reply_markup === undefined ? undefined : JSON.parse(normalizeText(JSON.stringify(payload.reply_markup))),
    };
  });
}

function outboundHosts(calls) {
  return [...new Set(calls.map((call) => call.host))].sort();
}

function financialWrites(binding) {
  return ledgerWrites(binding).filter((entry) => !/finance_idempotency/i.test(entry.sql));
}

async function runDeterministicCommand(command) {
  const { env, binding } = createFixtureEnv();
  await sendUpdate(env, textUpdate(command));
  assert.equal(network.calls.filter(isProviderCall).length, 0, `${command} must not call any AI provider`);
  assert.deepEqual(outboundHosts(network.calls), ["api.telegram.org"]);
  const sideEffects = ledgerWrites(binding).filter((entry) => !/CREATE TABLE IF NOT EXISTS/i.test(entry.sql));
  assert.equal(
    sideEffects.filter((entry) => !/finance_idempotency/i.test(entry.sql)).length,
    0,
    `${command} must not write ledger data`,
  );
  const traffic = telegramTraffic(network.calls);
  assert.ok(traffic.some((entry) => entry.method === "sendMessage"), `${command} replies with sendMessage`);
  return traffic;
}

test("/batch vcb signature stays on the deterministic fast path without AI", async () => {
  const traffic = await runDeterministicCommand("/batch vcb signature");
  const reply = traffic.find((entry) => entry.method === "sendMessage");
  assert.match(reply.text, /VCB Visa Signature/);
  assert.match(reply.text, /Auto-Pay Batch Fast-Path \(0 token/);
  expectGolden("telegram.batch_vcb_signature", traffic);
});

test("authenticated Telegram webhook admin registers the configured secret without exposing it", async () => {
  network.restore();
  network = installFetchRecorder([{
    match: isTelegramCall,
    respond: (call) => {
      if (call.url.endsWith("/setWebhook")) return Response.json({ ok: true, result: true });
      if (call.url.endsWith("/getWebhookInfo")) {
        return Response.json({
          ok: true,
          result: {
            url: `${TEST_ORIGIN}/webhook/telegram`,
            pending_update_count: 3,
            last_error_message: "",
          },
        });
      }
      throw new Error(`Unexpected Telegram method: ${call.url}`);
    },
  }]);
  const { env } = createFixtureEnv();
  const response = await httpRequest(worker, env, "/api/telegram-webhook", {
    method: "POST",
    headers: { "X-Bridge-Token": TEST_TOKEN, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 200);
  const payload = JSON.parse(response.text);
  assert.equal(payload.status, "ok");
  assert.equal(payload.telegram.status, "configured");
  assert.equal(payload.pending_updates_dropped, false);
  assert.equal(payload.webhook.pending_update_count, 3);
  assert.equal(payload.expected_url, `${TEST_ORIGIN}/webhook/telegram`);
  const setWebhook = network.calls.find((call) => call.url.endsWith("/setWebhook"));
  const body = JSON.parse(setWebhook.body);
  assert.equal(body.secret_token, env.TELEGRAM_WEBHOOK_SECRET);
  assert.equal(body.url, `${TEST_ORIGIN}/webhook/telegram`);
  assert.equal(body.drop_pending_updates, false);
  assert.deepEqual(body.allowed_updates, ["message", "callback_query"]);
  assert.equal(network.calls.some((call) => call.body?.includes(env.TELEGRAM_BOT_TOKEN)), false);
  assert.equal(response.text.includes(env.TELEGRAM_WEBHOOK_SECRET), false);
});

test("Telegram webhook admin fails closed when production bindings are incomplete", async () => {
  const { env } = createFixtureEnv({ TELEGRAM_WEBHOOK_SECRET: "" });
  const response = await httpRequest(worker, env, "/api/telegram-webhook", {
    method: "GET",
    headers: { "X-Bridge-Token": TEST_TOKEN },
  });
  assert.equal(response.status, 503);
  assert.equal(JSON.parse(response.text).telegram.status, "misconfigured");
  assert.equal(network.calls.filter(isTelegramCall).length, 0);
});

test("/batch vcb visa resolves from_due_date 2026-11-23 to the 2026-12-15 VCB Signature cycle without AI", async () => {
  const traffic = await runDeterministicCommand("/batch vcb visa");
  const reply = traffic.find((entry) => entry.method === "sendMessage");
  assert.match(reply.text, /VCB Visa Signature/);
  assert.match(reply.text, /Auto-Pay Batch Fast-Path \(0 token/);
  assert.ok(reply.reply_markup.inline_keyboard.some((row) => row.some((button) =>
    String(button.callback_data).startsWith("autopay_view:UPCOMING:"))));
  assert.match(reply.text, /15\/12|2026-12-15|12-15/);
  expectGolden("telegram.batch_vcb_visa", traffic);
});

test("/batch YYYY-MM MBB lists the saved month dashboard instead of treating MBB as a cluster", async () => {
  const { env, db } = createFixtureEnv();
  db.exec(`
    INSERT INTO card_autopay_cycles (
      id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date,
      status, total_amount, export_bank
    ) VALUES (
      'export-mbb-vcb', '2026-12', 'f1000000-0000-4000-8000-000000000006_DUE15',
      'VCB Visa Signature', 'f1000000-0000-4000-8000-000000000006', 15, '2026-12-15',
      'batch_ready', 495000, 'MBB'
    );
    INSERT INTO card_autopay_items (id, cycle_id, card_account_id, statement_amount, status)
    VALUES ('export-mbb-vcb-item', 'export-mbb-vcb', 'f1000000-0000-4000-8000-000000000007', 495000, 'pending');
    INSERT INTO card_autopay_cycles (
      id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date,
      status, total_amount, export_bank
    ) VALUES (
      'export-mbb-hdb-old', '2026-05', 'stale-hdb', 'HDBank EzCard #Rei', NULL, 5, '2026-05-05',
      'batch_ready', 5941947, 'MBB'
    );
  `);
  await sendUpdate(env, textUpdate("/batch 2026-12 MBB"));
  const traffic = telegramTraffic(network.calls);
  const reply = traffic.find((entry) => entry.method === "sendMessage");
  assert.match(reply.text, /Auto-Pay Dashboard — 2026-12 • Batch MBB/);
  assert.match(reply.text, /Tổng: \*1 cụm thẻ/);
  assert.match(reply.text, /495\.000/);
  assert.match(reply.text, /Còn trên Sheet, ngoài kỳ hiện tại/);
  assert.match(reply.text, /HDBank EzCard #Rei — 2026-05: 5\.941\.947 ₫/);
  assert.doesNotMatch(reply.text, /Không tìm thấy cụm Auto-Pay/);
  assert.match(reply.text, /Auto-Pay Batch Fast-Path \(0 token/);

  await sendUpdate(env, textUpdate("/autopay 2026-12 mbb"));
  const autopay = telegramTraffic(network.calls).filter((entry) => entry.method === "sendMessage").at(-1);
  assert.match(autopay.text, /Auto-Pay Dashboard — 2026-12 • Batch MBB/);
  assert.match(autopay.text, /Tổng: \*1 cụm thẻ trong kỳ/);
  assert.match(autopay.text, /495\.000/);
  const button = autopay.reply_markup.inline_keyboard.flat().find((item) => item.text.includes("VCB"));
  assert.ok(button);
  await sendUpdate(env, callbackUpdate(button.callback_data));
  const detail = telegramTraffic(network.calls).filter((entry) => entry.method === "editMessageText").at(-1);
  assert.match(detail.text, /VCB Visa Signature/);
  assert.match(detail.text, /2026-12-15/);
});

test("natural Auto-Pay batch prompt stays deterministic and opens the advertised cluster", async () => {
  const traffic = await runDeterministicCommand("Lưu batch VCB Visa Signature kỳ 2026-12");
  const reply = traffic.find((entry) => entry.method === "sendMessage");
  assert.match(reply.text, /VCB Visa Signature/);
  assert.match(reply.text, /Auto-Pay Batch Fast-Path \(0 token/);
  assert.match(reply.text, /2026-12-15|15\/12/);
  assert.ok(reply.reply_markup?.inline_keyboard?.length > 0);
});

test("numeric Auto-Pay cluster names stay on the deterministic fast path", async () => {
  const traffic = await runDeterministicCommand("Lưu batch VIB Online 2in1 kỳ 2026-12");
  const reply = traffic.find((entry) => entry.method === "sendMessage");
  assert.match(reply.text, /VIB Online 2in1/);
  assert.match(reply.text, /Auto-Pay Batch Fast-Path \(0 token/);
});

test("amount-bearing batch prompts stay on the provider tool flow", async () => {
  network.restore();
  network = installFetchRecorder([
    telegramRoute(),
    { match: isProviderCall, respond: () => Response.json({ choices: [{ message: { role: "assistant", content: "Cần xác nhận batch" } }] }) },
  ]);
  const { env } = createFixtureEnv();
  for (const text of [
    "Lưu batch VCB Visa Signature kỳ 2026-12: 8.608.133 đ",
    "Lưu batch VCB Visa Signature 8.608.133 đ kỳ 2026-12",
    "Nhập batch VCB Visa Signature 500đ kỳ 2026-12",
    "Nhập batch VCB Visa Signature 500000 kỳ 2026-12",
  ]) {
    await sendUpdate(env, textUpdate(text));
  }
  assert.ok(network.calls.filter(isProviderCall).length >= 4);
});

test("/autopay shows every card cluster without AI", async () => {
  const traffic = await runDeterministicCommand("/autopay");
  assert.match(traffic.find((entry) => entry.method === "sendMessage").text, /Fast-Path \(0 token/);
  expectGolden("telegram.autopay", traffic);
});

test("/balance VIB reads Live DB views without AI", async () => {
  const traffic = await runDeterministicCommand("/balance VIB");
  assert.match(traffic.find((entry) => entry.method === "sendMessage").text, /Tài khoản ngân hàng[\s\S]*VIB/);
  expectGolden("telegram.balance_vib", traffic);
});

test("natural-language latest-transaction plus balance query returns both for the requested account", async () => {
  const { env, db } = createFixtureEnv();
  db.exec(`
    INSERT INTO accounts (id, name, type, initial_balance, is_active) VALUES
      ('f1000000-0000-4000-8000-000000000009', 'VPBank', 'bank', 1200000, 1),
      ('f1000000-0000-4000-8000-000000000010', 'Sacombank', 'bank', 900000, 1);
    INSERT INTO transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, created_at, is_sync_sheet) VALUES
      ('e1000000-0000-4000-8000-000000000003', 150000, 150000, 'expense', 'f1000000-0000-4000-8000-000000000009', '650df87e-4c0a-447a-b7a9-34d258862a51', '2026-11-22T12:00:00+07:00', 'VPBank latest purchase', 'posted', '2026-11-22 05:00:00', 0),
      ('e1000000-0000-4000-8000-000000000004', 250000, 250000, 'expense', 'f1000000-0000-4000-8000-000000000010', '650df87e-4c0a-447a-b7a9-34d258862a51', '2026-11-23T12:00:00+07:00', 'Other bank purchase', 'posted', '2026-11-23 05:00:00', 0);
  `);
  await sendUpdate(env, textUpdate("Txn gần nhất của tài khoản vpbank và số dư"));
  const reply = telegramTraffic(network.calls).find((entry) => entry.method === "sendMessage")?.text || "";
  assert.match(reply, /VPBank latest purchase/);
  assert.match(reply, /Số dư riêng/);
  assert.doesNotMatch(reply, /Other bank purchase/);
  assert.equal(network.calls.filter(isProviderCall).length, 0);
});

test("/trace VIB reconciles against the DB without AI or writes", async () => {
  const traffic = await runDeterministicCommand("/trace VIB 224284848");
  expectGolden("telegram.trace_vib", traffic);
});

for (const [command, expected] of [
  ["/debts", /Không có công nợ nào đang mở/],
  ["/today", /5 giao dịch gần nhất/],
  ["/recent", /5 giao dịch gần nhất/],
]) {
  test(`${command} returns the deterministic fixture without AI`, async () => {
    const traffic = await runDeterministicCommand(command);
    const reply = traffic.find((entry) => entry.method === "sendMessage");
    assert.match(reply.text, expected);
    if (command !== "/debts") {
      assert.match(reply.text, /e1000000-0000-4000-8000-000000000002/);
      assert.match(reply.text, /e1000000-0000-4000-8000-000000000001/);
    }
  });
}

test("/undo asks for confirmation with the latest posted transaction and writes nothing", async () => {
  const traffic = await runDeterministicCommand("/undo");
  const reply = traffic.find((entry) => entry.method === "sendMessage");
  assert.match(reply.text, /e1000000-0000-4000-8000-000000000002/);
  const callbacks = reply.reply_markup.inline_keyboard.flat().map((button) => button.callback_data).filter(Boolean);
  assert.deepEqual(callbacks, ["del_ok:<uuid>", "del_cancel:<uuid>"]);
  expectGolden("telegram.undo", traffic);
});

test("typo guard answers locally without AI", async () => {
  const { env } = createFixtureEnv();
  await sendUpdate(env, textUpdate("v"));
  assert.equal(network.calls.filter(isProviderCall).length, 0);
  expectGolden("telegram.typo_guard", telegramTraffic(network.calls));
});

test("all providers returning 429/503 degrade to a compact fallback without leaking provider JSON", async () => {
  network.restore();
  const statusByHost = { "api.groq.com": 429, "api.mistral.ai": 503, "generativelanguage.googleapis.com": 429 };
  network = installFetchRecorder([
    telegramRoute(),
    {
      match: isProviderCall,
      respond: (call) => new Response(JSON.stringify({ error: { message: `${PROVIDER_SENTINEL} ${call.host}` } }), {
        status: statusByHost[call.host] ?? 503,
        headers: { "Content-Type": "application/json" },
      }),
    },
  ]);
  const { env, binding } = createFixtureEnv();
  await sendUpdate(env, textUpdate("chi 50k an trua"));

  const providerHosts = outboundHosts(network.calls.filter(isProviderCall));
  assert.deepEqual(providerHosts, ["api.groq.com", "api.mistral.ai", "generativelanguage.googleapis.com"]);
  const traffic = telegramTraffic(network.calls);
  const finalReply = traffic.at(-1);
  assert.equal(finalReply.method, "editMessageText");
  assert.match(finalReply.text, /AI Agent đang tạm quá tải/);
  for (const entry of traffic) assert.ok(!String(entry.text).includes(PROVIDER_SENTINEL), "provider payload must never reach Telegram");
  assert.equal(financialWrites(binding).length, 0);
  expectGolden("telegram.provider_outage", { provider_hosts: providerHosts, traffic });
});

test("provider timeouts return the compact fallback without exposing error details", async () => {
  network.restore();
  network = installFetchRecorder([
    telegramRoute(),
    { match: isProviderCall, respond: () => { throw new DOMException(PROVIDER_SENTINEL, "TimeoutError"); } },
  ]);
  const { env, binding } = createFixtureEnv();
  await sendUpdate(env, textUpdate("chi 50k an trua"));

  assert.equal(network.calls.filter(isProviderCall).length, 3);
  const traffic = telegramTraffic(network.calls);
  assert.match(traffic.at(-1).text, /AI Agent đang tạm quá tải/);
  assert.ok(traffic.every((entry) => !String(entry.text).includes(PROVIDER_SENTINEL)));
  assert.equal(financialWrites(binding).length, 0);
});

test("natural-language transaction claims require a selected finance tool and cannot write without approval", async () => {
  network.restore();
  network = installFetchRecorder([
    telegramRoute(),
    { match: isProviderCall, respond: () => Response.json({ choices: [{ message: { role: "assistant", content: "Đã lưu giao dịch" } }] }) },
  ]);
  const { env, binding } = createFixtureEnv();
  await sendUpdate(env, textUpdate("chi 50k an trua"));
  const providers = network.calls.filter(isProviderCall);
  assert.ok(providers.length >= 2, "the agent must request grounding again after a tool-free answer");
  assert.ok(providers.every((call) =>
    JSON.parse(call.body).tools.some((tool) => tool.function.name === "submit_finance_transaction")));
  const traffic = telegramTraffic(network.calls);
  assert.match(traffic.at(-1).text, /AI Agent đang tạm quá tải/);
  assert.ok(traffic.every((entry) => !String(entry.text).includes("Đã lưu giao dịch")));
  assert.equal(financialWrites(binding).length, 0);
});

test("legacy callback cannot cancel an unsigned action on either click", async () => {
  const { env, db, binding } = createFixtureEnv();
  db.prepare("INSERT INTO telegram_sessions (chat_id, history, pending_action) VALUES (?, '[]', ?)").run(
    String(CHAT_ID),
    JSON.stringify({ type: "submit_draft", draft: { amount: 10000, type: "expense", account_name: "VIB", category_name: "Uncategorized" } }),
  );
  await sendUpdate(env, callbackUpdate("draft_cancel"));
  await sendUpdate(env, callbackUpdate("draft_cancel"));

  const traffic = telegramTraffic(network.calls);
  const edits = traffic.filter((entry) => entry.method === "editMessageText");
  assert.equal(edits.length, 2);
  assert.match(edits[0].text, /đã hết hạn/);
  assert.match(edits[1].text, /đã hết hạn/);
  assert.ok(db.prepare("SELECT pending_action FROM telegram_sessions WHERE chat_id=?").get(String(CHAT_ID)).pending_action);
  assert.equal(traffic.filter((entry) => entry.method === "answerCallbackQuery").length, 2);
  assert.equal(network.calls.filter(isProviderCall).length, 0);
  assert.equal(financialWrites(binding).length, 0);
  expectGolden("telegram.callback_double_click", traffic);
});
