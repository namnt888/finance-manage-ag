import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { syncBatchSheet } from "../src/infrastructure/gas.mjs";
import { createBatchExportService } from "../src/finance/batch_export.mjs";
import { createTelegramRouter } from "../src/telegram/router.mjs";
import { applyBatchSheetRowKeysMigration } from "../scripts/apply_batch_sheet_row_keys.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

test("syncBatchSheet skips safely when no GAS URL or deploy_configs(batch_sync) is configured", async () => {
  let fetchCalled = false;
  const res = await syncBatchSheet(
    {
      queryPrimary: async () => [],
      fetchApi: async () => { fetchCalled = true; return new Response("{}"); },
    },
    {},
    "2026-12",
  );
  assert.equal(res.status, "skipped");
  assert.equal(fetchCalled, false);
  assert.match(res.reason, /BATCH_SHEET_GAS_URL/);
});

test("syncBatchSheet rejects invalid cycle_month without querying DB", async () => {
  let queried = false;
  const res = await syncBatchSheet(
    { queryPrimary: async () => { queried = true; return []; } },
    { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/abc/exec" },
    "2026-13-99",
  );
  assert.equal(res.status, "skipped");
  assert.equal(queried, false);
});

test("finalizeAutopay never reports complete when awaited batch Sheet sync throws", async () => {
  const failures = [];
  const service = createBatchExportService({ queryNeon: async () => [], config: {}, fetchApi: async () => ({}) });
  const out = {
    status: "saved",
    cycle_month: "2026-12",
    cycle_id: "cycle-msb",
    cluster_key: "msb_DUE05",
    export_bank: "MBB",
  };
  const observer = {
    watch: (promise) => Promise.resolve(promise).catch(() => undefined),
    failure: (entry) => failures.push(entry),
  };
  const result = await service.finalizeAutopay(
    {},
    { sync_sheet: true },
    out,
    null,
    observer,
    async () => { throw new Error("private SQL error"); },
  );
  assert.equal(result.status, "saved");
  assert.equal(result.sheet_sync.status, "error");
  assert.equal(result.sheet_sync_complete, false);
  assert.equal(result.sheet_sync_error, "GAS_BATCH_SYNC_FAILED");
  assert.equal(failures.length, 1);
});

test("batch Sheet row-key migration is additive and stores MBB B:G mapping", async () => {
  const statements = [];
  const client = {
    execute: async (query) => {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push(sql);
      if (sql.startsWith("PRAGMA")) return { rows: [{ name: "bank_type" }] };
      return {
        rows: [
          { bank_type: "MBB", sheet_name: "eMB_BulkPayment", data_start_row: 3, columns_json: statements[0] ? JSON.stringify([{ col: "B", field: "index" }]) : "" },
          { bank_type: "VIB", sheet_name: "Chuyển tiền nhanh 247", data_start_row: 5, columns_json: JSON.stringify([{ col: "A", field: "index" }]) },
        ],
      };
    },
    batch: async (items) => { statements.push(...items.map((item) => item.sql)); },
    close: () => {},
  };
  const logs = [];
  await applyBatchSheetRowKeysMigration({
    env: { TURSO_DATABASE_URL: "libsql://fixture", TURSO_AUTH_TOKEN: "secret" },
    clientFactory: () => client,
    logger: { log: (message) => logs.push(message) },
  });
  assert.equal(statements.filter((sql) => sql.startsWith("ALTER TABLE")).length, 1);
  assert.equal(statements.filter((sql) => sql.startsWith("UPDATE batch_export_sheet_profiles")).length, 2);
  assert.match(logs[0], /eMB_BulkPayment/);
});

test("syncBatchSheet sends BATCH_SYNC payload with statuses, UUIDs, and exact total_amount", async () => {
  let postedUrl = "";
  let postedBody = null;
  let itemQuery = null;
  let itemParams = null;
  const res = await syncBatchSheet(
    {
      queryPrimary: async (_env, sql, params) => {
        itemQuery = sql;
        itemParams = params;
        return [
          {
          cycle_id: "cycle-1",
          cluster_key: "cluster-1",
          cycle_month: "2026-12",
          item_id: "item-1",
          card_account_id: "card-1",
          cluster_name: "VCB Visa Signature",
          cycle_status: "batch_ready",
          payment_due_day: 15,
          source_bank_name: "Vcb Salad",
          card_name: "VCB Visa Signature",
          account_number: "0441000804422",
          bank_name: "Vietcombank",
          amount: 8608133,
          item_status: "pending",
          txn_uuid: "",
        },
          {
          cycle_id: "cycle-2",
          cluster_key: "cluster-2",
          cycle_month: "2026-12",
          item_id: "item-2",
          card_account_id: "card-2",
          cluster_name: "Cụm 2 thẻ ACB",
          cycle_status: "completed",
          payment_due_day: 19,
          source_bank_name: "ACB",
          card_name: "ACB Visa Signature",
          account_number: "123456789",
          bank_name: "ACB",
          amount: 11292125,
          item_status: "paid",
          txn_uuid: "uuid-paid-01",
          },
        ];
      },
      fetchApi: async (url, init) => {
        if (init.method === "GET") return Response.json({ status: "ok", version: 32 });
        postedUrl = url;
        postedBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ success: true, status: "ok", action: "batch_sync", count: 2, appended: 1, updated: 1, removed: 0, shifted: 0 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
    {
      BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/test-batch/exec",
      BATCH_SHEET_SPREADSHEET_URL: "https://docs.google.com/spreadsheets/d/test-batch",
    },
    "2026-12",
    {},
  );

  assert.equal(res.status, "ok");
  assert.equal(res.target_tab, "Batch_2026-12");
  assert.equal(res.count, 2);
  assert.equal(res.matched_rows_count, 2);
  assert.equal(res.filtered_rows[0].eligible_for_sheet, true);
  assert.equal(res.appended_count, 1);
  assert.equal(res.updated_count, 1);
  assert.equal(res.shifted_count, 0);
  assert.equal(res.total_amount, 19900258);
  assert.equal(res.spreadsheet_url, "https://docs.google.com/spreadsheets/d/test-batch");
  assert.equal(postedUrl, "https://script.google.com/macros/s/test-batch/exec");
  assert.equal(postedBody.type, "BATCH_SYNC");
  assert.equal(postedBody.record.target_sheet_tab, "Batch_2026-12");
  assert.equal(postedBody.record.records.length, 2);
  assert.equal(postedBody.record.records[0].status, "PENDING");
  assert.equal(postedBody.record.records[0].cycle_id, "cycle-1");
  assert.equal(postedBody.record.records[0].cluster_key, "cluster-1");
  assert.equal(postedBody.record.records[0].card_account_id, "card-1");
  assert.equal(postedBody.record.records[0].row_key, "cycle-1:card-1");
  assert.equal(postedBody.record.records[1].status, "PAID");
  assert.equal(postedBody.record.records[1].txn_uuid, "uuid-paid-01");
  assert.doesNotMatch(itemQuery, /c\.id = \$2/);
  assert.deepEqual(itemParams, ["2026-12"]);
});

test("syncBatchSheet falls back to deploy_configs(type='batch_sync') and honors bank tab prefix", async () => {
  let postedBody = null;
  const res = await syncBatchSheet(
    {
      queryPrimary: async (_env, sql) => {
        if (sql.includes("deploy_configs")) {
          return [{
            sheet_url: "https://script.google.com/macros/s/from-db/exec",
            spreadsheet_url: "https://docs.google.com/spreadsheets/d/from-db",
          }];
        }
        if (sql.includes("batch_export_profiles")) {
          return [{
            bank_type: "VIB",
            profile_version: 1,
            template_path: "batches/templates/vib.xlsx",
            template_sha256: "e259d06",
            note_template: "{card_name} {phase} {month_label} by {bank_label}",
            sheet_name: "Chuyển tiền nhanh 247",
            data_start_row: 5,
            sheet_columns_json: JSON.stringify([
              { col: "A", field: "index" },
              { col: "B", field: "receiver_name" },
              { col: "C", field: "bank_number" },
              { col: "D", field: "amount" },
              { col: "E", field: "note" },
              { col: "F", field: "mapped_bank_name" },
            ]),
            columns_json: JSON.stringify([
              { field: "index", header: "STT" },
              { field: "receiver_name", header: "Tên người nhận" },
              { field: "bank_number", header: "Số tài khoản nhận" },
              { field: "amount", header: "Số tiền chuyển" },
              { field: "note", header: "Nội dung giao dịch" },
              { field: "mapped_bank_name", header: "Tên ngân hàng nhận" },
            ]),
          }];
        }
        return [
          {
            cycle_id: "cycle-vib",
            cluster_key: "vib_DUE21",
            cycle_month: "2026-12",
            item_id: "item-vib-pending",
            card_account_id: "card-vib-pending",
            cluster_name: "Cụm 4 thẻ VIB",
            cycle_status: "funded_ready",
            payment_due_day: 21,
            source_bank_name: "VIB",
            card_name: "Vib Max",
              receiver_name: "NGUYEN THANH NAM",
            account_number: "99887766",
              bank_code: "VIB",
              mapped_bank_name: "Ngan hang Quoc Te (VIB)",
            amount: 5000000,
            item_status: "pending",
            txn_uuid: "",
          },
          {
            cycle_id: "cycle-vib",
            cluster_key: "vib_DUE21",
            cycle_month: "2026-12",
            item_id: "item-vib-paid",
            card_account_id: "card-vib-paid",
            cluster_name: "Cụm 4 thẻ VIB",
            cycle_status: "completed",
            payment_due_day: 21,
            source_bank_name: "VIB",
            card_name: "Vib Max Paid",
            receiver_name: "NGUYEN THANH NAM",
            account_number: "99887767",
            bank_code: "VIB",
            mapped_bank_name: "Ngan hang Quoc Te (VIB)",
            amount: 1000000,
            item_status: "manual_paid",
            paid_in_month: 0,
            txn_uuid: "",
          },
          {
            cycle_id: "cycle-vib",
            cluster_key: "vib_DUE21",
            cycle_month: "2026-12",
            item_id: "item-vib-partial",
            card_account_id: "card-vib-partial",
            cluster_name: "Cụm 4 thẻ VIB",
            cycle_status: "batch_ready",
            payment_due_day: 21,
            card_name: "Vib Partial",
            receiver_name: "Fixture Receiver",
            account_number: "99887768",
            amount: 1000000,
            paid_in_month: 100,
            item_status: "pending",
          },
        ];
      },
      fetchApi: async (_url, init) => {
        if (init.method === "GET") return Response.json({ status: "ok", version: 32 });
        postedBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ success: true, count: 1 }), { status: 200 });
      },
    },
    {},
    "2026-12",
    { bank: "VIB" },
  );

  assert.equal(res.status, "ok");
  assert.equal(res.target_tab, "Chuyển tiền nhanh 247");
  assert.equal(res.spreadsheet_url, "https://docs.google.com/spreadsheets/d/from-db");
  assert.equal(postedBody.record.records[0].status, "FUNDED");
  assert.equal(postedBody.record.export_profile.profile_version, 1);
  assert.equal(JSON.parse(postedBody.record.export_profile.sheet_columns_json)[0].field, "index");
  assert.equal(postedBody.record.records[0].receiver_name, "NGUYEN THANH NAM");
  assert.equal(postedBody.record.records[0].memo, "Vib Max After 20 Dec2026 by Vib");
  assert.equal(postedBody.record.remove_records.length, 2);
  assert.equal(postedBody.record.remove_records[0].account_number, "99887767");
  assert.equal(postedBody.record.remove_records[1].account_number, "99887768");
  assert.equal(res.filtered_rows.find((row) => row.card_name === "Vib Partial").remove_reason, "income_requires_reconciliation");
  assert.equal(res.removed_count, 2);
});

