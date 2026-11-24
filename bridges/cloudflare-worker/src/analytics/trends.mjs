/**
 * Purpose: Expense trend analytics for MCP (get_finance_spending_trends).
 * Owns: top-N grouping, 'other' bucket, month-over-month change and averages.
 * Dependencies: core/errors.mjs, analytics/common.mjs; injected queryNeon and the shared completeness probe.
 * Invariants: read-only; posted rows only; period from resolvePeriod (inclusive dates, VN today); default exclusions
 *             drop internal transfers, card payments, initial balances and adjustments unless include_internal=true
 *             or exclude_category_codes overrides them; aggregation runs in the database.
 */
import { BridgeError } from "../core/errors.mjs";
import { CURRENCY, LEDGER_FROM, intArg, ledgerFilter, num, resolvePeriod } from "./common.mjs";

export function createSpendingTrends({ queryNeon, completeness }) {
  /**
   * get_finance_spending_trends. Expenses only. Filters: period/account filters as monthly (default 6 months),
   * group_by category (default) | account, top 1–20 (default 5). No pagination; months ascend. Side effects: none.
   */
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

  return spendingTrends;
}
