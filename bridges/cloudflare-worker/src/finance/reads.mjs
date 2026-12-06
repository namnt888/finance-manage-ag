/**
 * Purpose: Provide the existing finance read and database-health services.
 * Owns: Snapshot, transaction, account, reconciliation-scope and analytics reads.
 * Dependencies: Injected database adapters and tool registry; core date, text and error helpers.
 * Invariants: No transport dependency; database fallback and output calculations are unchanged.
 */
import { BridgeError, PublicError } from "../core/errors.mjs";
import { isoDateTodayVietnam, requireIsoDate } from "../core/dates.mjs";
import { foldVietnameseText } from "../core/text.mjs";
import { createFinanceDiagnostics } from "./diagnostics.mjs";
import { createFinanceHealth } from "./health.mjs";
import { createIndexedSnapshotReads } from "./indexed_reads.mjs";
import { isYieldPocket } from "../core/accounts.mjs";
import { accountLookup } from "./account_lookup.mjs";
const { resolveAccountSelector } = accountLookup;

export function createFinanceReads({ queryNeon, queryPrimary, executeD1, getDbBackend,
  DATABASE_RUNTIME, recordDatabaseSuccess, BRIDGE_TOOLS, config }) {
  const indexedReads = createIndexedSnapshotReads({ queryNeon });
  const { probeFinanceDatabase, getFinanceHealth } = createFinanceHealth({
    queryPrimary, executeD1, getDbBackend, DATABASE_RUNTIME, recordDatabaseSuccess, BRIDGE_TOOLS, config,
  });
  function clampLimit(value, defaultValue, maxValue) {
    const parsed = Number.parseInt(String(value ?? ""), 10);
    if (!Number.isFinite(parsed)) return defaultValue;
    return Math.min(maxValue, Math.max(1, parsed));
  }

  function clampOffset(value, maxValue = 100000) {
    const parsed = Number.parseInt(String(value ?? "0"), 10);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.min(maxValue, parsed);
  }

  function parseOrder(value) {
    const order = String(value || "desc").trim().toLowerCase();
    if (order !== "asc" && order !== "desc") throw new PublicError("order must be asc or desc");
    return order.toUpperCase();
  }

  function enrichTransactionDiagnostics(row) {
    const amount = Number(row.amount || 0);
    const finalPrice = Number(row.final_price ?? row.amount ?? 0);
    const difference = Math.round((amount - finalPrice) * 100) / 100;
    const computedBack = Math.round(Number(row.computed_sum_back || 0) * 100) / 100;
    const warnings = [];
    const occurredDate = String(row.occurred_at || "").slice(0, 10);
    if (occurredDate && occurredDate > isoDateTodayVietnam()) warnings.push("future_occurred_at");
    let difference_reason = "none";
    if (Math.abs(difference) > 0.009) {
      warnings.push("amount_final_price_mismatch");
      difference_reason = Math.abs(difference - computedBack) <= 0.01
        ? "cashback_share"
        : "fee_discount_or_unclassified_adjustment";
    }
    return { ...row, amount_final_difference: difference, difference_reason, warnings };
  }

  async function getFinanceTransactions(env, args = {}) {
    const limit = clampLimit(args.limit, 20, 100);
    const offset = clampOffset(args.offset);
    const order = parseOrder(args.sort_order ?? args.order);
    const sortColumns = { occurred_at: "t.occurred_at", amount: "t.amount", created_at: "tx.created_at" };
    const sortBy = String(args.sort_by || "occurred_at").trim().toLowerCase();
    if (!sortColumns[sortBy]) throw new BridgeError("VALIDATION_ERROR", "sort_by must be occurred_at, amount or created_at");
    const exactMatch = args.exact_match === true;
    const fromDate = args.from_date ?? args.start_date;
    const toDate = args.to_date ?? args.end_date;
    const appliedFilters = {};
    const params = [];
    const predicates = ["1=1"];
    const add = (value) => { params.push(value); return "$" + params.length; };

    if ((args.account_id || args.account_name) && args.after_checkpoint !== true) {
      if (args.account_id) {
        const ref = add(String(args.account_id).trim());
        predicates.push(`t.account_id = ${ref}`);
        appliedFilters.account_id = String(args.account_id).trim();
      } else if (args.account_name) {
        appliedFilters.account_name = String(args.account_name).trim();
        const accountName = String(args.account_name).trim();
        const ref = exactMatch ? add(accountName) : add(`%${accountName}%`);
        predicates.push(exactMatch
          ? `LOWER(t.account_name) = LOWER(${ref})`
          : `LOWER(t.account_name) LIKE LOWER(${ref})`);
      }
    } else if (args.after_checkpoint === true) {
      if (args.account_id) appliedFilters.account_id = String(args.account_id).trim();
      if (args.account_name) appliedFilters.account_name = String(args.account_name).trim();
    }
    if (args.person_name) {
      const wanted = foldVietnameseText(args.person_name);
      const people = await queryNeon(env, "SELECT name, label FROM public.people");
      const matchedNames = people
        .filter((person) =>
          foldVietnameseText(person.name).includes(wanted)
          || foldVietnameseText(person.label || "").includes(wanted)
          || wanted.includes(foldVietnameseText(person.name))
        )
        .flatMap((person) => [person.name, person.label].filter(Boolean));
      const personTerms = [...new Set([String(args.person_name).trim(), ...matchedNames])];
      const personPredicates = personTerms.map((term) => {
        const ref = add(`%${term}%`);
        return `(LOWER(COALESCE(t.person_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.person_label, '')) LIKE LOWER(${ref}))`;
      });
      predicates.push(`(${personPredicates.join(" OR ")})`);
      appliedFilters.person_name = String(args.person_name).trim();
    }
    if (fromDate) {
      const value = requireIsoDate(fromDate, "from_date");
      predicates.push(`substr(CAST(t.occurred_at AS TEXT), 1, 10) >= ${add(value)}`);
      appliedFilters.from_date = value;
    }
    if (toDate) {
      const value = requireIsoDate(toDate, "to_date");
      predicates.push(`substr(CAST(t.occurred_at AS TEXT), 1, 10) <= ${add(value)}`);
      appliedFilters.to_date = value;
    }
    if (args.cycle_tag) {
      const cycleTag = String(args.cycle_tag).trim();
      if (!/^\d{4}-\d{2}$/.test(cycleTag)) throw new PublicError("cycle_tag must use YYYY-MM format");
      const ref = add(cycleTag);
      predicates.push(`(t.persisted_cycle_tag = ${ref} OR t.effective_debt_cycle = ${ref})`);
      appliedFilters.cycle_tag = cycleTag;
    }
    if (args.amount !== undefined || args.final_price !== undefined) {
      const amount = args.amount !== undefined ? args.amount : args.final_price;
      const numericAmount = Number(String(amount).replace(/[.\s,_đĐd]/gi, ""));
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        throw new BridgeError("VALIDATION_ERROR", "amount/final_price must be a positive number");
      }
      const ref = add(numericAmount);
      predicates.push(args.amount !== undefined
        ? `(ABS(t.amount - ${ref}) < 0.01 OR ABS(t.final_price - ${ref}) < 0.01)`
        : `ABS(t.final_price - ${ref}) < 0.01`);
      appliedFilters[args.amount !== undefined ? "amount" : "final_price"] = numericAmount;
    }
    if (args.type) {
      const type = String(args.type).trim().toLowerCase();
      if (!["expense", "income", "transfer"].includes(type)) throw new BridgeError("VALIDATION_ERROR", "type must be expense, income or transfer");
      predicates.push(`t.type = ${add(type)}`);
      appliedFilters.type = type;
    }
    if (args.recon_status) {
      const reconStatus = String(args.recon_status).trim().toLowerCase();
      if (!["unreconciled", "reconciled", "locked"].includes(reconStatus)) {
        throw new BridgeError("VALIDATION_ERROR", "recon_status must be unreconciled, reconciled or locked");
      }
      predicates.push(`COALESCE(tx.recon_status, 'unreconciled') = ${add(reconStatus)}`);
      appliedFilters.recon_status = reconStatus;
    }
    if (args.after_checkpoint === true) {
      if (!args.account_id && !args.account_name) {
        throw new BridgeError("VALIDATION_ERROR", "account_id or account_name is required when after_checkpoint=true");
      }
      const account = await resolveFinanceAccount(env, args);
      const scope = await resolveReconciliationScope(env, account);
      const checkpointRows = await queryNeon(
        env,
        `SELECT id, checkpoint_at
       FROM public.reconciliation_checkpoints
       WHERE cluster_key = $1
       ORDER BY checkpoint_at DESC
       LIMIT 1`,
        [scope.cluster_key]
      );
      const checkpoint = checkpointRows[0] || null;
      const scopeRefs = scope.account_ids.map((id) => add(id)).join(", ");
      predicates.push(`t.account_id IN (${scopeRefs})`);
      if (checkpoint) {
        predicates.push(`(julianday(t.occurred_at) > julianday(${add(checkpoint.checkpoint_at)})
        OR COALESCE(tx.recon_status, 'unreconciled') = 'unreconciled')`);
        appliedFilters.after_checkpoint = true;
        appliedFilters.checkpoint_id = checkpoint.id;
        appliedFilters.checkpoint_at = checkpoint.checkpoint_at;
      } else {
        appliedFilters.after_checkpoint = true;
        appliedFilters.checkpoint_id = null;
        appliedFilters.checkpoint_at = null;
      }
    }
    if (args.category_name) {
      const category = String(args.category_name).trim();
      const ref = exactMatch ? add(category) : add(`%${category}%`);
      predicates.push(exactMatch
        ? `(LOWER(COALESCE(t.category_name, '')) = LOWER(${ref}) OR LOWER(COALESCE(t.category_code, '')) = LOWER(${ref}))`
        : `(LOWER(COALESCE(t.category_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.category_code, '')) LIKE LOWER(${ref}))`);
      appliedFilters.category_name = category;
    }
    if (args.shop_source) {
      const ref = add(`%${String(args.shop_source).trim()}%`);
      predicates.push(`(LOWER(COALESCE(t.shop_source, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.shop_name, '')) LIKE LOWER(${ref}))`);
      appliedFilters.shop_source = String(args.shop_source).trim();
    }
    if (args.keyword) {
      const ref = add(`%${String(args.keyword).trim()}%`);
      predicates.push(`(LOWER(COALESCE(t.notes, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.shop_source, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.shop_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.category_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.person_name, '')) LIKE LOWER(${ref}))`);
      appliedFilters.keyword = String(args.keyword).trim();
    }
    if (exactMatch) appliedFilters.exact_match = true;
    const countRows = await queryNeon(
      env,
      `SELECT COUNT(*) AS total_count
     FROM public.v_transactions_enriched t
     JOIN public.transactions tx ON tx.id = t.id
     WHERE ${predicates.join(" AND ")}`,
      [...params]
    );
    const limitRef = add(limit);
    const offsetRef = add(offset);
    const rows = await queryNeon(
      env,
      `SELECT t.id, t.occurred_at, t.type, t.subtype,
            t.account_id, t.account_name, t.account_type, t.person_name, t.person_label,
            t.category_name, t.shop_name, t.shop_source,
            t.amount, t.final_price, t.computed_sum_back,
            t.cashback_share_percent, t.cashback_share_fixed,
            t.notes, t.status, t.recon,
            COALESCE(tx.recon_status, 'unreconciled') AS recon_status,
            tx.reconciled_at, tx.reconciled_by, tx.recon_checkpoint_id,
            tx.settlement_stage, tx.confirmed_paid_at, tx.settlement_ref,
            t.persisted_cycle_tag, t.effective_debt_cycle AS debt_cycle_tag,
            t.from_account_id, fa.name AS target_account_name,
            t.is_sync_sheet
     FROM public.v_transactions_enriched t
     JOIN public.transactions tx ON tx.id = t.id
     LEFT JOIN public.accounts fa ON fa.id = t.from_account_id
     WHERE ${predicates.join(" AND ")}
     ORDER BY ${sortColumns[sortBy]} ${order}, t.occurred_at ${order}, tx.created_at ${order}, t.id ${order}
     LIMIT ${limitRef} OFFSET ${offsetRef}`,
      params
    );
    const totalCount = Number(countRows[0]?.total_count || 0);
    const transactions = rows.map(enrichTransactionDiagnostics);
    return {
      count: transactions.length,
      total_count: totalCount,
      limit,
      offset,
      order: order.toLowerCase(),
      exact_match: exactMatch,
      has_more: offset + transactions.length < totalCount,
      next_offset: offset + transactions.length < totalCount ? offset + transactions.length : null,
      sort_by: sortBy,
      sort_order: order.toLowerCase(),
      applied_filters: appliedFilters,
      served_by: DATABASE_RUNTIME.activeDatabase,
      transactions,
    };
  }

  async function getFinanceSnapshot(env, args = {}) {
    const acctFilter = args.account_id || args.account_name ? String(args.account_id || args.account_name).trim() : null;
    const personFilter = args.person_name ? String(args.person_name).trim() : null;
    const cycleTag = args.cycle_tag ? String(args.cycle_tag).trim() : null;
    const cashbackCycles = clampLimit(args.cashback_cycles, 1, 12);
    const includeDebts = args.include_debts === true || Boolean(personFilter);

    if (cycleTag && !/^\d{4}-\d{2}$/.test(cycleTag)) {
      throw new PublicError("cycle_tag must use YYYY-MM format");
    }
    const account = acctFilter ? await resolveAccountSelector(queryNeon, env, acctFilter, { partial: !args.account_id, idOnly: Boolean(args.account_id), activeOnly: true }) : null;
    if (acctFilter && !account) throw new PublicError(`Account not found: ${acctFilter}`);
    if (args.account_id && args.account_name) {
      const named = await resolveAccountSelector(queryNeon, env, args.account_name, { activeOnly: true });
      if (!named || named.id !== account.id) throw new PublicError("account_id and account_name do not identify the same account");
    }

    const balancesPromise = acctFilter
      ? indexedReads.readFilteredBalances(env, acctFilter, account.id)
      : queryNeon(
          env,
          "SELECT account_id, parent_id, account_name, type, account_number, own_balance, available_balance, CASE WHEN type = 'credit_card' THEN (COALESCE(effective_credit_limit, 0) - COALESCE(available_balance, 0)) ELSE NULL END AS utilized_debt, CASE WHEN type = 'credit_card' THEN effective_credit_limit ELSE NULL END AS effective_credit_limit, billing_day, payment_due_day FROM public.v_account_available_balance WHERE is_active = true ORDER BY available_balance DESC",
          []
        );

    const cashbackPromise = acctFilter
      ? indexedReads.readFilteredCashback(env, acctFilter, cycleTag, cashbackCycles, account.id)
      : (() => {
        const cashbackParams = [];
        const cashbackFilters = ["cycle_tag IS NOT NULL"];
        if (cycleTag) {
          cashbackParams.push(cycleTag);
          cashbackFilters.push(`cycle_tag = $${cashbackParams.length}`);
        }
        cashbackParams.push(cashbackCycles);
        const cycleLimitRef = `$${cashbackParams.length}`;
        return queryNeon(
          env,
          `WITH ranked AS (
             SELECT account_name, cycle_tag, spent_amount, min_spend_required,
                    is_min_spend_met, est_cashback, max_cashback_cap,
                    remaining_cb_cap, net_vol_profit,
                    ROW_NUMBER() OVER (PARTITION BY account_name ORDER BY cycle_tag DESC) AS cycle_rank
             FROM public.v_card_cycle_cashback
             WHERE ${cashbackFilters.join(" AND ")}
           )
           SELECT account_name, cycle_tag, spent_amount, min_spend_required,
                  is_min_spend_met, est_cashback, max_cashback_cap,
                  remaining_cb_cap, net_vol_profit
           FROM ranked
           WHERE cycle_rank <= ${cycleLimitRef}
           ORDER BY cycle_tag DESC, spent_amount DESC`,
          cashbackParams
        );
      })();

    const debtsPromise = includeDebts
      ? (personFilter
          ? indexedReads.readFilteredDebts(env, personFilter, cycleTag)
          : (() => {
            const params = [];
            const predicates = ["net_debt <> 0"];
            if (cycleTag) {
              params.push(cycleTag);
              predicates.push(`debt_cycle_tag = $${params.length}`);
            }
            return queryNeon(
              env,
              `SELECT person_name, debt_cycle_tag, total_original, total_cashback,
                      total_final_price, total_repaid, net_debt
               FROM public.v_person_cycle_debt
               WHERE ${predicates.join(" AND ")}
               ORDER BY debt_cycle_tag DESC, net_debt DESC`,
              params
            );
          })())
      : Promise.resolve(null);

    const [balances, cashback, debts] = await Promise.all([
      balancesPromise,
      cashbackPromise,
      debtsPromise,
    ]);
    for (const balance of balances) balance.is_yield_pocket = isYieldPocket(balance);
    const result = { balances, cashback };
    if (debts) result.debts = debts;
    result.cashback_status = await getCashbackStatus(env, acctFilter, account?.id);
    const clusterRows = balances.map((row) => ({
      row,
      cluster_key: row.type === "credit_card"
        ? `credit-card:${row.parent_id || row.account_id}`
        : `account:${row.parent_id || row.account_id}`,
    }));
    const clusterKeys = [...new Set(clusterRows.map((entry) => entry.cluster_key).filter(Boolean))];
    if (clusterKeys.length) {
      const refs = clusterKeys.map((_, index) => `$${index + 1}`).join(", ");
      const checkpoints = await queryNeon(
        env,
        `SELECT id, account_id, cluster_key, checkpoint_at, anchor_txn_id,
              verified_available_balance, verified_utilized_debt, verified_own_balance,
              reconciled_by, is_locked, notes,
              (SELECT COUNT(*)
               FROM public.transactions t
               JOIN public.accounts a ON a.id = t.account_id
               WHERE t.status = 'posted'
                 AND COALESCE(t.recon_status, 'unreconciled') = 'unreconciled'
                 AND (julianday(t.occurred_at) > julianday(reconciliation_checkpoints.checkpoint_at)
                   OR t.recon_checkpoint_id IS NULL)
                 AND (
                   COALESCE(a.parent_id, a.id) = CASE
                     WHEN substr(reconciliation_checkpoints.cluster_key, 1, 12) = 'credit-card:'
                       THEN substr(reconciliation_checkpoints.cluster_key, 13)
                     ELSE substr(reconciliation_checkpoints.cluster_key, 9)
                   END
                 )) AS unreconciled_txn_count_since
       FROM public.reconciliation_checkpoints
       WHERE cluster_key IN (${refs})
       ORDER BY checkpoint_at DESC`,
        clusterKeys
      );
      const latestByCluster = new Map();
      for (const checkpoint of checkpoints) {
        if (!latestByCluster.has(checkpoint.cluster_key)) latestByCluster.set(checkpoint.cluster_key, checkpoint);
      }
      for (const entry of clusterRows) {
        entry.row.last_reconciliation = latestByCluster.get(entry.cluster_key) || null;
      }
    } else {
      for (const balance of balances) balance.last_reconciliation = null;
    }
    const exactBalance = balances.find((row) => row.is_exact_match === 1 || row.is_exact_match === true);
    result.last_reconciliation = (exactBalance || (balances.length === 1 ? balances[0] : null))?.last_reconciliation || null;
    return result;
  }

  async function resolveFinanceAccount(env, args = {}) {
    const id = String(args.account_id || "").trim();
    const name = String(args.account_name || "").trim();
    if (!id && !name) throw new PublicError("account_id or account_name is required");
    const account = await resolveAccountSelector(queryNeon, env, id || name, { idOnly: Boolean(id) });
    if (!account) throw new PublicError(`Account not found: ${id || name}`);
    if (id && name) {
      const named = await resolveAccountSelector(queryNeon, env, name);
      if (!named || named.id !== account.id) throw new PublicError("account_id and account_name do not identify the same account");
    }
    return account;
  }

  async function resolveReconciliationScope(env, account) {
    const rootId = String(account.parent_id || account.id);
    const clusterKey = account.type === "credit_card" ? `credit-card:${rootId}` : `account:${rootId}`;
    const accountIds = await queryNeon(
      env,
      `SELECT id, name, type, parent_id
     FROM public.accounts
     WHERE id = $1 OR parent_id = $1`,
      [rootId]
    );
    return { root_id: rootId, cluster_key: clusterKey, accounts: accountIds, account_ids: accountIds.map((row) => row.id) };
  }

  async function getReconciliationBalanceAt(env, account, scope, checkpointAt) {
    const rows = await queryNeon(
      env,
      `SELECT a.id, a.name, a.type, a.parent_id, a.initial_balance, a.credit_limit,
            COALESCE(SUM(CASE WHEN t.status='posted'
              AND COALESCE(t.not_calculate_balance, false) = false
              AND t.type='income'
              AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
              THEN t.amount ELSE 0 END),0) AS income_at,
            COALESCE(SUM(CASE WHEN t.status='posted'
              AND COALESCE(t.not_calculate_balance, false) = false
              AND t.type='expense'
              AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
              THEN t.amount ELSE 0 END),0) AS expense_at
     FROM public.accounts a
     LEFT JOIN public.transactions t ON t.account_id = a.id
     WHERE a.id IN (${scope.account_ids.map((_, index) => `$${index + 1}`).join(", ")})
     GROUP BY a.id, a.name, a.type, a.parent_id, a.initial_balance, a.credit_limit`,
      [...scope.account_ids, checkpointAt]
    );
    const selected = rows.find((row) => String(row.id) === String(account.id)) || null;
    if (!selected) throw new BridgeError("ACCOUNT_NOT_FOUND", `Account missing from reconciliation scope: ${account.name}`);
    const root = rows.find((row) => String(row.id) === String(scope.root_id)) || selected;
    const familyIncome = rows.reduce((sum, row) => sum + Number(row.income_at || 0), 0);
    const familyExpense = rows.reduce((sum, row) => sum + Number(row.expense_at || 0), 0);
    const familyInitial = rows.reduce((sum, row) => sum + Number(row.initial_balance || 0), 0);
    const ownBase = Number(selected.initial_balance || 0);
    const ownBalance = selected.type === "credit_card" && Number(selected.credit_limit || 0) > 0
      ? Number(selected.credit_limit || 0) + Number(selected.income_at || 0) - Number(selected.expense_at || 0)
      : ownBase + Number(selected.income_at || 0) - Number(selected.expense_at || 0);
    if (account.type === "credit_card") {
      const creditLimit = Number(root.credit_limit || 0);
      const available = creditLimit + familyIncome - familyExpense;
      return {
        available_balance: available,
        utilized_debt: Math.max(0, creditLimit - available),
        own_balance: ownBalance,
      };
    }
    const available = familyInitial + familyIncome - familyExpense;
    return {
      available_balance: available,
      utilized_debt: null,
      own_balance: ownBalance,
    };
  }

  function signedBalanceDelta(row) {
    const amount = Math.abs(Number(row.amount || 0));
    if (row.type === "income") return amount;
    if (row.type === "expense") return -amount;
    return 0;
  }

  const {
    getFinanceStatement, getFinanceCreditPayCoverage, getFinanceDataQuality, getCashbackStatus,
  } = createFinanceDiagnostics({
    queryNeon, clampLimit, parseOrder, enrichTransactionDiagnostics, signedBalanceDelta, resolveFinanceAccount,
  });

  return {
    clampLimit, getFinanceTransactions, getFinanceSnapshot, resolveFinanceAccount,
    resolveReconciliationScope, getReconciliationBalanceAt, probeFinanceDatabase, getFinanceHealth,
    getFinanceStatement, getFinanceCreditPayCoverage, getFinanceDataQuality,
  };
}
