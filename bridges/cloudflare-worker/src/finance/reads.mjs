/**
 * Purpose: Provide the existing finance read and database-health services.
 * Owns: Snapshot, transaction, account, reconciliation-scope and analytics reads.
 * Dependencies: Injected database adapters and tool registry; core date, text and error helpers.
 * Invariants: No transport dependency; database fallback and output calculations are unchanged.
 */
import { BRIDGE_VERSION, SCHEMA_VERSION } from "../core/version.mjs";
import { BridgeError, PublicError, sanitizeDatabaseError } from "../core/errors.mjs";
import { computeCycleTagJs, isoDateTodayVietnam, monthDistance, previousMonths, requireIsoDate } from "../core/dates.mjs";
import { foldVietnameseText } from "../core/text.mjs";
import { registryFingerprint } from "../mcp_contract.mjs";

export function createFinanceReads({ queryNeon, queryPrimary, executeD1, executePostgres, getDbBackend,
  DATABASE_RUNTIME, recordDatabaseSuccess, BRIDGE_TOOLS, config }) {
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
    const acctFilter = args.account_name ? String(args.account_name).trim() : null;
    const personFilter = args.person_name ? String(args.person_name).trim() : null;
    const cycleTag = args.cycle_tag ? String(args.cycle_tag).trim() : null;
    const cashbackCycles = clampLimit(args.cashback_cycles, 1, 12);
    const includeDebts = args.include_debts === true || Boolean(personFilter);

    if (cycleTag && !/^\d{4}-\d{2}$/.test(cycleTag)) {
      throw new PublicError("cycle_tag must use YYYY-MM format");
    }

    const balanceQuery = acctFilter
      ? [
          "SELECT account_id, parent_id, account_name, type, account_number, own_balance, available_balance, CASE WHEN type = 'credit_card' THEN (COALESCE(effective_credit_limit, 0) - COALESCE(available_balance, 0)) ELSE NULL END AS utilized_debt, CASE WHEN type = 'credit_card' THEN effective_credit_limit ELSE NULL END AS effective_credit_limit, billing_day, payment_due_day, (LOWER(account_name) = LOWER($2)) AS is_exact_match FROM public.v_account_available_balance WHERE is_active = true AND LOWER(account_name) LIKE LOWER($1) ORDER BY is_exact_match DESC, available_balance DESC",
          [`%${acctFilter}%`, acctFilter],
        ]
      : [
          "SELECT account_id, parent_id, account_name, type, account_number, own_balance, available_balance, CASE WHEN type = 'credit_card' THEN (COALESCE(effective_credit_limit, 0) - COALESCE(available_balance, 0)) ELSE NULL END AS utilized_debt, CASE WHEN type = 'credit_card' THEN effective_credit_limit ELSE NULL END AS effective_credit_limit, billing_day, payment_due_day FROM public.v_account_available_balance WHERE is_active = true ORDER BY available_balance DESC",
          [],
        ];

    const cashbackParams = [];
    const cashbackFilters = ["cycle_tag IS NOT NULL"];
    if (acctFilter) {
      cashbackParams.push(`%${acctFilter}%`);
      const ref = "$" + cashbackParams.length;
      cashbackFilters.push(`LOWER(account_name) LIKE LOWER(${ref})`);
    }
    if (cycleTag) {
      cashbackParams.push(cycleTag);
      const ref = "$" + cashbackParams.length;
      cashbackFilters.push(`cycle_tag = ${ref}`);
    }
    cashbackParams.push(cashbackCycles);
    const cycleLimitRef = "$" + cashbackParams.length;
    const cashbackQuery = `WITH ranked AS (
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
     ORDER BY cycle_tag DESC, spent_amount DESC`;

    const debtsPromise = includeDebts
      ? (() => {
        const params = [];
        const predicates = ["net_debt <> 0"];
        if (personFilter) {
          params.push(`%${personFilter}%`);
          const ref = "$" + params.length;
          predicates.push(`(LOWER(person_name) LIKE LOWER(${ref}) OR LOWER(person_label) LIKE LOWER(${ref}))`);
        }
        if (cycleTag) {
          params.push(cycleTag);
          const ref = "$" + params.length;
          predicates.push(`debt_cycle_tag = ${ref}`);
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
        })()
      : Promise.resolve(null);

    const [balances, cashback, debts] = await Promise.all([
      queryNeon(env, balanceQuery[0], balanceQuery[1]),
      queryNeon(env, cashbackQuery, cashbackParams),
      debtsPromise,
    ]);
    const result = { balances, cashback };
    if (debts) result.debts = debts;
    result.cashback_status = await getCashbackStatus(env, acctFilter);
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
    const rows = await queryNeon(
      env,
      `SELECT id, name, type, parent_id, initial_balance, credit_limit, billing_day,
            payment_due_day, is_active, account_number
     FROM public.accounts
     WHERE ${id ? "id = $1" : "LOWER(name) = LOWER(TRIM($1))"}
     LIMIT 2`,
      [id || name]
    );
    if (!rows.length) throw new PublicError(`Account not found: ${id || name}`);
    if (rows.length > 1) throw new PublicError(`Account lookup is ambiguous: ${id || name}`);
    return rows[0];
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

  async function probeFinanceDatabase(env, { includeCounts = false } = {}) {
    const started = performance.now();
    const selection = includeCounts
      ? `SELECT
         (SELECT COUNT(*) FROM public.accounts) AS accounts_count,
         (SELECT COUNT(*) FROM public.transactions) AS transactions_count,
         (SELECT COUNT(*) FROM public.people) AS people_count,
         (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('transactions')) AS transaction_columns, (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('cashback_entries')) AS cashback_entry_columns,
         (SELECT GROUP_CONCAT(name, ',') FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('transactions', 'admin_audit_log', 'finance_idempotency', 'transaction_audit_log', 'reconciliation_checkpoints', 'account_relationships')) AS migration_tables`
      : `SELECT
         (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('transactions')) AS transaction_columns, (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('cashback_entries')) AS cashback_entry_columns,
         (SELECT GROUP_CONCAT(name, ',') FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('transactions', 'admin_audit_log', 'finance_idempotency', 'transaction_audit_log', 'reconciliation_checkpoints', 'account_relationships')) AS migration_tables`;
    let activeDatabase = null;
    let rows = [];
    let primaryError = null;
    let fallbackError = null;
    if (getDbBackend(env) === "turso") {
      try {
        rows = await queryPrimary(env, selection, [], 3500);
        activeDatabase = "turso";
      } catch (error) {
        primaryError = sanitizeDatabaseError(error);
        DATABASE_RUNTIME.lastError = { code: primaryError, at: new Date().toISOString() };
        const { hasD1, readFallbackEnabled } = config.databaseStatus(env);
        if (hasD1 && readFallbackEnabled) {
          try {
            rows = await executeD1(env, selection, [], 1500);
            activeDatabase = "d1";
            recordDatabaseSuccess("d1", true);
          } catch (error2) {
            fallbackError = sanitizeDatabaseError(error2);
          }
        }
      }
    } else {
      try {
        rows = getDbBackend(env) === "d1"
          ? await executeD1(env, selection, [], 3500)
          : await executePostgres(env, selection);
        activeDatabase = getDbBackend(env);
        recordDatabaseSuccess(activeDatabase, activeDatabase !== "turso");
      } catch (error) {
        primaryError = sanitizeDatabaseError(error);
      }
    }
    const row = rows[0] || {};
    const duration = Math.round(performance.now() - started);
    const migrationTables = String(row.migration_tables || "").split(",").filter(Boolean);
    return {
      active_database: activeDatabase,
      connection_status: activeDatabase === "turso"
        ? "connected"
        : activeDatabase
          ? "degraded_fallback"
          : "error",
      is_primary_connected: activeDatabase === "turso",
      is_fallback_active: Boolean(activeDatabase && activeDatabase !== "turso"),
      counts: includeCounts ? {
        accounts: { count: Number(row.accounts_count || 0) },
        transactions: { count: Number(row.transactions_count || 0) },
        people: { count: Number(row.people_count || 0) },
      } : null,
      migration_tables: migrationTables,
      transaction_columns: String(row.transaction_columns || "").split(",").filter(Boolean),
      cashback_entry_columns: String(row.cashback_entry_columns || "").split(",").filter(Boolean),
      latency_ms: duration,
      db_ms: duration,
      duration_ms: duration,
      primary_error: primaryError,
      fallback_error: fallbackError,
    };
  }
  async function getFinanceHealth(env) {
    const probe = await probeFinanceDatabase(env, { includeCounts: true });
    const backend = probe.active_database;
    const { hasD1, hasPostgres, hasTurso } = config.databaseStatus(env);
    const telegram = config.telegramStatus(env);
    return {
      status: backend === "turso" ? "ok" : backend ? "degraded" : "error",
      backend,
      primary_backend: "turso", active_database: backend,
      connection_status: probe.connection_status,
      is_primary_connected: probe.is_primary_connected,
      fallback_active: probe.is_fallback_active,
      fallback_available: hasD1 || hasPostgres,
      configured_backends: [
        ...(hasTurso ? ["turso"] : []),
        ...(hasD1 ? ["d1"] : []),
        ...(hasPostgres ? ["postgres"] : []),
      ],
      bridge_version: BRIDGE_VERSION,
      schema_version: SCHEMA_VERSION,
      latency_ms: probe.latency_ms,
      db_ms: probe.db_ms,
      duration_ms: probe.duration_ms,
      counts: probe.counts,
      primary_error: probe.primary_error,
      fallback_error: probe.fallback_error,
      integrations: { telegram }, release_ready: backend === "turso" && telegram.status === "configured",
      registry_fingerprint: registryFingerprint(BRIDGE_TOOLS),
      tool_count: BRIDGE_TOOLS.length,
      tools: BRIDGE_TOOLS.map((tool) => tool.name),
    };
  }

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

  async function getCashbackStatus(env, accountFilter = null) {
    const params = [];
    let predicate = "a.type = 'credit_card' AND COALESCE(a.is_active, true) = true";
    if (accountFilter) {
      params.push(`%${String(accountFilter).trim()}%`);
      predicate += ` AND LOWER(a.name) LIKE LOWER($1)`;
    }
    const rows = await queryNeon(
      env,
      `SELECT a.id AS account_id, a.name AS account_name, a.billing_day,
            (SELECT MAX(c.cycle_tag)
             FROM public.v_card_cycle_cashback c
             WHERE c.account_id = a.id) AS latest_cycle_tag
     FROM public.accounts a
     WHERE ${predicate}
     ORDER BY a.name`,
      params
    );
    return rows.map((row) => {
      const expected = computeCycleTagJs(new Date().toISOString(), Number(row.billing_day || 0));
      const monthsBehind = row.latest_cycle_tag ? monthDistance(row.latest_cycle_tag, expected) : null;
      return {
        ...row,
        expected_cycle_tag: expected,
        is_stale: !row.latest_cycle_tag || (monthsBehind ?? 1) > 0,
        months_behind: monthsBehind,
      };
    });
  }
  return {
    clampLimit, getFinanceTransactions, getFinanceSnapshot, resolveFinanceAccount,
    resolveReconciliationScope, getReconciliationBalanceAt, probeFinanceDatabase, getFinanceHealth,
    getFinanceStatement, getFinanceCreditPayCoverage, getFinanceDataQuality,
  };
}
