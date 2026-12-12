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
import { buildAutopayAlertEmbed, sendDiscordAutopayAlert } from "../discord/alerts.mjs";

export function createAutopayCron({
  config,
  queryPrimary,
  assertPrimaryWritable,
  sendTgText,
  resolver,
  cycles,
  syncBatchSheet,
  discordClient = null,
}) {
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
   * last_notified_stage. Optionally mirrors T-3, T-1, T-0 deadline alerts to Discord #autopay-alerts (non-blocking).
   */
  async function runAutopayCron(env, { stage = "08h", now = new Date() } = {}) {
    if (!config.telegramBotToken(env)) return { status: "skipped", reason: "TELEGRAM_BOT_TOKEN missing" };
    const chatId = await resolveDefaultChatId(env);
    if (!chatId) return { status: "skipped", reason: "No Telegram chat_id found" };
    await assertPrimaryWritable(env);
    await cycles.ensureAutopayTables(env);

    const discordMirrorEnabled = Boolean(
      String(env?.DISCORD_CHANNEL_ALERTS_ID || "").trim()
      && String(env?.DISCORD_BOT_TOKEN || "").trim(),
    );

    const vn = getVnDateParts(now);
    const todayIso = vn.isoDate;
    const tomorrowIso = addDaysIso(todayIso, 1);
    const in3DaysIso = addDaysIso(todayIso, 3);
    const in10DaysIso = addDaysIso(todayIso, 10);
    const targetMonths = Array.from(new Set([
      todayIso.slice(0, 7),
      tomorrowIso.slice(0, 7),
      in10DaysIso.slice(0, 7),
    ]));
    const allClusters = [];
    for (const m of targetMonths) {
      allClusters.push(...(await resolver.discoverCardClusters(env, m)));
    }

    const sent = [];
    const discordAlerts = [];

    async function mirrorDiscordAlert(cluster, stageTag) {
      if (!discordMirrorEnabled) return;
      try {
        const sourceBalance = {
          account_name: cluster.source_bank_name,
          own_balance: cluster.bank_own_balance,
          yield_balance: cluster.bank_yield_balance,
          available_balance: cluster.bank_available_balance,
          image_url: cluster.source_bank_image_url || cluster.bank_logo_url || null,
        };
        const embed = buildAutopayAlertEmbed({ ...cluster, stage: stageTag }, sourceBalance, { stage: stageTag });
        const delivery = await sendDiscordAutopayAlert(env, discordClient, embed);
        discordAlerts.push({
          stage: stageTag,
          cluster: cluster.cluster_name,
          due_date: cluster.due_date,
          ...delivery,
        });
      } catch (err) {
        discordAlerts.push({
          stage: stageTag,
          cluster: cluster.cluster_name,
          due_date: cluster.due_date,
          status: "failed",
          error: err?.publicMessage || err?.message || "Discord alert mirror failed",
        });
      }
    }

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
        // Discord early deadline reminder T-3 (non-blocking, does not alter Telegram schedule)
        if (discordMirrorEnabled
            && cluster.due_date === in3DaysIso
            && !["funded_ready", "skipped_zero", "completed", "archived"].includes(cluster.status)) {
          await mirrorDiscordAlert(cluster, "T-3");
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
          await mirrorDiscordAlert(cluster, isToday ? "T-0" : "T-1");
        }
      } else if (stage === "17h") {
        if (cluster.due_date === todayIso && ["funded_ready", "batch_ready"].includes(cluster.status)) {
          await cycles.ensureCycleRow(env, cluster);
          const msg = format17hConfirmMessage(cluster);
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          await cycles.recordNotifiedStage(env, cluster.cycle_id, "T-0_17H");
          sent.push({ stage: "T-0_17H", cluster: cluster.cluster_name, due_date: cluster.due_date });
          await mirrorDiscordAlert(cluster, "T-0_17H");
        }
      }
    }

    const summary = { status: "ok", stage, today: todayIso, sent_count: sent.length, sent };
    if (discordMirrorEnabled) {
      summary.discord_sent_count = discordAlerts.filter((entry) => entry.status === "sent").length;
      summary.discord_alerts = discordAlerts;
    }
    return summary;
  }

  return { resolveDefaultChatId, runAutopayCron };
}
