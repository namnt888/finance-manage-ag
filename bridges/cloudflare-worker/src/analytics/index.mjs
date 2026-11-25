/**
 * Purpose: Composition root for the fullpower MCP read tools (14 operations) and public entry for write validation
 *          and idempotency.
 * Owns: the ordered tool definitions (names, descriptions, input schemas) and handler wiring.
 * Dependencies: core/*, analytics/* siblings; database access, runtime state and configuration are injected.
 * Invariants: tool order, names, schemas and response shapes are a frozen contract (registry fingerprint);
 *             every handler here is read-only; Turso primary with D1 read fallback is decided by the injected queryNeon.
 */
import { BridgeError } from "../core/errors.mjs";
import { MIGRATION_VERSION, SCHEMA_VERSION } from "../core/version.mjs";
import { DEFAULT_EXCLUDED_CATEGORY_CODES, createCompleteness } from "./common.mjs";
import { createStatusReads } from "./statistics.mjs";
import { createCatalogReads } from "./catalog.mjs";
import { createReconciliationRead } from "./reconciliation.mjs";
import { createAuditLogRead } from "./audit.mjs";
import { createMonthlySummary } from "./monthly.mjs";
import { createCategorySummary } from "./categories.mjs";
import { createAccountSummary } from "./accounts.mjs";
import { createPersonDebts } from "./debts.mjs";
import { createCashbackSummary } from "./cashback.mjs";
import { createSpendingTrends } from "./trends.mjs";
// Compatibility: Phase 1 tests/downstream imports; Finance Bridge owns removal in Phase 5 after a release and caller audit.
export { BridgeError, MIGRATION_VERSION, SCHEMA_VERSION };
export { validateWriteArgs } from "./validation.mjs";
export { runIdempotent } from "./idempotency.mjs";

