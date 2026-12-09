import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import vm from "node:vm";
import { syncBatchSheet } from "../src/infrastructure/gas.mjs";
import { stableStringify } from "../src/core/canonical_json.mjs";
import { createSchemaDatabase } from "./helpers/d1.mjs";
import { translatePgToSqlite } from "../src/sql_compat.mjs";

const code = fs.readFileSync(new URL("../../../scripts/sheet-sync/Code.js", import.meta.url), "utf8");
const columns = [
  { col: "A", field: "index" }, { col: "B", field: "bank_number" },
  { col: "C", field: "receiver_name" }, { col: "D", field: "mapped_bank_name" },
  { col: "E", field: "amount" }, { col: "F", field: "note" },
];
const profile = { sheet_name: "Bank", data_start_row: 3 };
const item = (cycle, card, amount = 100) => ({
  cycle_id: cycle, card_account_id: card, cluster_key: cycle, cycle_month: "2026-12",
  account_number: "001", memo: "memo", receiver_name: "Receiver", mapped_bank_name: "Bank", amount,
});

function fixture({ failInsert = false } = {}) {
  const grid = Array.from({ length: 12 }, () => Array(13).fill(""));
  const formulas = Array.from({ length: 12 }, () => Array(13).fill(""));
  const events = [];
  const sheet = {
    getMaxRows: () => grid.length,
    getMaxColumns: () => 13,
    getLastColumn: () => 13,
    getRange(row, col, nr = 1, nc = 1) {
      return {
        getDisplayValues: () => grid.slice(row - 1, row - 1 + nr).map((r) => r.slice(col - 1, col - 1 + nc).map(String)),
        getFormulas: () => formulas.slice(row - 1, row - 1 + nr).map((r) => r.slice(col - 1, col - 1 + nc)),
        setValues: (values) => {
          events.push({ type: "write", row, col });
          values.forEach((r, i) => r.forEach((v, j) => { grid[row - 1 + i][col - 1 + j] = v; }));
        },
        setValue: (v) => { grid[row - 1][col - 1] = v; },
        clearContent: () => {
          for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
            grid[row - 1 + i][col - 1 + j] = "";
            formulas[row - 1 + i][col - 1 + j] = "";
          }
        },
        setNumberFormat: (format) => events.push({ type: "format", row, col, format }),
      };
    },
    deleteRow: (row) => { grid.splice(row - 1, 1); formulas.splice(row - 1, 1); },
    insertRowsAfter: (_row, count) => {
      if (failInsert) throw new Error("Cannot add rows");
      for (let i = 0; i < count; i++) { grid.push(Array(13).fill("")); formulas.push(Array(13).fill("")); }
    },
    hideColumns: () => {},
  };
  const context = {
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    // GAS Utilities mock (node:crypto backs computeDigest) for the v35 hash check.
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_algo, text) => Array.from(crypto.createHash("sha256").update(String(text), "utf8").digest()),
    },
  };
  vm.runInNewContext(code, context);
  const run = (records, extra = {}) => JSON.parse(context.handleBankTemplateBatchSync(
    { getSheetByName: () => sheet }, { cycle_month: "2026-12", ...extra }, records, profile, columns,
  ).text);
  return { grid, formulas, events, run, context, sheet };
}

test("bank number is formatted as text before both append and update writes", () => {
  const { grid, events, run } = fixture();
  const a = item("cycle-a", "card");
  run([a]);
  run([{ ...a, account_number: "0000123" }]);
  const formats = events.filter((event) => event.type === "format");
  const writes = events.filter((event) => event.type === "write" && event.col === 1);
  assert.equal(formats.length, 2);
  assert.equal(writes.length, 2);
  for (let i = 0; i < 2; i++) {
    assert.equal(formats[i].format, "@");
    assert.equal(formats[i].row, writes[i].row);
    assert.ok(events.indexOf(formats[i]) < events.indexOf(writes[i]));
  }
  assert.equal(grid[2][1], "0000123");
});

