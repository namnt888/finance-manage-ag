import assert from "node:assert/strict";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { gasSyncTimeoutMs, syncPersonSheet } from "../src/infrastructure/gas.mjs";
import { queryPrimary } from "../src/infrastructure/database/repository.mjs";

const THAO_PERSON_ID = "d8bb0ad9-9be0-41bf-b9ec-40c696fde84a";
const THAO_SHEET_URL = "https://docs.google.com/spreadsheets/d/1N2IRXYApzRxjRDp6VzlKMkvhDiBSn-7iZNMj2cX1lb8/edit?gid=0#gid=0";
const THAO_GAS_URL = "https://script.google.com/macros/s/AKfycbx6-kenJfhpLk6qOoSpFtXoVNMM6OS8Q5lFy0pA1yQD032P21H1iGCDnLyhXfU_hXvH/exec";

function seedThaoFixture() {
  const db = createSchemaDatabase();
  db.exec(`
    INSERT INTO accounts (id, name, type, initial_balance, is_active)
    VALUES ('acc-vcb-sim', 'Vcb Digi', 'bank', 1000000, 1);

    INSERT INTO people (id, name, sheet_mode, sheet_url, sheet_year_url, sheet_receipt_info, is_active)
    VALUES (
      '${THAO_PERSON_ID}',
      'Thảo',
      'year',
      '${THAO_SHEET_URL}',
      '${THAO_SHEET_URL}',
      '{}',
      1
    );

    INSERT INTO deploy_configs (id, type, person_id, sheet_url, spreadsheet_url, updated_at)
    VALUES (
      'cfg-thao-people-sync',
      'people_sync',
      '${THAO_PERSON_ID}',
      '${THAO_GAS_URL}',
      '${THAO_SHEET_URL}',
      datetime('now')
    );

    INSERT INTO transactions (
      id, account_id, person_id, occurred_at, type, subtype, amount, final_price,
      debt_cycle_tag, is_sync_sheet, status, notes
    ) VALUES
      ('mock-thao-2026-01', 'acc-vcb-sim', '${THAO_PERSON_ID}', '2026-01-01T07:00:00+07:00', 'expense', 'lent', 43150, 43150, '2026-01', 1, 'posted', 'iCloud 2026-01 [258,900/6] slot 1'),
      ('mock-thao-2026-06-repay', 'acc-vcb-sim', '${THAO_PERSON_ID}', '2026-06-28T17:00:00+07:00', 'income', 'repayment', 158150, 158150, '2026-06', 1, 'posted', 'Thanh toán iCloud 2026-06 & Tiền Thái Food'),
      ('mock-thao-2026-08-hidden', 'acc-vcb-sim', '${THAO_PERSON_ID}', '2026-08-01T07:00:00+07:00', 'expense', 'lent', 43150, 43150, '2026-08', 0, 'posted', 'Mock ẩn sheet không được sync'),
      ('mock-thao-2026-11', 'acc-vcb-sim', '${THAO_PERSON_ID}', '2026-11-01T07:00:00+07:00', 'expense', 'lent', 49833, 49833, '2026-11', 1, 'posted', 'iCloud 2026-11 [299,000/6] slot 1'),
      ('mock-thao-2026-exact-yr', 'acc-vcb-sim', '${THAO_PERSON_ID}', '2026-11-26T14:00:00+07:00', 'expense', 'lent', 100000, 100000, '2026', 1, 'posted', 'Mock giao dịch gắn tag năm 2026 trực tiếp');
  `);
  const binding = createD1Binding(db);
  const env = { DB: binding, DB_BACKEND: "d1" };
  return { db, binding, env };
}

/** In-memory Google Sheet Simulator mirroring scripts/sheet-sync/Code.js FULL_SYNC routing & rewrite. */
function createGasSheetSimulator({ delayMs = 0, failStatus = null } = {}) {
  const tabs = new Map();
  const requests = [];

  const fetchMock = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });

    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal.reason || new DOMException("Aborted", "TimeoutError"));
        }, { once: true });
      });
    }

    if (failStatus) {
      return new Response(JSON.stringify({ error: `Simulated GAS HTTP ${failStatus}` }), {
        status: failStatus,
        headers: { "Content-Type": "application/json" },
      });
    }

    const record = body.record || {};
    let tabName = record.target_sheet_tab || record.target_tab || record.cycle_tag || "Default";
    if (String(record.sheet_mode || "").toLowerCase() === "year") {
      const m = String(tabName).match(/^(\d{4})(?:-\d{2})?$/);
      if (m) tabName = m[1];
    }

    // FULL_SYNC clears and rewrites tab rows idempotently (no duplicates on re-sync)
    tabs.set(tabName, (record.records || []).map((row) => ({ ...row })));

    return Response.json({
      success: true,
      action: "full_sync",
      target_tab: tabName,
      count: (record.records || []).length,
    });
  };

  return { tabs, requests, fetchMock };
}

