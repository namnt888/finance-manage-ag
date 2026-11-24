/**
 * Purpose: Ledger-vs-balance audit for MCP (get_finance_reconciliation).
 * Owns: the own-balance recomputation rule and account issue flags (ledger_recompute_mismatch, negative_balance,
 *       over_credit_limit, credit_overpaid, no_posted_transactions) plus global integrity counters.
 * Dependencies: analytics/common.mjs; injected queryNeon and runtime.
 * Invariants: read-only; never corrects balances (corrections go through set_account_opening_balance or a reviewed
 *             transaction); rows with not_calculate_balance are excluded exactly like v_account_available_balance.
 */
import { CURRENCY, intArg, num } from "./common.mjs";

export function createReconciliationRead({ queryNeon, runtime }) {
  /**
   * get_finance_reconciliation. Filters: account_id (exact, wins) or account_name (partial, or exact with
   * exact_match=true); active accounts only. Pagination: limit 1–300 (default 100) applied after flagging; only
   * flagged accounts unless include_ok=true. Aggregation owner: database totals, recomputation in JS. Side effects: none.
   */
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

  return reconciliation;
}
