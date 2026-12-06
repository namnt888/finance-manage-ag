/**
 * Phase 5B characterization: one deterministic Auto-Pay transcript driven through createAutopayCycleTools against an
 * in-memory SQLite/D1 double (never Live Turso, Telegram, GAS or an AI provider). It records MCP tool results, every
 * Telegram send/edit, every DML statement with parameters, read counts and the final cycle/item state. The golden was
 * captured from the pre-split autopay_cycle.mjs, so the extracted autopay/* modules must reproduce it byte-for-byte.
 * Regenerate deliberately (and review the diff) with: UPDATE_PHASE5_AUTOPAY_GOLDEN=1 node --test tests/phase5-autopay.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createAutopayCycleTools, getVnDateParts, roundUpTopup } from "../src/autopay/index.mjs";
import { executeSqlTransaction, queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";

const goldenPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/phase5-autopay-golden.json");
const updating = process.env.UPDATE_PHASE5_AUTOPAY_GOLDEN === "1";
const CHAT = "424242";

const seed = `
INSERT INTO categories (id, code, name, type, is_active) VALUES
 ('cat-pay','credit_pay','Credit Pay','income',1),
 ('cat-other-income','salary','Salary','income',1);
INSERT INTO accounts (id, name, type, initial_balance, is_active, credit_limit, parent_id, payment_due_day, account_number) VALUES
 ('acc-vib','VIB','bank',5000000,1,0,NULL,NULL,'383874'),
 ('acc-vib-online','VIB Online 2in1','credit_card',0,1,30000000,NULL,5,'383874'),
 ('acc-vib-super','VIB Super Card','credit_card',0,1,20000000,NULL,5,NULL),
 ('acc-vib-child','VIB Super Card Supplement','credit_card',0,1,10000000,'acc-vib-super',NULL,NULL),
 ('acc-vcb','Vcb Salad','bank',20000000,1,0,NULL,NULL,'9389191959'),
 ('acc-vcb-sig','VCB Visa Signature','credit_card',0,1,150000000,NULL,15,NULL),
 ('acc-tcb-mom','Techcombank - Mom','bank',100000,1,0,NULL,NULL,NULL),
 ('acc-tcb-mom-card','TCB Mom Visa','credit_card',0,1,15000000,NULL,25,NULL),
 ('acc-hsbc','HSBC Live Plus','credit_card',0,1,10000000,NULL,31,NULL),
 ('acc-off','VIB Inactive Card','credit_card',0,0,10000000,NULL,5,NULL),
 ('acc-nodue','MSB Nodue Card','credit_card',0,1,10000000,NULL,NULL,NULL),
 ('acc-yield','VIB Yield Jar','bank',700000,1,0,'acc-vib',NULL,NULL);
INSERT INTO transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status) VALUES
 ('txn-spend-online',4000000,4000000,'expense','acc-vib-online','cat-pay','2026-11-10T12:00:00+07:00','fixture spend','posted'),
 ('txn-spend-sig',2500000,2500000,'expense','acc-vcb-sig','cat-pay','2026-11-11T12:00:00+07:00','fixture spend','posted'),
 ('txn-spend-hsbc',600000,600000,'expense','acc-hsbc','cat-pay','2026-11-12T12:00:00+07:00','fixture spend','posted'),
 ('txn-paid-super',1500000,1500000,'income','acc-vib-super','cat-pay','2026-12-02T09:00:00+07:00','fixture direct pay','posted');
`;

const at = (iso) => new Date(iso);
const squash = (sql) => String(sql).replace(/\s+/g, " ").trim();

function setup() {
  const db = createSchemaDatabase([seed]);
  const DB = createD1Binding(db);
  const env = { DB_BACKEND: "d1", DB };
  const telegram = [];
  const previews = [];
  const sessions = new Map();
  const deps = {
    config: { telegramBotToken: () => "fixture-bot", telegramChatId: () => CHAT },
    queryPrimary,
    executeSqlTransaction,
    assertPrimaryWritable: async (e) => { await queryPrimary(e, "SELECT 1 AS ok"); },
    previewPayment: async (_env, chatId, msgId, cycleId) => { previews.push({ chatId, msgId, cycleId }); return "preview"; },
    sendTgText: async (_env, chatId, text, replyMarkup) => { telegram.push({ method: "send", chatId, text, replyMarkup: replyMarkup ?? null }); },
    editTgText: async (_env, chatId, msgId, text, replyMarkup) => { telegram.push({ method: "edit", chatId, msgId, text, replyMarkup: replyMarkup ?? null }); },
  };
  const session = {
    loadTgSession: async (_env, chatId) => structuredClone(sessions.get(String(chatId)) ?? { history: [], pending_action: null }),
    saveTgSession: async (_env, chatId, history, pending) => { sessions.set(String(chatId), { history, pending_action: pending }); },
  };
  return { db, DB, env, telegram, previews, sessions, deps, session, tools: createAutopayCycleTools(deps) };
}

function cycleState(db) {
  const cycles = db.prepare(`SELECT cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status,
    total_amount, notes, last_notified_stage, funded_confirmed_at IS NOT NULL AS funded, completed_at IS NOT NULL AS completed
    FROM card_autopay_cycles ORDER BY cycle_month, cluster_key`).all();
  const items = db.prepare(`SELECT c.cycle_month, c.cluster_key, i.card_account_id, i.statement_amount, i.status,
    i.bank_out_txn_id, i.card_in_txn_id FROM card_autopay_items i JOIN card_autopay_cycles c ON c.id = i.cycle_id
    ORDER BY c.cycle_month, c.cluster_key, i.card_account_id`).all();
  return { cycles: cycles.map((r) => ({ ...r })), items: items.map((r) => ({ ...r })) };
}

/** Replaces random UUIDs with stable placeholders by first appearance; fixture IDs are not UUIDs and stay readable. */
function normalizeUuids(value) {
  const seen = new Map();
  return JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (uuid) => {
    if (!seen.has(uuid)) seen.set(uuid, `<uuid:${seen.size + 1}>`);
    return seen.get(uuid);
  }));
}

