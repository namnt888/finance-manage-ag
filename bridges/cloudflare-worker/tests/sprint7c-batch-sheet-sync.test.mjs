import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { syncBatchSheet } from "../src/infrastructure/gas.mjs";
import { createTelegramRouter } from "../src/telegram/router.mjs";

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

test("syncBatchSheet sends BATCH_SYNC payload with statuses, UUIDs, and exact total_amount", async () => {
  let postedUrl = "";
  let postedBody = null;
  const res = await syncBatchSheet(
    {
      queryPrimary: async () => [
        {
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
      ],
      fetchApi: async (url, init) => {
        postedUrl = url;
        postedBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ success: true, status: "ok", action: "batch_sync", count: 2 }), {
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
  );

  assert.equal(res.status, "ok");
  assert.equal(res.target_tab, "Batch_2026-12");
  assert.equal(res.count, 2);
  assert.equal(res.total_amount, 19900258);
  assert.equal(res.spreadsheet_url, "https://docs.google.com/spreadsheets/d/test-batch");
  assert.equal(postedUrl, "https://script.google.com/macros/s/test-batch/exec");
  assert.equal(postedBody.type, "BATCH_SYNC");
  assert.equal(postedBody.record.target_sheet_tab, "Batch_2026-12");
  assert.equal(postedBody.record.records.length, 2);
  assert.equal(postedBody.record.records[0].status, "PENDING");
  assert.equal(postedBody.record.records[1].status, "PAID");
  assert.equal(postedBody.record.records[1].txn_uuid, "uuid-paid-01");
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
        ];
      },
      fetchApi: async (_url, init) => {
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
  assert.equal(postedBody.record.records[0].receiver_name, "NGUYEN THANH NAM");
  assert.equal(postedBody.record.records[0].memo, "Vib Max After 20 Dec2026 by Vib");
});

test("syncBatchSheet returns error status without throwing on GAS HTTP 500", async () => {
  const res = await syncBatchSheet(
    {
      queryPrimary: async () => [],
      fetchApi: async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
    },
    { BATCH_SHEET_GAS_URL: "https://script.google.com/macros/s/err/exec" },
    "2026-12",
  );
  assert.equal(res.status, "error");
  assert.equal(res.error, "GAS_BATCH_SYNC_FAILED");
  assert.equal(res.http_status, 500);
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

  await handleUpdate({}, { message: { chat: { id: 12345 }, text: "/syncbatch 2026‑12 VIB" } }, {});
  assert.equal(called.length, 1);
  assert.equal(called[0].cycleMonth, "2026-12");
  assert.equal(called[0].opts.bank, "VIB");
  assert.match(sent[0], /VIB_2026-12/);
  assert.match(sent[0], /19\.900\.258/);
});

test("GAS Code.js writes profile data without rebuilding headers (v28)", () => {
  const code = fs.readFileSync(path.join(REPO_ROOT, "scripts/sheet-sync/Code.js"), "utf8");
  assert.match(code, /version:\s*28/);
  assert.match(code, /function handleBatchSync\(ss, record\)/);
  assert.match(code, /function handleBankTemplateBatchSync/);
  assert.match(code, /clearContent\(\)/);
  const helper = code.match(/function handleBankTemplateBatchSync[\s\S]*?\n}\n\n\/\*\*/)?.[0] || "";
  assert.doesNotMatch(helper, /clearFormats\(\)|setValues\(\[headers\]\)/);
  assert.match(code, /action === "BATCH_SYNC"/);
  assert.match(code, /action:\s*"batch_sync"/);
});
