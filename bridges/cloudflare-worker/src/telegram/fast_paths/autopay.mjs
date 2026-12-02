/**
 * Purpose: Handle deterministic Auto-Pay and batch commands.
 * Owns: Cycle selection and overview replies.
 * Dependencies: Injected Auto-Pay service, date helper and Telegram client.
 * Invariants: No AI provider or payment write is invoked by a slash command.
 */
export function createAutopayFastPath({ AUTOPAY_CYCLE, getVnDateParts, sendTgText }) {
  return async function autopayFastPath(env, chatId, cmd, arg, t0, { requireClusterMatch = false } = {}) {
    if (cmd === "autopay") {
      const cycleMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : undefined;
      const overview = await AUTOPAY_CYCLE.formatAutopayOverviewCard(env, cycleMonth);
      await sendTgText(env, chatId, `${overview.text}\n\n_⚡ Fast-Path (0 token • ${Date.now() - t0}ms)_`, overview.replyMarkup);
      return;
    }
    if (cmd === "batch") {
      const batchArg = String(arg || "").trim();
      const cycleMonth = batchArg.match(/(?:^|\s)(\d{4}-\d{2})(?:\s|$)/)?.[1] || null;
      const clusterFilter = batchArg
        .replace(cycleMonth ? new RegExp(`(?:^|\\s)${cycleMonth}(?:\\s|$)`) : /$^/, " ")
        .replace(/\b(?:MBB|VIB)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      const overview = await AUTOPAY_CYCLE.formatAutopayOverviewCard(env, cycleMonth, {
        clusterFilter,
        fromDueDate: getVnDateParts().isoDate,
        rejectUnknown: requireClusterMatch,
      });
      if (overview === false) return false;
      await sendTgText(
        env,
        chatId,
        `${overview.text}\n\n_⚡ Auto-Pay Batch Fast-Path (0 token • ${Date.now() - t0}ms)_`,
        overview.replyMarkup,
      );
      return;
    }

  };
}
