/**
 * Purpose: Preview or delete single/batch transactions with their cascade legs.
 * Owns: Backups, cascade resolution, guarded deletion and post-commit receipts.
 * Dependencies: Injected repository, resolver, lock guard, clock, summaries, pipeline and GAS.
 * Invariants: Only confirmed deletes execute; guard the whole set in one statement, never retry deletion after sheet errors.
 */
import { BridgeError } from "../core/errors.mjs";
import { finishMutation } from "./mutation_receipt.mjs";

export function createDeletes({
  queryNeon, queryPrimary, executeSqlTransaction, resolveTransactionForMutation, assertTransactionsUnlocked,
  getAccountCardSummary, getPersonDebtSummary, runSubmissionPipeline, syncPersonSheet, gasSyncTimeoutMs, clock, getDbBackend,
}) {
  // The legacy RPC has no UUID markers: its two helper rows precede the root by
  // one second. Never silently cascade (or partially delete) these inferred rows.
  async function assertLegacyYieldComplete(env, ids) {
    const refs = ids.map((_, i) => `$${i + 1}`).join(", ");
    const secondsApart = getDbBackend(env) === "postgres" ? "EXTRACT(EPOCH FROM (r.occurred_at-i.occurred_at))"
      : "(julianday(r.occurred_at)-julianday(i.occurred_at))*86400";
    const candidates = await queryPrimary(env, `
      WITH selected AS (SELECT id, amount, occurred_at FROM public.transactions WHERE id IN (${refs}))
      SELECT r.id AS root_id, i.id AS in_id, o.id AS out_id,
             r.notes AS root_note, i.notes AS in_note, o.notes AS out_note
      FROM public.transactions r
      JOIN public.transactions i ON i.account_id=r.account_id AND i.amount=r.amount
        AND i.type='income' AND i.notes LIKE 'Từ % chuyển sang%' AND i.notes NOT LIKE '%[txn:%]'
        AND ABS(${secondsApart} - 1) < 0.001
      JOIN public.transactions o ON o.occurred_at=i.occurred_at AND o.amount=i.amount
        AND o.type='expense' AND o.notes LIKE 'Rút % -> %' AND o.notes NOT LIKE '%[txn:%]'
      JOIN public.accounts pocket ON pocket.id=o.account_id AND pocket.parent_id=r.account_id
      WHERE r.type='expense'
        AND r.amount IN (SELECT amount FROM selected)
        AND EXISTS (SELECT 1 FROM selected s WHERE s.amount=r.amount AND
              (s.occurred_at=r.occurred_at OR s.occurred_at=i.occurred_at))
        AND EXISTS (SELECT 1 FROM selected s WHERE s.id IN (r.id,i.id,o.id))
    `, ids);
    const groups = candidates.filter(({ root_note, in_note, out_note }) => {
      const memo = root_note == null ? "" : ` (${root_note})`;
      const suffix = ` chuyển sang${memo}`;
      if (!in_note.endsWith(suffix)) return false;
      const historicalPocket = in_note.slice("Từ ".length, -suffix.length);
      return out_note.startsWith(`Rút ${historicalPocket} -> `) && out_note.endsWith(memo);
    });
    const memberIds = (g) => [g.root_id, g.in_id, g.out_id];
    const members = groups.flatMap(memberIds);
    const unresolved = candidates.some((g) => memberIds(g).some((id) => ids.includes(id) && !members.includes(id)));
    if (unresolved || new Set(members).size !== members.length || members.some((id) => !ids.includes(id))) {
      throw new BridgeError("LEGACY_YIELD_REVIEW_REQUIRED", "Review all legacy yield legs and explicitly supply their UUIDs together in txn_ids; no deletion applied.");
    }
  }

  async function deleteTxnFromNeon(env, txnId, confirm = false, args = {}, onCommitted) {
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
    const found = await queryNeon(
      env,
      `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.notes,
            t.cashback_share_percent, t.cashback_share_fixed,
            t.debt_cycle_tag, t.persisted_cycle_tag, t.shop_source,
            COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
            COALESCE(t.recon_status, 'unreconciled') AS recon_status,
            t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            a.name AS account_name, p.name AS person_name, s.name AS shop_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.people p ON p.id = t.person_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.id = $1::uuid
     LIMIT 1`,
      [String(txnId).trim()]
    );
    if (!found.length) {
      return { status: "not_found", txn_id: txnId };
    }
    const backup = found[0];
    await assertLegacyYieldComplete(env, [backup.id]);
    await assertTransactionsUnlocked(env, [backup.id], args.override_lock);
    const cascadeCandidates = await queryNeon(
      env,
      `SELECT id
     FROM public.transactions
     WHERE id <> $1::uuid
       AND ((substr(notes, -length($2)) = $2
         AND (notes LIKE 'Rút % -> %' OR notes LIKE 'Từ % chuyển sang%'))
         OR idempotency_key IN (
           SELECT root.idempotency_key || ':paired' FROM public.transactions root
           WHERE root.id=$1 AND root.type='expense' AND root.from_account_id=transactions.account_id
             AND transactions.type='income' AND transactions.from_account_id=root.account_id
         ))`,
      [backup.id, `[txn:${backup.id}]`]
    );
    await assertTransactionsUnlocked(env, cascadeCandidates.map((row) => row.id), args.override_lock);
    if (confirm !== true) {
      return {
        status: "confirmation_required",
        message: "Chưa xoá! Hãy hiển thị bản backup này cho người dùng xác nhận trước khi gọi lại với confirm=true.",
        backup,
        ...(cascadeCandidates.length ? { cascade_deleted_ids: cascadeCandidates.map((row) => row.id) } : {}),
      };
    }
    const candidateIds = [backup.id, ...cascadeCandidates.map((row) => String(row.id))];
    const deleteRefs = candidateIds.map((_, index) => `$${index + 1}::uuid`).join(", ");
    const lockPredicate = args.override_lock === true
      ? "1=1"
      : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
    const deleted = await executeSqlTransaction(env, [{
      sql: `DELETE FROM public.transactions
          WHERE id IN (${deleteRefs})
            AND ${lockPredicate}
            AND (
              SELECT COUNT(*)
              FROM public.transactions
              WHERE id IN (${deleteRefs})
                AND ${lockPredicate}
            ) = ${candidateIds.length}
          RETURNING id`,
      params: candidateIds,
    }]);
    const deletedRows = deleted?.[0]?.rows || deleted?.[0]?.results || [];
    if (deletedRows.length !== candidateIds.length) {
      throw new BridgeError("LOCKED_RECONCILED_TXN", "A selected or cascade transaction became locked before delete; no transaction was deleted.");
    }
    const cascadeRows = deletedRows.filter((row) => String(row.id) !== String(backup.id));
    const receipt = { status: "deleted", deleted_backup: backup, cascade_deleted_count: cascadeRows.length, sheet_sync: null, updated_account: null };
    return finishMutation(receipt, onCommitted, async () => {
      let sheetSync = null;
      if (backup.person_name && Boolean(backup.is_sync_sheet)) {
        const cycleTag = backup.debt_cycle_tag || backup.persisted_cycle_tag;
        sheetSync = await syncPersonSheet(env, backup.person_name, cycleTag).catch((e) => ({
          status: "error",
          error: e.message,
        }));
      }
      const updatedAccount = await getAccountCardSummary(env, backup.account_name, true);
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

  async function deleteTxnsBatchFromNeon(env, args = {}, onCommitted = null) {
    const started = clock.now();
    const txnIds = validateTxnIds(args.txn_ids);
    await assertLegacyYieldComplete(env, txnIds);
    const refs = txnIds.map((_, index) => `$${index + 1}::uuid`).join(", ");
    const backups = await queryPrimary(
      env,
      `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.final_price, t.notes,
            t.cashback_share_percent, t.cashback_share_fixed,
            t.debt_cycle_tag, t.persisted_cycle_tag, t.shop_source,
            COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
            COALESCE(t.recon_status, 'unreconciled') AS recon_status,
            t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            a.name AS account_name, p.name AS person_name, s.name AS shop_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.people p ON p.id = t.person_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.id IN (${refs})`,
      txnIds
    );
    const foundIds = new Set(backups.map((row) => String(row.id)));
    const missingIds = txnIds.filter((id) => !foundIds.has(id));
    const cascadeParams = [];
    const cascadePredicates = backups.map((row) => {
      const markerRef = `$${txnIds.length + cascadeParams.push(`%[txn:${row.id}]%`)}`;
      return `(notes LIKE ${markerRef}
      AND (notes LIKE 'Rút % -> %' OR notes LIKE 'Từ % chuyển sang%'))`;
    });
    const cascadeBackups = cascadePredicates.length
      ? await queryPrimary(
          env,
          `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.final_price, t.notes,
                t.cashback_share_percent, t.cashback_share_fixed,
                t.debt_cycle_tag, t.persisted_cycle_tag, t.shop_source,
                COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
                COALESCE(t.recon_status, 'unreconciled') AS recon_status,
                t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
                a.name AS account_name, p.name AS person_name, s.name AS shop_name
         FROM public.transactions t
         LEFT JOIN public.accounts a ON a.id = t.account_id
         LEFT JOIN public.people p ON p.id = t.person_id
         LEFT JOIN public.shops s ON s.id = t.shop_id
         WHERE t.id NOT IN (${refs})
           AND (${cascadePredicates.join(" OR ")})`,
          [...txnIds, ...cascadeParams]
        )
      : [];
    await assertTransactionsUnlocked(
      env,
      [...cascadeBackups, ...backups].map((row) => row.id),
      args.override_lock
    );
    if (args.confirm !== true) {
      return {
        status: "confirmation_required",
        txn_ids: txnIds,
        backup: backups,
        cascade_backup: cascadeBackups,
        deleted_preview_ids: [...cascadeBackups.map((row) => row.id), ...backups.map((row) => row.id)],
        missing_ids: missingIds,
        message: "Chưa xoá. Hãy xem backup/missing_ids, sau đó gọi lại cùng txn_ids với confirm=true.",
        duration_ms: Math.round(clock.now() - started),
      };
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

    const accountNames = new Set(
      [...backups, ...cascadeBackups].map((row) => row.account_name).filter(Boolean)
    );
    const debtTargets = new Set(backups
      .filter((row) => row.person_name)
      .map((row) => `${row.person_name}|||${row.debt_cycle_tag || row.persisted_cycle_tag || ""}`));
    const sheetTargets = new Set(backups
      .filter((row) => row.person_name && Boolean(row.is_sync_sheet))
      .map((row) => `${row.person_name}|||${row.debt_cycle_tag || row.persisted_cycle_tag || ""}`));

    return await runSubmissionPipeline({
      commit: async () => {
        const allDeleteIds = [...cascadeBackups.map((row) => String(row.id)), ...txnIds];
        const allRefs = allDeleteIds.map((_, index) => `$${index + 1}::uuid`).join(", ");
        const lockPredicate = args.override_lock === true
          ? "1=1"
          : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
        const deleteGuard = `(SELECT COUNT(*) FROM public.transactions WHERE id IN (${allRefs}) AND ${lockPredicate}) = ${allDeleteIds.length}`;
        const transactionResults = await executeSqlTransaction(env, [
          {
            sql: `DELETE FROM public.transactions
                WHERE ${deleteGuard}
                  AND id IN (${allRefs})
                  AND ${lockPredicate}
                RETURNING id`,
            params: allDeleteIds,
          },
        ]);
        const deleted = (transactionResults?.[0]?.rows || transactionResults?.[0]?.results || [])
          .map((row) => String(row.id));
        if (deleted.length !== allDeleteIds.length) {
          throw new BridgeError("LOCKED_RECONCILED_TXN", "A requested or cascade transaction changed lock state before commit; no partial delete was applied.");
        }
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
          Promise.all([...accountNames].map((name) => getAccountCardSummary(env, name, true))),
          Promise.all([...debtTargets].map(async (key) => {
            const [personName, cycleTag] = key.split("|||");
            return {
              person_name: personName,
              cycle_tag: cycleTag || null,
              debt: await getPersonDebtSummary(env, personName, cycleTag || null, true),
            };
          })),
        ]);
        return {
          updated_accounts: updatedAccounts.filter(Boolean),
          updated_debts: updatedDebts,
        };
      },
      syncSheet: async (_committed, signal) => await Promise.all([...sheetTargets].map(async (key) => {
        const [person, cycle] = key.split("|||");
        return {
          person,
          cycle,
          result: await syncPersonSheet(env, person, cycle || null, signal),
        };
      })),
      sheetEnabled: sheetTargets.size > 0,
      sheetTimeoutMs: gasSyncTimeoutMs(env),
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

  return { deleteTxnFromNeon, deleteTxnsBatchFromNeon, previewUndo, assertLegacyYieldComplete };
}
