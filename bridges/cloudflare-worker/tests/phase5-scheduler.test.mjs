import assert from "node:assert/strict";
import { test } from "node:test";
import { createSystemAutomation, DEFAULT_SYSTEM_SETTINGS } from "../src/system_automation.mjs";
import { createLedgerService } from "../src/ledger/service.mjs";
import { runIdempotent } from "../src/analytics/index.mjs";
import { runSubmissionPipeline } from "../src/submission_pipeline.mjs";
import { normalizeOccurredAt, isoDateTodayVietnam } from "../src/core/dates.mjs";
import { foldVietnameseText } from "../src/core/text.mjs";
import { executeSqlTransaction, queryNeon, queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { publicErrorCode } from "../src/core/errors.mjs";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { installFetchRecorder } from "./helpers/network.mjs";
import { createContext, loadWorker } from "./helpers/worker.mjs";

const now = new Date("2026-12-01T01:00:00Z");
const key = "system:services-transfer:2026-12";
const settings = {
  services_digi: { pre_check_enabled: false, items: [
    { key: "fixture", name: "Fixture service", amount: 123, pay_day: 18, enabled: true },
  ] },
};

function fixture(t, raw = settings) {
  const db = createSchemaDatabase([`
    INSERT INTO accounts (id,name,type,initial_balance) VALUES
      ('source','Vcb Salad','bank',1000),('target','Vcb Digi','bank',50);
    INSERT INTO categories (id,name,code) VALUES ('internal','Internal Transfer','internal_transfer');
  `]);
  if (raw !== undefined) db.prepare("INSERT INTO deploy_configs(id,type,config_json) VALUES ('system_settings_v1','system_settings',?)")
    .run(typeof raw === "string" ? raw : JSON.stringify(raw));
  const DB = createD1Binding(db), env = { DB_BACKEND: "d1", DB };
  const network = installFetchRecorder();
  t.after(() => { network.restore(); db.close(); });
  const ledger = createLedgerService({
    queryNeon, queryPrimary, executeSqlTransaction, runIdempotent, runSubmissionPipeline,
    normalizeOccurredAt, foldVietnameseText, getDbBackend: () => "d1", uuid: () => crypto.randomUUID(),
    clock: { now: () => performance.now(), todayVietnam: isoDateTodayVietnam },
    syncPersonSheet: () => assert.fail("scheduler must not sync GAS"), gasSyncTimeoutMs: () => 1000,
  });
  const notifications = [], submissions = [], previews = [];
  const system = createSystemAutomation({
    config: { telegramChatId: () => "424242" }, queryPrimary, executeSqlTransaction,
    submitTxn: async (env, args) => {
      submissions.push(args);
      return ledger.executeOperation(env, "submit_finance_transaction", { ...args, confirm: true });
    },
    sendTgText: async (_env, _chatId, text) => {
      notifications.push({ text, rows: db.prepare("SELECT * FROM transactions ORDER BY type").all() });
    },
    editTgText: () => assert.fail("cron must not edit a message"),
    previewPayment: async (...args) => { previews.push(args); },
  });
  return { db, DB, env, system, notifications, submissions, previews, network,
    run: (date = now) => system.runHourlySystemCron(env, { now: date }) };
}

test("scheduler: absent settings use documented defaults without persisting configuration", async (t) => {
  const f = fixture(t);
  f.db.exec("DELETE FROM deploy_configs");
  const before = stateFingerprint(f.db);
  assert.deepEqual(await f.system.getSystemSettings(f.env), DEFAULT_SYSTEM_SETTINGS);
  assert.equal(stateFingerprint(f.db), before);
  await f.run();
  assert.equal(f.submissions.length, 1);
  assert.equal(f.submissions[0].amount, 629812);
});

for (const [name, raw, expected] of [
  ["read failure", settings, "SYSTEM_SETTINGS_READ_FAILED"],
  ["invalid JSON", "{PRIVATE_INVALID_JSON", "SYSTEM_SETTINGS_INVALID"],
  ["null JSON", "null", "SYSTEM_SETTINGS_INVALID"],
  ["null column", null, "SYSTEM_SETTINGS_INVALID"],
  ["array JSON", "[]", "SYSTEM_SETTINGS_INVALID"],
  ["primitive JSON", "true", "SYSTEM_SETTINGS_INVALID"],
  ["invalid section", { salary: [] }, "SYSTEM_SETTINGS_INVALID"],
  ["invalid enabled flag", { services_digi: { auto_transfer_enabled: "false" } }, "SYSTEM_SETTINGS_INVALID"],
  ["invalid service list", { services_digi: { items: "invalid" } }, "SYSTEM_SETTINGS_INVALID"],
  ["invalid service amount", { services_digi: { items: [{ amount: "invalid" }] } }, "SYSTEM_SETTINGS_INVALID"],
]) {
  test(`scheduler: ${name} stops morning and salary work with a safe structured code`, async (t) => {
    const f = fixture(t, raw);
    if (name === "null column") f.db.exec("UPDATE deploy_configs SET config_json=NULL");
    if (name === "read failure") {
      const prepare = f.DB.prepare;
      f.DB.prepare = (sql) => {
        if (sql.includes("config_json")) throw new Error("PRIVATE_DRIVER_DETAILS");
        return prepare(sql);
      };
    }
    const before = stateFingerprint(f.db);
    for (const date of [now, new Date("2026-11-30T11:00:00Z")]) {
      await assert.rejects(f.run(date), (error) =>
        error.code === expected && publicErrorCode(error) === expected && !error.message.includes("PRIVATE"));
    }
    assert.equal(stateFingerprint(f.db), before);
    assert.equal(f.DB.log.filter((entry) => entry.write).length, 0);
    assert.equal(f.submissions.length + f.notifications.length + f.previews.length + f.network.calls.length, 0);
  });
}

test("scheduler: disabled automatic transfer and off-hour schedule remain read-only", async (t) => {
  const f = fixture(t, { services_digi: { ...settings.services_digi, auto_transfer_enabled: false }, salary: { enabled: false } });
  const before = stateFingerprint(f.db);
  await f.run();
  await f.run(new Date("2026-11-30T11:00:00Z"));
  await f.run(new Date("2026-12-01T02:00:00Z"));
  assert.equal(stateFingerprint(f.db), before);
  assert.equal(f.submissions.length + f.notifications.length, 0);
});

test("scheduler: monthly transfer commits one atomic pair, notifies with receipt balances and replays the cycle", async (t) => {
  const f = fixture(t);
  const first = await f.run();
  const action = first.actions[0].services_08h[0];
  assert.equal(action.task, "auto_transfer");
  assert.equal(f.submissions.length, 1);
  assert.equal(f.submissions[0].type, "transfer");
  assert.equal(f.submissions[0].target_account_name, "Vcb Digi");
  assert.equal(f.submissions[0].idempotency_key, key);
  const rows = f.db.prepare("SELECT id,type,account_id,amount,idempotency_key FROM transactions ORDER BY type").all();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.type, r.account_id, r.amount, r.idempotency_key]), [
    ["expense", "source", 123, key], ["income", "target", 123, `${key}:paired`],
  ]);
  assert.deepEqual([action.out_id, action.in_id], rows.map((r) => r.id));
  assert.equal(f.notifications.length, 1);
  assert.equal(f.notifications[0].rows.length, 2, "notify only after both legs committed");
  assert.match(f.notifications[0].text, /877 ₫.*173 ₫/s);
  for (const row of rows) assert.ok(f.notifications[0].text.includes(row.id));
  assert.ok(!f.DB.log.some((entry) => /SELECT own_balance, available_balance/.test(entry.sql)),
    "notification reuses ledger summaries rather than re-reading with silent zero defaults");
  const before = stateFingerprint(f.db);
  const log = f.DB.log.length;
  const retry = await f.run(new Date("2026-12-01T01:37:00Z"));
  assert.equal(f.submissions.length, 2, "retry reaches operation-level receipt replay");
  assert.deepEqual(retry.actions[0].services_08h[0], action);
  assert.equal(stateFingerprint(f.db), before);
  assert.ok(!f.DB.log.slice(log).some((entry) => entry.write));
  assert.equal(f.notifications.length, 1, "do not re-notify a replay");
  assert.equal(f.network.calls.length, 0);
});