async function runTranscript() {
  const f = setup();
  const transcript = [];
  const cycleId = (month, needle) => f.db.prepare("SELECT id FROM card_autopay_cycles WHERE cycle_month=? AND cluster_name LIKE ?")
    .get(month, `%${needle}%`)?.id ?? "missing";
  const step = async (name, run) => {
    const logStart = f.DB.log.length, tgStart = f.telegram.length, previewStart = f.previews.length;
    const entry = { step: name };
    try {
      entry.result = (await run()) ?? null;
    } catch (error) {
      entry.error = String(error?.message ?? error);
    }
    const statements = f.DB.log.slice(logStart);
    entry.reads = statements.filter((s) => !s.write).length;
    entry.writes = statements.filter((s) => s.write).map((s) => ({ sql: squash(s.sql), params: s.params }));
    entry.telegram = f.telegram.slice(tgStart);
    entry.previews = f.previews.slice(previewStart);
    transcript.push(entry);
  };
  const { handlers } = f.tools;
  const get = (args) => handlers.get_card_autopay_cycles(f.env, args);
  const upsert = (args) => handlers.upsert_card_autopay_batch(f.env, args);
  const callback = (data, msgId = 900) => f.tools.handleAutopayCallback(f.env, { chatId: CHAT, msgId, data, ...f.session });
  const text = async (value) => f.tools.handleAutopayTextInput(f.env, {
    chatId: CHAT, text: value, session: await f.session.loadTgSession(f.env, CHAT), saveTgSession: f.session.saveTgSession,
  });

  transcript.push({ step: "tool definitions", result: f.tools.tools, exports: Object.keys(f.tools).sort() });
  transcript.push({ step: "pure helpers", result: {
    vn: getVnDateParts(at("2026-11-30T18:30:00Z")),
    topups: [0, -5, 1, 99999, 100000, 100001, 2345678, Number.NaN].map(roundUpTopup),
  } });

  // Cluster resolution and MCP read aliases (Date mocked to 2026-11-23 10:00 VN).
  await step("get default upcoming", () => get({}));
  await step("get from_due_date 2026-11-23", () => get({ from_due_date: "2026-11-23" }));
  await step("get null aliases", () => get({ cycle_month: null, due_date: null, from_due_date: null }));
  await step("get cycle_month 2026-12", () => get({ cycle_month: "2026-12" }));
  await step("get due_date VCB 2026-12-15", () => get({ due_date: "2026-12-15" }));
  await step("get cluster_filter vcb visa", () => get({ from_due_date: "2026-11-23", cluster_filter: "vcb visa" }));
  await step("get cluster_filter bank name", () => get({ cycle_month: "2026-12", cluster_filter: "Techcombank" }));
  await step("get invalid month", () => get({ cycle_month: "2026/12" }));

  // Upsert previews: every alias shape, confirm omitted/false never writes.
  await step("preview items", () => upsert({ cycle_month: "2026-12", items: [{ card_name: "VIB Online 2in1", amount: 4000000 }] }));
  await step("preview entries statement_amount", () => upsert({ due_date: "2026-12-05", entries: [{ account_name: "vib online", statement_amount: 4000000 }] }));
  await step("preview cards card_account_id", () => upsert({ cycle_month: "2026-12", cards: [{ card_account_id: "acc-vib-online", amount: 3000000 }], confirm: false }));
  await step("preview root account_name amount", () => upsert({ cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 2500000 }));
  await step("preview root card_name statement_amount", () => upsert({ due_date: "2026-12-15", card_name: "vcb visa", statement_amount: 2500000 }));
  await step("preview root card_account_id", () => upsert({ cycle_month: "2026-12", card_account_id: "acc-hsbc", amount: 600000 }));
  await step("preview cluster_key + source alias", () => upsert({
    cycle_month: "2026-12", cluster_key: "acc-vib_DUE05", source_account: "Vcb Salad", notes: "fixture",
    items: [{ card_name: "VIB Online 2in1", amount: 4000000 }, { card_name: "VIB Super Card", amount: 1500000 }],
  }));
  await step("preview source_bank_id", () => upsert({ cycle_month: "2026-12", source_bank_id: "acc-tcb-mom", items: [{ card_name: "TCB Mom", amount: 1 }] }));
  await step("preview default month null aliases", () => upsert({ cycle_month: null, due_date: null, source_bank_name: null, account_name: "TCB Mom Visa", amount: 0 }));
  await step("error root shorthand without amount", () => upsert({ cycle_month: "2026-12", account_name: "VIB Online 2in1" }));
  await step("error no items", () => upsert({ cycle_month: "2026-12" }));
  await step("error item missing amount", () => upsert({ cycle_month: "2026-12", items: [{ card_name: "VIB Online 2in1" }] }));
  await step("error unknown cluster", () => upsert({ cycle_month: "2026-12", cluster_key: "nope", items: [{ card_name: "VIB Online", amount: 1 }] }));
  await step("error unknown card", () => upsert({ cycle_month: "2026-12", items: [{ card_name: "No Such Card", amount: 1 }] }));
  await step("error cross-cluster", () => upsert({ cycle_month: "2026-12", items: [{ card_name: "VIB Online 2in1", amount: 1 }, { card_name: "VCB Visa Signature", amount: 1 }] }));
  await step("error due mismatch", () => upsert({ due_date: "2026-12-06", items: [{ card_name: "VIB Online 2in1", amount: 1 }] }));
  await step("error source bank missing", () => upsert({ cycle_month: "2026-12", source_bank_name: "Nope", items: [{ card_name: "VIB Online 2in1", amount: 1 }] }));
  await step("error schema type", () => upsert({ cycle_month: "2026-12", items: [{ card_name: "VIB Online 2in1", amount: -1 }] }));

  // Confirmed saves and the state they expose.
  await step("confirm VIB batch", () => upsert({ due_date: "2026-12-05", notes: "fixture vib", confirm: true,
    items: [{ card_name: "VIB Online 2in1", amount: 4000000 }, { card_name: "VIB Super Card", amount: 1500000 }] }));
  await step("confirm VIB batch again (upsert)", () => upsert({ due_date: "2026-12-05", confirm: true,
    items: [{ card_name: "VIB Online 2in1", amount: 4200000 }, { card_name: "VIB Super Card", amount: 1500000 }] }));
  await step("get after VIB save", () => get({ due_date: "2026-12-05" }));

  // Cron 08:00 / 17:00 state machine.
  await step("cron 08h 2026-11-25 (T-0 TCB Mom)", () => f.tools.runAutopayCron(f.env, { stage: "08h", now: at("2026-11-25T01:00:00Z") }));
  await step("cron 08h 2026-11-25 again", () => f.tools.runAutopayCron(f.env, { stage: "08h", now: at("2026-11-25T01:00:00Z") }));
  await step("cron 08h 2026-12-04 (T-1 VIB)", () => f.tools.runAutopayCron(f.env, { stage: "08h", now: at("2026-12-04T01:00:00Z") }));
  await step("callback funded VIB", () => callback(`autopay_funded:${cycleId("2026-12", "VIB")}`));
  await step("callback funded VIB double click", () => callback(`autopay_funded:${cycleId("2026-12", "VIB")}`));
  await step("cron 08h 2026-12-05 (T-10 VCB, VIB funded)", () => f.tools.runAutopayCron(f.env, { stage: "08h", now: at("2026-12-05T01:00:00Z") }));
  await step("cron 17h 2026-12-05 (VIB confirm)", () => f.tools.runAutopayCron(f.env, { stage: "17h", now: at("2026-12-05T10:00:00Z") }));
  await step("cron 17h 2026-12-15 (VCB missing → none)", () => f.tools.runAutopayCron(f.env, { stage: "17h", now: at("2026-12-15T10:00:00Z") }));
  await step("cron 08h 2026-12-30 (HSBC clamped 31)", () => f.tools.runAutopayCron(f.env, { stage: "08h", now: at("2026-12-30T01:00:00Z") }));
  await step("cron unknown stage", () => f.tools.runAutopayCron(f.env, { stage: "noon", now: at("2026-12-05T05:00:00Z") }));

  // Telegram callbacks: navigation, idempotent toggles, wizard.
  const vib = cycleId("2026-12", "VIB");
  const vcb = cycleId("2026-12", "VCB");
  await step("callback home upcoming", () => callback("autopay_home:UPCOMING"));
  await step("callback home month", () => callback("autopay_home:2026-12"));
  await step("callback view upcoming 0", () => callback("autopay_view:UPCOMING:0"));
  await step("callback view month 1", () => callback("autopay_view:2026-12:1"));
  await step("callback view missing index", () => callback("autopay_view:2026-12:99"));
  await step("callback refresh VIB", () => callback(`autopay_refresh:${vib}`));
  await step("callback snooze VIB", () => callback(`autopay_snooze:${vib}`));
  await step("callback exec VIB", () => callback(`autopay_exec:${vib}`));
  await step("callback exec VIB double click", () => callback(`autopay_exec:${vib}`));
  await step("callback unknown cycle", () => callback("autopay_funded:does-not-exist"));
  await step("callback no cycle id", () => callback("autopay_funded"));
  await step("callback unknown action", () => callback(`autopay_unknown:${vib}`));
  await step("callback wizard zero without session", () => callback("autopay_wiz_zero"));
  await step("callback input VCB wizard", () => callback(`autopay_input:${vcb}`, 901));
  await step("text invalid amount", () => text("abc"));
  await step("text 2tr5", () => text("2tr5"));
  await step("session after VCB wizard", async () => f.sessions.get(CHAT) ?? null);
  await step("callback wizard next", () => callback("autopay_wiz_next:2026-12", 902));
  await step("callback wizard db", () => callback("autopay_wiz_db", 902));
  await step("callback wizard zero", () => callback("autopay_wiz_zero", 902));
  await step("text cancel", () => text("huỷ"));
  await step("text without wizard", () => text("500k"));
  await step("callback wizard next again", () => callback("autopay_wiz_next:UPCOMING", 903));
  await step("callback skip clears wizard", async () => {
    const pending = (await f.session.loadTgSession(f.env, CHAT)).pending_action;
    await callback(`autopay_skip:${pending?.cycle_id ?? vcb}`, 903);
    return { cleared: (await f.session.loadTgSession(f.env, CHAT)).pending_action };
  });
  await step("callback skip double click", () => callback(`autopay_skip:${vcb}`, 903));
  await step("callback wizard cancel", () => callback("autopay_wiz_cancel", 904));
  await step("callback zero-total wizard", async () => {
    await callback(`autopay_input:${cycleId("2026-11", "TCB")}`, 905);
    await callback("autopay_wiz_zero", 905);
    return f.sessions.get(CHAT) ?? null;
  });

  // Overview helpers used by /autopay and /batch fast paths.
  await step("overview default", () => f.tools.formatAutopayOverviewCard(f.env));
  await step("overview filter single", () => f.tools.formatAutopayOverviewCard(f.env, null, { clusterFilter: "vcb visa", fromDueDate: "2026-11-23" }));
  await step("overview filter none", () => f.tools.formatAutopayOverviewCard(f.env, "2026-12", { clusterFilter: "nothing" }));
  await step("overview text", () => f.tools.formatAutopayOverviewText(f.env));
  await step("discover clusters 2027-02", () => f.tools.discoverCardClusters(f.env, "2027-02"));

  // Cron preconditions.
  await step("cron without bot token", () => createAutopayCycleTools({ ...f.deps, config: { telegramBotToken: () => "", telegramChatId: () => CHAT } })
    .runAutopayCron(f.env, { stage: "08h", now: at("2026-12-04T01:00:00Z") }));
  f.db.prepare("INSERT INTO telegram_sessions (chat_id, history, updated_at) VALUES ('777','[]','2026-01-01 00:00:00')").run();
  await step("cron chat fallback from sessions", () => createAutopayCycleTools({ ...f.deps, config: { telegramBotToken: () => "bot", telegramChatId: () => "" } })
    .runAutopayCron(f.env, { stage: "17h", now: at("2026-12-04T10:00:00Z") }));

  transcript.push({ step: "final state", result: cycleState(f.db) });
  f.db.close();
  return normalizeUuids(transcript);
}

