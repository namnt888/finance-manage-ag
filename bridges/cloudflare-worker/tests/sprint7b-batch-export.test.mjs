import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";
import { TEST_ORIGIN, TEST_TOKEN } from "./helpers/worker.mjs";

function createBatchFixture() {
  const db = createSchemaDatabase();
  db.exec(`
    INSERT INTO accounts (id, name, type, is_active, account_number, receiver_name, bank_receive)
    VALUES
      ('b-vib', 'VIB', 'bank', 1, '111222', 'NGUYEN THANH NAM', 'VIB'),
      ('c-tcb', 'Techcombank Everyday #Rei', 'credit_card', 1, '555666', 'NGUYEN THANH NAM', NULL),
      ('c-vcb', 'VCB Signature', 'credit_card', 1, '777888', 'NGUYEN THANH NAM', 'VCB');
    INSERT INTO card_autopay_cycles (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount)
    VALUES ('cy-1', '2026-12', 'vib-cluster', 'Cụm VIB', 'b-vib', 21, '2026-12-21', 'batch_ready', 19900258);
    INSERT INTO card_autopay_items (id, cycle_id, card_account_id, statement_amount, status)
    VALUES
      ('it-1', 'cy-1', 'c-tcb', 8608133, 'pending'),
      ('it-2', 'cy-1', 'c-vcb', 11292125, 'pending');
    INSERT INTO batch_export_profiles (
      bank_type, template_path, template_sha256, profile_version, target_sheet_xml,
      header_row, start_row, bank_name_field, columns_json, is_active
    ) VALUES (
      'VIB', 'batches/templates/vib.xlsx',
      'e259d06bf55ee233371c56ee054e18a4381309a8899351a5cb9de03694356f35',
      1, 'xl/worksheets/sheet1.xml', 4, 5, 'vib_name', '[]', 1
    );
    INSERT INTO batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
      ('VIB', 'TCB', 'Ngan hang Ky thuong Viet Nam (Techcombank)'),
      ('VIB', 'VCB', 'Ngan hang Ngoai thuong Viet Nam (Vietcombank)');
    INSERT INTO bank_mappings (bank_code, short_name, mbb_name, vib_name, aliases)
    VALUES ('TCB', 'Techcombank', 'Kỹ Thương (TCB)', 'Ngan hang Ky thuong Viet Nam (Techcombank)', '[\"Techcombank\",\"TCB\"]');
  `);
  return {
    db,
    env: {
      DB: createD1Binding(db),
      DB_BACKEND: "d1",
      BRIDGE_API_TOKEN: TEST_TOKEN,
      FINANCE_GITHUB_TOKEN: "gh-test-token",
      GITHUB_REPO: "namnt888/finance-manage-ag",
      GITHUB_BRANCH: "main",
      TELEGRAM_BOT_TOKEN: "tg-bot-token",
      TELEGRAM_WEBHOOK_SECRET: "tg-secret",
      TELEGRAM_ALLOWED_CHAT_IDS: "12345",
    },
  };
}