test("scheduler: last-day 08h sends one member-split preflight with shared year sheets", async (t) => {
  const f = fixture(t, {
    ...settings,
    services_digi: { ...settings.services_digi, auto_transfer_enabled: false },
  });
  const sharedSheet = "https://docs.google.com/spreadsheets/d/shared/edit";
  f.db.exec(`
    INSERT INTO services (id, name, price_per_cycle, total_slots, is_active)
    VALUES ('icloud', 'iCloud', 299000, 6, 1);
    INSERT INTO people (id, name, label, sheet_mode, sheet_url, sheet_year_url, is_active) VALUES
      ('my', 'My', 'My', 'year', '${sharedSheet}', '${sharedSheet}', 1),
      ('nhu', 'nhu-le', 'Như Lê', 'year', '${sharedSheet}', '${sharedSheet}', 1);
    INSERT INTO deploy_configs (id, type, person_id, sheet_url, spreadsheet_url) VALUES
      ('cfg-my', 'people_sync', 'my', 'https://script.google.com/shared', '${sharedSheet}'),
      ('cfg-nhu', 'people_sync', 'nhu', 'https://script.google.com/shared', '${sharedSheet}');
    INSERT INTO subscriptions (id, service_id, person_id, slot_number, next_due, prepaid_until, is_active) VALUES
      ('sub-my', 'icloud', 'my', 6, '2027-01-01', NULL, 1),
      ('sub-nhu', 'icloud', 'nhu', 4, '2027-01-01', NULL, 1);
  `);

  const result = await f.run(new Date("2026-12-31T01:00:00Z"));
  const preflight = result.actions.find((action) => action.services_08h)?.services_08h[0];

  assert.equal(preflight.task, "member_split_preflight");
  assert.equal(preflight.cycle_month, "2027-01");
  assert.deepEqual([preflight.due_count, preflight.total_amount], [2, 99666]);
  assert.deepEqual(preflight.people, ["My", "Như Lê"]);
  assert.deepEqual(preflight.sheet_groups, [{
    spreadsheet_url: sharedSheet,
    people: ["My", "Như Lê"],
    year_mode: true,
  }]);
  assert.equal(f.notifications.length, 1);
  assert.match(f.notifications[0].text, /Services Cron Preflight/);
  assert.match(f.notifications[0].text, /My \+ Như Lê: tab 2027/);
  assert.match(f.notifications[0].text, /07:15 VN ngày 01/);
});

