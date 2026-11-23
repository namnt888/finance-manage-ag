/**
 * Purpose: Commit single/batch submissions and assemble their receipts.
 * Owns: Duplicate-aware atomic commits, primary summaries and bounded sheet synchronization.
 * Dependencies: Preparation, repository, clock, GAS and submission pipeline injected by service.
 * Invariants: Called only after confirmation; all legs share one batch, rollback on DB failure, no retry after GAS.
 */
import { guardPreparedTransaction, findDuplicateTransaction, duplicateSubmitResult, sqlStatementChangeCount } from "./duplicate_guard.mjs";

export function createSubmissions({
  executeSqlTransaction, queryPrimary, prepareParsedTxnToSqlite, loadBatchLookup, clock, normalizeOccurredAt,
  runSubmissionPipeline, getAccountCardSummary, getPersonDebtSummary, syncPersonSheet, gasSyncTimeoutMs,
}) {
  async function submitParsedTxnToSqlite(env, parsed, frozen) {
    const prepared = guardPreparedTransaction(frozen ?? await prepareParsedTxnToSqlite(env, parsed), parsed);
    const results = await executeSqlTransaction(env, prepared.guarded_statements);
    const primaryResult = results[prepared.primary_statement_index];
    if (sqlStatementChangeCount(primaryResult) === 0) {
      return duplicateSubmitResult(prepared, await findDuplicateTransaction(queryPrimary, env, prepared));
    }
    return { ...prepared.result, inserted: true, duplicate_skipped: false };
  }

  async function submitParsedTxnToNeon(env, parsed, onCommitted = null, frozen = null) {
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
        const targetAcct = txnResult?.executed_account || parsed.account_name;
        const cycleTag = txnResult?.debt_cycle_tag || txnResult?.persisted_cycle_tag;
        const [updatedAccount, updatedTargetAccount, updatedDebt] = await Promise.all([
            parsed.skip_account_summary ? Promise.resolve(null) : getAccountCardSummary(env, targetAcct, true, targets?.account),
            parsed.skip_account_summary || !txnResult?.target_account_name
              ? Promise.resolve(null)
              : getAccountCardSummary(env, txnResult.target_account_name, true, targets?.target),
            parsed.person_name ? getPersonDebtSummary(env, parsed.person_name, cycleTag, true, targets?.person) : Promise.resolve(null),
        ]);
        return { updated_account: updatedAccount, updated_target_account: updatedTargetAccount, updated_debt: updatedDebt };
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
      onCommitted,
    });
  }

  async function submitBatchTxnsToNeon(env, args = {}, onCommitted = null, frozen = null) {
    const items = Array.isArray(args.transactions) ? args.transactions : [];
    if (!items.length) throw new Error("transactions array is required and must be non-empty");
    const doSyncSheet = args.sync_sheet !== false;
    const syncTargets = new Set();
    const touchedAccounts = new Set();
    const debtTargets = new Set();

    return await runSubmissionPipeline({
      commit: async () => {
        const results = [];
        const lookup = frozen ? null : await loadBatchLookup(env);
        const prepared = await Promise.all(items.map(async (item, index) =>
          guardPreparedTransaction(
            frozen?.[index] ?? await prepareParsedTxnToSqlite(env, item, lookup),
            item,
            args.allow_duplicate === true,
          )));
        const execution = await executeSqlTransaction(env, prepared.flatMap((entry) => entry.guarded_statements));
        let statementOffset = 0;
        for (let index = 0; index < prepared.length; index += 1) {
          const entry = prepared[index];
          const primaryResult = execution[statementOffset + entry.primary_statement_index];
          statementOffset += entry.guarded_statements.length;
          if (sqlStatementChangeCount(primaryResult) === 0) {
            results.push({
              index,
              transaction: duplicateSubmitResult(entry, await findDuplicateTransaction(queryPrimary, env, entry)),
            });
          } else {
            results.push({
              index,
              transaction: { ...entry.result, inserted: true, duplicate_skipped: false },
            });
          }
        }

        for (let index = 0; index < results.length; index += 1) {
          const item = items[index];
          const result = results[index].transaction;
          if (result?.inserted && result?.executed_account) touchedAccounts.add(result.executed_account);
          if (result?.inserted && result?.target_account_name) touchedAccounts.add(result.target_account_name);
          if (result?.inserted && item.account_name) touchedAccounts.add(item.account_name);
          const cycle = result?.debt_cycle_tag || result?.persisted_cycle_tag;
          if (result?.inserted && item.person_name && cycle) {
            debtTargets.add(`${item.person_name}|||${cycle}`);
            if (doSyncSheet && item.is_sync_sheet !== false) syncTargets.add(`${item.person_name}|||${cycle}`);
          }
        }
        return {
          count: results.length,
          inserted_count: results.filter((entry) => entry.transaction?.inserted).length,
          duplicate_skipped_count: results.filter((entry) => entry.transaction?.duplicate_skipped).length,
          results,
        };
      },
      readCommitted: async (committed) => {
        const [updatedAccounts, updatedDebts] = await Promise.all([
          Promise.all([...touchedAccounts].map((name) => getAccountCardSummary(env, name, true))),
          Promise.all([...debtTargets].map((key) => {
            const [personName, cycleTag] = key.split("|||");
            return getPersonDebtSummary(env, personName, cycleTag, true)
              .then((debt) => ({ person_name: personName, cycle_tag: cycleTag, debt }));
          })),
        ]);
        const accounts = updatedAccounts.filter(Boolean);
        for (const item of committed.results) {
          const accountName = String(item.transaction?.executed_account || "").toLowerCase();
          item.transaction.updated_account = accounts.find((account) =>
            String(account.account_name || "").toLowerCase() === accountName
          ) || null;
          const targetAccountName = String(item.transaction?.target_account_name || "").toLowerCase();
          item.transaction.updated_target_account = targetAccountName
            ? accounts.find((account) => String(account.account_name || "").toLowerCase() === targetAccountName) || null
            : null;
          const personName = String(item.transaction?.person_name || items[item.index]?.person_name || "").toLowerCase();
          const cycleTag = String(item.transaction?.debt_cycle_tag || item.transaction?.persisted_cycle_tag || "");
          item.transaction.updated_debt = updatedDebts.find((entry) =>
            String(entry.person_name).toLowerCase() === personName && String(entry.cycle_tag) === cycleTag
          )?.debt || null;
        }
        return {
          updated_accounts: accounts,
          updated_debts: updatedDebts,
        };
      },
      syncSheet: async (_committed, signal) => await Promise.all([...syncTargets].map(async (key) => {
        const [person, cycle] = key.split("|||");
        return {
          person,
          cycle,
          result: await syncPersonSheet(env, person, cycle, signal),
        };
      })),
      sheetEnabled: doSyncSheet && items.some((item) => item.person_name && item.is_sync_sheet !== false),
      sheetTimeoutMs: gasSyncTimeoutMs(env),
      sheetResponseKey: "sheet_syncs",
      onCommitted,
    });
  }

  return { submitParsedTxnToNeon, submitBatchTxnsToNeon };
}
