/**
 * Purpose: Supply finance data needed by Telegram without putting ledger SQL in transport code.
 * Owns: Read-only balance, debt, recent-transaction, log and agent-catalog queries.
 * Dependencies: Injected primary and read/fallback database adapters.
 * Invariants: These methods never issue financial writes; the caller owns presentation and approval.
 */
import { computeCycleTagJs } from "../core/dates.mjs";
import { foldVietnameseText } from "../core/text.mjs";

const VIB_MAX_RE = /vib[\s_-]*max/i;

/**
 * Select the current billing cycle row per active credit card.
 * Prefers the exact current cycle (`computeCycleTagJs(nowIso, billing_day)`), never serving a stale past cycle's
 * `remaining_cb_cap` when live transactions exist or when a newer cycle row is present.
 */
export function selectCurrentCycleCashbackRows(viewRows = [], { nowIso = undefined, liveSpendRows = null } = {}) {
  const rows = Array.isArray(viewRows) ? viewRows.filter((r) => r && typeof r === "object") : [];
  if (!rows.length) return [];

  const liveMap = new Map();
  if (Array.isArray(liveSpendRows)) {
    for (const row of liveSpendRows) {
      if (!row?.account_id || !row?.cycle_tag) continue;
      liveMap.set(`${row.account_id}|||${row.cycle_tag}`, row);
    }
  }

  const byCard = new Map();
  for (const row of rows) {
    const key = String(row.account_id || foldVietnameseText(row.account_name || row.card_name) || "").trim();
    if (!key) continue;
    if (!byCard.has(key)) byCard.set(key, []);
    byCard.get(key).push(row);
  }

  const selected = [];
  for (const group of byCard.values()) {
    const billingDay = group.find((r) => Number(r.billing_day) > 0)?.billing_day ?? null;
    const currentCycle = computeCycleTagJs(nowIso, billingDay);

    const exactCurrent = group.find((r) => String(r.cycle_tag || "").trim() === currentCycle);
    if (exactCurrent) {
      selected.push(exactCurrent);
      continue;
    }

    const sortedDesc = [...group].sort((a, b) => String(b.cycle_tag || "").localeCompare(String(a.cycle_tag || "")));
    const eligiblePastOrCurrent = sortedDesc.find((r) => {
      const tag = String(r.cycle_tag || "").trim();
      return !tag || tag <= currentCycle;
    });
    const latest = eligiblePastOrCurrent || sortedDesc[0];
    const latestTag = String(latest.cycle_tag || "").trim();

    if (latestTag && latestTag < currentCycle && Array.isArray(liveSpendRows)) {
      const live = liveMap.get(`${latest.account_id}|||${currentCycle}`) || null;
      const maxCap = Math.max(0, Number(latest.max_cashback_cap || 0));
      const liveSpent = Math.max(0, Number(live?.spent_amount || 0));
      const onlineSpent = Math.max(0, Number(live?.online_spent ?? liveSpent));
      const isVibMax = String(latest.cashback_type || "").toLowerCase() === "vib_max_elite"
        || VIB_MAX_RE.test(String(latest.account_name || latest.card_name || ""));
      let estCashback = 0;
      if (liveSpent > 0 && isVibMax) {
        estCashback = Math.round(onlineSpent * 0.1);
        if (maxCap > 0) estCashback = Math.min(maxCap, estCashback);
      }
      const remainingCap = maxCap > 0 ? Math.max(0, maxCap - estCashback) : 0;
      selected.push({
        ...latest,
        cycle_tag: currentCycle,
        spent_amount: liveSpent,
        est_cashback: estCashback,
        max_cashback_cap: maxCap,
        remaining_cb_cap: remainingCap,
      });
      continue;
    }

    selected.push(latest);
  }

  return selected.sort(
    (a, b) => (Number(b.remaining_cb_cap || 0) - Number(a.remaining_cb_cap || 0))
      || String(a.account_name || a.card_name || "").localeCompare(String(b.account_name || b.card_name || "")),
  );
}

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
    return queryNeon(env, "SELECT id, name, type, image_url FROM public.accounts WHERE is_active = 1 ORDER BY type, name");
  }

  function listCategories(env) {
    return queryNeon(env, "SELECT id, name, type FROM public.categories ORDER BY name");
  }

  async function listActivePeople(env) {
    try {
      return await queryNeon(
        env,
        `SELECT p.name, p.label, p.image_url, p.image_url AS avatar_url,
                COALESCE(
                  (SELECT NULLIF(dc.spreadsheet_url, '') FROM public.deploy_configs dc
                    WHERE dc.person_id = p.id AND dc.type = 'people_sync' LIMIT 1),
                  CASE WHEN LOWER(COALESCE(p.sheet_mode, '')) = 'year'
                    THEN COALESCE(NULLIF(p.sheet_year_url, ''), p.sheet_url)
                    ELSE p.sheet_url
                  END
                ) AS sheet_url
         FROM public.people p
         WHERE COALESCE(p.is_active, 1) = 1
         ORDER BY p.name`,
      );
    } catch {
      return queryNeon(
        env,
        `SELECT p.name, p.label, p.image_url, p.image_url AS avatar_url, p.sheet_url
         FROM public.people p
         WHERE COALESCE(p.is_active, 1) = 1
         ORDER BY p.name`,
      );
    }
  }

  function getBalances(env, names) {
    const placeholders = names.map((_, index) => `$${index + 1}`);
    return queryNeon(
      env,
      `WITH ranked_cb AS (
         SELECT account_name, spent_amount, min_spend_required, est_cashback, max_cashback_cap, remaining_cb_cap,
                ROW_NUMBER() OVER (PARTITION BY account_name ORDER BY cycle_tag DESC) AS rn
         FROM public.v_card_cycle_cashback
         WHERE cycle_tag IS NOT NULL
       )
       SELECT v.account_name, v.type, v.own_balance, v.available_balance,
              a.image_url,
              CASE WHEN v.type = 'credit_card'
                THEN (COALESCE(v.effective_credit_limit, 0) - COALESCE(v.available_balance, 0))
                ELSE NULL
              END AS utilized_debt,
              CASE WHEN v.type = 'credit_card' THEN v.effective_credit_limit ELSE NULL END AS effective_credit_limit,
              cb.spent_amount, cb.min_spend_required, cb.est_cashback, cb.max_cashback_cap, cb.remaining_cb_cap
       FROM public.v_account_available_balance v
       LEFT JOIN public.accounts a ON a.id = v.account_id
       LEFT JOIN ranked_cb cb ON cb.account_name = v.account_name AND cb.rn = 1
       WHERE v.is_active = 1
         AND LOWER(v.account_name) IN (${placeholders.map((placeholder) => `LOWER(${placeholder})`).join(", ")})
       ORDER BY v.type, v.account_name`,
      names,
    );
  }

  // Recency comes from the newest rows of the indexed occurred_at column so no query scans the whole ledger.
  const RECENT_WINDOW = "SELECT account_id, category_id, person_id, type, shop_source, notes, occurred_at FROM public.transactions WHERE status = 'posted' ORDER BY occurred_at DESC LIMIT 400";

  /** Active accounts ordered by latest posted use; never-used accounts follow alphabetically. */
  function listAccountCandidates(env, { limit = 16, types = null } = {}) {
    const typeFilter = Array.isArray(types) && types.length ? `AND a.type IN (${types.map((type) => `'${String(type).replace(/[^a-z_]/g, "")}'`).join(", ")})` : "";
    return queryPrimary(
      env,
      `SELECT a.id, a.name, a.type FROM public.accounts a
       LEFT JOIN (SELECT account_id, MAX(occurred_at) AS last_used FROM (${RECENT_WINDOW}) GROUP BY account_id) r ON r.account_id = a.id
       WHERE a.is_active = 1 ${typeFilter}
       ORDER BY CASE WHEN r.last_used IS NULL THEN 1 ELSE 0 END, r.last_used DESC, a.name LIMIT $1`,
      [Math.max(1, Math.min(24, Number(limit) || 16))],
    );
  }

  /** Available balance per active account, used only to match a notification's remaining balance. */
  function listAccountBalances(env) {
    return queryNeon(
      env,
      "SELECT account_name, type, available_balance FROM public.v_account_available_balance WHERE is_active = 1",
    );
  }

  /** Current cycle cashback cap snapshot per active credit card (reads fresh Turso primary). */
  async function listCardCycleCashback(env, { nowIso = undefined } = {}) {
    const [viewRows, liveSpendRows] = await Promise.all([
      queryPrimary(
        env,
        `SELECT c.account_id, c.account_name, c.cycle_tag, c.spent_amount, c.min_spend_required,
                c.est_cashback, c.max_cashback_cap, c.remaining_cb_cap,
                a.billing_day, a.cashback_type, a.type, a.is_active
         FROM public.v_card_cycle_cashback c
         LEFT JOIN public.accounts a ON a.id = c.account_id
         WHERE c.cycle_tag IS NOT NULL AND COALESCE(a.is_active, 1) = 1
         ORDER BY c.cycle_tag DESC, c.account_name`,
      ),
      queryPrimary(
        env,
        `SELECT t.account_id,
                COALESCE(t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)) AS cycle_tag,
                SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') <> 'repayment' THEN ABS(t.amount) ELSE 0 END) AS spent_amount,
                SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') <> 'repayment'
                  AND (
                    LOWER(COALESCE(cat.name, '')) IN ('online shopping', 'tiktok shop')
                    OR LOWER(COALESCE(t.shop_source, '')) IN ('shopee', 'tiktok', 'lazada', 'tiki')
                  ) THEN ABS(t.amount) ELSE 0 END) AS online_spent
         FROM public.transactions t
         JOIN public.accounts a ON a.id = t.account_id
         LEFT JOIN public.categories cat ON cat.id = t.category_id
         WHERE t.status = 'posted'
           AND a.type = 'credit_card'
           AND COALESCE(a.is_active, 1) = 1
           AND t.occurred_at >= date('now', '-65 days')
         GROUP BY t.account_id, COALESCE(t.persisted_cycle_tag, substr(t.occurred_at, 1, 7))`,
      ).catch(() => null),
    ]);
    return selectCurrentCycleCashbackRows(viewRows, { nowIso, liveSpendRows });
  }

  /** Resolve OCR account numbers against fresh Live DB values; values stay inside the Worker. */
  async function resolveAccountNumbers(env, numbers) {
    const wanted = [...new Set((numbers || []).map((number) => String(number ?? "").replace(/\D/g, "")).filter((number) => number.length >= 4))];
    if (!wanted.length) return [];
    const rows = await queryNeon(
      env,
      `SELECT id, name, type, account_number, bank_number
       FROM public.accounts
       WHERE is_active = 1 AND (account_number IS NOT NULL OR bank_number IS NOT NULL)`,
    );
    return wanted.map((number) => ({
      number,
      accounts: rows.filter((row) => {
        const values = [row.account_number, row.bank_number].map((value) => String(value ?? "").replace(/\D/g, ""));
        return values.some((stored) => stored.length >= 4 && (stored === number || stored.endsWith(number) || number.endsWith(stored)));
      }),
    }));
  }

  /** Most used category for a merchant token and type within the recent window; excludes system and Uncategorized. */
  async function suggestCategory(env, { token, type }) {
    const safe = String(token || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (safe.length < 3) return null;
    const rows = await queryNeon(
      env,
      `SELECT c.name, COUNT(*) AS uses, MAX(w.occurred_at) AS last_used
       FROM (${RECENT_WINDOW}) w JOIN public.categories c ON c.id = w.category_id
       WHERE w.type = $1 AND COALESCE(c.type, '') <> 'system' AND LOWER(c.name) <> 'uncategorized'
         AND (LOWER(COALESCE(w.shop_source, '')) LIKE $2 OR LOWER(COALESCE(w.notes, '')) LIKE $2)
       GROUP BY c.name ORDER BY uses DESC, last_used DESC LIMIT 1`,
      [String(type || "expense"), `%${safe}%`],
    );
    return rows[0] ? { name: rows[0].name, uses: Number(rows[0].uses) } : null;
  }

  /** Categories recently used for this transaction type, newest first. */
  function listRecentCategories(env, type, limit = 8) {
    return queryNeon(
      env,
      `SELECT c.name, MAX(w.occurred_at) AS last_used
       FROM (${RECENT_WINDOW}) w JOIN public.categories c ON c.id = w.category_id
       WHERE w.type = $1 AND COALESCE(c.type, '') <> 'system' AND COALESCE(c.is_active, 1) = 1
       GROUP BY c.name ORDER BY MAX(w.occurred_at) DESC LIMIT $2`,
      [String(type || "expense"), Math.max(1, Math.min(16, Number(limit) || 8))],
    );
  }

  /** Active people ordered by latest linked transaction in the recent window. */
  function listRecentPeople(env, limit = 8) {
    return queryNeon(
      env,
      `SELECT p.name, p.label, p.image_url, p.image_url AS avatar_url, p.sheet_url FROM public.people p
       LEFT JOIN (SELECT person_id, MAX(occurred_at) AS last_used FROM (${RECENT_WINDOW}) WHERE person_id IS NOT NULL GROUP BY person_id) r ON r.person_id = p.id
       WHERE COALESCE(p.is_active, 1) = 1
       ORDER BY CASE WHEN r.last_used IS NULL THEN 1 ELSE 0 END, r.last_used DESC, p.name LIMIT $1`,
      [Math.max(1, Math.min(16, Number(limit) || 8))],
    );
  }

  function getOpenDebts(env, name) {
    return queryNeon(
      env,
      `SELECT d.person_name, d.debt_cycle_tag, d.total_original, d.total_cashback, d.total_final_price, d.total_repaid, d.net_debt,
              p.image_url AS avatar_url
       FROM public.v_person_cycle_debt d
       LEFT JOIN public.people p ON p.id = d.person_id
       WHERE ABS(d.net_debt) > 1 AND ($1 = '' OR LOWER(d.person_name) LIKE '%' || LOWER($1) || '%')
       ORDER BY d.debt_cycle_tag DESC, d.net_debt DESC LIMIT 12`,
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

  /** Read an image's existing write receipt from the primary without claiming a key. */
  async function getImageReceipt(env, key) {
    const [row] = await queryPrimary(env,
      "SELECT state, response_json FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 LIMIT 1",
      ["submit_finance_transaction", key]);
    if (!row) return null;
    if (row.state !== "completed") return { state: row.state };
    const stored = typeof row.response_json === "string" ? JSON.parse(row.response_json) : row.response_json;
    if (!stored?.response?.id) throw new Error("Stored image receipt is incomplete");
    return { state: "completed", response: stored.response };
  }

  /** Fetch the exact account balance from primary; missing and null values remain unknown. */
  async function getSnapshotBalance(env, accountId) {
    const [row] = await queryPrimary(env,
      `SELECT v.account_id, v.account_name, v.type, v.parent_id, v.own_balance, v.available_balance,
              EXISTS (SELECT 1 FROM public.accounts c WHERE c.parent_id = v.account_id) AS has_children
       FROM public.v_account_available_balance v
       WHERE v.account_id = $1 AND v.is_active = 1`,
      [accountId]);
    return row || null;
  }

  /** Restricted evidence for the selected account or family; no ledger mutation. */
  async function getSnapshotEvidence(env, { accountId, rootId, accountType, family, gap }) {
    const accountScope = family ? "(a.id = $1 OR a.parent_id = $1)" : "a.id = $1";
    const scopedId = family ? rootId : accountId;
    const checkpoints = await queryPrimary(env,
      `SELECT checkpoint_at FROM public.reconciliation_checkpoints WHERE cluster_key = $1
       ORDER BY julianday(checkpoint_at) DESC LIMIT 1`,
      [`${accountType === "credit_card" ? "credit-card" : "account"}:${rootId}`]);
    const checkpointAt = checkpoints[0]?.checkpoint_at || null;
    const now = new Date().toISOString();
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const select = `SELECT t.id, t.type, t.amount, t.status, t.occurred_at, a.name AS account_name
      FROM public.transactions t JOIN public.accounts a ON a.id = t.account_id WHERE ${accountScope}`;
    const [recent, pending, matching] = await Promise.all([
      queryPrimary(env, `${select} AND t.status = 'posted' AND ($2 IS NULL OR julianday(t.occurred_at) > julianday($2))
        ORDER BY julianday(t.occurred_at) DESC LIMIT 3`, [scopedId, checkpointAt]),
      queryPrimary(env, `${select} AND t.status = 'pending' ORDER BY julianday(t.occurred_at) DESC LIMIT 3`, [scopedId]),
      queryPrimary(env, `${select} AND t.status = 'posted' AND t.amount = $2
        AND julianday(t.occurred_at) >= julianday($3) AND julianday(t.occurred_at) <= julianday($4)
        ORDER BY julianday(t.occurred_at) DESC LIMIT 3`, [scopedId, Math.abs(gap), since, now]),
    ]);
    return { checkpointAt, recent, pending, matching };
  }

  async function getAgentCatalog(env) {
    const [aliases, accounts, people, categories] = await Promise.all([
      queryNeon(env, "SELECT alias, target_type, target_name FROM public.agent_aliases ORDER BY alias").catch(() => []),
      queryNeon(env, "SELECT id, name, type, account_number, image_url FROM public.accounts WHERE is_active = 1 ORDER BY type, name").catch(() => []),
      queryNeon(env, "SELECT name, label, image_url, image_url AS avatar_url, sheet_url FROM public.people WHERE is_active = 1 ORDER BY name").catch(() => []),
      queryNeon(env, "SELECT name FROM public.categories ORDER BY name").catch(() => []),
    ]);
    return { aliases, accounts, people, categories };
  }

  return {
    getBalanceTrace, listActiveAccounts, listCategories, listActivePeople, getBalances, listAccountCandidates, getOpenDebts,
    getRecentTransactions, getLatestTransaction, getTransactionLog, getAgentCatalog,
    listAccountBalances, listCardCycleCashback, resolveAccountNumbers, suggestCategory, listRecentCategories, listRecentPeople,
    getImageReceipt, getSnapshotBalance, getSnapshotEvidence,
  };
}
