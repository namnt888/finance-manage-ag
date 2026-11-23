/**
 * Purpose: Read account/card and person debt state for receipts.
 * Owns: View queries for balance, cashback and debt.
 * Dependencies: Injected primary/fallback-capable reads and text normalization.
 * Invariants: Read-only; post-commit callers request primary-only data.
 */
export function createSummaries({ queryNeon, queryPrimary, foldVietnameseText }) {
  async function getAccountCardSummary(env, accountName, primaryOnly = false, accountId) {
    if (!accountName || accountId === null) return null;
    const read = primaryOnly ? queryPrimary : queryNeon;
    const balances = await read(
      env,
      `SELECT b.account_id, b.account_name, b.type, b.own_balance, b.available_balance,
            (SELECT COALESCE(SUM(yb.own_balance), 0)
             FROM public.accounts ya
             JOIN public.v_account_available_balance yb ON yb.account_id = ya.id
             WHERE ya.parent_id = b.account_id AND ya.is_active = true) AS yield_balance,
            CASE WHEN b.type = 'credit_card'
              THEN (COALESCE(b.effective_credit_limit, 0) - COALESCE(b.available_balance, 0))
              ELSE NULL
            END AS utilized_debt,
            b.effective_credit_limit, b.billing_day, b.payment_due_day
     FROM public.v_account_available_balance b
     WHERE ${accountId !== undefined ? "b.account_id = $1" : "LOWER(b.account_name) = LOWER($1)"}
     LIMIT 1`,
      [accountId ?? accountName]
    );
    if (!balances.length) return null;
    const balance = balances[0];
    const cashback = balance.type === "credit_card"
      ? await read(
          env,
          `SELECT cycle_tag, spent_amount, est_cashback, max_cashback_cap,
                remaining_cb_cap, is_min_spend_met, min_spend_needed
         FROM public.v_card_cycle_cashback
         WHERE account_id = $1 AND cycle_tag IS NOT NULL
         ORDER BY cycle_tag DESC LIMIT 1`,
          [balance.account_id]
        )
      : [];
    return { ...balance, ...(cashback[0] || {}) };
  }

  async function getPersonDebtSummary(env, personName, cycleTag, primaryOnly = false, personId) {
    if (!personName || personId === null) return null;
    const read = primaryOnly ? queryPrimary : queryNeon;
    const rows = await read(
      env,
      `SELECT person_id, person_name, person_label, debt_cycle_tag,
            total_original, total_cashback, total_final_price, total_repaid, net_debt, txn_count
     FROM public.v_person_cycle_debt
     WHERE ${personId !== undefined ? "person_id = $1"
       : "LOWER(person_name) = LOWER(TRIM($1)) OR LOWER(COALESCE(person_label, '')) = LOWER(TRIM($1))"}`,
      [personId ?? personName]
    );
    const wantedFold = foldVietnameseText(personName);
    const matches = personId !== undefined ? rows : rows.filter((row) =>
      foldVietnameseText(row.person_name).includes(wantedFold)
      || foldVietnameseText(row.person_label || "").includes(wantedFold)
    );
    if (cycleTag) return matches.find((row) => String(row.debt_cycle_tag) === String(cycleTag)) || null;
    return matches.length ? matches : null;
  }

  return { getAccountCardSummary, getPersonDebtSummary };
}
