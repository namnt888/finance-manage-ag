/**
 * Purpose: Provide statement running-balance, credit-pay coverage, data quality and cashback staleness diagnostics.
 * Owns: getFinanceStatement, getFinanceCreditPayCoverage, getFinanceDataQuality, getCashbackStatus.
 * Dependencies: core/dates.mjs, core/errors.mjs; injected queryNeon and read helpers.
 * Invariants: Read-only; uses indexed point queries for cashback cycle staleness; never mutates ledger state.
 */
import { PublicError } from "../core/errors.mjs";
import { computeCycleTagJs, isoDateTodayVietnam, monthDistance, previousMonths, requireIsoDate } from "../core/dates.mjs";

export function createFinanceDiagnostics({
  queryNeon, clampLimit, parseOrder, enrichTransactionDiagnostics, signedBalanceDelta, resolveFinanceAccount,
}) {
  async function getFinanceStatement(env, args = {}) {
    const account = await resolveFinanceAccount(env, args);
    const fromDate = requireIsoDate(args.from_date, "from_date");
    const toDate = requireIsoDate(args.to_date, "to_date");
    if (fromDate > toDate) throw new PublicError("from_date must be before or equal to to_date");
    const order = parseOrder(args.order || "desc");
    const groupBy = String(args.group_by || "month").trim().toLowerCase();
    if (groupBy !== "month") throw new PublicError("group_by currently supports month only");

    const openingRows = await queryNeon(
      env,
      `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income_before,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense_before
     FROM public.transactions
     WHERE account_id = $1
       AND status = 'posted'
       AND COALESCE(not_calculate_balance, false) = false
       AND substr(CAST(occurred_at AS TEXT), 1, 10) < $2`,
      [account.id, fromDate]
    );
    const base = account.type === "credit_card"
      ? Number(account.credit_limit || 0)
      : Number(account.initial_balance || 0);
    const openingBalance = base
      + Number(openingRows[0]?.income_before || 0)
      - Number(openingRows[0]?.expense_before || 0);

    const rows = await queryNeon(
      env,
      `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.final_price,
            t.notes, t.persisted_cycle_tag, t.debt_cycle_tag,
            t.cashback_share_percent, t.cashback_share_fixed,
            c.name AS category_name, c.code AS category_code,
            t.computed_sum_back
     FROM public.v_transactions_enriched t
     LEFT JOIN public.categories c ON c.id = t.category_id
     WHERE t.account_id = $1
       AND t.status = 'posted'
       AND COALESCE(t.not_calculate_balance, false) = false
       AND substr(CAST(t.occurred_at AS TEXT), 1, 10) >= $2
       AND substr(CAST(t.occurred_at AS TEXT), 1, 10) <= $3
     ORDER BY t.occurred_at ASC, t.created_at ASC, t.id ASC`,
      [account.id, fromDate, toDate]
    );

    let runningBalance = openingBalance;
    const monthly = new Map();
    const chronological = rows.map((raw, index) => {
      const row = enrichTransactionDiagnostics(raw);
      const delta = signedBalanceDelta(row);
      runningBalance += delta;
      const month = String(row.occurred_at || "").slice(0, 7);
      const current = monthly.get(month) || { month, income: 0, expense: 0, net: 0, transaction_count: 0 };
      current.income += row.type === "income" ? Number(row.amount || 0) : 0;
      current.expense += row.type === "expense" ? Number(row.amount || 0) : 0;
      current.net += delta;
      current.transaction_count += 1;
      monthly.set(month, current);
      return { seq: index + 1, ...row, balance_delta: delta, running_balance: runningBalance };
    });
    const transactions = order === "DESC" ? [...chronological].reverse() : chronological;
    return {
      account_id: account.id,
      account_name: account.name,
      account_type: account.type,
      from_date: fromDate,
      to_date: toDate,
      opening_balance: openingBalance,
      closing_balance: runningBalance,
      total_income: [...monthly.values()].reduce((sum, item) => sum + item.income, 0),
      total_expense: [...monthly.values()].reduce((sum, item) => sum + item.expense, 0),
      monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
      order: order.toLowerCase(),
      transaction_count: transactions.length,
      transactions,
    };
  }

  async function getFinanceCreditPayCoverage(env, args = {}) {
    const months = clampLimit(args.months, 4, 24);
    const periods = previousMonths(months);
    const cards = await queryNeon(
      env,
      `SELECT account_id AS id, account_name AS name, billing_day, payment_due_day,
            own_credit_limit AS credit_limit, available_balance
     FROM public.v_account_available_balance
     WHERE type = 'credit_card' AND COALESCE(is_active, true) = true
     ORDER BY account_name`
    );
    const ledgerRows = await queryNeon(
      env,
      `SELECT t.account_id, t.persisted_cycle_tag AS period,
            COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END), 0) AS expense_amount,
            COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END), 0) AS income_amount
     FROM public.transactions t
     JOIN public.accounts a ON a.id = t.account_id
     WHERE a.type = 'credit_card'
       AND t.status = 'posted'
       AND t.persisted_cycle_tag IS NOT NULL
       AND t.persisted_cycle_tag <= $1
     GROUP BY t.account_id, t.persisted_cycle_tag
     ORDER BY t.account_id, t.persisted_cycle_tag`,
      [periods.at(-1)]
    );
    const payments = await queryNeon(
      env,
      `SELECT t.account_id, t.persisted_cycle_tag AS period,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) = 'credit pay'
              THEN t.amount ELSE 0 END), 0) AS credit_pay_amount,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) = 'credit pay'
              THEN 1 ELSE 0 END), 0) AS credit_pay_count,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) <> 'credit pay'
              THEN t.amount ELSE 0 END), 0) AS misclassified_amount,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) <> 'credit pay'
              THEN 1 ELSE 0 END), 0) AS misclassified_count
     FROM public.transactions t
     JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.categories c ON c.id = t.category_id
     WHERE a.type = 'credit_card'
       AND t.status = 'posted'
       AND t.persisted_cycle_tag >= $1
       AND t.persisted_cycle_tag <= $2
       AND t.type = 'income'
     GROUP BY t.account_id, t.persisted_cycle_tag`,
      [periods[0], periods.at(-1)]
    );
    const byKey = new Map(payments.map((row) => [`${row.account_id}|${row.period}`, row]));
    const debtByKey = new Map();
    const runningDebt = new Map();
    for (const row of ledgerRows) {
      const debt = (runningDebt.get(row.account_id) || 0)
        + Number(row.expense_amount || 0)
        - Number(row.income_amount || 0);
      runningDebt.set(row.account_id, debt);
      debtByKey.set(`${row.account_id}|${row.period}`, debt);
    }
    const coverage = [];
    const warnings = [];
    for (const card of cards) {
      for (const period of periods) {
        const payment = byKey.get(`${card.id}|${period}`) || {};
        const creditPayCount = Number(payment.credit_pay_count || 0);
        const creditPayAmount = Number(payment.credit_pay_amount || 0);
        const misclassifiedCount = Number(payment.misclassified_count || 0);
        const priorDebtRows = ledgerRows.filter((row) => row.account_id === card.id && row.period <= period);
        const endingDebt = debtByKey.get(`${card.id}|${period}`)
          ?? (priorDebtRows.length ? priorDebtRows.at(-1).period && debtByKey.get(`${card.id}|${priorDebtRows.at(-1).period}`) : 0);
        const row = {
          account_id: card.id,
          account_name: card.name,
          period,
          has_credit_pay: creditPayCount > 0,
          credit_pay_count: creditPayCount,
          credit_pay_amount: creditPayAmount,
          ending_debt: Math.max(0, Number(endingDebt || 0)),
          current_available_balance: Number(card.available_balance || 0),
          current_debt: Math.max(0, Number(card.credit_limit || 0) - Number(card.available_balance || 0)),
          misclassified_income_count: misclassifiedCount,
          misclassified_income_amount: Number(payment.misclassified_amount || 0),
        };
        coverage.push(row);
        if (misclassifiedCount > 0) {
          warnings.push({
            code: "credit_pay_category_mismatch",
            account_id: card.id,
            account_name: card.name,
            period,
            count: misclassifiedCount,
            amount: Number(payment.misclassified_amount || 0),
          });
        }
      }
    }
    return { months, periods, coverage, warnings, warning_count: warnings.length };
  }

  async function getCashbackStatus(env, accountFilter = null, accountId = null) {
    const params = [];
    let predicate = "a.type = 'credit_card' AND COALESCE(a.is_active, true) = true";
    if (accountFilter || accountId) {
      params.push(accountId || `%${String(accountFilter).trim()}%`);
      predicate += accountId ? " AND a.id = $1" : " AND LOWER(a.name) LIKE LOWER($1)";
    }
    const rows = await queryNeon(
      env,
      `SELECT a.id AS account_id, a.name AS account_name, a.billing_day,
            (SELECT MAX(cc.cycle_tag) FROM public.cashback_cycles cc WHERE cc.account_id = a.id) AS cc_cycle_tag,
            (SELECT MAX(COALESCE(t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)))
             FROM public.transactions t WHERE t.status = 'posted' AND t.account_id = a.id) AS txn_cycle_tag
     FROM public.accounts a
     WHERE ${predicate}
     ORDER BY a.name`,
      params
    );
    return rows.map(({ cc_cycle_tag, txn_cycle_tag, ...row }) => {
      const latest_cycle_tag = [cc_cycle_tag, txn_cycle_tag].filter(Boolean).sort().pop() || null;
      const expected = computeCycleTagJs(new Date().toISOString(), Number(row.billing_day || 0));
      const monthsBehind = latest_cycle_tag ? monthDistance(latest_cycle_tag, expected) : null;
      return {
        ...row,
        latest_cycle_tag,
        expected_cycle_tag: expected,
        is_stale: !latest_cycle_tag || (monthsBehind ?? 1) > 0,
        months_behind: monthsBehind,
      };
    });
  }

  async function getFinanceDataQuality(env, args = {}) {
    const limit = clampLimit(args.limit, 50, 200);
    const today = isoDateTodayVietnam();
    const aggregateRows = await queryNeon(
      env,
      `SELECT
       SUM(CASE WHEN substr(CAST(occurred_at AS TEXT), 1, 10) > $1 THEN 1 ELSE 0 END) AS future_date_count,
       SUM(CASE WHEN ABS(COALESCE(amount, 0) - COALESCE(final_price, amount, 0)) > 0.01 THEN 1 ELSE 0 END) AS mismatch_count,
       SUM(CASE WHEN category_id IS NULL THEN 1 ELSE 0 END) AS missing_category_count,
       COUNT(*) AS posted_count
     FROM public.transactions
     WHERE status = 'posted'`,
      [today]
    );
    const rows = await queryNeon(
      env,
      `SELECT t.id, t.occurred_at, t.account_id, t.account_name, t.type, t.amount,
            t.final_price, t.computed_sum_back, t.category_name, t.notes
     FROM public.v_transactions_enriched t
     WHERE t.status = 'posted'
       AND (
         substr(CAST(t.occurred_at AS TEXT), 1, 10) > $1
         OR ABS(COALESCE(t.amount, 0) - COALESCE(t.final_price, t.amount, 0)) > 0.01
         OR t.category_id IS NULL
       )
     ORDER BY t.occurred_at DESC, t.id DESC
     LIMIT $2`,
      [today, limit]
    );
    const issues = rows.map((row) => enrichTransactionDiagnostics(row));
    const cardStatuses = await getCashbackStatus(env);
    const staleCards = cardStatuses.filter((status) => status.is_stale);
    return {
      as_of: today,
      summary: {
        future_date_count: Number(aggregateRows[0]?.future_date_count || 0),
        mismatch_count: Number(aggregateRows[0]?.mismatch_count || 0),
        missing_category_count: Number(aggregateRows[0]?.missing_category_count || 0),
        posted_count: Number(aggregateRows[0]?.posted_count || 0),
        stale_cashback_cycle_count: staleCards.length,
      },
      issues,
      stale_cashback_cycles: staleCards,
    };
  }

  return { getFinanceStatement, getFinanceCreditPayCoverage, getFinanceDataQuality, getCashbackStatus };
}
