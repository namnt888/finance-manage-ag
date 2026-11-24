/**
 * Purpose: Keep existing balance adjustment and reconciliation operations behind a service.
 * Owns: Confirmation, adjustment and checkpoint workflows previously composed in the entry point.
 * Dependencies: Injected reads, ledger summaries and database adapters; core date/error helpers.
 * Invariants: No transport dependency; existing confirmation, atomicity and receipt behavior remain unchanged.
 */
import { BridgeError, PublicError } from "../core/errors.mjs";
import { computeCycleTagJs, normalizeOccurredAt, requireIsoDate } from "../core/dates.mjs";

export function createFinanceReconciliation({ queryNeon, executeSqlTransaction, LEDGER, reads }) {
  const { resolveFinanceAccount, resolveReconciliationScope, getReconciliationBalanceAt } = reads;
/** Preview unless explicitly confirmed; confirmed adjustment and audit commit together. */
  async function setAccountOpeningBalance(env, args = {}) {
    const account = await resolveFinanceAccount(env, args);
    const openingDate = requireIsoDate(args.opening_date, "opening_date");
    const occurredAt = String(args.occurred_at || `${openingDate}T00:00:00+07:00`).trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(occurredAt) || Number.isNaN(new Date(occurredAt).getTime())) {
      throw new PublicError("occurred_at must be a valid ISO timestamp");
    }
    if (occurredAt.slice(0, 10) !== openingDate) throw new PublicError("occurred_at must use the opening_date");
    const targetBalance = Number(args.target_balance);
    if (!Number.isFinite(targetBalance)) throw new PublicError("target_balance must be a finite number");
    const priorRows = await queryNeon(
      env,
      `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income_before,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense_before
     FROM public.transactions
     WHERE account_id = $1
       AND status = 'posted'
       AND COALESCE(not_calculate_balance, false) = false
       AND CAST(occurred_at AS TEXT) < $2`,
      [account.id, occurredAt]
    );
    const openingBase = account.type === "credit_card"
      ? Number(account.credit_limit || 0)
      : Number(account.initial_balance || 0);
    const balanceBefore = openingBase
      + Number(priorRows[0]?.income_before || 0)
      - Number(priorRows[0]?.expense_before || 0);
    const delta = Math.round((targetBalance - balanceBefore) * 100) / 100;
    const adjustmentType = delta >= 0 ? "income" : "expense";
    const adjustmentAmount = Math.abs(delta);
    const categoryRows = await queryNeon(
      env,
      "SELECT id, name, code FROM public.categories WHERE LOWER(name) = 'balance adjustment' LIMIT 1"
    );
    if (!categoryRows.length) {
      throw new PublicError("Balance Adjustment category is missing; run migration 04_add_balance_adjustment_category.sql first");
    }
    const before = {
      account_id: account.id,
      account_name: account.name,
      opening_date: openingDate,
      balance_before_date: balanceBefore,
      target_balance: targetBalance,
    };
    const proposedTransaction = {
      account_id: account.id,
      account_name: account.name,
      type: adjustmentType,
      amount: adjustmentAmount,
      final_price: adjustmentAmount,
      category_id: categoryRows[0].id,
      category_name: categoryRows[0].name,
      occurred_at: occurredAt,
      notes: `Balance Adjustment to ${targetBalance} at opening ${openingDate}`,
      is_sync_sheet: false,
    };
    if (Math.abs(delta) < 0.01) {
      return { status: "no_changes", before, projected_balance: targetBalance };
    }
    if (args.confirm !== true) {
      return {
        status: "confirmation_required",
        before,
        adjustment: proposedTransaction,
        projected_balance: targetBalance,
        warning: "No data changed. Confirm only after reviewing the proposed Balance Adjustment transaction.",
      };
    }
    if (!String(args.reason || "").trim()) {
      throw new PublicError("reason is required when confirm=true so the balance adjustment can be audited");
    }
    const txnId = crypto.randomUUID();
    const persistedCycle = computeCycleTagJs(proposedTransaction.occurred_at, account.billing_day || null);
    const auditId = crypto.randomUUID();
    const after = { ...proposedTransaction, id: txnId, persisted_cycle_tag: persistedCycle };
    await executeSqlTransaction(env, [
      {
        sql: `INSERT INTO public.transactions
              (id, amount, final_price, type, account_id, category_id, occurred_at, notes,
               status, persisted_cycle_tag, is_sync_sheet)
            VALUES ($1, $2, $2, $3, $4, $5, $6, $7, 'posted', $8, false)`,
        params: [
          txnId, adjustmentAmount, adjustmentType, account.id, categoryRows[0].id,
          proposedTransaction.occurred_at, proposedTransaction.notes, persistedCycle,
        ],
      },
      {
        sql: `INSERT INTO public.admin_audit_log
              (id, resource, record_id, action, before_json, after_json, reason, actor)
            VALUES ($1, 'balance_adjustment', $2, 'insert', $3, $4, $5, 'finance-mcp')`,
        params: [auditId, txnId, JSON.stringify(before), JSON.stringify(after), args.reason],
      },
    ]);
    const updatedAccount = await LEDGER.getAccountCardSummary(env, account.name, true);
    return {
      status: "created",
      id: txnId,
      audit_id: auditId,
      before,
      transaction: after,
      updated_account: updatedAccount,
    };
  }

