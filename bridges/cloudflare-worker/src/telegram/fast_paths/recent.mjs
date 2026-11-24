/**
 * Purpose: Handle deterministic debt and recent-transaction commands.
 * Owns: Compact debt and recent activity replies.
 * Dependencies: Injected finance read service and Telegram client.
 * Invariants: No provider or financial write; displayed amounts are supplied by the database.
 */
import { fmtVnd } from "../formatters.mjs";

export function createRecentFastPath({ reads, sendTgText }) {
  return async function recentFastPath(env, chatId, cmd, arg, t0) {
    if (cmd === "debts" || cmd === "no") {
      const rows = await reads.getOpenDebts(env, arg);
      if (!rows.length) {
        await sendTgText(env, chatId, `✅ Không có công nợ nào đang mở${arg ? ` cho \`${arg}\`` : ""}.`);
        return;
      }
      const lines = rows.map((r) => `🧾 *${r.person_name} (${r.debt_cycle_tag})*\n• Gốc: ${fmtVnd(r.total_original)} | CB: ${fmtVnd(r.total_cashback)} | Final: ${fmtVnd(r.total_final_price)}\n• Đã trả: ${fmtVnd(r.total_repaid)} | *Còn lại: ${fmtVnd(r.net_debt)}*`);
      await sendTgText(env, chatId, `${lines.join("\n\n")}\n\n_⚡ Fast-Path (0 token • ${Date.now() - t0}ms)_`);
      return;
    }

    if (cmd === "today" || cmd === "recent") {
      const rows = await reads.getRecentTransactions(env);
      const lines = rows.map((r) => `• \`${r.dt}\` *${r.account_name || "-"}*: *${fmtVnd(r.amount)}* (${r.type}) — ${r.notes || "-"}\n  \`${r.id}\``);
      await sendTgText(env, chatId, `🕒 *5 giao dịch gần nhất:*\n${lines.join("\n")}\n\n_⚡ Fast-Path (0 token • ${Date.now() - t0}ms)_`);
      return;
    }

  };
}
