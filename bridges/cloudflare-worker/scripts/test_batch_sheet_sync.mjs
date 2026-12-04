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
if (!["health", "sync", "purge", "roundtrip"].includes(phase)) throw new Error("--phase must be health, sync, purge, or roundtrip");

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
