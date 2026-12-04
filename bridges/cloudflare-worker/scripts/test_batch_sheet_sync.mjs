import { createClient } from "@libsql/client/web";
import { syncBatchSheet } from "../src/infrastructure/gas.mjs";

function readArg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const cycleMonth = readArg("--cycle-month");
const bank = readArg("--bank").toUpperCase();
const phase = readArg("--phase", "roundtrip");
if (!/^\d{4}-\d{2}$/.test(cycleMonth)) throw new Error("--cycle-month must be YYYY-MM");
if (!["MBB", "VIB"].includes(bank)) throw new Error("--bank must be MBB or VIB");
if (!["health", "inspect", "sync", "purge", "roundtrip"].includes(phase)) throw new Error("--phase must be health, inspect, sync, purge, or roundtrip");

const url = String(process.env.TURSO_DATABASE_URL || "").trim();
const authToken = String(process.env.TURSO_AUTH_TOKEN || "").trim();
if (!url || !authToken) throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required");

const client = createClient({ url, authToken });
const queryPrimary = async (_env, sql, params = []) => {
  const sqliteSql = String(sql).replace(/\bpublic\./g, "");
  const result = await client.execute({ sql: sqliteSql, args: params });
  return result.rows.map((row) => ({ ...row }));
};
const env = {
  TURSO_DATABASE_URL: url,
  TURSO_AUTH_TOKEN: authToken,
  GAS_SYNC_TIMEOUT_MS: process.env.GAS_SYNC_TIMEOUT_MS || "150000",
};
const options = {
  bank,
  cycle_id: readArg("--cycle-id") || undefined,
  cluster_key: readArg("--cluster-key") || undefined,
};