for (const leg of ["income", "expense"]) {
  test(`scheduler: ${leg} insert failure rolls back the entire transfer and allows a safe retry`, async (t) => {
    const f = fixture(t);
    f.db.exec(`CREATE TRIGGER reject_leg BEFORE INSERT ON transactions WHEN NEW.type='${leg}'
      BEGIN SELECT RAISE(ABORT,'fixture leg failure'); END;`);
    const before = stateFingerprint(f.db);
    await assert.rejects(f.run());
    assert.equal(stateFingerprint(f.db), before);
    assert.equal(f.notifications.length, 0);
    f.db.exec("DROP TRIGGER reject_leg");
    await f.run();
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 2);
    assert.equal(f.notifications.length, 1);
  });
}

test("scheduler: missing target never posts or notifies and never repairs a legacy partial transfer", async (t) => {
  const f = fixture(t);
  f.db.exec("DELETE FROM accounts WHERE id='target'");
  const before = stateFingerprint(f.db);
  await assert.rejects(f.run(), { code: "ACCOUNT_NOT_FOUND" });
  assert.equal(stateFingerprint(f.db), before);
  assert.equal(f.notifications.length, 0);
  f.db.exec(`INSERT INTO transactions (id,account_id,type,amount,notes,occurred_at)
    VALUES ('legacy','source','expense',123,'Auto-pay Services (2026-12): Fixture service','2026-12-01');`);
  const legacy = stateFingerprint(f.db);
  await f.run();
  assert.equal(stateFingerprint(f.db), legacy);
  assert.equal(f.submissions.length, 1);
});

test("scheduler: a post-commit summary failure cannot send fabricated balances or repeat the transfer", async (t) => {
  const f = fixture(t);
  const prepare = f.DB.prepare;
  f.DB.prepare = (sql) => {
    if (/SELECT b\.account_id|SELECT id, name, type, is_active, parent_id, initial_balance/.test(sql)) throw new Error("PRIVATE_SUMMARY_FAILURE");
    return prepare(sql);
  };
  await assert.rejects(f.run(), { code: "SERVICE_TRANSFER_RECEIPT_UNAVAILABLE" });
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 2);
  assert.equal(f.notifications.length, 0);
  f.DB.prepare = prepare;
  await f.run();
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 2);
  assert.equal(f.notifications.length, 0);
});

