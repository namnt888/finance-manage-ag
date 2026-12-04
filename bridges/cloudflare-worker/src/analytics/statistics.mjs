/**
 * Purpose: Connectivity, database diagnostics and ledger-wide statistics for MCP (ping, get_finance_database_status,
 *          get_finance_statistics).
 * Owns: EXPECTED_MIGRATION_TABLES (migration version detection) and the statistics aggregation queries.
 * Dependencies: core/version.mjs, analytics/common.mjs; injected queryNeon, probeDatabase, runtime, getDbBackend,
 *               bridgeVersion, listToolNames and config.databaseStatus.
 * Invariants: read-only; ping never touches the database; status never returns credentials and reports writes as
 *             fail-closed when Turso is unavailable; counts are live COUNT(*), never hard-coded.
 */
import { MIGRATION_VERSION, SCHEMA_VERSION } from "../core/version.mjs";
import { CURRENCY, num, todayVietnam } from "./common.mjs";

const EXPECTED_MIGRATION_TABLES = [
  ["01_schema", "transactions"],
  ["03_add_admin_audit_log", "admin_audit_log"],
  ["05_add_write_reliability", "finance_idempotency"],
  ["05_add_write_reliability", "transaction_audit_log"],
  ["06_add_reconciliation_checkpoints", "reconciliation_checkpoints"],
  ["07_add_account_relationships", "account_relationships"],
  ["08_add_transaction_idempotency", "transactions:idempotency_key"],
  ["09_add_cashback_entry_mode", "cashback_entries:mode"],
  ["20_add_autopay_settlement_stage", "transactions:settlement_stage"],
];

