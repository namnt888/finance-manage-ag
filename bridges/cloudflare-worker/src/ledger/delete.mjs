/**
 * Purpose: Preview or delete single/batch transactions with their cascade legs.
 * Owns: Backups, cascade resolution, guarded deletion and post-commit receipts.
 * Dependencies: Injected repository, resolver, lock guard, clock, summaries, pipeline and GAS.
 * Invariants: Only confirmed deletes execute; guard the whole set in one statement, never retry deletion after sheet errors.
 */
import { BridgeError } from "../core/errors.mjs";
import { finishMutation } from "./mutation_receipt.mjs";
import { bindReview, checkReview, staleMutation } from "./mutation_guard.mjs";

export function createDeletes({
  queryPrimary, executeSqlTransaction, resolveTransactionForMutation, assertTransactionsUnlocked,
  getAccountCardSummary, getPersonDebtSummary, runSubmissionPipeline, syncPersonSheet, gasSyncTimeoutMs, clock, guard,
}) {
  async function checkLocks(env, rows, overrideLock) {
    // A valid 100-ID request can expand past D1's bind limit through reviewed cascades.
    for (let offset = 0; offset < rows.length; offset += 100) {
      await assertTransactionsUnlocked(env, rows.slice(offset, offset + 100).map((r) => r.id), overrideLock);
    }
  }
  async function deleteReviewedRows(env, review, rows, overrideLock) {
    const params = [];
    const predicate = guard.predicate(env, review, params, overrideLock);
    const [result] = await executeSqlTransaction(env, [{
      sql: `DELETE FROM public.transactions WHERE ${predicate} RETURNING id`, params,
    }]);
    const deleted = result.rows || result.results || [];
    if (deleted.length !== rows.length) {
      await checkLocks(env, rows, overrideLock);
      throw staleMutation();
    }
    return deleted;
  }

  async function deleteTxnFromNeon(env, txnId, confirm = false, args = {}, onCommitted, reviewed, ctx = null) {
    if (!txnId) {
      const resolved = await resolveTransactionForMutation(env, args);
      if (resolved.status !== "resolved") {
        return {
          status: resolved.status === "multiple" ? "multiple_matches" : "not_found",
          applied_filters: args,
          candidates: resolved.candidates,
          message: resolved.status === "multiple"
            ? "Tìm thấy nhiều giao dịch; bổ sung ngày/số tiền/tài khoản/ghi chú hoặc dùng txn_id."
            : "Không tìm thấy giao dịch phù hợp; bổ sung person_name/notes/amount/account_name/occurred_at.",
        };
      }
      txnId = resolved.txn_id;
    }
    const { rows, review } = await guard.read(env, [String(txnId).trim()]);
    checkReview(review, reviewed);
    const selectedId = review.facts.find(([kind]) => kind === "selected")?.[1];
    const backup = rows.find((r) => r.id === selectedId);
    if (!backup) return { status: "not_found", txn_id: txnId };
    const cascadeCandidates = rows.filter((row) => row.id !== backup.id);
    await checkLocks(env, rows, args.override_lock);
    if (confirm !== true) {
      return bindReview({
        status: "confirmation_required",
        message: "Chưa xoá! Hãy hiển thị bản backup này cho người dùng xác nhận trước khi gọi lại với confirm=true.",
        backup,
        ...(cascadeCandidates.length ? { cascade_deleted_ids: cascadeCandidates.map((row) => row.id) } : {}),
      }, review);
    }
    const deletedRows = await deleteReviewedRows(env, reviewed || review, rows, args.override_lock);
    const cascadeRows = deletedRows.filter((row) => String(row.id) !== String(backup.id));
    const receipt = { status: "deleted", deleted_backup: backup, cascade_deleted_count: cascadeRows.length, sheet_sync: null, updated_account: null };
    return finishMutation(receipt, onCommitted, async () => {
      let sheetSync = null;
      const runSheetSync = async () => {
        if (!backup.person_name || !Boolean(backup.is_sync_sheet)) return null;
        const cycleTag = backup.debt_cycle_tag || backup.persisted_cycle_tag;
        if (args.async_sheet_sync === true && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(syncPersonSheet(env, backup.person_name, cycleTag, undefined, backup.person_id).catch(() => {}));
          return { status: "queued", mode: "background", person: backup.person_name, cycle: cycleTag };
        }
        return await syncPersonSheet(env, backup.person_name, cycleTag, undefined, backup.person_id).catch((e) => ({
          status: "error",
          error: e.message,
        }));
      };
      const [resolvedSheetSync, updatedAccount] = await Promise.all([
        runSheetSync(),
        getAccountCardSummary(env, backup.account_name, true, backup.account_id),
      ]);
      sheetSync = resolvedSheetSync;
      return {
        status: "deleted",
        deleted_backup: backup,
        cascade_deleted_count: cascadeRows.length,
        sheet_sync: sheetSync,
        updated_account: updatedAccount,
      };
    });
  }

  function validateTxnIds(txnIds) {
    if (!Array.isArray(txnIds) || !txnIds.length) {
      throw new BridgeError("VALIDATION_ERROR", "txn_ids must be a non-empty UUID array");
    }
    if (txnIds.length > 100) {
      throw new BridgeError("VALIDATION_ERROR", "txn_ids accepts at most 100 transaction IDs");
    }
    const unique = [...new Set(txnIds.map((id) => String(id || "").trim()))];
    if (unique.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
      throw new BridgeError("VALIDATION_ERROR", "txn_ids must contain only full UUIDs");
    }
    return unique;
  }

  async function deleteTxnsBatchFromNeon(env, args = {}, onCommitted = null, reviewed, ctx = null) {
    const started = clock.now();
    const txnIds = validateTxnIds(args.txn_ids);
    const { rows, review } = await guard.read(env, txnIds, "batch");
    checkReview(review, reviewed);
    const backups = rows.filter((row) => txnIds.includes(row.id));
    const foundIds = new Set(backups.map((row) => String(row.id)));
    const missingIds = txnIds.filter((id) => !foundIds.has(id));
    const cascadeBackups = rows.filter((row) => !txnIds.includes(row.id));
    await checkLocks(env, rows, args.override_lock);
    if (args.confirm !== true) {
      return bindReview({
        status: "confirmation_required",
        txn_ids: txnIds,
        backup: backups,
        cascade_backup: cascadeBackups,
        deleted_preview_ids: [...cascadeBackups.map((row) => row.id), ...backups.map((row) => row.id)],
        missing_ids: missingIds,
        message: "Chưa xoá. Hãy xem backup/missing_ids, sau đó gọi lại cùng txn_ids với confirm=true.",
        duration_ms: Math.round(clock.now() - started),
      }, review);
    }
    if (missingIds.length) {
      return {
        status: "not_found",
        txn_ids: txnIds,
        missing_ids: missingIds,
        backup: backups,
        message: "Một hoặc nhiều transaction không tồn tại; không có bản ghi nào bị xoá.",
        duration_ms: Math.round(clock.now() - started),
      };
    }

    const accountTargets = new Map(
      [...backups, ...cascadeBackups]
        .filter((row) => row.account_id || row.account_name)
        .map((row) => [row.account_id || row.account_name, {
          accountId: row.account_id || null,
          accountName: row.account_name,
        }])
    );
    const debtTargets = new Map(backups
      .filter((row) => row.person_id || row.person_name)
      .map((row) => [`${row.person_id || row.person_name}|||${row.debt_cycle_tag || row.persisted_cycle_tag || ""}`, {
        personId: row.person_id || null,
        personName: row.person_name,
        cycleTag: row.debt_cycle_tag || row.persisted_cycle_tag || "",
      }]));
    const sheetTargets = new Map(backups
      .filter((row) => (row.person_id || row.person_name) && Boolean(row.is_sync_sheet))
      .map((row) => [`${row.person_id || row.person_name}|||${row.debt_cycle_tag || row.persisted_cycle_tag || ""}`, {
        personId: row.person_id || null,
        personName: row.person_name,
        cycleTag: row.debt_cycle_tag || row.persisted_cycle_tag || "",
      }]));

    return await runSubmissionPipeline({
      commit: async () => {
        const deleted = (await deleteReviewedRows(env, reviewed || review, rows, args.override_lock)).map((r) => r.id);
        const requestedSet = new Set(txnIds.map(String));
        const exactDeleted = deleted.filter((id) => requestedSet.has(id));
        const cascadeDeleted = deleted.filter((id) => !requestedSet.has(id));
        return {
          status: "deleted",
          requested_ids: txnIds,
          deleted_ids: [...cascadeDeleted, ...exactDeleted],
          cascade_deleted_ids: cascadeDeleted,
          deleted_backups: [...cascadeBackups, ...backups],
        };
      },
      readCommitted: async () => {
        const [updatedAccounts, updatedDebts] = await Promise.all([
          Promise.all([...accountTargets.values()].map(({ accountId, accountName }) =>
            getAccountCardSummary(env, accountName, true, accountId))),
          Promise.all([...debtTargets.values()].map(async ({ personId, personName, cycleTag }) => {
            return {
              person_name: personName,
              cycle_tag: cycleTag || null,
              debt: await getPersonDebtSummary(env, personName, cycleTag || null, true, personId),
            };
          })),
        ]);
        return {
          updated_accounts: updatedAccounts.filter(Boolean),
          updated_debts: updatedDebts,
        };
      },
      syncSheet: async (_committed, signal) => await Promise.all([...sheetTargets.values()].map(async ({ personId, personName, cycleTag }) => {
        return {
          person: personName,
          cycle: cycleTag,
          result: await syncPersonSheet(env, personName, cycleTag || null, signal, personId),
        };
      })),
      sheetEnabled: sheetTargets.size > 0,
      sheetTimeoutMs: gasSyncTimeoutMs(env),
      asyncSheetSync: args.async_sheet_sync === true,
      backgroundWaitUntil: ctx && typeof ctx.waitUntil === "function" ? (p) => ctx.waitUntil(p) : null,
      sheetResponseKey: "sheet_syncs",
      checkpointBeforeReads: true,
      onCommitted,
    });
  }

  /** Read-only logical undo preview. Verify reverse links before offering to delete a generated leg. */
  async function previewUndo(env, row) {
    const marker = /\[txn:([0-9a-f-]{36})\]$/iu.exec(row.notes || "");
    const key = /^(.*):(?:paired|yield-out|yield-in)$/.exec(row.idempotency_key || "");
    const keyedRoot = key && await queryPrimary(env, "SELECT id FROM public.transactions WHERE idempotency_key=$1", [key[1]]);
    const rootId = keyedRoot?.[0]?.id || marker?.[1];
    const preview = await deleteTxnFromNeon(env, rootId || row.id);
    if (rootId && !preview.cascade_deleted_ids?.includes(row.id)) {
      throw new BridgeError("VALIDATION_ERROR", "Cannot verify the linked transaction for undo; review the ledger IDs.");
    }
    return preview;
  }

  return { deleteTxnFromNeon, deleteTxnsBatchFromNeon, previewUndo };
}