test("scheduler: lost commit acknowledgement retains the cycle claim and never posts or notifies again", async (t) => {
  const f = fixture(t), batch = f.DB.batch.bind(f.DB);
  f.DB.batch = async (statements) => {
    await batch(statements);
    throw new Error("PRIVATE_LOST_ACKNOWLEDGEMENT");
  };
  await assert.rejects(f.run(), { code: "WRITE_OUTCOME_UNKNOWN" });
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 2);
  assert.equal(f.notifications.length, 0);
  const before = stateFingerprint(f.db);
  const offset = f.DB.log.length;
  await assert.rejects(f.run(), { code: "IDEMPOTENCY_IN_PROGRESS" });
  assert.equal(stateFingerprint(f.db), before);
  assert.ok(!f.DB.log.slice(offset).some((entry) => entry.write));
  assert.equal(f.notifications.length, 0);
});

test("scheduler: a changed amount cannot reuse the cycle key to create a different transfer", async (t) => {
  const f = fixture(t);
  await f.run();
  f.db.prepare("UPDATE deploy_configs SET config_json=?").run(JSON.stringify({
    services_digi: { ...settings.services_digi, items: [{ ...settings.services_digi.items[0], amount: 456 }] },
  }));
  const before = stateFingerprint(f.db);
  await assert.rejects(f.run(), { code: "IDEMPOTENCY_KEY_REUSED" });
  assert.equal(stateFingerprint(f.db), before);
  assert.equal(f.notifications.length, 1);
});

test("scheduler: legacy duplicate-check failure cannot authorize a transfer", async (t) => {
  const f = fixture(t), prepare = f.DB.prepare;
  f.DB.prepare = (sql) => {
    if (/SELECT COUNT\(\*\) AS cnt/.test(sql)) throw new Error("PRIVATE_READ_FAILURE");
    return prepare(sql);
  };
  const before = stateFingerprint(f.db);
  await assert.rejects(f.run());
  assert.equal(stateFingerprint(f.db), before);
  assert.equal(f.submissions.length + f.notifications.length, 0);
});

test("scheduler: concurrent ticks cannot commit more than one pair or send duplicate transfer notifications", async (t) => {
  const f = fixture(t);
  const results = await Promise.allSettled([f.run(), f.run()]);
  assert.ok(results.some((result) => result.status === "fulfilled"));
  for (const result of results) {
    if (result.status === "rejected") assert.equal(result.reason.code, "IDEMPOTENCY_IN_PROGRESS");
  }
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 2);
  assert.equal(f.notifications.length, 1);
});

test("scheduler: wired hourly cron uses the keyed ledger dispatcher and replays without new rows", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const f = fixture(t), worker = await loadWorker();
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctx = createContext();
    await worker.scheduled({ cron: "0 * * * *" }, f.env, ctx);
    await ctx.settle();
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 2);
    assert.equal(f.db.prepare("SELECT state FROM finance_idempotency WHERE idempotency_key=?").get(key)?.state, "completed");
  }
  assert.equal(f.network.calls.length, 0);
});

test("scheduler: wired hourly cron emits a redacted structured settings failure with no financial side effects", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const f = fixture(t, "{PRIVATE_INVALID_JSON");
  const events = [];
  t.mock.method(process.stderr, "write", (event) => {
    events.push(JSON.parse(String(event)));
    return true;
  });
  const worker = await loadWorker(), ctx = createContext();
  const before = stateFingerprint(f.db);
  await worker.scheduled({ cron: "0 * * * *" }, f.env, ctx);
  await ctx.settle();
  assert.equal(stateFingerprint(f.db), before);
  const failure = events.find((event) => event.operation === "hourly_cron");
  assert.equal(failure?.error_code, "SYSTEM_SETTINGS_INVALID");
  assert.equal(failure?.route, "cron");
  assert.equal(failure?.phase, "scheduled");
  assert.ok(!JSON.stringify(events).includes("PRIVATE"));
  assert.equal(f.network.calls.length, 0);
});
