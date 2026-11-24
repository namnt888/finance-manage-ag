/**
 * Purpose: Per-category analytics for MCP (get_finance_category_summary).
 * Owns: category totals and share_percent.
 * Dependencies: core/errors.mjs, analytics/common.mjs; injected queryNeon and the shared completeness probe.
 * Invariants: read-only; posted rows only; period from resolvePeriod (inclusive dates, VN today); default exclusions
 *             drop internal transfers, card payments, initial balances and adjustments unless include_internal=true
 *             or exclude_category_codes overrides them; aggregation runs in the database.
 */
import { BridgeError } from "../core/errors.mjs";
import { CURRENCY, LEDGER_FROM, intArg, ledgerFilter, num, resolvePeriod, sumTotals } from "./common.mjs";

export function createCategorySummary({ queryNeon, completeness }) {
  /**
   * get_finance_category_summary. Filters: period/account filters as monthly (default current month), type
   * expense (default) | income | all. Pagination: limit 1–200 (default 50) truncates breakdown only; totals and
   * category_count cover every category. Side effects: none.
   */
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

  return categorySummary;
}