try {
  const outputs = [];
  if (phase === "inspect") {
    const params = [cycleMonth];
    let cycleClause = "";
    if (options.cycle_id) {
      params.push(options.cycle_id);
      cycleClause += ` AND c.id = $${params.length}`;
    }
    if (options.cluster_key) {
      params.push(options.cluster_key);
      cycleClause += ` AND c.cluster_key = $${params.length}`;
    }
    const cycles = await queryPrimary(env, `
      SELECT c.id, c.cycle_month, c.cluster_key, c.cluster_name, c.status, c.export_bank,
             c.total_amount, c.updated_at, sb.name AS source_bank_name
      FROM public.card_autopay_cycles c
      LEFT JOIN public.accounts sb ON sb.id = c.source_bank_id
      WHERE c.cycle_month = $1${cycleClause}
      ORDER BY c.payment_due_day, c.cluster_name`, params);
    const items = await queryPrimary(env, `
      SELECT c.id AS cycle_id, c.cluster_key, c.cycle_month, i.id AS item_id,
             i.card_account_id, card.name AS card_name, i.statement_amount,
             i.status, i.bank_out_txn_id, i.card_in_txn_id
      FROM public.card_autopay_items i
      JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
      JOIN public.accounts card ON card.id = i.card_account_id
      WHERE c.cycle_month = $1${cycleClause}
      ORDER BY c.payment_due_day, card.name`, params);
    const profileRows = await queryPrimary(env, `
      SELECT p.bank_type, p.profile_version, sp.sheet_name, sp.data_start_row, sp.columns_json
      FROM public.batch_export_profiles p
      JOIN public.batch_export_sheet_profiles sp ON sp.bank_type = p.bank_type
      WHERE p.bank_type = $1 AND p.is_active = TRUE`, [bank]);
    const exactBase = await queryPrimary(env, `
      SELECT c.id AS cycle_id, c.cluster_key, i.id AS item_id, i.card_account_id,
             card.name AS card_name, i.statement_amount, i.status
      FROM public.card_autopay_items i
      JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
      JOIN public.accounts card ON card.id = i.card_account_id
      WHERE c.cycle_month = $1${cycleClause}`, params);
    const destinationRows = await queryPrimary(env, `
      WITH latest_destination AS (
        SELECT bi.target_account_id, bi.cleared_account_id,
               ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
        FROM public.batch_items bi
        WHERE bi.target_account_id IS NOT NULL
      )
      SELECT c.id AS cycle_id, i.id AS item_id, i.card_account_id, card.name AS card_name,
             COALESCE(dest.receiver_name, card.receiver_name, '') AS receiver_name,
             COALESCE(NULLIF(dest.account_number, ''), NULLIF(dest.bank_number, ''),
                      NULLIF(card.bank_number, ''), card.account_number, '') AS account_number,
             COALESCE(dest.bank_receive, card.bank_receive, '') AS bank_receive
      FROM public.card_autopay_items i
      JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
      JOIN public.accounts card ON card.id = i.card_account_id
      LEFT JOIN latest_destination hist ON hist.target_account_id = card.id AND hist.rn = 1
      LEFT JOIN public.accounts dest ON dest.id = COALESCE(hist.cleared_account_id, card.id)
      WHERE c.cycle_month = $1${cycleClause}`, params);
    const mappingCycleClause = cycleClause.replace(/\$(\d+)/g, (_match, number) => `$${Number(number) + 1}`);
    const mappingRows = await queryPrimary(env, `
      SELECT a.id AS card_account_id, a.name AS card_name, bm.bank_code, bm.short_name,
             bm.mbb_name, export_map.display_name, a.bank_receive
      FROM public.accounts a
      LEFT JOIN public.bank_mappings bm ON
        (NULLIF(TRIM(COALESCE(a.bank_receive, '')), '') IS NOT NULL
          AND (UPPER(bm.bank_code) = UPPER(COALESCE(a.bank_receive, ''))
            OR LOWER(bm.short_name) = LOWER(COALESCE(a.bank_receive, ''))
            OR LOWER(COALESCE(bm.aliases, '')) LIKE '%' || LOWER(COALESCE(a.bank_receive, '')) || '%'))
        OR (NULLIF(TRIM(COALESCE(a.bank_receive, '')), '') IS NULL
          AND NULLIF(TRIM(bm.short_name), '') IS NOT NULL
          AND (LOWER(a.name) = LOWER(bm.short_name)
            OR LOWER(a.name) LIKE LOWER(bm.short_name) || ' %'))
      LEFT JOIN public.batch_export_bank_mappings export_map
        ON export_map.export_bank_type = $1
       AND (export_map.bank_code = bm.bank_code
         OR UPPER(export_map.bank_code) = UPPER(COALESCE(a.bank_receive, bm.bank_code, '')))
      WHERE a.id IN (
        SELECT i.card_account_id
        FROM public.card_autopay_items i
        JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
        WHERE c.cycle_month = $2${mappingCycleClause}
      )`, [bank, cycleMonth, ...params.slice(1)]);
    const fullJoinRows = await queryPrimary(env, `
      WITH latest_destination AS (
        SELECT bi.target_account_id, bi.cleared_account_id,
               ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
        FROM public.batch_items bi
        WHERE bi.target_account_id IS NOT NULL
      )
      SELECT c.id AS cycle_id, c.cluster_key, c.cycle_month, c.status AS cycle_status,
             i.id AS item_id, i.card_account_id, card.name AS card_name,
             i.statement_amount AS amount, i.status AS item_status,
             COALESCE(dest.receiver_name, card.receiver_name, '') AS receiver_name,
             COALESCE(NULLIF(dest.account_number, ''), NULLIF(dest.bank_number, ''),
                      NULLIF(card.bank_number, ''), card.account_number, '') AS account_number,
             COALESCE(dest.bank_receive, card.bank_receive, bm.bank_code, '') AS bank_code,
             COALESCE(export_map.display_name, bm.mbb_name, bm.short_name,
                      COALESCE(dest.bank_receive, card.bank_receive, '')) AS mapped_bank_name
      FROM public.card_autopay_items i
      JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
      JOIN public.accounts card ON card.id = i.card_account_id
      LEFT JOIN latest_destination hist ON hist.target_account_id = card.id AND hist.rn = 1
      LEFT JOIN public.accounts dest ON dest.id = COALESCE(hist.cleared_account_id, card.id)
      LEFT JOIN public.bank_mappings bm ON
        (NULLIF(TRIM(COALESCE(dest.bank_receive, card.bank_receive, '')), '') IS NOT NULL
          AND (UPPER(bm.bank_code) = UPPER(COALESCE(dest.bank_receive, card.bank_receive, ''))
            OR LOWER(bm.short_name) = LOWER(COALESCE(dest.bank_receive, card.bank_receive, ''))
            OR LOWER(COALESCE(bm.aliases, '')) LIKE '%' || LOWER(COALESCE(dest.bank_receive, card.bank_receive, '')) || '%'))
        OR (NULLIF(TRIM(COALESCE(dest.bank_receive, card.bank_receive, '')), '') IS NULL
          AND NULLIF(TRIM(bm.short_name), '') IS NOT NULL
          AND (LOWER(card.name) = LOWER(bm.short_name)
            OR LOWER(card.name) LIKE LOWER(bm.short_name) || ' %'))
      LEFT JOIN public.batch_export_bank_mappings export_map
        ON export_map.export_bank_type = $4
       AND (export_map.bank_code = bm.bank_code
         OR UPPER(export_map.bank_code) = UPPER(COALESCE(dest.bank_receive, card.bank_receive, bm.bank_code, '')))
      WHERE c.cycle_month = $1${cycleClause}
      ORDER BY card.name`, [cycleMonth, ...params.slice(1), bank]);
    outputs.push({
      phase: "inspect",
      result: {
        status: "ok",
        cycles,
        items,
        exact_base: exactBase,
        destinations: destinationRows,
        mappings: mappingRows,
        full_join_rows: fullJoinRows,
        profiles: profileRows,
      },
    });
  }
  if (phase === "health") {
    const configs = await queryPrimary(
      env,
      `SELECT id, sheet_url, spreadsheet_url, config_json
       FROM public.deploy_configs
       WHERE type = 'batch_sync' AND sheet_url LIKE 'https://script.google.com/%'
       ORDER BY updated_at DESC`,
    );
    const selected = configs.find((row) => {
      let config = row.config_json;
      try { config = typeof config === "string" ? JSON.parse(config || "{}") : config; } catch { config = {}; }
      const banks = Array.isArray(config?.banks) ? config.banks.map((value) => String(value).toUpperCase()) : [];
      return !banks.length || banks.includes(bank);
    });
    if (!selected) {
      outputs.push({ phase: "health", result: { status: "skipped", error: "BATCH_SHEET_CONFIG_MISSING", bank } });
    } else {
      const response = await fetch(selected.sheet_url, { method: "GET", redirect: "follow" });
      const payload = await response.json().catch(() => ({}));
      outputs.push({
        phase: "health",
        result: {
          status: response.ok ? "ok" : "error",
          config_id: selected.id,
          spreadsheet_url: selected.spreadsheet_url || null,
          http_status: response.status,
          version: payload.version || null,
          service: payload.service || null,
          features: payload.features || [],
          endpoint_host: new URL(selected.sheet_url).host,
          endpoint_path_class: "/macros/s/.../exec",
        },
      });
    }
  }
  if (phase === "sync" || phase === "roundtrip") {
    outputs.push({ phase: "sync", result: await syncBatchSheet({ queryPrimary }, env, cycleMonth, options) });
  }
  if (phase === "purge" || phase === "roundtrip") {
    outputs.push({
      phase: "purge",
      result: await syncBatchSheet({ queryPrimary }, env, cycleMonth, { ...options, purge_scope: true }),
    });
  }
  console.log(JSON.stringify({ cycle_month: cycleMonth, bank, phase, outputs }, null, 2));
  if (outputs.some((output) => output.result.status !== "ok")) process.exitCode = 1;
} finally {
  client.close();
}