test("append preflight preserves unrelated cells and formulas and fails before deletion when capacity cannot grow", () => {
  const { grid, formulas, run } = fixture();
  grid[7][6] = "unrelated";
  formulas[9][6] = '=IF(TRUE,"","")';
  run([item("a", "1")]);
  assert.equal(grid[7][6], "unrelated");
  assert.equal(formulas[9][6], '=IF(TRUE,"","")');
  assert.equal(grid[10][12], "a:1");
  assert.equal(grid[9][0], "", "formula-only rows are not reindexed");

  const blocked = fixture({ failInsert: true });
  blocked.run([item("a", "1")]);
  blocked.grid[11][6] = "existing";
  const before = JSON.stringify(blocked.grid);
  assert.throws(() => blocked.run([item("b", "2")], { remove_records: [item("a", "1")] }), /Cannot add rows/);
  assert.equal(JSON.stringify(blocked.grid), before);
});

test("orphaned metadata blocks append without overwriting it", () => {
  const { grid, run } = fixture();
  grid[7][12] = "orphan-key";
  const before = JSON.stringify(grid);
  assert.throws(() => run([item("a", "1")]), /BATCH_SHEET_INVALID_METADATA/);
  assert.equal(JSON.stringify(grid), before);
});

test("keyed rows update in place across changed memo, without reusing a different cycle's legacy identity", () => {
  const { grid, run } = fixture();
  const a = item("cycle-a", "card");
  const b = item("cycle-b", "card");
  assert.equal(run([a]).appended, 1);
  assert.equal(run([b]).appended, 1);
  const out = run([{ ...a, memo: "changed", amount: 125 }], {
    replace_scope: { cycle_month: "2026-12", cycle_id: "cycle-a", cluster_key: "cycle-a" },
  });
  assert.equal(out.updated, 1);
  assert.equal(out.appended, 0);
  assert.equal(grid[2][4], 125);
  assert.equal(grid[3][5], "memo");
});

test("zero and skipped requests remove their keyed rows and never insert; scoped replacement preserves other clusters", () => {
  const { grid, run } = fixture();
  const a = item("a", "1"), b = item("b", "2"), c = item("c", "3");
  run([a, b]);
  const out = run([{ ...a, amount: 0 }, { ...c, status: "SKIPPED" }], {
    replace_scope: { cycle_month: "2026-12", cluster_key: "a" },
  });
  assert.equal(out.removed, 1);
  assert.equal(out.appended, 0);
  assert.equal(out.count, 0);
  assert.equal(grid[2][7], "b");
});

test("explicit prior-cycle removal preserves other cycles and repeated next-cycle sync is idempotent", () => {
  const { grid, run } = fixture();
  const paid = { ...item("nov-paid", "card-paid"), cycle_month: "2026-11", account_number: "001" };
  const pending = { ...item("nov-pending", "card-pending"), cycle_month: "2026-11", account_number: "002" };
  const next = { ...item("dec", "card-next"), account_number: "003" };
  run([paid, pending]);
  const first = run([next], { remove_records: [paid], replace_scope: { cycle_month: "2026-12" } });
  assert.equal(first.removed, 1);
  assert.equal(first.appended, 1);
  const second = run([next], { remove_records: [paid], replace_scope: { cycle_month: "2026-12" } });
  assert.equal(second.removed, 0);
  assert.equal(second.appended, 0);
  assert.equal(second.updated, 1);
  const keys = grid.map((row) => row[12]).filter(Boolean);
  assert.deepEqual(keys.sort(), ["dec:card-next", "nov-pending:card-pending"]);
});