const deps = {
  queryPrimary,
  parseJsonObject: (value) => {
    try { return value ? JSON.parse(value) : {}; } catch { return {}; }
  },
};

test("TC-01: sheet_mode=year with cycle_tag='2026' syncs 4 eligible rows and excludes is_sync_sheet=0", async (t) => {
  const { env } = seedThaoFixture();
  const sim = createGasSheetSimulator();
  t.mock.method(globalThis, "fetch", sim.fetchMock);

  const result = await syncPersonSheet(deps, env, "Thảo", "2026", null, THAO_PERSON_ID);

  assert.equal(result.status, "ok");
  assert.equal(result.sheet_mode, "year");
  assert.equal(result.cycle_tag, "2026");
  assert.equal(result.target_tab, "2026");
  assert.equal(result.matched_count, 4);
  assert.equal(result.synced_count, 4);
  assert.deepEqual([...sim.tabs.keys()], ["2026"]);
  const syncedIds = sim.tabs.get("2026").map((r) => r.id);
  assert.deepEqual(syncedIds, [
    "mock-thao-2026-01",
    "mock-thao-2026-06-repay",
    "mock-thao-2026-11",
    "mock-thao-2026-exact-yr",
  ]);
  assert.ok(!syncedIds.includes("mock-thao-2026-08-hidden"));
  assert.equal(sim.requests[0].url, THAO_GAS_URL);
});

test("TC-02: sheet_mode=year with monthly cycle_tag='2026-11' routes to tab '2026' without creating tab '2026-11'", async (t) => {
  const { env } = seedThaoFixture();
  const sim = createGasSheetSimulator();
  t.mock.method(globalThis, "fetch", sim.fetchMock);

  const result = await syncPersonSheet(deps, env, "Thảo", "2026-11", null, THAO_PERSON_ID);

  assert.equal(result.status, "ok");
  assert.equal(result.sheet_mode, "year");
  assert.equal(result.cycle_tag, "2026-11");
  assert.equal(result.target_tab, "2026");
  assert.equal(result.matched_count, 4);
  assert.equal(result.synced_count, 4);
  assert.deepEqual([...sim.tabs.keys()], ["2026"]);
  assert.equal(sim.tabs.has("2026-11"), false);
  const novRow = sim.tabs.get("2026").find((r) => r.id === "mock-thao-2026-11");
  assert.equal(novRow.amount, 49833);
  assert.equal(novRow.cycle_tag, "2026-11");
});

test("TC-03: re-syncing Thảo tab '2026' is idempotent and does not duplicate rows", async (t) => {
  const { env } = seedThaoFixture();
  const sim = createGasSheetSimulator();
  t.mock.method(globalThis, "fetch", sim.fetchMock);

  const first = await syncPersonSheet(deps, env, "Thảo", "2026", null, THAO_PERSON_ID);
  const second = await syncPersonSheet(deps, env, "Thảo", "2026-11", null, THAO_PERSON_ID);

  assert.equal(first.status, "ok");
  assert.equal(second.status, "ok");
  assert.deepEqual([...sim.tabs.keys()], ["2026"]);
  assert.equal(sim.tabs.get("2026").length, 4);
  assert.equal(new Set(sim.tabs.get("2026").map((r) => r.id)).size, 4);
});

