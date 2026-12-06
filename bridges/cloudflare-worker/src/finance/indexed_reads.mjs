/**
 * Purpose: Serve filtered finance snapshot reads using indexed point queries instead of full-table view scans.
 * Owns: Indexed account-balance, card-cashback and person-debt queries when account_name or person_name is filtered.
 * Dependencies: Injected queryNeon reader only.
 * Invariants: Read-only; deterministic output columns and ordering match v_account_available_balance,
 *   v_card_cycle_cashback and v_person_cycle_debt 1:1.
 */
function computeOwnBalance(acct, income, expense) {
  const limit = Number(acct.credit_limit || 0);
  if (acct.type === "credit_card" && limit > 0) return limit - expense + income;
  return Number(acct.initial_balance || 0) + income - expense;
}

export function createIndexedSnapshotReads({ queryNeon }) {
  async function readFilteredBalances(env, acctFilter, accountId = null) {
    const matched = await queryNeon(
      env,
      `SELECT id, parent_id, name, type, is_active, account_number, initial_balance,
              credit_limit, billing_day, payment_due_day
       FROM public.accounts
       WHERE is_active = true AND ${accountId ? "id = $1" : "LOWER(name) LIKE LOWER($1)"}`,
      [accountId || `%${acctFilter}%`]
    );
    if (!matched.length) return [];

    const rootIds = [...new Set(matched.map((a) => a.parent_id || a.id))];
    const rootPlaceholders = rootIds.map((_, i) => `$${i + 1}`).join(", ");
    const familyMembers = await queryNeon(
      env,
      `SELECT id, parent_id, name, type, is_active, initial_balance, credit_limit
       FROM public.accounts
       WHERE id IN (${rootPlaceholders}) OR parent_id IN (${rootPlaceholders})`,
      rootIds
    );
    const memberIds = [...new Set(familyMembers.map((m) => m.id))];
    const txnPlaceholders = memberIds.map((_, i) => `$${i + 1}`).join(", ");
    const txnRows = memberIds.length
      ? await queryNeon(
          env,
          `SELECT account_id,
                  SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS own_income,
                  SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS own_expense
           FROM public.transactions
           WHERE status = 'posted'
             AND account_id IN (${txnPlaceholders})
             AND COALESCE(not_calculate_balance, false) = false
           GROUP BY account_id`,
          memberIds
        )
      : [];
    const totalsByAcct = new Map(txnRows.map((r) => [
      String(r.account_id),
      { income: Number(r.own_income || 0), expense: Number(r.own_expense || 0) },
    ]));
    const memberById = new Map(familyMembers.map((m) => [String(m.id), m]));
    const familyAgg = new Map();
    for (const m of familyMembers) {
      const rootId = String(m.parent_id || m.id);
      const t = totalsByAcct.get(String(m.id)) || { income: 0, expense: 0 };
      const agg = familyAgg.get(rootId) || { count: 0, initial: 0, income: 0, expense: 0 };
      agg.count += 1;
      agg.initial += Number(m.initial_balance || 0);
      agg.income += t.income;
      agg.expense += t.expense;
      familyAgg.set(rootId, agg);
    }

    const lowerFilter = acctFilter.toLowerCase();
    return matched
      .map((a) => {
        const rootId = String(a.parent_id || a.id);
        const root = memberById.get(rootId) || a;
        const agg = familyAgg.get(rootId) || { count: 1, initial: Number(a.initial_balance || 0), income: 0, expense: 0 };
        const t = totalsByAcct.get(String(a.id)) || { income: 0, expense: 0 };
        const ownBalance = computeOwnBalance(a, t.income, t.expense);
        const effectiveCreditLimit = Number(root.credit_limit || 0);
        const isFamily = agg.count > 1 || a.parent_id !== null;
        let availableBalance = ownBalance;
        if (isFamily && root.type === "credit_card" && effectiveCreditLimit > 0) {
          availableBalance = effectiveCreditLimit - agg.expense + agg.income;
        } else if (isFamily && root.type !== "credit_card") {
          availableBalance = agg.initial + agg.income - agg.expense;
        }
        return {
          account_id: a.id,
          parent_id: a.parent_id,
          account_name: a.name,
          type: a.type,
          account_number: a.account_number,
          own_balance: ownBalance,
          available_balance: availableBalance,
          utilized_debt: a.type === "credit_card" ? effectiveCreditLimit - availableBalance : null,
          effective_credit_limit: effectiveCreditLimit,
          billing_day: a.billing_day,
          payment_due_day: a.payment_due_day,
          is_exact_match: accountId || String(a.name || "").toLowerCase() === lowerFilter ? 1 : 0,
        };
      })
      .sort((a, b) => (b.is_exact_match - a.is_exact_match) || (b.available_balance - a.available_balance));
  }

  async function readFilteredCashback(env, acctFilter, cycleTag, cashbackCycles, accountId = null) {
    const cards = await queryNeon(
      env,
      `SELECT id, name FROM public.accounts WHERE type = 'credit_card' AND ${accountId ? "id = $1" : "LOWER(name) LIKE LOWER($1)"}`,
      [accountId || `%${acctFilter}%`]
    );
    if (!cards.length) return [];
    const cardIds = cards.map((c) => c.id);
    const cardById = new Map(cards.map((c) => [String(c.id), c.name]));
    const placeholders = cardIds.map((_, i) => `$${i + 1}`).join(", ");
    const ccParams = [...cardIds];
    const txnParams = [...cardIds];
    let ccCycleSql = "";
    let txnCycleSql = "";
    if (cycleTag) {
      ccParams.push(cycleTag);
      ccCycleSql = `AND cycle_tag = $${ccParams.length}`;
      txnParams.push(cycleTag);
      txnCycleSql = `AND COALESCE(persisted_cycle_tag, substr(occurred_at, 1, 7)) = $${txnParams.length}`;
    }

    const [ccRows, spentRows] = await Promise.all([
      queryNeon(
        env,
        `SELECT account_id, cycle_tag, spent_amount, cb_min_spend, virtual_profit, cb_max_budget
         FROM public.cashback_cycles
         WHERE account_id IN (${placeholders}) AND cycle_tag IS NOT NULL ${ccCycleSql}`,
        ccParams
      ),
      queryNeon(
        env,
        `SELECT account_id,
                COALESCE(persisted_cycle_tag, substr(occurred_at, 1, 7)) AS cycle_tag,
                SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') <> 'repayment' THEN ABS(amount) ELSE 0 END) AS spent_amount,
                SUM(ROUND(COALESCE(amount, 0) * COALESCE(cashback_share_percent, 0) / 100.0) + COALESCE(cashback_share_fixed, 0)) AS shared_cashback
         FROM public.transactions
         WHERE status = 'posted' AND account_id IN (${placeholders}) ${txnCycleSql}
         GROUP BY account_id, COALESCE(persisted_cycle_tag, substr(occurred_at, 1, 7))`,
        txnParams
      ),
    ]);

    const merged = new Map();
    for (const cc of ccRows) {
      merged.set(`${cc.account_id}|||${cc.cycle_tag}`, { account_id: cc.account_id, cycle_tag: cc.cycle_tag, cc, sp: null });
    }
    for (const sp of spentRows) {
      if (!sp.cycle_tag) continue;
      const key = `${sp.account_id}|||${sp.cycle_tag}`;
      const existing = merged.get(key) || { account_id: sp.account_id, cycle_tag: sp.cycle_tag, cc: null, sp: null };
      existing.sp = sp;
      merged.set(key, existing);
    }

    const byAccount = new Map();
    for (const entry of merged.values()) {
      const spentAmount = Number(entry.sp?.spent_amount ?? entry.cc?.spent_amount ?? 0);
      const minSpend = Number(entry.cc?.cb_min_spend || 0);
      const estCashback = Number(entry.cc?.virtual_profit || 0);
      const maxCap = Number(entry.cc?.cb_max_budget || 0);
      const sharedCashback = Number(entry.sp?.shared_cashback || 0);
      const row = {
        account_name: cardById.get(String(entry.account_id)) || "",
        cycle_tag: entry.cycle_tag,
        spent_amount: spentAmount,
        min_spend_required: minSpend,
        is_min_spend_met: spentAmount >= minSpend ? 1 : 0,
        est_cashback: estCashback,
        max_cashback_cap: maxCap,
        remaining_cb_cap: maxCap > 0 ? Math.max(0, maxCap - estCashback) : 0,
        net_vol_profit: estCashback - sharedCashback,
      };
      const list = byAccount.get(row.account_name) || [];
      list.push(row);
      byAccount.set(row.account_name, list);
    }

    const out = [];
    for (const list of byAccount.values()) {
      list.sort((a, b) => String(b.cycle_tag).localeCompare(String(a.cycle_tag)));
      out.push(...list.slice(0, cashbackCycles));
    }
    return out.sort((a, b) => String(b.cycle_tag).localeCompare(String(a.cycle_tag)) || (b.spent_amount - a.spent_amount));
  }

  async function readFilteredDebts(env, personFilter, cycleTag) {
    const people = await queryNeon(
      env,
      `SELECT id, name FROM public.people
       WHERE LOWER(name) LIKE LOWER($1) OR LOWER(COALESCE(label, name)) LIKE LOWER($1)`,
      [`%${personFilter}%`]
    );
    if (!people.length) return [];
    const personIds = people.map((p) => p.id);
    const nameById = new Map(people.map((p) => [String(p.id), p.name]));
    const placeholders = personIds.map((_, i) => `$${i + 1}`).join(", ");
    const params = [...personIds];
    let cycleSql = "";
    if (cycleTag) {
      params.push(cycleTag);
      cycleSql = `AND COALESCE(debt_cycle_tag, persisted_cycle_tag, substr(occurred_at, 1, 7)) = $${params.length}`;
    }
    const rows = await queryNeon(
      env,
      `SELECT person_id,
              COALESCE(debt_cycle_tag, persisted_cycle_tag, substr(occurred_at, 1, 7)) AS debt_cycle_tag,
              SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') <> 'repayment' THEN COALESCE(amount, 0) ELSE 0 END) AS total_original,
              SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') <> 'repayment'
                  THEN (ROUND(COALESCE(amount, 0) * COALESCE(cashback_share_percent, 0) / 100.0) + COALESCE(cashback_share_fixed, 0))
                  ELSE 0 END) AS total_cashback,
              SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') <> 'repayment' THEN COALESCE(final_price, amount, 0) ELSE 0 END) AS total_final_price,
              SUM(CASE WHEN type = 'income' OR subtype = 'repayment' THEN COALESCE(amount, 0) ELSE 0 END) AS total_repaid,
              SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') <> 'repayment' THEN COALESCE(final_price, amount, 0) ELSE 0 END)
                - SUM(CASE WHEN type = 'income' OR subtype = 'repayment' THEN COALESCE(amount, 0) ELSE 0 END) AS net_debt
       FROM public.transactions
       WHERE status = 'posted'
         AND person_id IN (${placeholders})
         AND cancelled_at IS NULL
         ${cycleSql}
       GROUP BY person_id, COALESCE(debt_cycle_tag, persisted_cycle_tag, substr(occurred_at, 1, 7))
       HAVING net_debt <> 0
       ORDER BY debt_cycle_tag DESC, net_debt DESC`,
      params
    );
    return rows.map((r) => ({
      person_name: nameById.get(String(r.person_id)) || "",
      debt_cycle_tag: r.debt_cycle_tag,
      total_original: Number(r.total_original || 0),
      total_cashback: Number(r.total_cashback || 0),
      total_final_price: Number(r.total_final_price || 0),
      total_repaid: Number(r.total_repaid || 0),
      net_debt: Number(r.net_debt || 0),
    }));
  }

  return { readFilteredBalances, readFilteredCashback, readFilteredDebts };
}
