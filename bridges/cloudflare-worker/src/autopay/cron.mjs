/**
 * Purpose: Orchestrate the scheduled Auto-Pay reminders.
 * Owns: Default Telegram chat resolution and the 08:00 (T-10 pre-condition, T-1/T-0 funding check) and 17:00
 * (T-0 auto-debit confirmation) stage selection.
 * Dependencies: Injected config accessors, primary query, writable-primary guard, Telegram send, cycle resolver and
 * cycle service; Auto-Pay Telegram formatters.
 * Invariants: Never writes ledger transactions; payment bookkeeping only happens after a reviewed Telegram decision.
 * Each sent reminder is followed by recording its stage; clusters already funded/skipped/completed get no 08:00
 * funding reminder and only batch_ready/funded_ready clusters due today get the 17:00 prompt.
 */
import { addDaysIso, getVnDateParts } from "./cycle_resolver.mjs";
import { format17hConfirmMessage, formatFundingCheckMessage, formatPreConditionMessage } from "./telegram.mjs";

export function createAutopayCron({ config, queryPrimary, assertPrimaryWritable, sendTgText, resolver, cycles, syncBatchSheet }) {
  async function resolveDefaultChatId(env) {
    const configuredChatId = config.telegramChatId(env);
    if (configuredChatId) return String(configuredChatId).trim();
    const rows = await queryPrimary(
      env,
      "SELECT chat_id FROM public.telegram_sessions ORDER BY updated_at DESC LIMIT 1",
    ).catch(() => []);
    return rows?.[0]?.chat_id ? String(rows[0].chat_id) : null;
  }

  /**
   * Hourly-cron entry for stage "08h" or "17h" (Vietnam time from `now`). Skips without a bot token or chat id.
   * Side effects: asserts the primary is writable, may INSERT missing cycle rows, sends Telegram reminders and updates
   * last_notified_stage. Not deduplicated by itself: the scheduler invokes each stage once per day.
   */
  async function runAutopayCron(env, { stage = "08h", now = new Date() } = {}) {
    if (!config.telegramBotToken(env)) return { status: "skipped", reason: "TELEGRAM_BOT_TOKEN missing" };
    const chatId = await resolveDefaultChatId(env);
    if (!chatId) return { status: "skipped", reason: "No Telegram chat_id found" };
    await assertPrimaryWritable(env);
    await cycles.ensureAutopayTables(env);

    const vn = getVnDateParts(now);
    const todayIso = vn.isoDate;
    const tomorrowIso = addDaysIso(todayIso, 1);
    const in10DaysIso = addDaysIso(todayIso, 10);
    const targetMonths = Array.from(new Set([
      todayIso.slice(0, 7),
      tomorrowIso.slice(0, 7),
      in10DaysIso.slice(0, 7),
    ]));
    const reconciledCycleIds = new Set();
    for (const month of targetMonths) {
      const result = await cycles.reconcileManualPayments(env, month);
      for (const cycleId of result.cycle_ids || []) reconciledCycleIds.add(cycleId);
    }
    if (typeof syncBatchSheet === "function") {
      for (const cycleId of reconciledCycleIds) {
        const rows = await cycles.getCycleRows(env, cycleId);
        const cycle = rows[0];
        if (cycle?.export_bank) await syncBatchSheet(env, cycle.cycle_month, { bank: cycle.export_bank, cycle_id: cycle.id });
      }
    }

    const allClusters = [];
    for (const m of targetMonths) {
      allClusters.push(...(await resolver.discoverCardClusters(env, m)));
    }

    const sent = [];
    for (const cluster of allClusters) {
      if (stage === "08h") {
        // Pre-condition T-10
        if (cluster.due_date === in10DaysIso && cluster.status === "missing_batch") {
          await cycles.ensureCycleRow(env, cluster);
          const msg = formatPreConditionMessage(cluster);
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          await cycles.recordNotifiedStage(env, cluster.cycle_id, "T-10");
          sent.push({ stage: "T-10", cluster: cluster.cluster_name, due_date: cluster.due_date });
          continue;
        }
        // Funding check T-1 & T-0
        const isTomorrow = cluster.due_date === tomorrowIso;
        const isToday = cluster.due_date === todayIso;
        if ((isTomorrow || isToday) && !["funded_ready", "skipped_zero", "completed"].includes(cluster.status)) {
          await cycles.ensureCycleRow(env, cluster);
          const msg = formatFundingCheckMessage(cluster, { isDueToday: isToday });
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          const stageTag = isToday ? "T-0_08H" : "T-1_08H";
          await cycles.recordNotifiedStage(env, cluster.cycle_id, stageTag);
          sent.push({ stage: stageTag, cluster: cluster.cluster_name, due_date: cluster.due_date });
        }
      } else if (stage === "17h") {
        if (cluster.due_date === todayIso && ["funded_ready", "batch_ready"].includes(cluster.status)) {
          await cycles.ensureCycleRow(env, cluster);
          const msg = format17hConfirmMessage(cluster);
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          await cycles.recordNotifiedStage(env, cluster.cycle_id, "T-0_17H");
          sent.push({ stage: "T-0_17H", cluster: cluster.cluster_name, due_date: cluster.due_date });
        }
      }
    }
    return { status: "ok", stage, today: todayIso, sent_count: sent.length, sent };
  }

  return { resolveDefaultChatId, runAutopayCron };
}
