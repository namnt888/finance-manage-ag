/**
 * Purpose: Composition root for the card Auto-Pay domain.
 * Owns: Wiring the cluster resolver, cycle service, Telegram flow and cron into the createAutopayCycleTools facade
 * consumed by the Worker composition root and the scheduler.
 * Dependencies: Injected config accessors, primary query, SQL transaction executor, writable-primary guard,
 * payment-preview handoff and Telegram send/edit; autopay/* siblings.
 * Invariants: Exposes exactly get_card_autopay_cycles and upsert_card_autopay_batch with unchanged schemas; returns the
 * same facade shape as the pre-split module. Reviewed payments reach the ledger only through the injected preview.
 */
import { AUTOPAY_TOOL_DEFINITIONS } from "./schemas.mjs";
import { createCycleResolver } from "./cycle_resolver.mjs";
import { createCycleService } from "./cycle_service.mjs";
import { createAutopayTelegram } from "./telegram.mjs";
import { createAutopayCron } from "./cron.mjs";

export { getVnDateParts, roundUpTopup } from "./cycle_resolver.mjs";

/**
 * Builds the Auto-Pay facade. Handlers: get_card_autopay_cycles is read-only; upsert_card_autopay_batch previews unless
 * confirm === true. runAutopayCron(env, { stage: "08h" | "17h", now }) sends reminders; handleAutopayCallback /
 * handleAutopayTextInput drive the Telegram flow; previewPayment receives autopay_exec and owns the reviewed write.
 */
export function createAutopayCycleTools({
  config,
  queryPrimary,
  executeSqlTransaction,
  assertPrimaryWritable,
  previewPayment,
  previewCreditPay,
  syncBatchSheet,
  sendTgText,
  editTgText,
  notifyDiscordAlert = null,
}) {
  const resolver = createCycleResolver({ queryPrimary });
  const cycles = createCycleService({ queryPrimary, executeSqlTransaction, assertPrimaryWritable, resolver });
  const telegram = createAutopayTelegram({ resolver, cycles, previewPayment, previewCreditPay, syncBatchSheet, sendTgText, editTgText });
  const cron = createAutopayCron({ config, queryPrimary, assertPrimaryWritable, sendTgText, resolver, cycles, syncBatchSheet, notifyDiscordAlert });

  async function recheckConfirmedTransaction(env, txnId) {
    const result = await cycles.recheckConfirmedTransaction(env, txnId);
    for (const entry of result.cycles || []) {
      const cycle = entry.cycle;
      if (!cycle?.export_bank || !cycle?.cycle_month || !cycle?.id || typeof syncBatchSheet !== "function") {
        entry.sheet_sync = { status: "skipped", reason: "Auto-Pay Sheet sync is not configured" };
        continue;
      }
      try {
        entry.sheet_sync = await syncBatchSheet(env, cycle.cycle_month, { bank: cycle.export_bank, cycle_id: cycle.id });
      } catch {
        entry.sheet_sync = { status: "error", error: "GAS_BATCH_SYNC_FAILED" };
      }
    }
    return result;
  }

  return {
    tools: AUTOPAY_TOOL_DEFINITIONS,
    handlers: {
      get_card_autopay_cycles: (env, args) => cycles.handleGetCycles(env, args),
      upsert_card_autopay_batch: (env, args) => cycles.handleUpsertBatch(env, args),
    },
    runAutopayCron: cron.runAutopayCron,
    handleAutopayCallback: telegram.handleAutopayCallback,
    handleAutopayTextInput: telegram.handleAutopayTextInput,
    formatAutopayOverviewCard: telegram.formatAutopayOverviewCard,
    formatAutopayOverviewText: telegram.formatAutopayOverviewText,
    discoverCardClusters: resolver.discoverCardClusters,
    recheckConfirmedPayment: cycles.recheckConfirmedPayment,
    recheckConfirmedTransaction,
  };
}