/** Preview unless explicitly confirmed; confirmed checkpoint and locks commit atomically. */
  async function sealAccountReconciliation(env, args = {}) {
    const account = await resolveFinanceAccount(env, args);
    const scope = await resolveReconciliationScope(env, account);
    const checkpointAt = normalizeOccurredAt(args.as_of_at);
    if (Number.isNaN(new Date(checkpointAt).getTime())) {
      throw new BridgeError("VALIDATION_ERROR", "as_of_at must be a valid ISO timestamp");
    }
    if (new Date(checkpointAt).getTime() > Date.now() + 60_000) {
      throw new BridgeError("VALIDATION_ERROR", "as_of_at cannot be in the future");
    }
    const verifiedAvailable = Number(args.verified_available_balance);
    if (!Number.isFinite(verifiedAvailable)) {
      throw new BridgeError("VALIDATION_ERROR", "verified_available_balance is required and must be finite");
    }
    const requestedSummary = await getReconciliationBalanceAt(env, account, scope, checkpointAt);
    const liveSummary = await LEDGER.getAccountCardSummary(env, account.name, true);
    const currentAvailable = Number(requestedSummary.available_balance || 0);
    const currentDebt = requestedSummary.utilized_debt == null ? null : Number(requestedSummary.utilized_debt);
    const currentOwn = Number(requestedSummary.own_balance || 0);
    const availableMismatch = Math.round((currentAvailable - verifiedAvailable) * 100) / 100;
    const verifiedDebt = args.verified_utilized_debt === undefined || args.verified_utilized_debt === null
      ? null
      : Number(args.verified_utilized_debt);
    const verifiedOwn = args.verified_own_balance === undefined || args.verified_own_balance === null
      ? null
      : Number(args.verified_own_balance);
    if (verifiedDebt !== null && !Number.isFinite(verifiedDebt)) {
      throw new BridgeError("VALIDATION_ERROR", "verified_utilized_debt must be finite when supplied");
    }
    if (verifiedOwn !== null && !Number.isFinite(verifiedOwn)) {
      throw new BridgeError("VALIDATION_ERROR", "verified_own_balance must be finite when supplied");
    }
    const debtMismatch = verifiedDebt === null || currentDebt === null
      ? 0
      : Math.round((currentDebt - verifiedDebt) * 100) / 100;
    const ownMismatch = verifiedOwn === null
      ? 0
      : Math.round((currentOwn - verifiedOwn) * 100) / 100;
    const balanceMatches = Math.abs(availableMismatch) < 0.01
      && Math.abs(debtMismatch) < 0.01
      && Math.abs(ownMismatch) < 0.01;

    const refs = scope.account_ids.map((_, index) => `$${index + 1}`).join(", ");
    const [anchorRows, pendingRows] = await Promise.all([
      queryNeon(
        env,
        `SELECT t.id, t.occurred_at, t.amount, t.type, a.name AS account_name
       FROM public.transactions t
       JOIN public.accounts a ON a.id = t.account_id
       WHERE t.account_id IN (${refs})
         AND t.status = 'posted'
         AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
       ORDER BY t.occurred_at DESC, t.created_at DESC, t.id DESC
       LIMIT 1`,
        [...scope.account_ids, checkpointAt]
      ),
      queryNeon(
        env,
        `SELECT COUNT(*) AS count
       FROM public.transactions t
       WHERE t.account_id IN (${refs})
         AND t.status = 'posted'
           AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
         AND COALESCE(t.recon_status, 'unreconciled') = 'unreconciled'`,
        [...scope.account_ids, checkpointAt]
      ),
    ]);
    const checkpointId = crypto.randomUUID();
    const lockExisting = args.lock_existing_txns !== false;
    const reconciledBy = String(args.reconciled_by || "").trim();
    if (!reconciledBy) throw new BridgeError("VALIDATION_ERROR", "reconciled_by is required");
    const checkpoint = {
      id: checkpointId,
      account_id: account.id,
      cluster_key: scope.cluster_key,
      checkpoint_at: checkpointAt,
      anchor_txn_id: anchorRows[0]?.id || null,
      verified_available_balance: verifiedAvailable,
      verified_utilized_debt: verifiedDebt ?? currentDebt,
      verified_own_balance: verifiedOwn ?? currentOwn,
      reconciled_by: reconciledBy,
      is_locked: lockExisting,
      notes: String(args.notes || "").trim() || null,
    };
    const preview = {
      status: balanceMatches ? "confirmation_required" : "balance_mismatch",
      account: {
        id: account.id,
        name: account.name,
        type: account.type,
        parent_id: account.parent_id || null,
      },
      scope: {
        cluster_key: scope.cluster_key,
        root_id: scope.root_id,
        account_ids: scope.account_ids,
        accounts: scope.accounts.map((row) => row.name),
      },
      current: {
        live_now: {
          available_balance: Number(liveSummary?.available_balance || 0),
          utilized_debt: liveSummary?.utilized_debt == null ? null : Number(liveSummary.utilized_debt),
          own_balance: Number(liveSummary?.own_balance || 0),
        },
        available_balance: currentAvailable,
        utilized_debt: currentDebt,
        own_balance: currentOwn,
      },
      verified: {
        available_balance: verifiedAvailable,
        utilized_debt: verifiedDebt ?? currentDebt,
        own_balance: verifiedOwn ?? currentOwn,
      },
      difference: {
        available_balance: availableMismatch,
        utilized_debt: debtMismatch,
        own_balance: ownMismatch,
      },
      anchor_transaction: anchorRows[0] || null,
      transaction_count_to_lock: Number(pendingRows[0]?.count || 0),
      lock_existing_txns: lockExisting,
      checkpoint,
      warning: balanceMatches
        ? "No data changed. Review the live balance and transaction count, then repeat with confirm=true."
        : "Live DB balance does not match the verified values. Correct the ledger or verified values before sealing.",
    };
    if (args.confirm !== true) return preview;
    if (!balanceMatches) {
      throw new BridgeError(
        "RECONCILIATION_BALANCE_MISMATCH",
        `Live available balance ${currentAvailable} does not match verified balance ${verifiedAvailable}; no checkpoint was written.`
      );
    }

    const lockStatus = lockExisting ? "locked" : "reconciled";
    const checkpointInsertParams = [
      checkpoint.id,
      checkpoint.account_id,
      checkpoint.cluster_key,
      checkpoint.checkpoint_at,
      checkpoint.anchor_txn_id,
      checkpoint.verified_available_balance,
      checkpoint.verified_utilized_debt,
      checkpoint.verified_own_balance,
      checkpoint.reconciled_by,
      checkpoint.is_locked ? 1 : 0,
      checkpoint.notes,
    ];
    const updateParams = [
      lockStatus,
      checkpointAt,
      reconciledBy,
      checkpointId,
      ...scope.account_ids,
      checkpointAt,
    ];
    const transactionParamsAfterStatus = scope.account_ids.map((_, index) => `$${index + 5}`).join(", ");
    const asOfRef = `$${scope.account_ids.length + 5}`;
    const results = await executeSqlTransaction(env, [
      {
        sql: `INSERT INTO public.reconciliation_checkpoints
              (id, account_id, cluster_key, checkpoint_at, anchor_txn_id,
               verified_available_balance, verified_utilized_debt, verified_own_balance,
               reconciled_by, is_locked, notes)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        params: checkpointInsertParams,
      },
      {
        sql: `UPDATE public.transactions
            SET recon_status = $1,
                reconciled_at = $2,
                reconciled_by = $3,
                recon_checkpoint_id = $4
            WHERE account_id IN (${transactionParamsAfterStatus})
              AND status = 'posted'
              AND julianday(occurred_at) <= julianday(${asOfRef})
              AND COALESCE(recon_status, 'unreconciled') = 'unreconciled'
            RETURNING id`,
        params: updateParams,
      },
    ]);
    const lockRows = results?.[1]?.rows || results?.[1]?.results || [];
    const updatedAccount = await LEDGER.getAccountCardSummary(env, account.name, true);
    return {
      status: "sealed",
      id: checkpointId,
      checkpoint,
      anchored_transaction: anchorRows[0] || null,
      locked_transaction_count: lockRows.length,
      locked_transaction_ids: lockRows.map((row) => row.id),
      updated_account: updatedAccount,
    };
  }
  return { setAccountOpeningBalance, sealAccountReconciliation };
}
