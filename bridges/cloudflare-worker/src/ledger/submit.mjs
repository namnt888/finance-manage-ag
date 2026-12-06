/**
 * Purpose: Commit single/batch submissions and assemble their receipts.
 * Owns: Duplicate-aware atomic commits, primary summaries and bounded sheet synchronization.
 * Dependencies: Preparation, repository, clock, GAS and submission pipeline injected by service.
 * Invariants: Called only after confirmation; all legs share one batch, rollback on DB failure, no retry after GAS.
 */
import { guardPreparedTransaction, submittedReceipt } from "./duplicate_guard.mjs";
import { PublicError } from "../core/errors.mjs";

export function createSubmissions({
  executeSqlTransaction, prepareParsedTxnToSqlite, loadBatchLookup, clock, normalizeOccurredAt,
  runSubmissionPipeline, getAccountCardSummary, getPersonDebtSummary, syncPersonSheet, gasSyncTimeoutMs, recheckAutopay,
}) {
  async function submitParsedTxnToSqlite(env, parsed, frozen) {
    const prepared = guardPreparedTransaction(frozen ?? await prepareParsedTxnToSqlite(env, parsed), parsed);
    const results = await executeSqlTransaction(env, prepared.guarded_statements);
    return submittedReceipt(prepared, results);
  }

  async function submitParsedTxnToNeon(env, parsed, onCommitted = null, frozen = null, ctx = null) {
    const targets = frozen?.summary_targets;
    const occurredAt = parsed.occurred_at ? normalizeOccurredAt(parsed.occurred_at) : null;
    const warnings = String(occurredAt || "").slice(0, 10) > clock.todayVietnam()
      ? ["future_occurred_at"]
      : [];
    return await runSubmissionPipeline({
      commit: async () => {
        const txnResult = await submitParsedTxnToSqlite(env, parsed, frozen);
        return { ...txnResult, warnings };
      },
      readCommitted: async (txnResult) => {
        const autopayRecheck = txnResult?.inserted && txnResult.settlement_stage === "confirmed_paid" && recheckAutopay
          ? await recheckAutopay(env, txnResult.id) : null;
        const targetAcct = txnResult?.executed_account || parsed.account_name;
        const cycleTag = txnResult?.debt_cycle_tag || txnResult?.persisted_cycle_tag;
        const [updatedAccount, updatedTargetAccount, updatedDebt] = await Promise.all([
            parsed.skip_account_summary ? Promise.resolve(null) : getAccountCardSummary(env, targetAcct, true, targets?.account),
            parsed.skip_account_summary || !txnResult?.target_account_name
              ? Promise.resolve(null)
              : getAccountCardSummary(env, txnResult.target_account_name, true, targets?.target),
            parsed.person_name ? getPersonDebtSummary(env, parsed.person_name, cycleTag, true, targets?.person) : Promise.resolve(null),
        ]);
        return { updated_account: updatedAccount, updated_target_account: updatedTargetAccount, updated_debt: updatedDebt,
          ...(autopayRecheck ? { autopay_recheck: autopayRecheck } : {}) };
      },
      syncSheet: (txnResult, signal) => txnResult?.duplicate_skipped
        ? Promise.resolve({ status: "skipped_duplicate" })
        : syncPersonSheet(
            env,
            parsed.person_name,
            txnResult?.debt_cycle_tag || txnResult?.persisted_cycle_tag,
            signal, targets?.person
          ),
      sheetEnabled: Boolean(parsed.person_name && targets?.person !== null && !parsed.skip_sheet_sync && parsed.is_sync_sheet !== false),
      sheetTimeoutMs: gasSyncTimeoutMs(env),
      asyncSheetSync: parsed.async_sheet_sync === true,
      backgroundWaitUntil: ctx && typeof ctx.waitUntil === "function" ? (p) => ctx.waitUntil(p) : null,
      onCommitted,
      checkpointBeforeReads: true,
    });
  }

  // commitFence is built by a trusted server caller. Never accept SQL from args or a signed plan.
  async function submitBatchTxnsToNeon(env, args = {}, onCommitted = null, frozen = null, commitFence = null, ctx = null) {
    const items = Array.isArray(args.transactions) ? args.transactions : [];
    if (!items.length) throw new PublicError("transactions array is required and must be non-empty");
    const doSyncSheet = args.sync_sheet !== false;
    if (commitFence && !frozen) throw new PublicError("A commit fence requires a frozen batch");
    const syncTargets = new Map();
    const debtKey = (id, cycle) => JSON.stringify([id, cycle]);
    let prepared;

    return await runSubmissionPipeline({
      commit: async () => {
        const results = [];
        const lookup = frozen ? null : await loadBatchLookup(env);
        prepared = await Promise.all(items.map(async (item, index) =>
          guardPreparedTransaction(
            frozen ? frozen[index] : await prepareParsedTxnToSqlite(env, item, lookup),
            item,
            args.allow_duplicate === true,
          )));
        const before = commitFence?.before ?? [];
        const execution = await executeSqlTransaction(env, [
          ...before, ...prepared.flatMap((entry) => entry.guarded_statements), ...(commitFence?.after ?? []),
        ]);
        let statementOffset = before.length;
        for (let index = 0; index < prepared.length; index += 1) {
          const entry = prepared[index];
          results.push({ index, transaction: submittedReceipt(entry, execution, statementOffset) });
          statementOffset += entry.guarded_statements.length;
        }
        return {
          count: results.length,
          inserted_count: results.filter((entry) => entry.transaction?.inserted).length,
          duplicate_skipped_count: results.filter((entry) => entry.transaction?.duplicate_skipped).length,
          results,
        };
      },
      readCommitted: async (committed) => {
        const accounts = new Map();
        const debts = new Map();
        for (const { index, transaction } of committed.results) {
          if (!transaction.inserted) continue;
          if (transaction.settlement_stage === "confirmed_paid" && recheckAutopay) {
            transaction.autopay_recheck = await recheckAutopay(env, transaction.id);
          }
          const ids = prepared[index].summary_targets;
          accounts.set(ids.account, transaction.executed_account);
          if (ids.target) accounts.set(ids.target, transaction.target_account_name);
          if (ids.source) accounts.set(ids.source, items[index].account_name);
          const cycle = transaction.debt_cycle_tag || transaction.persisted_cycle_tag;
          if (ids.person && cycle) {
            const key = debtKey(ids.person, cycle);
            const target = { person: transaction.person_name, id: ids.person, cycle };
            debts.set(key, target);
            if (doSyncSheet && transaction.is_sync_sheet) syncTargets.set(key, target);
          }
        }
        const [updatedAccounts, debtEntries] = await Promise.all([
          Promise.all([...accounts].map(([id, name]) => getAccountCardSummary(env, name, true, id))),
          Promise.all([...debts].map(async ([key, { person, id, cycle }]) =>
            [key, { person_name: person, cycle_tag: cycle, debt: await getPersonDebtSummary(env, person, cycle, true, id) }])),
        ]);
        const byId = new Map(updatedAccounts.filter(Boolean).map(a => [a.account_id, a]));
        const byDebt = new Map(debtEntries);
        for (const { index, transaction } of committed.results) {
          const ids = prepared[index].summary_targets;
          transaction.updated_account = byId.get(ids.account) ?? null;
          transaction.updated_target_account = byId.get(ids.target) ?? null;
          transaction.updated_debt = byDebt.get(debtKey(ids.person, transaction.debt_cycle_tag || transaction.persisted_cycle_tag))?.debt ?? null;
        }
        return { updated_accounts: [...byId.values()], updated_debts: [...byDebt.values()] };
      },
      syncSheet: (_committed, signal) => Promise.all([...syncTargets.values()].map(async ({ person, id, cycle }) => ({
        person, cycle, result: await syncPersonSheet(env, person, cycle, signal, id),
      }))),
      sheetEnabled: doSyncSheet && items.some((item) => item.person_name && item.is_sync_sheet !== false),
      sheetTimeoutMs: gasSyncTimeoutMs(env),
      asyncSheetSync: args.async_sheet_sync === true,
      backgroundWaitUntil: ctx && typeof ctx.waitUntil === "function" ? (p) => ctx.waitUntil(p) : null,
      sheetResponseKey: "sheet_syncs",
      onCommitted,
      checkpointBeforeReads: true,
    });
  }

  return { submitParsedTxnToNeon, submitBatchTxnsToNeon };
}