test("prune preview reads exact cycle/card rows without changing the sheet or using legacy matches", () => {
  const { grid, events, run } = fixture();
  const paid = item("paid-cycle", "paid-card");
  run([paid]);
  grid[3][1] = "002";
  grid[3][5] = "legacy";
  grid[3][4] = 100;
  const before = JSON.stringify(grid);
  const eventCount = events.length;
  const preview = run([], { prune_only: true, preview_only: true, remove_records: [paid] });
  assert.equal(preview.status, "preview");
  assert.equal(preview.before[0].key, "paid-cycle:paid-card");
  assert.equal(preview.after_preview.removed_count, 1);
  assert.equal(preview.after_preview.remaining_count, 1);
  assert.equal(JSON.stringify(grid), before);
  assert.equal(events.length, eventCount);
  const legacy = { ...item("other-cycle", "other-card"), account_number: "002", memo: "legacy" };
  assert.equal(run([], { prune_only: true, preview_only: true, remove_records: [legacy] }).before.length, 1);
  const missing = run([], {
    prune_only: true,
    remove_records: [{ ...legacy, account_number: "003" }],
    expected_before: [],
  });
  assert.equal(missing.removed, 0);
  assert.equal(missing.remaining_count, 2);
  assert.equal(events.length, eventCount);
  assert.throws(() => run([], { prune_only: true, preview_only: true, remove_records: [{ ...paid, cycle_month: "2026-11" }] }), /BATCH_SHEET_PRUNE_SCOPE_MISMATCH/);
  assert.equal(JSON.stringify(grid), before);
});

test("prune removes a unique HDB legacy row and reindexes only the remaining row", () => {
  const { grid, run } = fixture();
  const hdb = {
    ...item("hdb-cycle-2026-12", "hdb-card-rei", 5941974),
    account_number: "014704070009500",
    memo: "HDBank EzCard #Rei Before 5 Dec2026 by Mbb",
  };
  const other = {
    ...item("other-cycle", "other-card", 495000),
    account_number: "060389191959",
    memo: "Sacombank O2 Due 2 Dec2026 by Mbb",
  };
  grid[2][0] = 1;
  grid[2][1] = hdb.account_number;
  grid[2][2] = "NGUYEN THANH NAM";
  grid[2][3] = "HDBank";
  grid[2][4] = hdb.amount;
  grid[2][5] = hdb.memo;
  grid[3][0] = 2;
  grid[3][1] = other.account_number;
  grid[3][2] = "NGUYEN THANH NAM";
  grid[3][3] = "Sacombank";
  grid[3][4] = other.amount;
  grid[3][5] = other.memo;

  const before = JSON.stringify(grid);
  const preview = run([], {
    prune_only: true,
    preview_only: true,
    remove_records: [hdb],
  });
  assert.equal(preview.status, "preview");
  assert.equal(preview.before.length, 1);
  assert.equal(preview.before[0].row, 3);
  assert.equal(preview.after_preview.removed_count, 1);
  assert.equal(JSON.stringify(grid), before);

  const confirmed = run([], {
    prune_only: true,
    remove_records: [hdb],
    expected_before: preview.before,
  });
  assert.equal(confirmed.removed, 1);
  assert.equal(confirmed.remaining_count, 1);
  assert.equal(grid[2][1], other.account_number);
  assert.equal(grid[2][5], other.memo);
  assert.equal(grid[2][0], 1);
  assert.equal(grid.some((row) => row[1] === hdb.account_number && row[5] === hdb.memo), false);

  grid[2][1] = hdb.account_number;
  grid[2][5] = hdb.memo;
  grid[2][4] = hdb.amount + 1;
  assert.equal(run([], {
    prune_only: true,
    preview_only: true,
    remove_records: [hdb],
  }).before.length, 0);
  grid[2][4] = hdb.amount;
  grid[2][1] = hdb.account_number;
  grid[2][5] = hdb.memo;
  grid[2][4] = hdb.amount;
  grid[3][1] = hdb.account_number;
  grid[3][5] = hdb.memo;
  grid[3][4] = hdb.amount;
  assert.throws(() => run([], {
    prune_only: true,
    preview_only: true,
    remove_records: [hdb],
  }), /BATCH_SHEET_LEGACY_CONFLICT/);
});