before(() => mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T10:00:00+07:00") }));
after(() => mock.timers.reset());

test("Auto-Pay transcript matches the pre-split golden byte-for-byte", async () => {
  const transcript = await runTranscript();
  if (updating) {
    fs.writeFileSync(goldenPath, `${JSON.stringify(transcript, null, 2)}\n`);
    return;
  }
  const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
  assert.equal(transcript.length, golden.length, "transcript step count changed");
  for (let i = 0; i < golden.length; i += 1) assert.deepEqual(transcript[i], golden[i], `step "${golden[i].step}" diverged`);
});

test("Auto-Pay transcript covers the required behaviours", () => {
  const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
  const byStep = new Map(golden.map((entry) => [entry.step, entry]));
  const vcb = byStep.get("get from_due_date 2026-11-23").result.clusters.find((c) => c.cluster_name === "VCB Visa Signature");
  assert.equal(vcb.due_date, "2026-12-15");
  for (const [name, entry] of byStep) {
    if (name.startsWith("preview ") || name.startsWith("get ") || name.startsWith("error ")) assert.deepEqual(entry.writes, [], `${name} wrote`);
  }
  for (const name of ["preview items", "preview entries statement_amount", "preview cards card_account_id", "preview root account_name amount",
    "preview root card_name statement_amount", "preview root card_account_id"]) assert.equal(byStep.get(name).result.status, "confirmation_required", name);
  assert.deepEqual(byStep.get("cron 08h 2026-11-25 (T-0 TCB Mom)").result.sent.map((s) => s.stage), ["T-0_08H"]);
  assert.deepEqual(byStep.get("cron 08h 2026-12-04 (T-1 VIB)").result.sent.map((s) => s.stage), ["T-1_08H"]);
  assert.deepEqual(byStep.get("cron 08h 2026-12-05 (T-10 VCB, VIB funded)").result.sent.map((s) => s.stage), ["T-10"]);
  assert.deepEqual(byStep.get("cron 17h 2026-12-05 (VIB confirm)").result.sent.map((s) => s.stage), ["T-0_17H"]);
  const funded = byStep.get("callback funded VIB"), again = byStep.get("callback funded VIB double click");
  assert.deepEqual(again.telegram, funded.telegram);
  assert.deepEqual(again.writes, funded.writes);
  assert.equal(byStep.get("callback exec VIB").previews.length, 1);
  assert.deepEqual(byStep.get("callback exec VIB").writes, []);
  for (const name of ["callback home upcoming", "callback view upcoming 0", "callback refresh VIB", "callback snooze VIB"]) {
    assert.ok(byStep.get(name).writes.every((w) => /CREATE TABLE IF NOT EXISTS|INSERT OR IGNORE INTO public\.card_autopay_cycles/.test(w.sql)), name);
  }
});

test("Auto-Pay batch persists its selected export bank for month dashboards", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12",
    account_name: "VCB Visa Signature",
    amount: 495000,
    export_bank: "MBB",
    confirm: true,
  });
  assert.equal(saved.export_bank, "MBB");
  assert.equal(
    f.db.prepare("SELECT export_bank FROM card_autopay_cycles WHERE id=?").get(saved.cycle_id).export_bank,
    "MBB",
  );
  const overview = await f.tools.formatAutopayOverviewCard(f.env, "2026-12", { exportBank: "MBB" });
  assert.match(overview.text, /Batch MBB/);
  assert.match(overview.text, /495\.000/);
});

