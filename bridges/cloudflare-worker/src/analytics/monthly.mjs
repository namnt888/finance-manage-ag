/**
 * Purpose: Monthly cash-flow analytics for MCP (get_finance_monthly_summary).
 * Owns: per-month income/expense/net aggregation.
 * Dependencies: analytics/common.mjs; injected queryNeon and the shared completeness probe.
 * Invariants: read-only; posted rows only; period from resolvePeriod (inclusive dates, VN today); default exclusions
 *             drop internal transfers, card payments, initial balances and adjustments unless include_internal=true
 *             or exclude_category_codes overrides them; aggregation runs in the database.
 */
import { CURRENCY, LEDGER_FROM, ledgerFilter, num, resolvePeriod, sumTotals } from "./common.mjs";

export function createMonthlySummary({ queryNeon, completeness }) {
  /**
   * get_finance_monthly_summary. Filters: start_date/end_date (aliases from_date/to_date) or months (1–36, default 6),
   * account_id or account_name (+exact_match), include_internal, exclude_category_codes. No pagination; months ascend.
   * Side effects: none.
   */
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

  return monthlySummary;
}