test("prune confirmation rejects changed rows and removes only a fresh reviewed key", () => {
  const { grid, run } = fixture();
  const paid = item("paid-cycle", "paid-card");
  const other = { ...item("other-cycle", "other-card"), account_number: "002" };
  run([paid, other]);
  const options = { prune_only: true, remove_records: [paid] };
  const preview = run([], { ...options, preview_only: true });
  grid[2][4] = 125;
  assert.throws(() => run([], { ...options, expected_before: preview.before }), /BATCH_SHEET_STALE_PREVIEW/);
  assert.equal(grid[2][12], "paid-cycle:paid-card");
  const refreshed = run([], { ...options, preview_only: true });
  const result = run([], { ...options, expected_before: refreshed.before });
  assert.equal(result.removed, 1);
  assert.equal(result.remaining_count, 1);
  assert.equal(grid[2][12], "other-cycle:other-card");
});

test("prune confirm verifies the Worker-signed before_hash (v35) and rejects a mismatched hash", () => {
  const { grid, run } = fixture();
  const paid = item("paid-cycle", "paid-card");
  run([paid]);
  const options = { prune_only: true, remove_records: [paid] };
  const preview = run([], { ...options, preview_only: true });
  // Worker computes before_hash = SHA-256 hex of stableStringify(before).
  const workerHash = crypto.createHash("sha256").update(stableStringify(preview.before), "utf8").digest("hex");
  // Wrong hash -> refuse before any deletion.
  assert.throws(() => run([], {
    ...options,
    expected_before: preview.before,
    expected_before_hash: "a".repeat(64),
  }), /BATCH_SHEET_STALE_PREVIEW/);
  assert.equal(grid[2][12], "paid-cycle:paid-card", "row must survive a hash mismatch");
  // Correct hash -> delete proceeds and reindexes.
  const result = run([], {
    ...options,
    expected_before: preview.before,
    expected_before_hash: workerHash,
  });
  assert.equal(result.removed, 1);
  assert.equal(result.remaining_count, 0);
});

test("handleBatchSheetRequest routes BATCH_SYNC to the batch domain only (v35 split)", () => {
  const grid = Array.from({ length: 12 }, () => Array(13).fill(""));
  const formulas = Array.from({ length: 12 }, () => Array(13).fill(""));
  const sheet = {
    getName: () => "Bank",
    getMaxRows: () => grid.length,
    getMaxColumns: () => 13,
    getLastColumn: () => 13,
    getRange(row, col, nr = 1, nc = 1) {
      return {
        getDisplayValues: () => grid.slice(row - 1, row - 1 + nr).map((r) => r.slice(col - 1, col - 1 + nc).map(String)),
        getFormulas: () => formulas.slice(row - 1, row - 1 + nr).map((r) => r.slice(col - 1, col - 1 + nc)),
        setValues: (values) => values.forEach((r, i) => r.forEach((v, j) => { grid[row - 1 + i][col - 1 + j] = v; })),
        setValue: (v) => { grid[row - 1][col - 1] = v; },
        clearContent: () => {
          for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
            grid[row - 1 + i][col - 1 + j] = "";
            formulas[row - 1 + i][col - 1 + j] = "";
          }
        },
        setNumberFormat: () => {},
      };
    },
    deleteRow: (row) => { grid.splice(row - 1, 1); formulas.splice(row - 1, 1); },
    insertRowsAfter: (_row, count) => { for (let i = 0; i < count; i++) { grid.push(Array(13).fill("")); formulas.push(Array(13).fill("")); } },
    hideColumns: () => {},
  };
  const logRows = [];
  const logSheet = {
    getRange: () => {
      const range = { setValues: () => range, setFontWeight: () => range };
      return range;
    },
    setFrozenRows: () => {},
    setColumnWidth: () => {},
    appendRow: (row) => logRows.push(row),
  };
  const context = {
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_a, text) => Array.from(crypto.createHash("sha256").update(String(text), "utf8").digest()),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name) => (name === "Bank" ? sheet : null),
        getSheets: () => [sheet],
        insertSheet: () => logSheet,
      }),
      getActive: () => ({ toast: () => {} }),
    },
  };
  vm.runInNewContext(code, context);

  const paid = item("paid-cycle", "paid-card");
  const post = (record) => JSON.parse(context.handleBatchSheetRequest({
    postData: { contents: JSON.stringify({ type: "BATCH_SYNC", record }) },
  }).text);

  // Seed the sheet through the batch handler itself.
  const seed = post({
    cycle_month: "2026-12",
    export_profile: { sheet_name: "Bank", data_start_row: 3, columns_json: JSON.stringify(columns) },
    records: [paid],
  });
  assert.equal(seed.status, "ok");
  assert.equal(logRows.length, 1, "mutating sync must append one Flow Log");

  const preview = post({
    cycle_month: "2026-12",
    prune_only: true,
    preview_only: true,
    remove_records: [paid],
    export_profile: { sheet_name: "Bank", data_start_row: 3, columns_json: JSON.stringify(columns) },
  });
  assert.equal(preview.status, "preview");
  assert.equal(logRows.length, 1, "read-only prune preview must not append Flow Logs");

  const confirmed = post({
    cycle_month: "2026-12",
    prune_only: true,
    remove_records: [paid],
    expected_before: preview.before,
    export_profile: { sheet_name: "Bank", data_start_row: 3, columns_json: JSON.stringify(columns) },
  });
  assert.equal(confirmed.removed, 1);
  assert.equal(logRows.length, 2, "confirmed prune must append a Flow Log");
});

