/**
 * Purpose: Per-account analytics for MCP (get_finance_account_summary).
 * Owns: per-account period totals joined with current balances.
 * Dependencies: analytics/common.mjs; injected queryNeon and the shared completeness probe.
 * Invariants: read-only; posted rows only; period from resolvePeriod (inclusive dates, VN today); default exclusions
 *             drop internal transfers, card payments, initial balances and adjustments unless include_internal=true
 *             or exclude_category_codes overrides them; aggregation runs in the database.
 */
import { CURRENCY, LEDGER_FROM, ledgerFilter, num, resolvePeriod, sumTotals } from "./common.mjs";

export function createAccountSummary({ queryNeon, completeness }) {
  /**
   * get_finance_account_summary. Filters: period/account filters as monthly (default current month). No pagination;
   * ordered by total_expense desc. Current balances come from v_account_available_balance. Side effects: none.
   */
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

  return accountSummary;
}