test("17h zero batch asks for app verification and skips without ledger writes; stale button cannot skip a changed batch", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 0, confirm: true,
  });
  const before = f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  await f.tools.runAutopayCron(f.env, { stage: "17h", now: at("2026-12-15T17:00:00+07:00") });
  const reminder = f.telegram.find((message) => message.text.includes("VCB Visa Signature"));
  assert.match(reminder.text, /kiểm tra sao kê trong ứng dụng ngân hàng/i);
  assert.match(reminder.text, /không tạo giao dịch Repay/i);
  const buttons = reminder.replyMarkup.inline_keyboard.flat();
  assert.deepEqual(buttons.map((button) => button.callback_data), [`autopay_zero17_skip:${saved.cycle_id}`]);
  const args = { chatId: CHAT, msgId: 99, data: buttons[0].callback_data, ...f.session };
  await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 250000, confirm: true,
  });
  await f.tools.handleAutopayCallback(f.env, args);
  assert.match(f.telegram.at(-1).text, /Batch đã thay đổi/);
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(saved.cycle_id).status, "batch_ready");
  await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 0, confirm: true,
  });
  await f.tools.handleAutopayCallback(f.env, args);
  await f.tools.handleAutopayCallback(f.env, args);
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(saved.cycle_id).status, "skipped_zero");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, before);
  f.telegram.length = 0;
  await f.tools.runAutopayCron(f.env, { stage: "17h", now: at("2026-12-15T17:00:00+07:00") });
  assert.ok(!f.telegram.some((message) => message.text.includes("VCB Visa Signature")));
  f.db.close();
});