test("prune refuses to delete a row containing unmanaged values or formulas", () => {
  const { grid, formulas, run } = fixture();
  const paid = item("paid-cycle", "paid-card");
  run([paid]);
  const options = { prune_only: true, preview_only: true, remove_records: [paid] };
  grid[2][6] = "manual note";
  assert.throws(() => run([], options), /BATCH_SHEET_PRUNE_UNMANAGED_CONTENT/);
  assert.equal(grid[2][6], "manual note");
  grid[2][6] = "";
  formulas[2][4] = "=1+1";
  assert.throws(() => run([], options), /BATCH_SHEET_PRUNE_UNMANAGED_CONTENT/);
  assert.equal(formulas[2][4], "=1+1");
});

test("GAS request handler never writes Flow Logs for prune preview, including errors", () => {
  const { grid, run, context, sheet } = fixture();
  const paid = item("paid-cycle", "paid-card");
  run([paid]);
  let logs = 0;
  context.appendFlowLog = () => { logs++; };
  context.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };
  context.SpreadsheetApp = { getActiveSpreadsheet: () => ({ getSheetByName: () => sheet }) };
  const payload = { type: "BATCH_SYNC", record: { cycle_month: "2026-12", prune_only: true, preview_only: true,
    records: [], remove_records: [paid], export_profile: { ...profile, columns_json: JSON.stringify(columns) } } };
  const before = JSON.stringify(grid);
  const response = JSON.parse(context.handleSheetRequest({ postData: { contents: JSON.stringify(payload) } }).text);
  assert.equal(response.status, "preview");
  assert.equal(logs, 0);
  payload.record.remove_records[0].cycle_month = "2026-11";
  const error = JSON.parse(context.handleSheetRequest({ postData: { contents: JSON.stringify(payload) } }).text);
  assert.match(error.error, /BATCH_SHEET_PRUNE_SCOPE_MISMATCH/);
  assert.equal(logs, 0);
  assert.equal(JSON.stringify(grid), before);
});

test("unique legacy rows migrate, but ambiguous or duplicate keys fail before any mutation", () => {
  const { grid, run } = fixture();
  grid[2][1] = "001"; grid[2][5] = "memo";
  assert.equal(run([item("a", "1")]).updated, 1);
  assert.equal(grid[2][12], "a:1");
  grid[3][1] = "001"; grid[3][5] = "memo";
  const before = JSON.stringify(grid);
  assert.throws(() => run([item("a", "1")]), /BATCH_SHEET_LEGACY_CONFLICT/);
  assert.equal(JSON.stringify(grid), before);
  assert.throws(() => run([item("x", "1"), item("y", "2")]), /BATCH_SHEET_LEGACY_CONFLICT/);
  assert.equal(JSON.stringify(grid), before);
  assert.throws(() => run([item("x", "1")]), /BATCH_SHEET_LEGACY_CONFLICT/);
  assert.equal(JSON.stringify(grid), before);
  grid[3] = [...grid[2]];
  const duplicated = JSON.stringify(grid);
  assert.throws(() => run([]), /BATCH_SHEET_DUPLICATE_KEY/);
  assert.equal(JSON.stringify(grid), duplicated);
});