test("POST /api/batch-export validates token/args, computes live total_amount and dispatches GitHub workflow", async () => {
  const { db, env } = createBatchFixture();
  const dispatched = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    dispatched.push({ url: String(url), method: init.method, body: JSON.parse(init.body || "{}") });
    return new Response(null, { status: 204 });
  };
  try {
    const unauth = await worker.fetch(new Request(`${TEST_ORIGIN}/api/batch-export`, { method: "POST" }), env);
    assert.equal(unauth.status, 401);

    const badBank = await worker.fetch(new Request(`${TEST_ORIGIN}/api/batch-export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
      body: JSON.stringify({ bank: "UNKNOWN", cycle_month: "2026-12" }),
    }), env);
    assert.equal(badBank.status, 400);

    const ok = await worker.fetch(new Request(`${TEST_ORIGIN}/api/batch-export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
      body: JSON.stringify({ bank: "VIB", cycle_month: "2026-12", send_telegram: true }),
    }), env);
    assert.equal(ok.status, 202);
    const body = await ok.json();
    assert.equal(body.status, "dispatched");
    assert.equal(body.item_count, 2);
    assert.equal(body.total_amount, 19900258);
    assert.equal(dispatched.length, 1);
    assert.match(dispatched[0].url, /workflows\/export-batch-xlsx\.yml\/dispatches$/);
    assert.equal(dispatched[0].body.inputs.bank, "VIB");
    assert.equal(dispatched[0].body.inputs.cycle_month, "2026-12");
    assert.equal(dispatched[0].body.inputs.profile_version, "1");
    assert.match(dispatched[0].body.inputs.batch_fingerprint, /^[0-9a-f]{64}$/);

    db.exec(`INSERT INTO transactions (id, account_id, type, amount, status, occurred_at)
      VALUES ('manual-repay-tcb', 'c-tcb', 'income', 8608133, 'posted', '2026-12-02T10:00:00+07:00')`);
    const afterManualPayment = await worker.fetch(new Request(`${TEST_ORIGIN}/api/batch-export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
      body: JSON.stringify({ bank: "VIB", cycle_month: "2026-12", send_telegram: true }),
    }), env);
    assert.equal(afterManualPayment.status, 202);
    const afterBody = await afterManualPayment.json();
    assert.equal(afterBody.item_count, 1);
    assert.equal(afterBody.total_amount, 11292125);
    db.exec("UPDATE accounts SET bank_receive = NULL WHERE id = 'c-vcb'");
    const incomplete = await worker.fetch(new Request(`${TEST_ORIGIN}/api/batch-export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
      body: JSON.stringify({ bank: "VIB", cycle_month: "2026-12", send_telegram: true }),
    }), env);
    assert.equal(incomplete.status, 422);
    assert.equal((await incomplete.json()).error, "BATCH_DESTINATION_INCOMPLETE");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Telegram /exportbatch 0-token command dispatches export-batch-xlsx.yml and reports exact batch total", async () => {
  const { env } = createBatchFixture();
  const tgMessages = [];
  const ghDispatches = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes("api.github.com")) {
      ghDispatches.push({ url: s, body: JSON.parse(init.body || "{}") });
      return new Response(null, { status: 204 });
    }
    if (s.includes("api.telegram.org")) {
      tgMessages.push(JSON.parse(init.body || "{}"));
      return Response.json({ ok: true, result: { message_id: 99 } });
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };
  try {
    const resp = await worker.fetch(new Request(`${TEST_ORIGIN}/webhook/telegram`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret" },
      body: JSON.stringify({
        update_id: 9001,
        message: { message_id: 1, chat: { id: 12345 }, text: "/exportbatch VIB 2026-12" },
      }),
    }), env);
    assert.equal(resp.status, 200);
    assert.equal(ghDispatches.length, 1);
    assert.equal(ghDispatches[0].body.inputs.bank, "VIB");
    assert.equal(ghDispatches[0].body.inputs.cycle_month, "2026-12");
    assert.equal(tgMessages.length, 1);
    assert.match(tgMessages[0].text, /19\.900\.258/);
    assert.match(tgMessages[0].text, /VIB_Batch_2026-12\.xlsx/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /api/batch-export infers MSB from card name when bank_receive is absent", async () => {
  const { db, env } = createBatchFixture();
  db.exec(`
    INSERT INTO accounts (id,name,type,is_active,payment_due_day,account_number,receiver_name,bank_receive)
    VALUES
      ('b-mbb','MBB','bank',1,NULL,'333444','NGUYEN THANH NAM','MBB'),
      ('c-msb','MSB mDigi - Rei','credit_card',1,5,'04201012971663','NGUYEN THANH NAM',NULL);
    INSERT INTO bank_mappings (bank_code,short_name,mbb_name,vib_name,aliases)
    VALUES ('MSB','MSB','Hàng hải (MSB)','MSB','[\"MSB\",\"MSB mDigi\"]');
    INSERT INTO batch_export_bank_mappings (export_bank_type,bank_code,display_name)
    VALUES ('MBB','MSB','Hàng hải (MSB)');
    INSERT INTO batch_export_profiles (
      bank_type,template_path,template_sha256,profile_version,target_sheet_xml,
      header_row,start_row,bank_name_field,columns_json,is_active
    ) VALUES ('MBB','batches/templates/mbb.xlsx','test-mbb',1,'xl/worksheets/sheet1.xml',2,3,'mbb_name','[]',1);
    INSERT INTO card_autopay_cycles (id,cycle_month,cluster_key,cluster_name,source_bank_id,payment_due_day,due_date,status,total_amount)
    VALUES ('cy-msb','2026-12','msb-cluster','Cụm 2 thẻ MSB','b-mbb',5,'2026-12-05','batch_ready',547560);
    INSERT INTO card_autopay_items (id,cycle_id,card_account_id,statement_amount,status)
    VALUES ('it-msb','cy-msb','c-msb',547560,'pending');
  `);
  const dispatched = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    dispatched.push({ url: String(url), body: JSON.parse(init.body || "{}") });
    return new Response(null, { status: 204 });
  };
  try {
    const response = await worker.fetch(new Request(`${TEST_ORIGIN}/api/batch-export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": TEST_TOKEN },
      body: JSON.stringify({ bank: "MBB", cycle_month: "2026-12", source_bank: "MBB" }),
    }), env);
    assert.equal(response.status, 202);
    assert.equal((await response.json()).total_amount, 547560);
    assert.equal(dispatched.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});
