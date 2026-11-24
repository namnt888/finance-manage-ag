/**
 * Purpose: Shared read-model primitives for finance analytics (argument parsing, Vietnam-time periods, ledger filters,
 *          rounding and data-completeness diagnostics).
 * Owns: CURRENCY, default analytics exclusions, period resolution, the posted-ledger predicate builder, sumTotals and
 *       the data_completeness probe.
 * Dependencies: core/errors.mjs only; database access arrives through the injected queryNeon/runtime.
 * Invariants: pure helpers except createCompleteness (one read query); dates are inclusive YYYY-MM-DD compared on the
 *             first 10 chars of occurred_at; "today" is Asia/Ho_Chi_Minh (UTC+7); never writes.
 */
import { BridgeError } from "../core/errors.mjs";

export const CURRENCY = "VND";

// Non-economic ledger flows excluded from analytics by default; callers may override.
export const DEFAULT_EXCLUDED_CATEGORY_CODES = [
  "internal_transfer",
  "credit_pay",
  "create_initial",
  "create_initial_(income)",
  "balance_adjustment",
];

export function intArg(value, defaultValue, min, max) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(max, Math.max(min, parsed));
}

export function isoDate(value, field) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BridgeError("VALIDATION_ERROR", `${field} must use YYYY-MM-DD format`);
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new BridgeError("VALIDATION_ERROR", `${field} is not a valid date`);
  }
  return text;
}

export function cycleTagArg(value, field = "cycle_tag") {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}$/.test(text)) throw new BridgeError("VALIDATION_ERROR", `${field} must use YYYY-MM format`);
  return text;
}

export function todayVietnam() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function monthStart(yyyyMm) {
  return `${yyyyMm}-01`;
}

export function shiftMonth(yyyyMm, delta) {
  const [y, m] = yyyyMm.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

function lastDayOfMonth(yyyyMm) {
  const [y, m] = yyyyMm.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function num(value) {
  const n = Number(value || 0);
  return Math.round(n * 100) / 100;
}

export function parseJson(value) {
  if (value == null || typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function resolvePeriod(args, defaultMonths = 6, maxMonths = 36) {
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
export function ledgerFilter(args, period) {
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

export const LEDGER_FROM = `FROM public.transactions t
  LEFT JOIN public.accounts a ON a.id = t.account_id
  LEFT JOIN public.categories c ON c.id = t.category_id`;

/** Sums breakdown rows into total_income / total_expense / net_cash_flow / transaction_count (rounded with num). */
export function sumTotals(breakdown) {
  const totalIncome = breakdown.reduce((sum, row) => sum + Number(row.total_income || 0), 0);
  const totalExpense = breakdown.reduce((sum, row) => sum + Number(row.total_expense || 0), 0);
  return {
    total_income: num(totalIncome),
    total_expense: num(totalExpense),
    net_cash_flow: num(totalIncome - totalExpense),
    transaction_count: breakdown.reduce((sum, row) => sum + Number(row.transaction_count || 0), 0),
  };
}

/**
 * Factory for the data_completeness block attached to ledger analytics. One read: counts posted rows in the period,
 * rows excluded by category code, uncategorized rows and rows dated after today (VN). served_by reflects the database
 * that actually answered (runtime.activeDatabase), so D1 fallback reads are visible to the caller.
 */
export function createCompleteness({ queryNeon, runtime }) {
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

  return completeness;
}
