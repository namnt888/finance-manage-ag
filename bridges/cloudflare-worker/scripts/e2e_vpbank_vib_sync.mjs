// E2E: sync 1 pending item per bank (VIB/VPB) through the deployed bridge code
// and the live Apps Script exec URLs, then clean up the test rows.
//
// Run (from bridges/cloudflare-worker):
//   node scripts/e2e_vpbank_vib_sync.mjs
//
// Requires .env.local with TURSO_DATABASE_URL / TURSO_AUTH_TOKEN and
// deploy_configs(type='batch_sync') rows for VIB/VPB (sheet_url = GAS /exec).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { syncBatchSheet } from "../src/infrastructure/gas.mjs";
import { queryPrimary } from "../src/infrastructure/database/repository.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const env = { DB_BACKEND: "turso" };
for (const line of readFileSync(`${ROOT}.env.local`, "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith("#")) env[m[1]] = m[2].replace(/^"|"$/g, "");
}

const CASES = [
  {
    bank: "VIB",
    cycleId: "e0000000-0000-0000-0000-000000000102",
    clusterKey: "e0000000-0000-0000-0000-000000000102_DUE09",
    cardAccountId: "1682859b-4b4f-4a1d-81de-03fd0f2b66a4",
    itemId: "e0000000-0000-0000-0000-000000000102a",
    amount: 100000,
    accountNumber: "322338",
    memo: "VIB batch 2026-12 VIB Online 2in1",
  },
  {
    bank: "VPB",
    cycleId: "e0000000-0000-0000-0000-000000000103",
    clusterKey: "e0000000-0000-0000-0000-000000000103_DUE11",
    cardAccountId: "d8a9e102-3c1a-471a-bf41-477002000001",
    itemId: "e0000000-0000-0000-0000-000000000103a",
    amount: 200000,
    accountNumber: "8668668899",
    memo: "VPB batch 2026-12 VPBank Diamond World",
  },
];

const q = (sql) => queryPrimary(env, sql);

async function resetFixture(c) {
  await q(`DELETE FROM card_autopay_items WHERE id = '${c.itemId}'`);
  await q(`DELETE FROM card_autopay_cycles WHERE id = '${c.cycleId}'`);
  await q(
    `INSERT INTO card_autopay_cycles (id, cycle_month, cluster_key, cluster_name, payment_due_day, due_date, status, total_amount, export_bank)
     VALUES ('${c.cycleId}', '2026-12', '${c.clusterKey}', '${c.bank} Sync Test', 9, '2026-12-09', 'batch_ready', ${c.amount}, '${c.bank}')`,
  );
  await q(
    `INSERT INTO card_autopay_items (id, cycle_id, card_account_id, status, statement_amount)
     VALUES ('${c.itemId}', '${c.cycleId}', '${c.cardAccountId}', 'pending', ${c.amount})`,
  );
}

async function removeRow(c) {
  // DB row already gone: records=[] + remove_records keyed by row_key makes GAS delete the sheet row.
  return syncBatchSheet({ queryPrimary, fetchApi: (...a) => globalThis.fetch(...a) }, env, "2026-12", {
    bank: c.bank,
    cycle_id: c.cycleId,
    records: [],
    remove_records: [{
      cycle_id: c.cycleId,
      card_account_id: c.cardAccountId,
      item_id: c.itemId,
      amount: c.amount,
      account_number: c.accountNumber,
      memo: c.memo,
      row_key: `${c.cycleId}:${c.cardAccountId}`,
      item_status: "pending",
    }],
  });
}

const results = [];
for (const c of CASES) {
  await resetFixture(c);
  const out = await syncBatchSheet({ queryPrimary, fetchApi: (...a) => globalThis.fetch(...a) }, env, "2026-12", {
    bank: c.bank,
    cycle_id: c.cycleId,
  });
  results.push({ bank: c.bank, status: out.status, count: out.count, appended: out.appended_count, updated: out.updated_count, removed: out.removed_count, error: out.error || null, tab: out.target_tab });
  // cleanup: drop the DB fixture so records=[] and remove_records is the only source,
  // then let GAS delete the sheet row by row_key.
  await q(`DELETE FROM card_autopay_items WHERE id = '${c.itemId}'`);
  if (out.status === "ok") {
    const cleaned = await removeRow(c);
    results[results.length - 1].cleaned_up = cleaned.status === "ok" && cleaned.removed_count === 1;
  }
  await q(`DELETE FROM card_autopay_cycles WHERE id = '${c.cycleId}'`);
}

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.status !== "ok" || r.cleaned_up === false);
if (failed.length) {
  console.error(`E2E FAILED: ${failed.map((r) => r.bank).join(", ")}`);
  process.exit(1);
}
console.log("E2E OK — 1 row per bank synced and cleaned up");