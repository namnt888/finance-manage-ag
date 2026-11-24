/** Purpose: Provide finance analytics and write-safety helpers; Owns: research, validation and idempotency.
 * Dependencies: Injected database/configuration and core primitives; Invariants: Turso primary, D1 read-only fallback.
 */
import { BridgeError } from "./core/errors.mjs";
import { stableStringify } from "./core/canonical_json.mjs";
import { MIGRATION_VERSION, SCHEMA_VERSION } from "./core/version.mjs";
// Compatibility: Phase 1 tests/downstream imports; Finance Bridge owns removal in Phase 5 after a release and caller audit.
export { BridgeError, MIGRATION_VERSION, SCHEMA_VERSION };
const CURRENCY = "VND";

// Non-economic ledger flows excluded from analytics by default; callers may override.
const DEFAULT_EXCLUDED_CATEGORY_CODES = [
  "internal_transfer",
  "credit_pay",
  "create_initial",
  "create_initial_(income)",
  "balance_adjustment",
];

const EXPECTED_MIGRATION_TABLES = [
  ["01_schema", "transactions"],
  ["03_add_admin_audit_log", "admin_audit_log"],
  ["05_add_write_reliability", "finance_idempotency"],
  ["05_add_write_reliability", "transaction_audit_log"],
  ["06_add_reconciliation_checkpoints", "reconciliation_checkpoints"],
  ["07_add_account_relationships", "account_relationships"],
  ["08_add_transaction_idempotency", "transactions:idempotency_key"],
];

function intArg(value, defaultValue, min, max) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(max, Math.max(min, parsed));
}

function isoDate(value, field) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BridgeError("VALIDATION_ERROR", `${field} must use YYYY-MM-DD format`);
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new BridgeError("VALIDATION_ERROR", `${field} is not a valid date`);
  }
  return text;
}

function cycleTagArg(value, field = "cycle_tag") {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}$/.test(text)) throw new BridgeError("VALIDATION_ERROR", `${field} must use YYYY-MM format`);
  return text;
}

function todayVietnam() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function monthStart(yyyyMm) {
  return `${yyyyMm}-01`;
}