test("syncBatchSheet resolves MBB bank mapping separately from destination query", async () => {
  let posted = null;
  const result = await syncBatchSheet(
    {
      queryPrimary: async (_env, sql) => {
        if (sql.includes("batch_export_profiles")) {
          return [{
            bank_type: "MBB",
            profile_version: 2,
            note_template: "{card_name} {cycle_month}",
            sheet_name: "eMB_BulkPayment",
            data_start_row: 3,
            columns_json: "[]",
            sheet_columns_json: JSON.stringify([{ col: "A", field: "spacer" }]),
          }];
        }
        if (sql.includes("batch_export_bank_mappings")) {
          return [{
            bank_code: "MSB",
            short_name: "MSB",
            mbb_name: "Hàng hải (MSB)",
            aliases: JSON.stringify(["MSB mDigi", "MSB Online"]),
            display_name: "Hàng hải (MSB)",
          }];
        }
        return [{
          cycle_id: "cycle-msb",
          cluster_key: "msb_DUE05",
          cycle_month: "2026-12",
          item_id: "item-msb",
          card_account_id: "card-msb",
          cluster_name: "Cụm 2 thẻ MSB",
          cycle_status: "batch_ready",
          source_bank_name: "MSB",
          card_name: "MSB mDigi - Rei",
          receiver_name: "NGUYEN THANH NAM",
          account_number: "04201012971663",
          bank_receive: null,
          amount: 547560,
          item_status: "pending",
          paid_in_month: 0,
        }];
      },
      fetchApi: async (_url, init) => {
        if (init.method === "GET") return Response.json({ status: "ok", version: 32 });
        posted = JSON.parse(init.body);
        return Response.json({ success: true, count: 1, appended: 1, updated: 0, removed: 0, shifted: 0 });
      },
    },
    { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/mbb/exec" },
    "2026-12",
    { bank: "MBB", cycle_id: "cycle-msb", cluster_key: "msb_DUE05" },
  );
  assert.equal(result.status, "ok");
  assert.equal(result.count, 1);
  assert.equal(posted.record.records[0].mapped_bank_name, "Hàng hải (MSB)");
  assert.equal(posted.record.records[0].bank_name, "MSB");
  assert.equal(posted.record.records[0].row_key, "cycle-msb:card-msb");
});

test("syncBatchSheet previews prune for VIB and VPB profile tabs", async () => {
  for (const [bank, sheetName, dataStartRow] of [
    ["VIB", "Chuyển tiền nhanh 247", 5],
    ["VPB", "Batch", 2],
  ]) {
    let posted = null;
    const cycleId = `cycle-${bank.toLowerCase()}`;
    const cardId = `card-${bank.toLowerCase()}`;
    const result = await syncBatchSheet(
      {
        queryPrimary: async (_env, sql) => {
          if (sql.includes("batch_export_profiles")) {
            return [{
              bank_type: bank,
              profile_version: 1,
              note_template: "{due_label} {card_name} by {bank_label}",
              sheet_name: sheetName,
              data_start_row: dataStartRow,
              columns_json: "[]",
              sheet_columns_json: "[]",
            }];
          }
          if (sql.includes("batch_export_bank_mappings")) return [];
          return [{
            cycle_id: cycleId,
            cluster_key: "cluster",
            cycle_month: "2026-12",
            cycle_status: "completed",
            payment_due_day: 10,
            item_id: `item-${bank.toLowerCase()}`,
            card_account_id: cardId,
            cluster_name: "Test cluster",
            card_name: "Test card",
            receiver_name: "Test receiver",
            account_number: "123456",
            bank_receive: "MSB",
            amount: 100,
            item_status: "paid",
            paid_in_month: 100,
          }];
        },
        fetchApi: async (_url, init) => {
          if (init.method === "GET") {
            return Response.json({ status: "ok", version: 35, features: ["BATCH_PRUNE"] });
          }
          posted = JSON.parse(init.body);
          return Response.json({
            success: true,
            status: "preview",
            action: "batch_prune",
            tab: sheetName,
            before: [{ row: dataStartRow, key: `${cycleId}:${cardId}` }],
            after_preview: { removed_count: 1, remaining_count: 0 },
          });
        },
      },
      { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/prune/exec" },
      "2026-12",
      {
        bank,
        cycle_id: cycleId,
        prune_card_account_id: cardId,
        preview_only: true,
      },
    );

    assert.equal(result.status, "preview", `${bank} profile should reach GAS preview`);
    assert.equal(result.target_tab, sheetName);
    assert.equal(posted.record.target_sheet_tab, sheetName);
    assert.equal(posted.record.export_bank, bank);
  }
});

test("syncBatchSheet previews an unkeyed draft-row prune without a DB item", async () => {
  let posted = null;
  const result = await syncBatchSheet(
    {
      queryPrimary: async (_env, sql) => {
        if (sql.includes("batch_export_profiles")) {
          return [{
            bank_type: "VIB",
            profile_version: 1,
            note_template: "{due_label} {card_name} by {bank_label}",
            sheet_name: "Danh sách chuyển tiền",
            data_start_row: 5,
            columns_json: "[]",
            sheet_columns_json: "[]",
          }];
        }
        if (sql.includes("batch_export_bank_mappings")) return [];
        assert.fail("manual draft prune must not depend on a DB item lookup");
      },
      fetchApi: async (_url, init) => {
        if (init.method === "GET") {
          return Response.json({ status: "ok", version: 35, features: ["BATCH_PRUNE"] });
        }
        posted = JSON.parse(init.body);
        return Response.json({
          success: true,
          status: "preview",
          action: "batch_prune",
          tab: "Danh sách chuyển tiền",
          before: [{ row: 5, key: "", signature: "draft-row-signature" }],
          after_preview: { removed_count: 1, remaining_count: 0 },
        });
      },
    },
    { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/prune/exec" },
    "2026-12",
    {
      bank: "VIB",
      manual_remove_records: [{
        row_key: "manual-row-vib:row-5",
        cycle_id: "manual-row-vib",
        card_account_id: "row-5",
        account_number: "0000000001",
        memo: "Công ty ABC thanh toán lương tháng 10.2022",
        amount: 100000,
      }],
      manual_prune_key: "vib-row-5-fixture",
      preview_only: true,
    },
  );

  assert.equal(result.status, "preview");
  assert.equal(result.before.length, 1);
  assert.equal(result.before[0].row, 5);
  assert.equal(posted.record.prune_only, true);
  assert.equal(posted.record.records.length, 0);
  assert.equal(posted.record.remove_records[0].account_number, "0000000001");
});

test("syncBatchSheet returns error status without throwing on GAS HTTP 500", async () => {
  const res = await syncBatchSheet(
    {
      queryPrimary: async () => [],
      fetchApi: async (_url, init) => init.method === "GET"
        ? Response.json({ status: "ok", version: 32 })
        : new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
    },
    { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/err/exec" },
    "2026-12",
  );
  assert.equal(res.status, "error");
  assert.equal(res.error, "GAS_BATCH_SYNC_FAILED");
  assert.equal(res.http_status, 500);
});

test("syncBatchSheet fails closed before posting when deployed GAS is older than v32", async () => {
  let postCalled = false;
  const res = await syncBatchSheet(
    {
      queryPrimary: async (_env, sql) => sql.includes("batch_export_profiles") ? [] : [],
      fetchApi: async (_url, init) => {
        if (init.method === "POST") postCalled = true;
        return Response.json({ status: "ok", version: 31 });
      },
    },
    { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/old/exec" },
    "2026-12",
  );
  assert.equal(res.status, "error");
  assert.equal(res.error, "GAS_BATCH_SYNC_VERSION_UNSUPPORTED");
  assert.equal(res.deployed_version, 31);
  assert.equal(postCalled, false);
});

test("batch_sync deploy config is scoped to its explicit bank profiles", async () => {
  let fetched = false;
  const res = await syncBatchSheet(
    {
      queryPrimary: async (_env, sql) => sql.includes("deploy_configs")
        ? [{
          id: "batch-sync-mbb",
          sheet_url: "https://script.google.com/macros/s/mbb/exec",
          spreadsheet_url: "https://docs.google.com/spreadsheets/d/mbb",
          config_json: { banks: ["MBB"] },
        }]
        : [],
      fetchApi: async () => { fetched = true; return Response.json({ success: true }); },
    },
    {},
    "2026-12",
    { bank: "VIB" },
  );
  assert.equal(res.status, "skipped");
  assert.match(res.reason, /VIB/);
  assert.equal(fetched, false);
});

test("Telegram /syncbatch command invokes syncBatchSheet and reports tab + total", async () => {
  const sent = [];
  const called = [];
  const handleUpdate = createTelegramRouter({
    sendTgText: async (_env, _chatId, text) => sent.push(text),
    syncBatchSheet: async (_env, cycleMonth, opts) => {
      called.push({ cycleMonth, opts });
      return {
        status: "ok",
        cycle_month: cycleMonth,
        target_tab: opts.bank ? `${opts.bank}_${cycleMonth}` : `Batch_${cycleMonth}`,
        count: 3,
        total_amount: 19900258,
      };
    },
  });

  await handleUpdate({}, { message: { chat: { id: 12345 }, text: "/syncbatch 2026‑12 VIB Sacombank O2" } }, {});
  assert.equal(called.length, 1);
  assert.equal(called[0].cycleMonth, "2026-12");
  assert.equal(called[0].opts.bank, "VIB");
  assert.equal(called[0].opts.cluster_filter, "sacombank o2");
  assert.match(sent[0], /VIB_2026-12/);
  assert.match(sent[0], /19\.900\.258/);
});

test("GAS Code.js writes profile data without rebuilding headers (v35)", () => {
  const code = fs.readFileSync(path.join(REPO_ROOT, "scripts/sheet-sync/Code.js"), "utf8");
  assert.match(code, /version:\s*35/);
  assert.match(code, /function handleBatchSync\(ss, record\)/);
  assert.match(code, /function handleBankTemplateBatchSync/);
  // v35 domain split: Bulk Payment has its own entry handler; Person Debt
  // Sheet Sync stays in handleSheetRequest and must delegate BATCH_SYNC out.
  assert.match(code, /function handleBatchSheetRequest\(e\)/);
  assert.match(code, /if \(action === "BATCH_SYNC"\) \{\s*return handleBatchSheetRequest\(e\);/);
  assert.match(code, /clearContent\(\)/);
  const helper = code.match(/function handleBankTemplateBatchSync[\s\S]*?\n}\n\n\/\*\*/)?.[0] || "";
  assert.doesNotMatch(helper, /clearFormats\(\)|setValues\(\[headers\]\)/);
  assert.match(helper, /setNumberFormat\("@"\)/);
  assert.match(helper, /deleteRow\(rowNumber\)/);
  assert.match(helper, /BATCH_SHEET_INVALID_KEY/);
  assert.match(code, /getRange\(last - take \+ 1, 1, take, 4\)/);
});

test("GAS bank template sync appends a new cycle, re-sync updates it, and preserves leading-zero account text", () => {
  const code = fs.readFileSync(path.join(REPO_ROOT, "scripts/sheet-sync/Code.js"), "utf8");
  const grid = Array.from({ length: 20 }, () => Array(15).fill(""));
  grid[2] = ["", 1, "014704070009500", "NGUYEN THANH NAM", "Phát triển nhà TP HCM (HDB)", 5941947, "HDBank May"];
  const textFormats = [];
  const range = (row, col, numRows, numCols) => ({
    getDisplayValues: () => grid.slice(row - 1, row - 1 + numRows).map((values) => values.slice(col - 1, col - 1 + numCols).map(String)),
    getFormulas: () => grid.slice(row - 1, row - 1 + numRows).map((values) => values.slice(col - 1, col - 1 + numCols).map(() => "")),
    getValues: () => grid.slice(row - 1, row - 1 + numRows).map((values) => values.slice(col - 1, col - 1 + numCols)),
    clearContent: () => {
      for (let r = 0; r < numRows; r++) for (let c = 0; c < numCols; c++) grid[row - 1 + r][col - 1 + c] = "";
      return range(row, col, numRows, numCols);
    },
    setNumberFormat: (format) => { textFormats.push({ row, col, format }); return range(row, col, numRows, numCols); },
    setValue: (value) => { grid[row - 1][col - 1] = value; return range(row, col, numRows, numCols); },
    setValues: (values) => {
      values.forEach((rowValues, ri) => {
        rowValues.forEach((value, ci) => { grid[row - 1 + ri][col - 1 + ci] = value; });
      });
      return range(row, col, numRows, numCols);
    },
  });
  const sheet = {
    getMaxRows: () => 20,
    getMaxColumns: () => 15,
    getLastColumn: () => 15,
    getRange: range,
    deleteRow: (row) => {
      grid.splice(row - 1, 1);
      grid.push(Array(15).fill(""));
    },
    hideColumns: () => {},
  };
  const ss = {
    getSheetByName: (name) => name === "eMB_BulkPayment" ? sheet : null,
  };
  const context = {
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } }),
    },
  };
  vm.runInNewContext(code, context);
  const profile = {
    sheet_name: "eMB_BulkPayment",
    data_start_row: 3,
  };
  const columns = [
    { col: "A", field: "spacer" }, { col: "B", field: "index" },
    { col: "C", field: "bank_number" }, { col: "D", field: "receiver_name" },
    { col: "E", field: "mapped_bank_name" }, { col: "F", field: "amount" },
    { col: "G", field: "note" },
  ];
  const sacombank = {
    cycle_id: "cycle-2026-12-sacombank",
    cluster_key: "sacombank_DUE02",
    cycle_month: "2026-12",
    card_account_id: "card-sacombank",
    item_id: "item-sacombank",
    account_number: "060389191959",
    receiver_name: "NGUYEN THANH NAM",
    mapped_bank_name: "Sacombank (STB)",
    amount: 495000,
    memo: "Sacombank O2 Due 2 Dec2026 by Mbb",
  };
  const first = context.handleBankTemplateBatchSync(ss, { cycle_month: "2026-12" }, [sacombank], profile, columns);
  assert.deepEqual(JSON.parse(first.text), {
    success: true, status: "ok", action: "batch_sync", tab: "eMB_BulkPayment",
    cycle_month: "2026-12", count: 1, appended: 1, updated: 0, removed: 0, shifted: 0,
    placeholders_cleared: 0, total_amount: 495000, idempotency_key: "",
  });
  assert.equal(grid[3][2], "060389191959");
  assert.equal(grid[3][1], 2);
  assert.equal(grid[3][8], "cycle-2026-12-sacombank");
  assert.equal(grid[3][13], "cycle-2026-12-sacombank:card-sacombank");
  assert.equal(grid[2][2], "014704070009500");
  assert.ok(textFormats.some((entry) => entry.row === 4 && entry.col === 3 && entry.format === "@"));

  const second = context.handleBankTemplateBatchSync(
    ss,
    { cycle_month: "2026-12", replace_scope: { cycle_month: "2026-12", cycle_id: sacombank.cycle_id } },
    [{ ...sacombank, amount: 500000, receiver_name: "NGUYEN THANH NAM UPDATED", mapped_bank_name: "SACOMBANK UPDATED", memo: "Updated memo" }],
    profile,
    columns,
  );
  assert.equal(JSON.parse(second.text).appended, 0);
  assert.equal(JSON.parse(second.text).updated, 1);
  assert.equal(grid[3][5], 500000);
  assert.equal(grid[3][3], "NGUYEN THANH NAM UPDATED");
  assert.equal(grid[3][4], "SACOMBANK UPDATED");
  assert.equal(grid[3][6], "Updated memo");
  assert.equal(grid[4].filter(Boolean).length, 0, "re-sync must not append a duplicate row");

  const removed = context.handleBankTemplateBatchSync(
    ss,
    {
      cycle_month: "2026-05",
      remove_records: [{ account_number: "014704070009500", memo: "HDBank May" }],
    },
    [],
    profile,
    columns,
  );
  assert.equal(JSON.parse(removed.text).removed, 1);
  assert.equal(grid[2][2], "060389191959");
  assert.equal(grid[3].filter(Boolean).length, 0);
  const purged = context.handleBankTemplateBatchSync(
    ss,
    {
      cycle_month: "2026-12",
      remove_records: [sacombank],
      replace_scope: { cycle_month: "2026-12" },
      idempotency_key: "batch-sheet:2026-12:roundtrip:MBB",
    },
    [],
    profile,
    columns,
  );
  assert.equal(JSON.parse(purged.text).removed, 1);
  assert.equal(JSON.parse(purged.text).idempotency_key, "batch-sheet:2026-12:roundtrip:MBB");
  assert.equal(grid.slice(2).flat().filter(Boolean).length, 0, "roundtrip purge must leave no data rows");
  assert.match(code, /action === "BATCH_SYNC"/);
  assert.match(code, /action:\s*"batch_sync"/);
});