export function createFullPowerTools(deps) {
  const { queryNeon, probeDatabase, runtime, getDbBackend, bridgeVersion, listToolNames, config } = deps;
  const completeness = createCompleteness({ queryNeon, runtime });
  const { ping, databaseStatus, statistics } = createStatusReads({ queryNeon, probeDatabase, runtime, getDbBackend, bridgeVersion, listToolNames, config });
  const { categories, shops, aliases } = createCatalogReads({ queryNeon });
  const reconciliation = createReconciliationRead({ queryNeon, runtime });
  const auditLogs = createAuditLogRead({ queryNeon });
  const monthlySummary = createMonthlySummary({ queryNeon, completeness });
  const categorySummary = createCategorySummary({ queryNeon, completeness });
  const accountSummary = createAccountSummary({ queryNeon, completeness });
  const personDebts = createPersonDebts({ queryNeon, runtime });
  const cashbackSummary = createCashbackSummary({ queryNeon, runtime, getDbBackend });
  const spendingTrends = createSpendingTrends({ queryNeon, completeness });

  const periodProps = {
    start_date: { type: "string", description: "Inclusive YYYY-MM-DD. Alias: from_date." },
    end_date: { type: "string", description: "Inclusive YYYY-MM-DD. Alias: to_date. Defaults to today (Asia/Ho_Chi_Minh)." },
    months: { type: "integer", minimum: 1, maximum: 36, description: "Rolling whole months ending this month; used when no dates are supplied." },
    account_name: { type: "string", description: "Optional partial account name (use exact_match=true for exact)." },
    account_id: { type: "string", description: "Optional exact account UUID; takes precedence over account_name." },
    exact_match: { type: "boolean", default: false },
    include_internal: { type: "boolean", default: false, description: "true = include internal transfers, credit-card payments, initial-balance and balance-adjustment rows." },
    exclude_category_codes: { type: "array", items: { type: "string" }, description: `Override excluded category codes. Default: ${DEFAULT_EXCLUDED_CATEGORY_CODES.join(", ")}.` },
  };
  const analyticsNote = "Read-only; aggregation runs in the database (Turso/libSQL). Response: period, currency (VND), total_income, total_expense, net_cash_flow, transaction_count, breakdown, data_completeness. Errors: VALIDATION_ERROR, DATABASE_* codes.";

  const tools = [
    {
      name: "ping",
      description: "Cheap connectivity check. Returns bridge_version, server_time, configured backend, duration_ms and the full tool list without touching the database. Read-only. Example input: {}.",
      inputSchema: { type: "object", properties: {} },
      handler: ping,
    },
    {
      name: "get_finance_database_status",
      description: "Database diagnostics: active_database actually serving requests (turso or d1 fallback), configured_primary, connectivity/fallback state, last query/error, schema/migration versions, latency_ms/db_ms/duration_ms and runtime dependencies. Never returns credentials. Example input: {}.",
      inputSchema: { type: "object", properties: {} },
      handler: databaseStatus,
    },
    {
      name: "get_finance_statistics",
      description: "Ledger statistics: row counts per table, total transaction count (live COUNT, never hard-coded), counts by type/status, first/last dates, uncategorized/future-dated/amount-mismatch counts, and active accounts by type. Read-only. Example input: {}.",
      inputSchema: { type: "object", properties: {} },
      handler: statistics,
    },
    {
      name: "get_finance_categories",
      description: "List categories with id, code, name, type, usage count and last_used_at, plus the category codes excluded from analytics by default. Read-only. Example: {\"category_name\":\"food\"}.",
      inputSchema: {
        type: "object",
        properties: {
          category_name: { type: "string", description: "Optional partial name or code" },
          include_inactive: { type: "boolean", default: false },
          limit: { type: "integer", default: 200, minimum: 1, maximum: 500 },
        },
      },
      handler: categories,
    },
    {
      name: "get_finance_shops",
      description: "List shops (shops table) and free-text shop_source values with transaction counts and totals. Read-only. Example: {\"shop_name\":\"shopee\",\"limit\":20}.",
      inputSchema: {
        type: "object",
        properties: {
          shop_name: { type: "string", description: "Optional partial shop name/source" },
          limit: { type: "integer", default: 100, minimum: 1, maximum: 500 },
        },
      },
      handler: shops,
    },
    {
      name: "get_finance_aliases",
      description: "List learned aliases (abbreviation -> canonical account/person/category/shop). Read-only; write with save_learned_alias. Example: {\"alias\":\"sh\"}.",
      inputSchema: {
        type: "object",
        properties: {
          alias: { type: "string", description: "Optional partial alias or target name" },
          target_type: { type: "string", enum: ["account", "person", "category", "shop", "rule"] },
          limit: { type: "integer", default: 200, minimum: 1, maximum: 500 },
        },
      },
      handler: aliases,
    },
    {
      name: "get_finance_reconciliation",
      description: "Audit account balances against the ledger: recomputes own balance from initial_balance/credit_limit + income - expense, flags ledger_recompute_mismatch, negative_balance, over_credit_limit, credit_overpaid, plus global integrity counters (orphan refs, missing categories, invalid amounts/types). Read-only; returns only flagged accounts unless include_ok=true. Example: {\"account_name\":\"ACB\",\"include_ok\":true}.",
      inputSchema: {
        type: "object",
        properties: {
          account_name: { type: "string" },
          account_id: { type: "string" },
          exact_match: { type: "boolean", default: false },
          include_ok: { type: "boolean", default: false },
          limit: { type: "integer", default: 100, minimum: 1, maximum: 300 },
        },
      },
      handler: reconciliation,
    },
    {
      name: "get_finance_audit_logs",
      description: "Read audit trails. source=transaction (default) reads transaction_audit_log written by DB triggers on every transaction insert/update/delete (before/after JSON); source=admin reads admin config changes; source=all returns both. Paginated with limit/offset/has_more. Read-only. Example: {\"source\":\"transaction\",\"operation\":\"update\",\"limit\":10}.",
      inputSchema: {
        type: "object",
        properties: {
          source: { type: "string", enum: ["transaction", "admin", "all"], default: "transaction" },
          transaction_id: { type: "string" },
          operation: { type: "string", enum: ["insert", "update", "delete"] },
          from_date: { type: "string", description: "Inclusive YYYY-MM-DD (UTC audit timestamp)" },
          to_date: { type: "string", description: "Inclusive YYYY-MM-DD (UTC audit timestamp)" },
          limit: { type: "integer", default: 50, minimum: 1, maximum: 200 },
          offset: { type: "integer", default: 0, minimum: 0 },
        },
      },
      handler: auditLogs,
    },
    {
      name: "get_finance_monthly_summary",
      description: `Monthly income/expense/net cash flow and transaction counts. Default: last 6 months. ${analyticsNote} Example: {"months":3} or {"start_date":"2026-01-01","end_date":"2026-06-30"}.`,
      inputSchema: { type: "object", properties: { ...periodProps } },
      handler: monthlySummary,
    },
    {
      name: "get_finance_category_summary",
      description: `Totals per category with share_percent. Default: current month, type=expense. ${analyticsNote} Example: {"start_date":"2026-11-01","end_date":"2026-11-30","type":"expense","limit":10}.`,
      inputSchema: {
        type: "object",
        properties: {
          ...periodProps,
          type: { type: "string", enum: ["expense", "income", "all"], default: "expense" },
          limit: { type: "integer", default: 50, minimum: 1, maximum: 200 },
        },
      },
      handler: categorySummary,
    },
    {
      name: "get_finance_account_summary",
      description: `Per-account income/expense/net in a period plus current own/available balance. Default: current month. ${analyticsNote} Example: {"months":1,"account_name":"ACB"}.`,
      inputSchema: { type: "object", properties: { ...periodProps } },
      handler: accountSummary,
    },
    {
      name: "get_finance_person_debts",
      description: "Outstanding debt per person with per-cycle breakdown (original, cashback, final, repaid, net). Default excludes settled cycles. Read-only. Example: {\"person_name\":\"Lam\"} or {\"cycle_tag\":\"2026-11\"}.",
      inputSchema: {
        type: "object",
        properties: {
          person_name: { type: "string" },
          cycle_tag: { type: "string", description: "YYYY-MM" },
          include_settled: { type: "boolean", default: false },
        },
      },
      handler: personDebts,
    },
    {
      name: "get_finance_cashback_summary",
      description: "Credit-card cashback per cycle and per card: spent, estimated cashback, shared cashback, net vol/profit, real awarded, min-spend status. Default: last 3 cycles. Read-only. Example: {\"cycle_tag\":\"2026-11\"} or {\"months\":6,\"account_name\":\"ACB\"}.",
      inputSchema: {
        type: "object",
        properties: {
          cycle_tag: { type: "string", description: "YYYY-MM" },
          months: { type: "integer", default: 3, minimum: 1, maximum: 24 },
          account_name: { type: "string" },
        },
      },
      handler: cashbackSummary,
    },
    {
      name: "get_finance_spending_trends",
      description: `Monthly expense trend with top-N categories or accounts, 'other' bucket, month-over-month change and average. Default: last 6 months grouped by category. ${analyticsNote} Example: {"months":6,"group_by":"category","top":5}.`,
      inputSchema: {
        type: "object",
        properties: {
          ...periodProps,
          group_by: { type: "string", enum: ["category", "account"], default: "category" },
          top: { type: "integer", default: 5, minimum: 1, maximum: 20 },
        },
      },
      handler: spendingTrends,
    },
  ];

  return {
    tools: tools.map(({ handler, ...definition }) => definition),
    handlers: Object.fromEntries(tools.map((tool) => [tool.name, tool.handler])),
  };
}