test("invalid row identity and amount fail before deleting rows", () => {
  const { grid, run } = fixture();
  run([item("a", "1")]);
  const before = JSON.stringify(grid);
  assert.throws(() => run([{ ...item("b", "2"), row_key: "a:1" }], { replace_scope: { cycle_month: "2026-12" } }), /mismatched row_key/);
  assert.throws(() => run([{ ...item("b", "2"), amount: "invalid" }], { replace_scope: { cycle_month: "2026-12" } }), /BATCH_SHEET_INVALID_AMOUNT/);
  assert.equal(JSON.stringify(grid), before);
});

test("Worker refuses scoped generic rebuild and unverified GAS, and exposes safe conflict codes", async () => {
  const env = { BATCH_SHEET_GAS_URL: "https://fixture.invalid" };
  let posts = 0;
  const fetchApi = async (_url, init) => {
    if (init.method === "POST") { posts++; return Response.json({ error: "BATCH_SHEET_LEGACY_CONFLICT at row 3" }); }
    return Response.json({ version: 32 });
  };
  const generic = await syncBatchSheet({ queryPrimary: async () => [], fetchApi }, env, "2026-12", { cycle_id: "a" });
  assert.equal(generic.error, "GENERIC_BATCH_SCOPE_UNSUPPORTED");
  const badHealth = await syncBatchSheet({ queryPrimary: async () => [], fetchApi: async () => new Response("bad") }, env, "2026-12");
  assert.equal(badHealth.error, "GAS_BATCH_SYNC_VERSION_UNSUPPORTED");
  assert.equal(posts, 0);
  const conflict = await syncBatchSheet({ queryPrimary: async () => [], fetchApi }, env, "2026-12");
  assert.equal(conflict.gas_error_code, "BATCH_SHEET_LEGACY_CONFLICT");
  assert.equal(posts, 1);
});

test("Worker partial filters disable replacement and generic skipped rows are not sent", async () => {
  let body;
  const queryPrimary = async (_env, sql) => {
    if (sql.includes("batch_export_profiles")) return [{ sheet_name: "Bank", columns_json: "[]" }];
    if (sql.includes("bank_mappings")) return [];
    return [
      { cycle_id: "a", card_account_id: "1", amount: 0, item_status: "pending" },
      { cycle_id: "a", card_account_id: "2", amount: 10, item_status: "skipped" },
    ];
  };
  const fetchApi = async (_url, init) => {
    if (init.method === "GET") return Response.json({ version: 32 });
    body = JSON.parse(init.body);
    return Response.json({ success: true, count: 0 });
  };
  const env = { BATCH_SHEET_GAS_URL: "https://fixture.invalid" };
  const result = await syncBatchSheet({ queryPrimary, fetchApi }, env, "2026-12", { bank: "MBB", cluster_filter: "card" });
  assert.equal(result.status, "ok");
  assert.equal(body.record.replace_scope, null);
  assert.equal(body.record.records.length, 0);
  assert.equal(body.record.remove_records.length, 2);
  await syncBatchSheet({ queryPrimary, fetchApi }, env, "2026-12");
  assert.equal(body.record.records.length, 0);
  assert.equal(body.record.remove_records.length, 2);
});

