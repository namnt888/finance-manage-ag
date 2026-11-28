/**
 * Purpose: Supply finance data needed by Telegram without putting ledger SQL in transport code.
 * Owns: Read-only balance, debt, recent-transaction, log and agent-catalog queries.
 * Dependencies: Injected primary and read/fallback database adapters.
 * Invariants: These methods never issue financial writes; the caller owns presentation and approval.
 */
export function createTelegramReads({ queryNeon, queryPrimary }) {
  function getBalanceTrace(env) {
    return Promise.all([
      queryNeon(
        env,
        `SELECT MAX(available_balance) AS available_balance
         FROM public.v_account_available_balance
         WHERE LOWER(account_name) IN ('vib max', 'vib online 2in1', 'vib super card', 'vib travel elite')`,
      ),
      queryNeon(
        env,
        `SELECT
           COALESCE(SUM(CASE WHEN t.type='income'
             AND LOWER(COALESCE(t.notes,'')) LIKE '%thanh toán sao kê%'
             AND substr(t.occurred_at,1,10)>='2026-11-21' THEN t.amount ELSE 0 END),0) AS recent_payments,
           COALESCE(SUM(CASE WHEN COALESCE(t.not_calculate_balance,0)=1
             AND t.type='expense' THEN t.amount ELSE 0 END),0) AS excluded_installment_expenses
         FROM public.transactions t
         JOIN public.accounts a ON a.id=t.account_id
         WHERE t.status='posted'
           AND a.name IN ('Vib Max','VIB Online 2in1','VIB Super Card','VIB Travel Elite')`,
      ),
      queryNeon(
        env,
        `SELECT t.id,t.type,t.amount,substr(t.occurred_at,1,16) AS occurred_at,t.notes,a.name AS account_name
         FROM public.transactions t
         JOIN public.accounts a ON a.id=t.account_id
         WHERE t.status='posted'
           AND a.name IN ('Vib Max','VIB Online 2in1','VIB Super Card','VIB Travel Elite')
         ORDER BY t.occurred_at DESC,t.created_at DESC
         LIMIT 6`,
      ),
    ]);
  }

  function listActiveAccounts(env) {
    return queryNeon(env, "SELECT id, name, type FROM public.accounts WHERE is_active = 1 ORDER BY type, name");
  }

  function getBalances(env, names) {
    const placeholders = names.map((_, index) => `$${index + 1}`);
    return queryNeon(
      env,
      `WITH ranked_cb AS (
         SELECT account_name, remaining_cb_cap,
                ROW_NUMBER() OVER (PARTITION BY account_name ORDER BY cycle_tag DESC) AS rn
         FROM public.v_card_cycle_cashback
         WHERE cycle_tag IS NOT NULL
       )
       SELECT v.account_name, v.type, v.own_balance, v.available_balance,
              CASE WHEN v.type = 'credit_card'
                THEN (COALESCE(v.effective_credit_limit, 0) - COALESCE(v.available_balance, 0))
                ELSE NULL
              END AS utilized_debt,
              CASE WHEN v.type = 'credit_card' THEN v.effective_credit_limit ELSE NULL END AS effective_credit_limit,
              cb.remaining_cb_cap
       FROM public.v_account_available_balance v
       LEFT JOIN ranked_cb cb ON cb.account_name = v.account_name AND cb.rn = 1
       WHERE v.is_active = 1
         AND LOWER(v.account_name) IN (${placeholders.map((placeholder) => `LOWER(${placeholder})`).join(", ")})
       ORDER BY v.type, v.account_name`,
      names,
    );
  }

  function listAccountCandidates(env) {
    return queryPrimary(env, "SELECT name, type FROM public.accounts WHERE is_active = 1 ORDER BY type, name LIMIT 16");
  }

  function getOpenDebts(env, name) {
    return queryNeon(
      env,
      `SELECT person_name, debt_cycle_tag, total_original, total_cashback, total_final_price, total_repaid, net_debt
       FROM public.v_person_cycle_debt
       WHERE ABS(net_debt) > 1 AND ($1 = '' OR LOWER(person_name) LIKE '%' || LOWER($1) || '%')
       ORDER BY debt_cycle_tag DESC, net_debt DESC LIMIT 12`,
      [name],
    );
  }

  function getRecentTransactions(env, accountNames = [], limit = 5) {
    const names = Array.isArray(accountNames) ? accountNames.filter((name) => String(name || "").trim()) : [];
    const accountFilter = names.length
      ? `AND LOWER(a.name) IN (${names.map((_, index) => `$${index + 1}`).join(", ")})`
      : "";
    const params = names.map((name) => String(name).trim().toLowerCase());
    params.push(Math.max(1, Math.min(20, Number.parseInt(String(limit), 10) || 5)));
    return queryNeon(
      env,
      `SELECT t.id, t.type, t.amount, t.notes, substr(t.occurred_at, 1, 10) AS dt, a.name AS account_name
       FROM public.transactions t
       LEFT JOIN public.accounts a ON a.id = t.account_id
       WHERE t.status = 'posted'
       ${accountFilter}
       ORDER BY t.created_at DESC LIMIT $${params.length}`,
      params,
    );
  }

  function getLatestTransaction(env) {
    return queryNeon(
      env,
      `SELECT t.id, t.notes, t.idempotency_key FROM public.transactions t
       WHERE t.status = 'posted'
       ORDER BY t.created_at DESC LIMIT 1`,
    );
  }

  function getTransactionLog(env, txnId) {
    return queryNeon(
      env,
      `SELECT t.id, t.type, t.subtype, ROUND(t.amount)::bigint AS amount, t.notes,
              to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') AS occurred_at_vn,
              t.persisted_cycle_tag, t.debt_cycle_tag, t.status, t.is_sync_sheet,
              a.name AS account_name, c.name AS category_name, p.name AS person_name
       FROM public.transactions t
       LEFT JOIN public.accounts a ON a.id = t.account_id
       LEFT JOIN public.categories c ON c.id = t.category_id
       LEFT JOIN public.people p ON p.id = t.person_id
       WHERE t.id = $1::uuid LIMIT 1`,
      [txnId],
    );
  }

  async function getAgentCatalog(env) {
    const [aliases, accounts, people, categories] = await Promise.all([
      queryNeon(env, "SELECT alias, target_type, target_name FROM public.agent_aliases ORDER BY alias").catch(() => []),
      queryNeon(env, "SELECT id, name, type FROM public.accounts WHERE is_active = 1 ORDER BY type, name").catch(() => []),
      queryNeon(env, "SELECT name, label FROM public.people WHERE is_active = 1 ORDER BY name").catch(() => []),
      queryNeon(env, "SELECT name FROM public.categories ORDER BY name").catch(() => []),
    ]);
    return { aliases, accounts, people, categories };
  }

  return {
    getBalanceTrace, listActiveAccounts, getBalances, listAccountCandidates, getOpenDebts,
    getRecentTransactions, getLatestTransaction, getTransactionLog, getAgentCatalog,
  };
}