test("shared spreadsheet mode combines owners instead of overwriting each other", async (t) => {
  const db = createSchemaDatabase();
  const gasUrl = "https://script.google.com/macros/s/shared/exec";
  const sheetUrl = "https://docs.google.com/spreadsheets/d/shared/edit";
  db.exec(`
    INSERT INTO accounts (id, name, type, initial_balance, is_active)
    VALUES ('acc-shared', 'SERVICE_PENDING', 'wallet', 0, 1);
    INSERT INTO people (id, name, label, sheet_mode, sheet_url, sheet_year_url, is_active) VALUES
      ('person-my', 'My', 'My', 'year', '${sheetUrl}', '${sheetUrl}', 1),
      ('person-nhu', 'nhu-le', 'Như Lê', 'year', '${sheetUrl}', '${sheetUrl}', 1);
    INSERT INTO deploy_configs (id, type, person_id, sheet_url, spreadsheet_url, updated_at) VALUES
      ('cfg-my', 'people_sync', 'person-my', '${gasUrl}', '${sheetUrl}', datetime('now')),
      ('cfg-nhu', 'people_sync', 'person-nhu', '${gasUrl}', '${sheetUrl}', datetime('now'));
    INSERT INTO services (id, name, total_slots, is_active)
    VALUES ('svc-icloud', 'iCloud', 6, 1);
    INSERT INTO subscriptions (id, service_id, person_id, slot_number, is_active) VALUES
      ('sub-my', 'svc-icloud', 'person-my', 6, 1),
      ('sub-nhu', 'svc-icloud', 'person-nhu', 4, 1);
    INSERT INTO transactions (id, account_id, person_id, occurred_at, type, amount, final_price, debt_cycle_tag, is_sync_sheet, status, notes)
    VALUES
      ('my-icloud', 'acc-shared', 'person-my', '2026-11-01T07:00:00+07:00', 'expense', 49833, 49833, '2026-11', 1, 'posted', 'iCloud 2026-11 Slot 6/6'),
      ('nhu-icloud', 'acc-shared', 'person-nhu', '2026-11-01T07:00:00+07:00', 'expense', 49833, 49833, '2026-11', 1, 'posted', 'iCloud 2026-11 Slot 4/6');
  `);
  const env = { DB: createD1Binding(db), DB_BACKEND: "d1" };
  const sim = createGasSheetSimulator();
  t.mock.method(globalThis, "fetch", sim.fetchMock);

  const result = await syncPersonSheet(deps, env, "My", "2026-11", null, "person-my");

  assert.equal(result.status, "ok");
  assert.equal(result.target_tab, "2026");
  assert.equal(result.synced_count, 2);
  assert.deepEqual(result.sheet_people, ["My", "Như Lê"]);
  assert.deepEqual(sim.tabs.get("2026").map((row) => [row.id, row.notes]), [
    ["my-icloud", "My [iCloud slot 6/6]: iCloud 2026-11 Slot 6/6"],
    ["nhu-icloud", "Như Lê [iCloud slot 4/6]: iCloud 2026-11 Slot 4/6"],
  ]);
});

test("TC-04: 6000ms GAS latency succeeds under 15000ms timeout and HTTP 500 preserves DB safely", async (t) => {
  const { db, env } = seedThaoFixture();
  assert.equal(gasSyncTimeoutMs(env), 15000);

  // Part A: 6000ms latency (exceeds old 5000ms limit, passes under new 15000ms limit)
  const slowSim = createGasSheetSimulator({ delayMs: 6000 });
  const fetchMock = t.mock.method(globalThis, "fetch", slowSim.fetchMock);
  const started = performance.now();
  const slowResult = await syncPersonSheet(deps, env, "Thảo", "2026", null, THAO_PERSON_ID);
  const elapsedMs = performance.now() - started;

  assert.equal(slowResult.status, "ok");
  assert.equal(slowResult.target_tab, "2026");
  assert.equal(slowResult.matched_count, 4);
  assert.equal(slowResult.synced_count, 4);
  assert.ok(elapsedMs >= 5900 && elapsedMs < 15000, `expected ~6000ms completion, got ${Math.round(elapsedMs)}ms`);

  // Part B: GAS HTTP 500 error fails gracefully without mutating DB transactions
  const countBefore = db.prepare("SELECT COUNT(*) AS c FROM transactions WHERE person_id = ?").get(THAO_PERSON_ID).c;
  const errSim = createGasSheetSimulator({ failStatus: 500 });
  fetchMock.mock.mockImplementation(errSim.fetchMock);
  const errResult = await syncPersonSheet(deps, env, "Thảo", "2026-11", null, THAO_PERSON_ID);
  const countAfter = db.prepare("SELECT COUNT(*) AS c FROM transactions WHERE person_id = ?").get(THAO_PERSON_ID).c;

  assert.equal(errResult.status, "error");
  assert.equal(errResult.http_status, 500);
  assert.equal(errResult.target_tab, "2026");
  assert.equal(errResult.matched_count, 4);
  assert.equal(errResult.synced_count, 0);
  assert.equal(countAfter, countBefore, "GAS HTTP 500 must not alter DB rows");
});