test("an aborted prune never starts a GAS request and reports removal as unknown", async () => {
  const controller = new AbortController();
  controller.abort();
  let fetchCount = 0;
  const queryPrimary = async (_env, sql) => {
    if (sql.includes("batch_export_profiles")) return [{ sheet_name: "eMB_BulkPayment", columns_json: "[]" }];
    if (sql.includes("bank_mappings")) return [];
    return [{ cycle_id: "cycle", card_account_id: "card", cycle_status: "completed", export_bank: "MBB",
      cycle_month: "2026-12", amount: 100, item_status: "manual_paid", paid_in_month: 100 }];
  };
  const result = await syncBatchSheet({ queryPrimary, fetchApi: async () => { fetchCount++; } },
    { BATCH_SHEET_GAS_URL: "https://fixture.invalid" }, "2026-12",
    { bank: "MBB", cycle_id: "cycle", prune_card_account_id: "card", preview_only: false, signal: controller.signal });
  assert.equal(result.status, "timeout");
  assert.equal(result.removed_count, null);
  assert.equal(fetchCount, 0);
});

test("Sheet projection uses Vietnam-local month and removes paid, disbursed and unverified incomes", async (t) => {
  const db = createSchemaDatabase();
  t.after(() => db.close());
  db.exec(`
    INSERT INTO card_autopay_cycles (id, cycle_month, cluster_key, cluster_name, payment_due_day, due_date, status)
      VALUES ('cycle', '2026-12', 'cluster', 'Cluster', 9, '2026-12-09', 'batch_ready');
    INSERT INTO accounts (id, name, type, receiver_name, account_number, bank_receive) VALUES
      ('paid', 'Paid card', 'credit_card', 'Receiver', '001', 'MBB'),
      ('disbursed', 'Disbursed card', 'credit_card', 'Receiver', '002', 'MBB'),
      ('unknown', 'Unknown card', 'credit_card', 'Receiver', '003', 'MBB'),
      ('pending', 'Pending card', 'credit_card', 'Receiver', '004', 'MBB');
    INSERT INTO card_autopay_items (id, cycle_id, card_account_id, statement_amount, status) VALUES
      ('item-paid', 'cycle', 'paid', 100, 'pending'),
      ('item-disbursed', 'cycle', 'disbursed', 100, 'pending'),
      ('item-unknown', 'cycle', 'unknown', 100, 'pending'),
      ('item-pending', 'cycle', 'pending', 100, 'pending');
    INSERT INTO transactions (id, account_id, amount, type, status, occurred_at, settlement_stage) VALUES
      ('paid-income', 'paid', 100, 'income', 'posted', '2026-11-30T18:00:00Z', 'confirmed_paid'),
      ('held-income', 'disbursed', 100, 'income', 'posted', '2026-12-01T10:00:00+07:00', 'disbursed_pending_paid'),
      ('unknown-income', 'unknown', 100, 'income', 'posted', '2026-11-30T23:59:59Z', 'none'),
      ('next-month-income', 'pending', 100, 'income', 'posted', '2026-12-31T17:00:00Z', 'confirmed_paid');
  `);
  let payload;
  const queryPrimary = async (_env, sql, params = []) => {
    if (sql.includes("batch_export_profiles")) return [{ sheet_name: "eMB_BulkPayment", columns_json: "[]" }];
    if (sql.includes("bank_mappings")) return [];
    const translated = translatePgToSqlite(sql, params);
    return db.prepare(translated.sql).all(...translated.params);
  };
  const fetchApi = async (_url, init) => {
    if (init.method === "GET") return Response.json({ version: 32 });
    payload = JSON.parse(init.body).record;
    return Response.json({ success: true });
  };
  const result = await syncBatchSheet({ queryPrimary, fetchApi }, { BATCH_SHEET_GAS_URL: "https://fixture.invalid" }, "2026-12", { bank: "MBB" });
  assert.equal(result.status, "ok");
  assert.deepEqual(payload.records.map((row) => row.card_account_id), ["pending"]);
  assert.deepEqual(payload.remove_records.map((row) => row.card_account_id).sort(), ["disbursed", "paid", "unknown"]);
  assert.equal(result.filtered_rows.find((row) => row.card_account_id === "paid").paid_in_month, 100);
  assert.equal(result.filtered_rows.find((row) => row.card_account_id === "pending").paid_in_month, 0);
});
