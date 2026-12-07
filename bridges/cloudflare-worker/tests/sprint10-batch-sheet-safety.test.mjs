import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { syncBatchSheet } from "../src/infrastructure/gas.mjs";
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
  const context = { ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) } };
  vm.runInNewContext(code, context);
  const run = (records, extra = {}) => JSON.parse(context.handleBankTemplateBatchSync(
    { getSheetByName: () => sheet }, { cycle_month: "2026-12", ...extra }, records, profile, columns,
  ).text);
  return { grid, formulas, events, run };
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