test("Auto-Pay does not infer confirmed payment from unclassified income or persist it during cron", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12",
    account_name: "VCB Visa Signature",
    amount: 250000,
    export_bank: "MBB",
    confirm: true,
  });
  f.db.prepare("INSERT INTO transactions (id, type, account_id, amount, status, occurred_at) VALUES (?, 'income', ?, ?, 'posted', ?)")
    .run("external-card-pay", "acc-vcb-sig", 250000, "2026-12-15T09:00:00+07:00");
  const before = f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  const result = await f.tools.runAutopayCron(f.env, { stage: "17h", now: at("2026-12-15T17:00:00+07:00") });
  const after = f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  assert.equal(result.status, "ok");
  assert.equal(after, before);
  assert.equal(
    f.db.prepare("SELECT status, settlement_source FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id).status,
    "pending",
  );
  assert.equal(
    f.db.prepare("SELECT status FROM card_autopay_cycles WHERE id=?").get(saved.cycle_id).status,
    "batch_ready",
  );
  const cluster = (await f.tools.discoverCardClusters(f.env, "2026-12")).find((c) => c.cycle_id === saved.cycle_id);
  assert.equal(cluster.cards[0].item_status, "unverified_income");
  assert.equal(cluster.status, "batch_ready");
  assert.match((await f.tools.formatAutopayOverviewCard(f.env, "2026-12", { exportBank: "MBB" })).text, /Income chưa xác minh/);
  f.db.prepare("UPDATE transactions SET category_id='cat-pay', settlement_stage='disbursed_pending_paid' WHERE id=?").run("external-card-pay");
  assert.equal((await f.tools.discoverCardClusters(f.env, "2026-12")).find((c) => c.cycle_id === saved.cycle_id).cards[0].item_status, "disbursed_pending_paid");
  await f.tools.handleAutopayCallback(f.env, { chatId: CHAT, msgId: 99,
    data: `autopay_settle_preview:mark_paid:${saved.cycle_id}`, ...f.session });
  assert.match(f.telegram.at(-1).text, /external-card-pay/);
  assert.match(f.telegram.at(-1).text, /update_finance_transaction/);
  assert.equal(f.telegram.at(-1).replyMarkup.inline_keyboard.flat().some((button) => /Xác nhận/.test(button.text)), false);
  f.db.prepare("UPDATE card_autopay_items SET status='manual_paid', settlement_source='ledger_match' WHERE cycle_id=?").run(saved.cycle_id);
  f.db.prepare("UPDATE card_autopay_cycles SET status='completed' WHERE id=?").run(saved.cycle_id);
  assert.equal((await f.tools.discoverCardClusters(f.env, "2026-12")).find((c) => c.cycle_id === saved.cycle_id).status, "batch_ready");
  f.db.prepare("UPDATE transactions SET settlement_stage='confirmed_paid', amount=100000 WHERE id=?").run("external-card-pay");
  const partial = (await f.tools.discoverCardClusters(f.env, "2026-12")).find((c) => c.cycle_id === saved.cycle_id);
  assert.equal(partial.status, "batch_ready");
  assert.equal(partial.remaining_unpaid_amount, 150000);
  assert.equal(partial.funding_review_required, true);
  f.db.prepare("UPDATE transactions SET amount=250000 WHERE id=?").run("external-card-pay");
  assert.equal((await f.tools.discoverCardClusters(f.env, "2026-12")).find((c) => c.cycle_id === saved.cycle_id).status, "completed");
  f.db.close();
});

