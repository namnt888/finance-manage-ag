/**
 * Purpose: Probe active database connectivity and assemble Worker Bridge health diagnostics.
 * Owns: probeFinanceDatabase, getFinanceHealth.
 * Dependencies: core/version.mjs, core/errors.mjs, mcp_contract.mjs; injected DB/runtime/config.
 * Invariants: Read-only; Turso is primary and D1 is read-only fallback; never reads env bindings directly.
 */
import { BRIDGE_VERSION, SCHEMA_VERSION } from "../core/version.mjs";
import { sanitizeDatabaseError } from "../core/errors.mjs";
import { registryFingerprint } from "../mcp_contract.mjs";

export function createFinanceHealth({
  queryPrimary, executeD1, getDbBackend, DATABASE_RUNTIME, recordDatabaseSuccess, BRIDGE_TOOLS, config,
}) {
  async function probeFinanceDatabase(env, { includeCounts = false } = {}) {
    const started = performance.now();
    const countSelect = includeCounts
      ? "(SELECT COUNT(*) FROM public.accounts) AS accounts_count, (SELECT COUNT(*) FROM public.transactions) AS transactions_count, (SELECT COUNT(*) FROM public.people) AS people_count,"
      : "";
    const selection = `SELECT ${countSelect} 1 AS ok,
         (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('transactions')) AS transaction_columns, (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('cashback_entries')) AS cashback_entry_columns,
         (SELECT GROUP_CONCAT(name, ',') FROM sqlite_master WHERE type = 'trigger' AND name = 'audit_transactions_settlement_update') AS migration_triggers,
         (SELECT GROUP_CONCAT(name, ',') FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('transactions', 'admin_audit_log', 'finance_idempotency', 'transaction_audit_log', 'reconciliation_checkpoints', 'account_relationships')) AS migration_tables`;
    let activeDatabase = null;
    let rows = [];
    let primaryError = null;
    let fallbackError = null;
    if (getDbBackend(env) === "turso") {
      try {
        rows = await queryPrimary(env, selection, [], 3500);
        activeDatabase = "turso";
      } catch (error) {
        primaryError = sanitizeDatabaseError(error);
        DATABASE_RUNTIME.lastError = { code: primaryError, at: new Date().toISOString() };
        const { hasD1, readFallbackEnabled } = config.databaseStatus(env);
        if (hasD1 && readFallbackEnabled) {
          try {
            rows = await executeD1(env, selection, [], 1500);
            activeDatabase = "d1";
            recordDatabaseSuccess("d1", true);
          } catch (error2) {
            fallbackError = sanitizeDatabaseError(error2);
          }
        }
      }
    } else if (getDbBackend(env) === "d1") {
      try {
        rows = await executeD1(env, selection, [], 3500);
        activeDatabase = "d1";
        recordDatabaseSuccess("d1", true);
      } catch (error) {
        primaryError = sanitizeDatabaseError(error);
      }
    } else {
      primaryError = "unsupported_database_backend";
    }
    const row = rows[0] || {};
    const duration = Math.round(performance.now() - started);
    const migrationTables = String(row.migration_tables || "").split(",").filter(Boolean);
    return {
      active_database: activeDatabase,
      connection_status: activeDatabase === "turso"
        ? "connected"
        : activeDatabase
          ? "degraded_fallback"
          : "error",
      is_primary_connected: activeDatabase === "turso",
      is_fallback_active: Boolean(activeDatabase && activeDatabase !== "turso"),
      counts: includeCounts ? {
        accounts: { count: Number(row.accounts_count || 0) },
        transactions: { count: Number(row.transactions_count || 0) },
        people: { count: Number(row.people_count || 0) },
      } : null,
      migration_tables: migrationTables,
      transaction_columns: String(row.transaction_columns || "").split(",").filter(Boolean),
      migration_triggers: String(row.migration_triggers || "").split(",").filter(Boolean),
      cashback_entry_columns: String(row.cashback_entry_columns || "").split(",").filter(Boolean),
      latency_ms: duration,
      db_ms: duration,
      duration_ms: duration,
      primary_error: primaryError,
      fallback_error: fallbackError,
    };
  }

  async function getFinanceHealth(env) {
    const probe = await probeFinanceDatabase(env, { includeCounts: true });
    const backend = probe.active_database;
    const { hasD1, hasTurso } = config.databaseStatus(env);
    const telegram = config.telegramStatus(env);
    return {
      status: backend === "turso" ? "ok" : backend ? "degraded" : "error",
      backend,
      primary_backend: "turso", active_database: backend,
      connection_status: probe.connection_status,
      is_primary_connected: probe.is_primary_connected,
      fallback_active: probe.is_fallback_active,
      fallback_available: hasD1,
      configured_backends: [
        ...(hasTurso ? ["turso"] : []),
        ...(hasD1 ? ["d1"] : []),
      ],
      bridge_version: BRIDGE_VERSION,
      schema_version: SCHEMA_VERSION,
      latency_ms: probe.latency_ms,
      db_ms: probe.db_ms,
      duration_ms: probe.duration_ms,
      counts: probe.counts,
      primary_error: probe.primary_error,
      fallback_error: probe.fallback_error,
      integrations: { telegram }, release_ready: backend === "turso" && telegram.status === "configured",
      registry_fingerprint: registryFingerprint(BRIDGE_TOOLS),
      tool_count: BRIDGE_TOOLS.length,
      tools: BRIDGE_TOOLS.map((tool) => tool.name),
    };
  }

  return { probeFinanceDatabase, getFinanceHealth };
}