function shiftMonth(yyyyMm, delta) {
  const [y, m] = yyyyMm.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

function lastDayOfMonth(yyyyMm) {
  const [y, m] = yyyyMm.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function num(value) {
  const n = Number(value || 0);
  return Math.round(n * 100) / 100;
}

function parseJson(value) {
  if (value == null || typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function resolvePeriod(args, defaultMonths = 6, maxMonths = 36) {
  const start = args.start_date ?? args.from_date;
  const end = args.end_date ?? args.to_date;
  if (start || end) {
    const endDate = end ? isoDate(end, "end_date") : todayVietnam();
    const startDate = start ? isoDate(start, "start_date") : monthStart(shiftMonth(endDate.slice(0, 7), -(defaultMonths - 1)));
    if (startDate > endDate) throw new BridgeError("VALIDATION_ERROR", "start_date must be before or equal to end_date");
    return { start_date: startDate, end_date: endDate };
  }
  const months = intArg(args.months, defaultMonths, 1, maxMonths);
  const endMonth = todayVietnam().slice(0, 7);
  return {
    start_date: monthStart(shiftMonth(endMonth, -(months - 1))),
    end_date: lastDayOfMonth(endMonth),
    months,
  };
}

function excludedCodes(args) {
  if (args.include_internal === true) return [];
  if (Array.isArray(args.exclude_category_codes)) {
    return args.exclude_category_codes.map((code) => String(code).trim().toLowerCase()).filter(Boolean);
  }
  return DEFAULT_EXCLUDED_CATEGORY_CODES;
}

// Builds a predicate list + params for posted ledger rows in a period with optional account filter.
function ledgerFilter(args, period) {
  const params = [];
  const add = (value) => { params.push(value); return "$" + params.length; };
  const predicates = [
    "t.status = 'posted'",
    `substr(CAST(t.occurred_at AS TEXT), 1, 10) >= ${add(period.start_date)}`,
    `substr(CAST(t.occurred_at AS TEXT), 1, 10) <= ${add(period.end_date)}`,
  ];
  const codes = excludedCodes(args);
  if (codes.length) {
    const refs = codes.map((code) => add(code));
    predicates.push(`LOWER(COALESCE(c.code, '')) NOT IN (${refs.join(", ")})`);
  }
  if (args.account_id) {
    predicates.push(`t.account_id = ${add(String(args.account_id).trim())}`);
  } else if (args.account_name) {
    const name = String(args.account_name).trim();
    predicates.push(args.exact_match === true
      ? `LOWER(a.name) = LOWER(${add(name)})`
      : `LOWER(a.name) LIKE LOWER(${add(`%${name}%`)})`);
  }
  return { params, add, predicates, excluded_category_codes: codes };
}

const LEDGER_FROM = `FROM public.transactions t
  LEFT JOIN public.accounts a ON a.id = t.account_id
  LEFT JOIN public.categories c ON c.id = t.category_id`;

export function createFullPowerTools(deps) {
  const { queryNeon, probeDatabase, runtime, getDbBackend, bridgeVersion, listToolNames, config } = deps;

  async function completeness(env, period, filter) {
    const params = [period.start_date, period.end_date];
    const refs = filter.excluded_category_codes.map((code) => { params.push(code); return "$" + params.length; });
    const excludedExpr = refs.length ? `LOWER(COALESCE(c.code, '')) IN (${refs.join(", ")})` : "0";
    const rows = await queryNeon(
      env,
      `SELECT
         COUNT(*) AS period_transaction_count,
         SUM(CASE WHEN ${excludedExpr} THEN 1 ELSE 0 END) AS excluded_transaction_count,
         SUM(CASE WHEN t.category_id IS NULL THEN 1 ELSE 0 END) AS uncategorized_count,
         SUM(CASE WHEN substr(CAST(t.occurred_at AS TEXT), 1, 10) > $${params.length + 1} THEN 1 ELSE 0 END) AS future_dated_count
       ${LEDGER_FROM}
       WHERE t.status = 'posted'
         AND substr(CAST(t.occurred_at AS TEXT), 1, 10) >= $1
         AND substr(CAST(t.occurred_at AS TEXT), 1, 10) <= $2`,
      [...params, todayVietnam()]
    );
    const row = rows[0] || {};
    const future = Number(row.future_dated_count || 0);
    const uncategorized = Number(row.uncategorized_count || 0);
    return {
      status: future || uncategorized ? "complete_with_warnings" : "complete",
      source: "posted ledger transactions (amount column)",
      served_by: runtime.activeDatabase,
      period_transaction_count: Number(row.period_transaction_count || 0),
      excluded_transaction_count: Number(row.excluded_transaction_count || 0),
      excluded_category_codes: filter.excluded_category_codes,
      uncategorized_count: uncategorized,
      future_dated_count: future,
    };
  }

  async function databaseStatus(env) {
    const probe = await probeDatabase(env);
    const present = new Set(probe.migration_tables);
    if (Array.isArray(probe.transaction_columns) && probe.transaction_columns.includes("idempotency_key")) {
      present.add("transactions:idempotency_key");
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
        neon_postgres: configuredBackend === "postgres",
        supabase: false,
      },
    };
  }

  async function categories(env, args) {
    const limit = intArg(args.limit, 200, 1, 500);
    const params = [];
    const where = [];
    if (args.category_name) {
      params.push(`%${String(args.category_name).trim()}%`);
      where.push(`(LOWER(c.name) LIKE LOWER($${params.length}) OR LOWER(COALESCE(c.code, '')) LIKE LOWER($${params.length}))`);
    }
    if (args.include_inactive !== true) where.push("COALESCE(c.is_active, 1) = 1");
    params.push(limit);
    const rows = await queryNeon(
      env,
      `SELECT c.id, c.code, c.name, c.type, c.parent_id, c.is_active, c.mcc,
              COUNT(t.id) AS transaction_count,
              MAX(t.occurred_at) AS last_used_at
       FROM public.categories c
       LEFT JOIN public.transactions t ON t.category_id = c.id AND t.status = 'posted'
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       GROUP BY c.id, c.code, c.name, c.type, c.parent_id, c.is_active, c.mcc
       ORDER BY transaction_count DESC, c.name ASC
       LIMIT $${params.length}`,
      params
    );
    return {
      count: rows.length,
      default_analytics_excluded_codes: DEFAULT_EXCLUDED_CATEGORY_CODES,
      categories: rows.map((row) => ({ ...row, transaction_count: Number(row.transaction_count || 0) })),
    };
  }

  async function shops(env, args) {
    const limit = intArg(args.limit, 100, 1, 500);
    const filter = args.shop_name ? `%${String(args.shop_name).trim()}%` : null;
    const shopParams = filter ? [filter, limit] : [limit];
    const sourceParams = filter ? [filter, limit] : [limit];
    const [shopRows, sourceRows] = await Promise.all([
      queryNeon(
        env,
        `SELECT s.id, s.name, s.is_active, COUNT(t.id) AS transaction_count, MAX(t.occurred_at) AS last_used_at
         FROM public.shops s
         LEFT JOIN public.transactions t ON t.shop_id = s.id AND t.status = 'posted'
         ${filter ? "WHERE LOWER(s.name) LIKE LOWER($1)" : ""}
         GROUP BY s.id, s.name, s.is_active
         ORDER BY transaction_count DESC, s.name ASC
         LIMIT $${shopParams.length}`,
        shopParams
      ),
      queryNeon(
        env,
        `SELECT TRIM(t.shop_source) AS shop_source, COUNT(*) AS transaction_count,
                SUM(t.amount) AS total_amount, MAX(t.occurred_at) AS last_used_at
         FROM public.transactions t
         WHERE t.status = 'posted' AND COALESCE(TRIM(t.shop_source), '') <> ''
         ${filter ? "AND LOWER(t.shop_source) LIKE LOWER($1)" : ""}
         GROUP BY TRIM(t.shop_source)
         ORDER BY transaction_count DESC
         LIMIT $${sourceParams.length}`,
        sourceParams
      ),
    ]);
    return {
      shops: shopRows.map((row) => ({ ...row, transaction_count: Number(row.transaction_count || 0) })),
      shop_sources: sourceRows.map((row) => ({
        ...row,
        transaction_count: Number(row.transaction_count || 0),
        total_amount: num(row.total_amount),
      })),
      currency: CURRENCY,
    };
  }

  async function aliases(env, args) {
    const limit = intArg(args.limit, 200, 1, 500);
    const params = [];
    const where = [];
    if (args.alias) {
      params.push(`%${String(args.alias).trim()}%`);
      where.push(`(LOWER(alias) LIKE LOWER($${params.length}) OR LOWER(target_name) LIKE LOWER($${params.length}))`);
    }
    if (args.target_type) {
      params.push(String(args.target_type).trim().toLowerCase());
      where.push(`LOWER(target_type) = $${params.length}`);
    }
    params.push(limit);
    const rows = await queryNeon(
      env,
      `SELECT alias, target_type, target_name, notes, updated_at
       FROM public.agent_aliases
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY alias ASC
       LIMIT $${params.length}`,
      params
    );
    return { count: rows.length, aliases: rows };
  }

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

  async function reconciliation(env, args) {
    const limit = intArg(args.limit, 100, 1, 300);
    const includeOk = args.include_ok === true;
    const params = [];
    const where = ["COALESCE(v.is_active, 1) = 1"];
    if (args.account_id) {
      params.push(String(args.account_id).trim());
      where.push(`v.account_id = $${params.length}`);
    } else if (args.account_name) {
      const name = String(args.account_name).trim();
      params.push(args.exact_match === true ? name : `%${name}%`);
      where.push(args.exact_match === true ? `LOWER(v.account_name) = LOWER($${params.length})` : `LOWER(v.account_name) LIKE LOWER($${params.length})`);
    }
    const [accountRows, integrityRows] = await Promise.all([
      queryNeon(
        env,
        `WITH ledger AS (
           SELECT account_id,
                  COUNT(*) AS txn_count,
                  SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS income_total,
                  SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS expense_total,
                  MAX(occurred_at) AS last_txn_at
           FROM public.transactions
           WHERE status = 'posted' AND COALESCE(not_calculate_balance, 0) = 0
           GROUP BY account_id
         )
         SELECT v.account_id, v.account_name, v.type, v.parent_id, v.own_credit_limit,
                v.own_balance, v.available_balance, a.initial_balance,
                COALESCE(l.txn_count, 0) AS txn_count,
                COALESCE(l.income_total, 0) AS income_total,
                COALESCE(l.expense_total, 0) AS expense_total,
                l.last_txn_at
         FROM public.v_account_available_balance v
         JOIN public.accounts a ON a.id = v.account_id
         LEFT JOIN ledger l ON l.account_id = v.account_id
         WHERE ${where.join(" AND ")}
         ORDER BY v.account_name ASC`,
        params
      ),
      queryNeon(
        env,
        `SELECT
           (SELECT COUNT(*) FROM public.transactions t WHERE t.account_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = t.account_id)) AS orphan_account_refs,
           (SELECT COUNT(*) FROM public.transactions t WHERE t.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.categories c WHERE c.id = t.category_id)) AS orphan_category_refs,
           (SELECT COUNT(*) FROM public.transactions t WHERE t.person_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.people p WHERE p.id = t.person_id)) AS orphan_person_refs,
           (SELECT COUNT(*) FROM public.transactions t WHERE t.category_id IS NULL) AS missing_category_count,
           (SELECT COUNT(*) FROM public.transactions t WHERE t.amount <= 0) AS non_positive_amount_count,
           (SELECT COUNT(*) FROM public.transactions t WHERE t.type NOT IN ('expense', 'income', 'transfer')) AS invalid_type_count`
      ),
    ]);
    const accounts = accountRows.map((row) => {
      const isCredit = row.type === "credit_card" && Number(row.own_credit_limit || 0) > 0;
      const base = isCredit ? Number(row.own_credit_limit || 0) : Number(row.initial_balance || 0);
      const recomputed = base + Number(row.income_total || 0) - Number(row.expense_total || 0);
      const ownBalance = Number(row.own_balance || 0);
      const issues = [];
      if (Math.abs(recomputed - ownBalance) > 0.01) issues.push("ledger_recompute_mismatch");
      if (!isCredit && ownBalance < 0) issues.push("negative_balance");
      if (isCredit && ownBalance < 0) issues.push("over_credit_limit");
      if (isCredit && ownBalance > Number(row.own_credit_limit || 0) + 0.01) issues.push("credit_overpaid");
      if (!Number(row.txn_count)) issues.push("no_posted_transactions");
      return {
        account_id: row.account_id,
        account_name: row.account_name,
        type: row.type,
        own_balance: num(ownBalance),
        available_balance: num(row.available_balance),
        recomputed_own_balance: num(recomputed),
        income_total: num(row.income_total),
        expense_total: num(row.expense_total),
        txn_count: Number(row.txn_count || 0),
        last_txn_at: row.last_txn_at,
        issues,
        status: issues.filter((issue) => issue !== "no_posted_transactions").length ? "attention" : "ok",
      };
    });
    const integrity = Object.fromEntries(Object.entries(integrityRows[0] || {}).map(([key, value]) => [key, Number(value || 0)]));
    const flagged = accounts.filter((row) => row.status !== "ok");
    return {
      served_by: runtime.activeDatabase,
      summary: {
        accounts_checked: accounts.length,
        accounts_needing_attention: flagged.length,
        ledger_recompute_mismatches: accounts.filter((row) => row.issues.includes("ledger_recompute_mismatch")).length,
        ...integrity,
      },
      accounts: (includeOk ? accounts : flagged).slice(0, limit),
      note: "Read-only. Balance corrections must use set_account_opening_balance or a reviewed transaction; never overwrite balances.",
      currency: CURRENCY,
    };
  }

  async function auditLogs(env, args) {
    const limit = intArg(args.limit, 50, 1, 200);
    const offset = intArg(args.offset, 0, 0, 100000);
    const source = String(args.source || "transaction").trim().toLowerCase();
    if (!["transaction", "admin", "all"].includes(source)) throw new BridgeError("VALIDATION_ERROR", "source must be transaction, admin or all");
    const result = { source, limit, offset };
    if (source === "transaction" || source === "all") {
      const params = [];
      const where = [];
      if (args.transaction_id) { params.push(String(args.transaction_id).trim()); where.push(`transaction_id = $${params.length}`); }
      if (args.operation) {
        const op = String(args.operation).trim().toLowerCase();
        if (!["insert", "update", "delete"].includes(op)) throw new BridgeError("VALIDATION_ERROR", "operation must be insert, update or delete");
        params.push(op); where.push(`operation = $${params.length}`);
      }
      if (args.from_date) { params.push(isoDate(args.from_date, "from_date")); where.push(`substr(created_at, 1, 10) >= $${params.length}`); }
      if (args.to_date) { params.push(isoDate(args.to_date, "to_date")); where.push(`substr(created_at, 1, 10) <= $${params.length}`); }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const countRows = await queryNeon(env, `SELECT COUNT(*) AS total_count FROM public.transaction_audit_log ${whereSql}`, [...params]);
      params.push(limit, offset);
      const rows = await queryNeon(
        env,
        `SELECT id, operation, transaction_id, before_json, after_json, created_at
         FROM public.transaction_audit_log ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      const total = Number(countRows[0]?.total_count || 0);
      result.transaction_audit = {
        total_count: total,
        has_more: offset + rows.length < total,
        entries: rows.map((row) => ({ ...row, before_json: parseJson(row.before_json), after_json: parseJson(row.after_json) })),
      };
    }
    if (source === "admin" || source === "all") {
      const rows = await queryNeon(
        env,
        `SELECT id, resource, record_id, action, before_json, after_json, reason, actor, created_at
         FROM public.admin_audit_log
         ORDER BY created_at DESC, id DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      result.admin_audit = rows.map((row) => ({ ...row, before_json: parseJson(row.before_json), after_json: parseJson(row.after_json) }));
    }
    return result;
  }

  async function monthlySummary(env, args) {
    const period = resolvePeriod(args, 6);
    const filter = ledgerFilter(args, period);
    const rows = await queryNeon(
      env,
      `SELECT substr(CAST(t.occurred_at AS TEXT), 1, 7) AS month,
              SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END) AS total_income,
              SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END) AS total_expense,
              COUNT(*) AS transaction_count
       ${LEDGER_FROM}
       WHERE ${filter.predicates.join(" AND ")}
       GROUP BY substr(CAST(t.occurred_at AS TEXT), 1, 7)
       ORDER BY month ASC`,
      filter.params
    );
    const breakdown = rows.map((row) => ({
      month: row.month,
      total_income: num(row.total_income),
      total_expense: num(row.total_expense),
      net_cash_flow: num(Number(row.total_income || 0) - Number(row.total_expense || 0)),
      transaction_count: Number(row.transaction_count || 0),
    }));
    return {
      period,
      currency: CURRENCY,
      ...sumTotals(breakdown),
      breakdown,
      data_completeness: await completeness(env, period, filter),
    };
  }

  function sumTotals(breakdown) {
    const totalIncome = breakdown.reduce((sum, row) => sum + Number(row.total_income || 0), 0);
    const totalExpense = breakdown.reduce((sum, row) => sum + Number(row.total_expense || 0), 0);
    return {
      total_income: num(totalIncome),
      total_expense: num(totalExpense),
      net_cash_flow: num(totalIncome - totalExpense),
      transaction_count: breakdown.reduce((sum, row) => sum + Number(row.transaction_count || 0), 0),
    };
  }

  async function categorySummary(env, args) {
    const period = resolvePeriod(args, 1);
    const filter = ledgerFilter(args, period);
    const type = String(args.type || "expense").trim().toLowerCase();
    if (!["expense", "income", "all"].includes(type)) throw new BridgeError("VALIDATION_ERROR", "type must be expense, income or all");
    if (type !== "all") filter.predicates.push(`t.type = ${filter.add(type)}`);
    const limit = intArg(args.limit, 50, 1, 200);
    const rows = await queryNeon(
      env,
      `SELECT COALESCE(c.name, 'Uncategorized (null)') AS category_name, c.code AS category_code,
              SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END) AS total_income,
              SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END) AS total_expense,
              COUNT(*) AS transaction_count
       ${LEDGER_FROM}
       WHERE ${filter.predicates.join(" AND ")}
       GROUP BY c.name, c.code
       ORDER BY (SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END) + SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END)) DESC`,
      filter.params
    );
    const all = rows.map((row) => ({
      category_name: row.category_name,
      category_code: row.category_code,
      total_income: num(row.total_income),
      total_expense: num(row.total_expense),
      net_cash_flow: num(Number(row.total_income || 0) - Number(row.total_expense || 0)),
      transaction_count: Number(row.transaction_count || 0),
    }));
    const totals = sumTotals(all);
    const denominator = type === "income" ? totals.total_income : totals.total_expense;
    const breakdown = all.slice(0, limit).map((row) => ({
      ...row,
      share_percent: denominator ? num(((type === "income" ? row.total_income : row.total_expense) / denominator) * 100) : 0,
    }));
    return {
      period,
      type,
      currency: CURRENCY,
      ...totals,
      category_count: all.length,
      breakdown,
      data_completeness: await completeness(env, period, filter),
    };
  }

  async function accountSummary(env, args) {
    const period = resolvePeriod(args, 1);
    const filter = ledgerFilter(args, period);
    const rows = await queryNeon(
      env,
      `SELECT t.account_id, a.name AS account_name, a.type AS account_type,
              SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END) AS total_income,
              SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END) AS total_expense,
              COUNT(*) AS transaction_count
       ${LEDGER_FROM}
       WHERE ${filter.predicates.join(" AND ")}
       GROUP BY t.account_id, a.name, a.type
       ORDER BY total_expense DESC`,
      filter.params
    );
    const ids = rows.map((row) => row.account_id).filter(Boolean);
    let balances = new Map();
    if (ids.length) {
      const refs = ids.map((_, index) => "$" + (index + 1));
      const balanceRows = await queryNeon(
        env,
        `SELECT account_id, own_balance, available_balance FROM public.v_account_available_balance WHERE account_id IN (${refs.join(", ")})`,
        ids
      );
      balances = new Map(balanceRows.map((row) => [row.account_id, row]));
    }
    const breakdown = rows.map((row) => ({
      account_id: row.account_id,
      account_name: row.account_name,
      account_type: row.account_type,
      total_income: num(row.total_income),
      total_expense: num(row.total_expense),
      net_cash_flow: num(Number(row.total_income || 0) - Number(row.total_expense || 0)),
      transaction_count: Number(row.transaction_count || 0),
      current_own_balance: num(balances.get(row.account_id)?.own_balance),
      current_available_balance: num(balances.get(row.account_id)?.available_balance),
    }));
    return {
      period,
      currency: CURRENCY,
      ...sumTotals(breakdown),
      breakdown,
      data_completeness: await completeness(env, period, filter),
    };
  }

  async function personDebts(env, args) {
    const params = [];
    const where = [];
    if (args.person_name) {
      params.push(`%${String(args.person_name).trim()}%`);
      where.push(`(LOWER(person_name) LIKE LOWER($${params.length}) OR LOWER(COALESCE(person_label, '')) LIKE LOWER($${params.length}))`);
    }
    if (args.cycle_tag) {
      params.push(cycleTagArg(args.cycle_tag));
      where.push(`debt_cycle_tag = $${params.length}`);
    }
    if (args.include_settled !== true) where.push("ABS(net_debt) > 0.009");
    const rows = await queryNeon(
      env,
      `SELECT person_id, person_name, person_label, debt_cycle_tag, total_original, total_cashback,
              total_final_price, total_repaid, net_debt, txn_count
       FROM public.v_person_cycle_debt
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY person_name ASC, debt_cycle_tag DESC`,
      params
    );
    const people = new Map();
    for (const row of rows) {
      const key = row.person_id || row.person_name;
      if (!people.has(key)) {
        people.set(key, { person_id: row.person_id, person_name: row.person_name, person_label: row.person_label, outstanding_debt: 0, total_lent_final: 0, total_repaid: 0, cycles: [] });
      }
      const entry = people.get(key);
      entry.outstanding_debt = num(entry.outstanding_debt + Number(row.net_debt || 0));
      entry.total_lent_final = num(entry.total_lent_final + Number(row.total_final_price || 0));
      entry.total_repaid = num(entry.total_repaid + Number(row.total_repaid || 0));
      entry.cycles.push({
        cycle_tag: row.debt_cycle_tag,
        total_original: num(row.total_original),
        total_cashback: num(row.total_cashback),
        total_final_price: num(row.total_final_price),
        total_repaid: num(row.total_repaid),
        net_debt: num(row.net_debt),
        transaction_count: Number(row.txn_count || 0),
      });
    }
    const breakdown = [...people.values()].sort((a, b) => b.outstanding_debt - a.outstanding_debt);
    return {
      currency: CURRENCY,
      person_count: breakdown.length,
      total_outstanding_debt: num(breakdown.reduce((sum, row) => sum + row.outstanding_debt, 0)),
      breakdown,
      data_completeness: {
        status: "complete",
        source: "v_person_cycle_debt (posted, not cancelled)",
        served_by: runtime.activeDatabase,
        include_settled: args.include_settled === true,
      },
    };
  }

  async function cashbackSummary(env, args) {
    const params = [];
    const where = ["cycle_tag IS NOT NULL"];
    let period;
    if (args.cycle_tag) {
      params.push(cycleTagArg(args.cycle_tag));
      where.push(`cycle_tag = $${params.length}`);
      period = { cycle_tag: args.cycle_tag };
    } else {
      const months = intArg(args.months, 3, 1, 24);
      const endMonth = todayVietnam().slice(0, 7);
      const startMonth = shiftMonth(endMonth, -(months - 1));
      params.push(startMonth, endMonth);
      where.push(`cycle_tag >= $${params.length - 1}`, `cycle_tag <= $${params.length}`);
      period = { start_cycle: startMonth, end_cycle: endMonth, months };
    }
    if (args.account_name) {
      params.push(`%${String(args.account_name).trim()}%`);
      where.push(`LOWER(account_name) LIKE LOWER($${params.length})`);
    }
    const rows = await queryNeon(
      env,
      `SELECT account_id, account_name, cycle_tag, spent_amount, min_spend_required, is_min_spend_met,
              est_cashback, max_cashback_cap, remaining_cb_cap, shared_cashback, net_vol_profit, real_awarded
       FROM public.v_card_cycle_cashback
       WHERE ${where.join(" AND ")}
       ORDER BY cycle_tag DESC, account_name ASC`,
      params
    );
    const cycles = new Map();
    for (const row of rows) {
      if (!cycles.has(row.cycle_tag)) cycles.set(row.cycle_tag, { cycle_tag: row.cycle_tag, spent_amount: 0, est_cashback: 0, shared_cashback: 0, net_vol_profit: 0, real_awarded: 0, cards: 0, min_spend_met: 0 });
      const c = cycles.get(row.cycle_tag);
      c.spent_amount = num(c.spent_amount + Number(row.spent_amount || 0));
      c.est_cashback = num(c.est_cashback + Number(row.est_cashback || 0));
      c.shared_cashback = num(c.shared_cashback + Number(row.shared_cashback || 0));
      c.net_vol_profit = num(c.net_vol_profit + Number(row.net_vol_profit || 0));
      c.real_awarded = num(c.real_awarded + Number(row.real_awarded || 0));
      c.cards += 1;
      if (Number(row.is_min_spend_met)) c.min_spend_met += 1;
    }
    const byCycle = [...cycles.values()];
    return {
      period,
      currency: CURRENCY,
      total_spent: num(byCycle.reduce((sum, row) => sum + row.spent_amount, 0)),
      total_est_cashback: num(byCycle.reduce((sum, row) => sum + row.est_cashback, 0)),
      total_shared_cashback: num(byCycle.reduce((sum, row) => sum + row.shared_cashback, 0)),
      total_net_vol_profit: num(byCycle.reduce((sum, row) => sum + row.net_vol_profit, 0)),
      total_real_awarded: num(byCycle.reduce((sum, row) => sum + row.real_awarded, 0)),
      by_cycle: byCycle,
      breakdown: rows.map((row) => ({
        ...row,
        spent_amount: num(row.spent_amount),
        est_cashback: num(row.est_cashback),
        shared_cashback: num(row.shared_cashback),
        net_vol_profit: num(row.net_vol_profit),
        real_awarded: num(row.real_awarded),
        is_min_spend_met: Boolean(Number(row.is_min_spend_met)),
      })),
      data_completeness: {
        status: "complete",
        source: "v_card_cycle_cashback (cashback_cycles + posted card spend)",
        served_by: runtime.activeDatabase,
        card_cycle_rows: rows.length,
      },
    };
  }

  async function spendingTrends(env, args) {
    const period = resolvePeriod(args, 6);
    const filter = ledgerFilter(args, period);
    filter.predicates.push("t.type = 'expense'");
    const groupBy = String(args.group_by || "category").trim().toLowerCase();
    if (!["category", "account"].includes(groupBy)) throw new BridgeError("VALIDATION_ERROR", "group_by must be category or account");
    const top = intArg(args.top, 5, 1, 20);
    const groupExpr = groupBy === "category" ? "COALESCE(c.name, 'Uncategorized (null)')" : "COALESCE(a.name, 'Unknown account')";
    const rows = await queryNeon(
      env,
      `SELECT substr(CAST(t.occurred_at AS TEXT), 1, 7) AS month, ${groupExpr} AS group_name,
              SUM(t.amount) AS total_expense, COUNT(*) AS transaction_count
       ${LEDGER_FROM}
       WHERE ${filter.predicates.join(" AND ")}
       GROUP BY substr(CAST(t.occurred_at AS TEXT), 1, 7), ${groupExpr}
       ORDER BY month ASC`,
      filter.params
    );
    const months = [...new Set(rows.map((row) => row.month))].sort();
    const totalsByGroup = new Map();
    for (const row of rows) totalsByGroup.set(row.group_name, (totalsByGroup.get(row.group_name) || 0) + Number(row.total_expense || 0));
    const topGroups = [...totalsByGroup.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([name]) => name);
    const monthly = months.map((month) => {
      const monthRows = rows.filter((row) => row.month === month);
      const totalExpense = monthRows.reduce((sum, row) => sum + Number(row.total_expense || 0), 0);
      const groups = Object.fromEntries(topGroups.map((name) => [name, num(monthRows.find((row) => row.group_name === name)?.total_expense)]));
      const otherExpense = totalExpense - Object.values(groups).reduce((sum, value) => sum + value, 0);
      return {
        month,
        total_expense: num(totalExpense),
        transaction_count: monthRows.reduce((sum, row) => sum + Number(row.transaction_count || 0), 0),
        groups,
        other: num(otherExpense),
      };
    });
    monthly.forEach((row, index) => {
      const prev = monthly[index - 1];
      row.mom_change_percent = prev && prev.total_expense ? num(((row.total_expense - prev.total_expense) / prev.total_expense) * 100) : null;
    });
    const totalExpense = monthly.reduce((sum, row) => sum + row.total_expense, 0);
    return {
      period,
      group_by: groupBy,
      currency: CURRENCY,
      total_income: null,
      total_expense: num(totalExpense),
      net_cash_flow: null,
      transaction_count: monthly.reduce((sum, row) => sum + row.transaction_count, 0),
      average_monthly_expense: monthly.length ? num(totalExpense / monthly.length) : 0,
      top_groups: topGroups.map((name) => ({ name, total_expense: num(totalsByGroup.get(name)) })),
      breakdown: monthly,
      data_completeness: await completeness(env, period, filter),
    };
  }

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

// ---------------------------------------------------------------------------
// Write safety: validation + idempotency
// ---------------------------------------------------------------------------

const TXN_TYPES = new Set(["expense", "income", "transfer"]);
const INTERNAL_TRANSFER_CATEGORY_KEYS = new Set(["internal transfer", "internal_transfer"]);

function validateAmount(value, field) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new BridgeError("VALIDATION_ERROR", `${field} must be a positive number`);
  if (amount > 1e13) throw new BridgeError("VALIDATION_ERROR", `${field} is unrealistically large`);
}

function validateType(value, field) {
  if (!TXN_TYPES.has(String(value || "").trim().toLowerCase())) {
    throw new BridgeError("VALIDATION_ERROR", `${field} must be expense, income or transfer`);
  }
}

export async function validateWriteArgs(queryNeon, env, toolName, args) {
  const categoryCache = new Map();
  const accountCache = new Map();
  const assertAccount = async (name, field) => {
    const key = String(name || "").trim();
    if (!key) throw new BridgeError("VALIDATION_ERROR", `${field} is required`);
    if (!accountCache.has(key.toLowerCase())) {
      const rows = await queryNeon(env, "SELECT id FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [key]);
      accountCache.set(key.toLowerCase(), rows.length > 0);
    }
    if (!accountCache.get(key.toLowerCase())) throw new BridgeError("ACCOUNT_NOT_FOUND", `Account not found: ${key}`);
  };
  const assertCategory = async (name, field) => {
    const key = String(name || "").trim();
    if (!key) throw new BridgeError("VALIDATION_ERROR", `${field} is required`);
    if (!categoryCache.has(key.toLowerCase())) {
      const rows = await queryNeon(
        env,
        "SELECT id FROM public.categories WHERE id = $1 OR LOWER(name) = LOWER($1) OR LOWER(COALESCE(code, '')) = LOWER($1) LIMIT 1",
        [key]
      );
      categoryCache.set(key.toLowerCase(), rows.length > 0);
    }
    if (!categoryCache.get(key.toLowerCase())) throw new BridgeError("CATEGORY_NOT_FOUND", `Category not found: ${key}`);
  };
  const assertIdempotencyKey = (value, field) => {
    if (value === undefined || value === null || value === "") return;
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(String(value).trim())) {
      throw new BridgeError("VALIDATION_ERROR", `${field} must be 8-128 chars of letters, digits, '.', '_', ':' or '-'`);
    }
  };

  if (toolName === "submit_finance_transaction") {
    validateAmount(args.amount, "amount");
    validateType(args.type, "type");
    assertIdempotencyKey(args.idempotency_key, "idempotency_key");
    await assertAccount(args.account_name, "account_name");
    await assertCategory(args.category_name, "category_name");
    if (String(args.type).trim().toLowerCase() === "transfer") {
      const targetName = String(args.target_account_name || "").trim();
      if (args.to_account_id) {
        const targetRows = await queryNeon(env, "SELECT id FROM public.accounts WHERE id = $1 LIMIT 1", [String(args.to_account_id).trim()]);
        if (!targetRows.length) throw new BridgeError("ACCOUNT_NOT_FOUND", `Target account UUID not found: ${args.to_account_id}`);
      } else {
        await assertAccount(targetName, "target_account_name");
      }
      if (!INTERNAL_TRANSFER_CATEGORY_KEYS.has(String(args.category_name).trim().toLowerCase())) {
        throw new BridgeError("VALIDATION_ERROR", "transfer category_name must be Internal Transfer");
      }
    }
    return;
  }
  if (toolName === "seal_account_reconciliation") {
    if (args.account_id) {
      const rows = await queryNeon(env, "SELECT id FROM public.accounts WHERE id = $1 LIMIT 1", [String(args.account_id).trim()]);
      if (!rows.length) throw new BridgeError("ACCOUNT_NOT_FOUND", `Account UUID not found: ${args.account_id}`);
    } else {
      await assertAccount(args.account_name, "account_name");
    }
    if (!Number.isFinite(Number(args.verified_available_balance))) {
      throw new BridgeError("VALIDATION_ERROR", "verified_available_balance must be finite");
    }
    if (!String(args.reconciled_by || "").trim()) {
      throw new BridgeError("VALIDATION_ERROR", "reconciled_by is required");
    }
    if (args.confirm === true && args.idempotency_key) return;
    return;
  }
  if (toolName === "submit_finance_transactions_batch") {
    const items = Array.isArray(args.transactions) ? args.transactions : [];
    if (!items.length) throw new BridgeError("VALIDATION_ERROR", "transactions array is required and must be non-empty");
    if (items.length > 100) throw new BridgeError("VALIDATION_ERROR", "a batch accepts at most 100 transactions");
    assertIdempotencyKey(args.idempotency_key, "idempotency_key");
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index] || {};
      assertIdempotencyKey(item.idempotency_key, `transactions[${index}].idempotency_key`);
      validateAmount(item.amount, `transactions[${index}].amount`);
      validateType(item.type, `transactions[${index}].type`);
      await assertAccount(item.account_name, `transactions[${index}].account_name`);
      const category = item.category_name || item.category;
      if (!String(category || "").trim()) throw new BridgeError("VALIDATION_ERROR", `transactions[${index}].category_name is required`);
      await assertCategory(category, `transactions[${index}].category_name`);
      if (String(item.type).trim().toLowerCase() === "transfer") {
        if (item.to_account_id) {
          const targetRows = await queryNeon(env, "SELECT id FROM public.accounts WHERE id = $1 LIMIT 1", [String(item.to_account_id).trim()]);
          if (!targetRows.length) {
            throw new BridgeError("ACCOUNT_NOT_FOUND", `transactions[${index}].to_account_id not found: ${item.to_account_id}`);
          }
        } else {
          await assertAccount(item.target_account_name, `transactions[${index}].target_account_name`);
        }
        if (!INTERNAL_TRANSFER_CATEGORY_KEYS.has(String(category).trim().toLowerCase())) {
          throw new BridgeError("VALIDATION_ERROR", `transactions[${index}].category_name must be Internal Transfer`);
        }
      }
    }
    return;
  }
  if (toolName === "update_finance_transaction") {
    if (!String(args.txn_id || "").trim()) {
      const hasResolver = ["person_name", "notes", "keyword", "amount", "final_price", "account_name", "occurred_at", "cycle_tag"].some((key) => args[key] !== undefined);
      if (!hasResolver) throw new BridgeError("VALIDATION_ERROR", "txn_id or a transaction resolver (person_name, notes, amount, account_name, occurred_at, cycle_tag) is required");
    }
    const changes = args.changes && typeof args.changes === "object" ? args.changes : {};
    const changeValue = (field) => Object.prototype.hasOwnProperty.call(changes, field) ? changes[field] : args[field];
    const amountUpdate = changeValue("amount");
    const finalPriceUpdate = changeValue("final_price");
    if (amountUpdate !== undefined && amountUpdate !== null) validateAmount(amountUpdate, "amount");
    if (finalPriceUpdate !== undefined && finalPriceUpdate !== null) {
      const finalPrice = Number(finalPriceUpdate);
      if (!Number.isFinite(finalPrice) || finalPrice < 0) throw new BridgeError("VALIDATION_ERROR", "final_price must be zero or a positive number");
    }
    const typeUpdate = changeValue("type");
    if (typeUpdate !== undefined && typeUpdate !== null) validateType(typeUpdate, "type");
    const categoryUpdate = changeValue("category_name");
    if (categoryUpdate) await assertCategory(categoryUpdate, "category_name");
    const accountNameUpdate = changeValue("account_name");
    if (accountNameUpdate) await assertAccount(accountNameUpdate, "account_name");
    const targetAccountNameUpdate = changeValue("target_account_name");
    if (targetAccountNameUpdate) await assertAccount(targetAccountNameUpdate, "target_account_name");
    for (const field of ["persisted_cycle_tag", "debt_cycle_tag"]) {
      const value = changeValue(field);
      if (value !== undefined && value !== null && value !== "" && !/^\d{4}-\d{2}$/.test(String(value).trim())) {
        throw new BridgeError("VALIDATION_ERROR", `${field} must use YYYY-MM format`);
      }
    }
    for (const field of ["cashback_share_percent", "cashback_share_fixed"]) {
      const value = changeValue(field);
      if (value !== undefined && (!Number.isFinite(Number(value)) || Number(value) < 0)) {
        throw new BridgeError("VALIDATION_ERROR", `${field} must be zero or a positive number`);
      }
    }
    return;
  }
  if (toolName === "delete_finance_transaction") {
    if (Array.isArray(args.txn_ids)) {
      if (!args.txn_ids.length) throw new BridgeError("VALIDATION_ERROR", "txn_ids must not be empty");
      if (args.txn_ids.length > 100) throw new BridgeError("VALIDATION_ERROR", "txn_ids accepts at most 100 transaction IDs");
      return;
    }
    if (!String(args.txn_id || "").trim()) {
      const hasResolver = ["person_name", "notes", "keyword", "amount", "final_price", "account_name", "occurred_at", "cycle_tag"].some((key) => args[key] !== undefined);
      if (!hasResolver) throw new BridgeError("VALIDATION_ERROR", "txn_id or a transaction resolver (person_name, notes, amount, account_name, occurred_at, cycle_tag) is required");
    }
  }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function runIdempotent(queryNeon, env, operation, args, execute) {
  const rawKey = args.idempotency_key;
  if (rawKey === undefined || rawKey === null || rawKey === "") return await execute();
  const key = String(rawKey).trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new BridgeError("VALIDATION_ERROR", "idempotency_key must be 8-128 chars of letters, digits, '.', '_', ':' or '-'");
  }
  const { idempotency_key: _ignored, ...payload } = args;
  const fingerprint = await sha256Hex(stableStringify(payload));

  const existing = await queryNeon(
    env,
    "SELECT state, response_json FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 LIMIT 1",
    [operation, key]
  );
  const replay = (row) => {
    const stored = parseJson(row.response_json) || {};
    if (stored.fingerprint && stored.fingerprint !== fingerprint) {
      throw new BridgeError("IDEMPOTENCY_KEY_REUSED", "idempotency_key was already used with a different payload");
    }
    if (row.state !== "completed") {
      throw new BridgeError("IDEMPOTENCY_IN_PROGRESS", "a request with this idempotency_key is still processing; check get_finance_audit_logs before retrying with a new key");
    }
    const response = stored.response && typeof stored.response === "object" ? stored.response : { result: stored.response };
    return { ...response, idempotent_replay: true, idempotency_key: key };
  };
  if (existing.length) return replay(existing[0]);

  const claimed = await queryNeon(
    env,
    `INSERT INTO public.finance_idempotency (operation, idempotency_key, state, response_json)
     VALUES ($1, $2, 'processing', $3)
     ON CONFLICT (operation, idempotency_key) DO NOTHING
     RETURNING operation`,
    [operation, key, JSON.stringify({ fingerprint })]
  );
  if (!claimed.length) {
    const raced = await queryNeon(
      env,
      "SELECT state, response_json FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 LIMIT 1",
      [operation, key]
    );
    if (raced.length) return replay(raced[0]);
    throw new BridgeError("IDEMPOTENCY_IN_PROGRESS", "could not claim idempotency_key");
  }

  let committedReceipt;
  const persistCompleted = async (completedResponse) => {
    committedReceipt = completedResponse;
    const transactionId = completedResponse?.id
      || completedResponse?.transaction?.id
      || completedResponse?.results?.[0]?.transaction?.id
      || completedResponse?.after?.id
      || completedResponse?.deleted_backup?.id
      || completedResponse?.backup?.id
      || null;
    await queryNeon(
      env,
      `UPDATE public.finance_idempotency
       SET state = 'completed', transaction_id = $3, response_json = $4, completed_at = now()
       WHERE operation = $1 AND idempotency_key = $2`,
      [operation, key, transactionId ? String(transactionId) : null, JSON.stringify({ fingerprint, response: completedResponse })]
    );
  };

  let response;
  try {
    response = await execute(persistCompleted);
  } catch (error) {
    if (!committedReceipt) {
      if (error?.writeOutcomeUnknown) {
        throw new BridgeError("WRITE_OUTCOME_UNKNOWN", "Database acknowledgement unavailable. The idempotency claim was retained; reconcile this key before any further write.");
      }
      await queryNeon(
        env,
        "DELETE FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 AND state = 'processing'",
        [operation, key]
      ).catch(() => {});
      throw error;
    }
    response = { ...committedReceipt, post_commit_warnings: [...(committedReceipt.post_commit_warnings || []), `post_commit_failed: ${error.message}`] };
  }
  try {
    await persistCompleted(response);
  } catch (error) {
    try {
      await persistCompleted(response);
    } catch (retryError) {
      const warning = `Idempotency completion could not be persisted after the database write: ${String(retryError?.message || retryError)}`;
      return {
        ...(response && typeof response === "object" ? response : { result: response }),
        idempotent_replay: false,
        idempotency_key: key,
        idempotency_persisted: false,
        warning,
      };
    }
  }
  return { ...(response && typeof response === "object" ? response : { result: response }), idempotent_replay: false, idempotency_key: key };
}
