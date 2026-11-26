/**
 * Purpose: Read account/card and person debt state for receipts via indexed point queries.
 * Owns: Deterministic balance, cashback and debt calculations without full-table view scans.
 * Dependencies: Injected primary/fallback-capable reads and text normalization.
 * Invariants: Read-only; post-commit callers request primary-only data; math matches SQL views 1:1.
 */
function ownBalanceOf(account, income, expense) {
  const creditLimit = Number(account.credit_limit || 0);
  if (account.type === "credit_card" && creditLimit > 0) {
    return creditLimit - expense + income;
  }
  return Number(account.initial_balance || 0) + income - expense;
}

export function createSummaries({ queryNeon, queryPrimary, foldVietnameseText }) {
  async function getAccountCardSummary(env, accountName, primaryOnly = false, accountId) {
    if (!accountName || accountId === null) return null;
    const read = primaryOnly ? queryPrimary : queryNeon;
    const targetRows = await read(
      env,
      `SELECT id, name, type, is_active, parent_id, initial_balance, credit_limit, billing_day, payment_due_day
       FROM public.accounts
       WHERE ${accountId !== undefined ? "id = $1" : "LOWER(name) = LOWER($1)"}
       LIMIT 1`,
      [accountId ?? accountName]
    );
    if (!targetRows.length) return null;
    const target = targetRows[0];
    const familyRootId = target.parent_id || target.id;
    const familyMembers = await read(
      env,
      `SELECT id, name, type, is_active, parent_id, initial_balance, credit_limit
       FROM public.accounts
       WHERE id = $1 OR parent_id = $1`,
      [familyRootId]
    );
    const root = familyMembers.find((m) => String(m.id) === String(familyRootId)) || target;
    const memberIds = familyMembers.map((m) => m.id);
    const placeholders = memberIds.map((_, idx) => `$${idx + 1}`).join(", ");
    const txnRows = memberIds.length
      ? await read(
          env,
          `SELECT account_id,
                  SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS own_income,
                  SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS own_expense
           FROM public.transactions
           WHERE status = 'posted'
             AND account_id IN (${placeholders})
             AND COALESCE(not_calculate_balance, false) = false
           GROUP BY account_id`,
          memberIds
        )
      : [];
    const totalsByAcct = new Map(txnRows.map((row) => [
      String(row.account_id),
      { income: Number(row.own_income || 0), expense: Number(row.own_expense || 0) },
    ]));

    let familyInitial = 0;
    let familyIncome = 0;
    let familyExpense = 0;
    let yieldBalance = 0;
    for (const member of familyMembers) {
      const t = totalsByAcct.get(String(member.id)) || { income: 0, expense: 0 };
      familyInitial += Number(member.initial_balance || 0);
      familyIncome += t.income;
      familyExpense += t.expense;
      if (String(member.parent_id || "") === String(target.id) && Boolean(member.is_active)) {
        yieldBalance += ownBalanceOf(member, t.income, t.expense);
      }
    }

    const targetTotals = totalsByAcct.get(String(target.id)) || { income: 0, expense: 0 };
    const ownBalance = ownBalanceOf(target, targetTotals.income, targetTotals.expense);
    const effectiveCreditLimit = Number(root.credit_limit || 0);
    const isFamily = familyMembers.length > 1 || target.parent_id !== null;
    let availableBalance;
    if (isFamily && root.type === "credit_card" && effectiveCreditLimit > 0) {
      availableBalance = effectiveCreditLimit - familyExpense + familyIncome;
    } else if (isFamily && root.type !== "credit_card") {
      availableBalance = familyInitial + familyIncome - familyExpense;
    } else {
      availableBalance = ownBalance;
    }

    const balance = {
      account_id: target.id,
      account_name: target.name,
      type: target.type,
      own_balance: ownBalance,
      available_balance: availableBalance,
      yield_balance: yieldBalance,
      utilized_debt: target.type === "credit_card" ? effectiveCreditLimit - availableBalance : null,
      effective_credit_limit: effectiveCreditLimit,
      billing_day: target.billing_day,
      payment_due_day: target.payment_due_day,
    };

    if (target.type !== "credit_card") return balance;

    const [cycleRows, spentRows] = await Promise.all([
      read(
        env,
        `SELECT cycle_tag, spent_amount, virtual_profit, cb_min_spend, cb_max_budget
         FROM public.cashback_cycles
         WHERE account_id = $1 AND cycle_tag IS NOT NULL
         ORDER BY cycle_tag DESC
         LIMIT 1`,
        [target.id]
      ),
      read(
        env,
        `SELECT COALESCE(persisted_cycle_tag, substr(occurred_at, 1, 7)) AS cycle_tag,
                SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') <> 'repayment' THEN ABS(amount) ELSE 0 END) AS spent_amount
         FROM public.transactions
         WHERE status = 'posted' AND account_id = $1
         GROUP BY COALESCE(persisted_cycle_tag, substr(occurred_at, 1, 7))
         ORDER BY cycle_tag DESC
         LIMIT 1`,
        [target.id]
      ),
    ]);
    const cc = cycleRows[0] || null;
    const sp = spentRows[0] || null;
    const latestTag = [cc?.cycle_tag, sp?.cycle_tag].filter(Boolean).sort().pop() || null;
    if (!latestTag) return balance;
    const matchedCc = cc?.cycle_tag === latestTag ? cc : null;
    const matchedSp = sp?.cycle_tag === latestTag ? sp : null;
    const spentAmount = Number(matchedSp?.spent_amount ?? matchedCc?.spent_amount ?? 0);
    const minSpend = Number(matchedCc?.cb_min_spend || 0);
    const estCashback = Number(matchedCc?.virtual_profit || 0);
    const maxCap = Number(matchedCc?.cb_max_budget || 0);
    return {
      ...balance,
      cycle_tag: latestTag,
      spent_amount: spentAmount,
      est_cashback: estCashback,
      max_cashback_cap: maxCap,
      remaining_cb_cap: maxCap > 0 ? Math.max(0, maxCap - estCashback) : 0,
      is_min_spend_met: spentAmount >= minSpend ? 1 : 0,
      min_spend_needed: Math.max(0, minSpend - spentAmount),
    };
  }

  async function getPersonDebtSummary(env, personName, cycleTag, primaryOnly = false, personId) {
    if (!personName || personId === null) return null;
    const read = primaryOnly ? queryPrimary : queryNeon;
    const peopleRows = await read(
      env,
      `SELECT id, name, COALESCE(label, name) AS person_label
       FROM public.people
       WHERE ${personId !== undefined ? "id = $1"
         : "LOWER(name) = LOWER(TRIM($1)) OR LOWER(COALESCE(label, '')) = LOWER(TRIM($1))"}`,
      [personId ?? personName]
    );
    const wantedFold = foldVietnameseText(personName);
    const matchedPeople = personId !== undefined
      ? peopleRows
      : peopleRows.filter((row) =>
        foldVietnameseText(row.name).includes(wantedFold)
        || foldVietnameseText(row.person_label || "").includes(wantedFold)
      );
    if (!matchedPeople.length) return null;

    const personById = new Map(matchedPeople.map((p) => [String(p.id), p]));
    const personIds = matchedPeople.map((p) => p.id);
    const placeholders = personIds.map((_, idx) => `$${idx + 1}`).join(", ");
    const params = [...personIds];
    let cycleSql = "";
    if (cycleTag) {
      params.push(String(cycleTag));
      cycleSql = `AND COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)) = $${params.length}`;
    }

    const rows = await read(
      env,
      `SELECT t.person_id,
              COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)) AS debt_cycle_tag,
              SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') <> 'repayment' THEN COALESCE(t.amount, 0) ELSE 0 END) AS total_original,
              SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') <> 'repayment'
                  THEN (ROUND(COALESCE(t.amount, 0) * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0))
                  ELSE 0 END) AS total_cashback,
              SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') <> 'repayment' THEN COALESCE(t.final_price, t.amount, 0) ELSE 0 END) AS total_final_price,
              SUM(CASE WHEN t.type = 'income' OR t.subtype = 'repayment' THEN COALESCE(t.amount, 0) ELSE 0 END) AS total_repaid,
              SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') <> 'repayment' THEN COALESCE(t.final_price, t.amount, 0) ELSE 0 END)
                - SUM(CASE WHEN t.type = 'income' OR t.subtype = 'repayment' THEN COALESCE(t.amount, 0) ELSE 0 END) AS net_debt,
              COUNT(*) AS txn_count
       FROM public.transactions t
       WHERE t.status = 'posted'
         AND t.person_id IN (${placeholders})
         AND t.cancelled_at IS NULL
         ${cycleSql}
       GROUP BY t.person_id, COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, substr(t.occurred_at, 1, 7))`,
      params
    );

    const formatted = rows.map((row) => {
      const person = personById.get(String(row.person_id)) || {};
      return {
        person_id: row.person_id,
        person_name: person.name || personName,
        person_label: person.person_label || person.name || personName,
        debt_cycle_tag: row.debt_cycle_tag,
        total_original: Number(row.total_original || 0),
        total_cashback: Number(row.total_cashback || 0),
        total_final_price: Number(row.total_final_price || 0),
        total_repaid: Number(row.total_repaid || 0),
        net_debt: Number(row.net_debt || 0),
        txn_count: Number(row.txn_count || 0),
      };
    });
    if (cycleTag) return formatted.find((row) => String(row.debt_cycle_tag) === String(cycleTag)) || null;
    return formatted.length ? formatted : null;
  }

  return { getAccountCardSummary, getPersonDebtSummary };
}