test("Telegram Mark Paid action supports review, reference note and confirmation", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12",
    account_name: "VCB Visa Signature",
    amount: 495000,
    export_bank: "MBB",
    confirm: true,
  });

  const callbacks = { chatId: CHAT, msgId: 99, loadTgSession: f.session.loadTgSession, saveTgSession: f.session.saveTgSession };
  const before = f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  await f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_preview:mark_paid:${saved.cycle_id}`,
  });
  assert.equal((await f.session.loadTgSession(f.env, CHAT)).pending_action.type, "autopay_settlement");
  assert.equal(f.telegram.at(-1).replyMarkup.inline_keyboard.flat().some((button) => /Xác nhận/.test(button.text)), false);
  await assert.rejects(() => f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_confirm:mark_paid:${saved.cycle_id}`,
  }), /mã tham chiếu|chứng từ thanh toán/i);
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id).status, "pending");
  await f.tools.handleAutopayTextInput(f.env, {
    chatId: CHAT,
    text: "CK lẻ ref QA-123",
    session: await f.session.loadTgSession(f.env, CHAT),
    saveTgSession: f.session.saveTgSession,
  });
  await f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_confirm:mark_paid:${saved.cycle_id}`,
  });
  const item = f.db.prepare("SELECT status, settlement_note FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id);
  assert.equal(item.status, "manual_paid");
  assert.equal(item.settlement_note, "CK lẻ ref QA-123");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, before);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log").get().n, 1);

  await f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_preview:remove:${saved.cycle_id}`,
  });
  await f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_confirm:remove:${saved.cycle_id}`,
  });
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id).status, "archived");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log").get().n, 2);
});

test("Telegram settlement rejects missing or changed review without mutating items", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 495000, confirm: true,
  });
  const args = { chatId: CHAT, msgId: 99, ...f.session };
  await assert.rejects(() => f.tools.handleAutopayCallback(f.env, {
    ...args, data: `autopay_settle_confirm:mark_paid:${saved.cycle_id}`,
  }), /bản xem trước/i);
  await f.tools.handleAutopayCallback(f.env, {
    ...args, data: `autopay_settle_preview:mark_paid:${saved.cycle_id}`,
  });
  await f.tools.handleAutopayTextInput(f.env, {
    chatId: CHAT,
    text: "bank receipt QA-456",
    session: await f.session.loadTgSession(f.env, CHAT),
    saveTgSession: f.session.saveTgSession,
  });
  f.db.prepare("UPDATE card_autopay_items SET statement_amount=500000 WHERE cycle_id=?").run(saved.cycle_id);
  await assert.rejects(() => f.tools.handleAutopayCallback(f.env, {
    ...args, data: `autopay_settle_confirm:mark_paid:${saved.cycle_id}`,
  }), /Batch đã thay đổi/);
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id).status, "pending");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log").get().n, 0);
  f.db.close();
});

test("Telegram exposes exact UUIDs for equal-amount unconfirmed Credit Pay and never offers confirmation", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 495000, confirm: true,
  });
  const ids = [
    "e3000000-0000-4000-8000-000000000001",
    "e3000000-0000-4000-8000-000000000002",
  ];
  const beforeCount = f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  const insert = f.db.prepare(`INSERT INTO transactions
    (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, settlement_stage)
    VALUES (?, 495000, 495000, 'income', 'acc-vcb-sig', 'cat-pay', '2026-12-15T10:00:00+07:00', 'same amount payment', 'posted', ?)`);
  insert.run(ids[0], "disbursed_pending_paid");
  insert.run(ids[1], "none");

  const preview = await f.tools.handleAutopayCallback(f.env, {
    chatId: CHAT,
    msgId: 199,
    data: `autopay_settle_preview:mark_paid:${saved.cycle_id}`,
    ...f.session,
  });
  const message = f.telegram.at(-1);
  assert.equal(preview, undefined);
  for (const id of ids) assert.ok(message.text.includes(id), `missing exact transaction UUID ${id}`);
  assert.match(message.text, /495\.000 ₫/);
  assert.equal(message.replyMarkup.inline_keyboard.flat().some((button) => /Xác nhận/.test(button.text)), false);
  assert.equal((await f.session.loadTgSession(f.env, CHAT)).pending_action, null);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, beforeCount + 2);
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id).status, "pending");
  f.db.close();
});

test("non-Credit Pay income stays unverified even if its settlement stage is incorrectly confirmed", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2026-12", account_name: "VCB Visa Signature", amount: 495000, confirm: true,
  });
  f.db.prepare(`INSERT INTO transactions
    (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, settlement_stage)
    VALUES ('e4000000-0000-4000-8000-000000000001', 495000, 495000, 'income', 'acc-vcb-sig',
      'cat-other-income', '2026-12-15T10:00:00+07:00', 'salary adjustment', 'posted', 'confirmed_paid')`).run();
  const cluster = (await f.tools.discoverCardClusters(f.env, "2026-12")).find((item) => item.cycle_id === saved.cycle_id);
  assert.equal(cluster.cards[0].confirmed_paid_amount, 0);
  assert.equal(cluster.cards[0].unclassified_income_amount, 495000);
  assert.equal(cluster.cards[0].item_status, "unverified_income");
  assert.equal(cluster.status, "batch_ready");
  assert.match((await f.tools.formatAutopayOverviewCard(f.env, "2026-12")).text, /Income chưa xác minh/);
  f.db.close();
});

test("Telegram Remove archives a stale batch item with audit and no ledger write", async () => {
  const f = setup();
  const saved = await f.tools.handlers.upsert_card_autopay_batch(f.env, {
    cycle_month: "2027-01",
    account_name: "VCB Visa Signature",
    amount: 100000,
    export_bank: "MBB",
    confirm: true,
  });
  const callbacks = { chatId: CHAT, msgId: 100, loadTgSession: f.session.loadTgSession, saveTgSession: f.session.saveTgSession };
  await f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_preview:remove:${saved.cycle_id}`,
  });
  await f.tools.handleAutopayTextInput(f.env, {
    chatId: CHAT,
    text: "Batch cũ nhập nhầm kỳ",
    session: await f.session.loadTgSession(f.env, CHAT),
    saveTgSession: f.session.saveTgSession,
  });
  const before = f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n;
  await f.tools.handleAutopayCallback(f.env, {
    ...callbacks,
    data: `autopay_settle_confirm:remove:${saved.cycle_id}`,
  });
  assert.equal(f.db.prepare("SELECT status FROM card_autopay_items WHERE cycle_id=?").get(saved.cycle_id).status, "archived");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, before);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log").get().n, 1);
});