export function createStatusReads({ queryNeon, probeDatabase, runtime, getDbBackend, bridgeVersion, listToolNames, config }) {
  /**
   * get_finance_database_status. No filters or pagination. Aggregation owner: probeDatabase (infrastructure) plus the
   * migration table map above. Side effects: none beyond the probe's read-only connectivity check.
   */
  async function databaseStatus(env) {
    const probe = await probeDatabase(env);
    const present = new Set(probe.migration_tables);
    if (Array.isArray(probe.transaction_columns) && probe.transaction_columns.includes("idempotency_key")) {
      present.add("transactions:idempotency_key");
    }
    if (Array.isArray(probe.cashback_entry_columns) && probe.cashback_entry_columns.includes("mode")) {
      present.add("cashback_entries:mode");
    }
    if (["settlement_stage", "confirmed_paid_at", "settlement_ref"].every((name) => probe.transaction_columns?.includes(name))
        && probe.migration_triggers?.includes("audit_transactions_settlement_update")) {
      present.add("transactions:settlement_stage");
    }
    let migration = null;
    for (const [version, table] of EXPECTED_MIGRATION_TABLES) {
      if (present.has(table)) migration = version;
    }
    const configuredBackend = getDbBackend(env);
    const active = probe.active_database;
    const { hasD1, readFallbackEnabled } = config.databaseStatus(env);
    return {
      active_database: active,
      configured_primary: "turso",
      configured_backend: configuredBackend,
      is_primary_connected: active === "turso",
      is_fallback_active: Boolean(active && active !== "turso"),
      fallback_database: hasD1 ? "d1" : null,
      read_fallback_enabled: readFallbackEnabled,
      write_fallback: "disabled (writes fail closed when Turso is unavailable)",
      connection_status: probe.connection_status,
      last_successful_query: runtime.lastSuccessfulQueryAt,
      last_successful_database: runtime.lastSuccessfulDatabase,
      last_error: active
        ? (probe.primary_error ? { code: probe.primary_error, at: new Date().toISOString(), fallback_active: true } : runtime.lastError)
        : {
            code: probe.primary_error || probe.fallback_error || "database_unavailable",
            at: new Date().toISOString(),
            fallback_error: probe.fallback_error,
          },
      schema_version: SCHEMA_VERSION,
      migration_version: migration,
      migration_target: MIGRATION_VERSION,
      latency_ms: probe.latency_ms,
      db_ms: probe.db_ms,
      duration_ms: probe.duration_ms,
      bridge_version: bridgeVersion,
      runtime_dependencies: {
        turso_libsql: configuredBackend === "turso",
        cloudflare_d1_fallback: hasD1,
        neon_postgres: false,
        supabase: false,
      },
    };
  }

  /**
   * get_finance_statistics. No filters; returns all-time totals. Aggregation owner: the database (COUNT/SUM/GROUP BY);
   * a missing table yields a null count instead of failing. Side effects: none.
   */
  async function statistics(env) {
    const tableNames = ["accounts", "categories", "people", "shops", "transactions", "cashback_rules", "cashback_cycles", "agent_aliases", "deploy_configs", "admin_audit_log", "transaction_audit_log", "finance_idempotency"];
    const [tableCounts, txnStats, byType, byStatus, activeAccounts] = await Promise.all([
      Promise.all(tableNames.map(async (table) => {
        try {
          const rows = await queryNeon(env, `SELECT COUNT(*) AS count FROM public.${table}`);
          return [table, Number(rows[0]?.count || 0)];
        } catch {
          return [table, null];
        }
      })),
      queryNeon(
        env,
        `SELECT COUNT(*) AS total_count,
                MIN(occurred_at) AS first_occurred_at,
                MAX(occurred_at) AS last_occurred_at,
                MAX(created_at) AS last_created_at,
                COUNT(DISTINCT account_id) AS accounts_used,
                COUNT(DISTINCT person_id) AS people_used,
                SUM(CASE WHEN category_id IS NULL THEN 1 ELSE 0 END) AS uncategorized_count,
                SUM(CASE WHEN substr(CAST(occurred_at AS TEXT), 1, 10) > $1 THEN 1 ELSE 0 END) AS future_dated_count,
                SUM(CASE WHEN ABS(COALESCE(final_price, amount) - amount) > 0.009 THEN 1 ELSE 0 END) AS amount_final_price_mismatch_count
         FROM public.transactions`,
        [todayVietnam()]
      ),
      queryNeon(env, "SELECT type, COUNT(*) AS count, SUM(amount) AS total_amount FROM public.transactions GROUP BY type ORDER BY type"),
      queryNeon(env, "SELECT COALESCE(status, 'null') AS status, COUNT(*) AS count FROM public.transactions GROUP BY status ORDER BY status"),
      queryNeon(env, "SELECT type, COUNT(*) AS count FROM public.accounts WHERE COALESCE(is_active, 1) = 1 GROUP BY type ORDER BY type"),
    ]);
    const stats = txnStats[0] || {};
    return {
      served_by: runtime.activeDatabase,
      table_counts: Object.fromEntries(tableCounts),
      transactions: {
        total_count: Number(stats.total_count || 0),
        first_occurred_at: stats.first_occurred_at,
        last_occurred_at: stats.last_occurred_at,
        last_created_at: stats.last_created_at,
        accounts_used: Number(stats.accounts_used || 0),
        people_used: Number(stats.people_used || 0),
        uncategorized_count: Number(stats.uncategorized_count || 0),
        future_dated_count: Number(stats.future_dated_count || 0),
        amount_final_price_mismatch_count: Number(stats.amount_final_price_mismatch_count || 0),
        by_type: byType.map((row) => ({ type: row.type, count: Number(row.count || 0), total_amount: num(row.total_amount) })),
        by_status: byStatus.map((row) => ({ status: row.status, count: Number(row.count || 0) })),
      },
      active_accounts_by_type: activeAccounts.map((row) => ({ type: row.type, count: Number(row.count || 0) })),
      currency: CURRENCY,
    };
  }

  /** ping. No database access; lists the registered tool names. Side effects: none. */
  async function ping(env) {
    const started = performance.now();
    return {
      status: "ok",
      bridge_version: bridgeVersion,
      server_time: new Date().toISOString(),
      configured_backend: getDbBackend(env),
      tool_count: listToolNames().length,
      tools: listToolNames(),
      db_ms: 0,
      duration_ms: Math.round(performance.now() - started),
    };
  }

  return { ping, databaseStatus, statistics };
}
