/**
 * Purpose: Dispatch deterministic slash and natural recent commands.
 * Owns: Command recognition, async scheduling and compact failure replies.
 * Dependencies: Injected fast paths and Telegram client.
 * Invariants: Recognized commands never enter an AI provider; only undo preview can issue an approval.
 */
import { createAutopayFastPath } from "./autopay.mjs";
import { publicTelegramError } from "../../core/errors.mjs";
import { createRecentFastPath } from "./recent.mjs";
import { createUndoFastPath } from "./undo.mjs";

export function createTelegramFastPaths({ AUTOPAY_CYCLE, getVnDateParts, sendTgText,
  handleTelegramBalanceFastPath, reads, LEDGER, deleteButtons, observer, config }) {
  const autopayFastPath = createAutopayFastPath({ AUTOPAY_CYCLE, getVnDateParts, sendTgText });
  const recentFastPath = createRecentFastPath({ reads, sendTgText });
  const undoFastPath = createUndoFastPath({ reads, LEDGER, sendTgText, deleteButtons });
  return async function handleTelegramFastPaths(env, chatId, text, ctx) {
    const naturalRecent = /^(?:cho\s+(?:tui|tôi|mình)\s+)?(?:xem\s+)?(?:các\s+)?(?:txn|giao\s*d[iị]ch)\s+(?:vừa\s+(?:submit|nhập|tạo|lưu|ghi)|gần\s+(?:nhất|đây)|mới\s+nhất)\s*[?!.]*$/i.test(text);
    const slashMatch = naturalRecent
      ? ["/today", "today", ""]
      : text.match(/^\/(balance|sodu|trace|debts|no|today|recent|undo|autopay|batch)(?:\s+(.+))?$/i);

    if (!slashMatch) return false;
    const cmd = slashMatch[1].toLowerCase();
    const arg = (slashMatch[2] || "").trim();
    const fastWork = (async () => {
      const t0 = Date.now();
      const startedAt = performance.now();
      try {
        if (cmd === "autopay" || cmd === "batch") return await autopayFastPath(env, chatId, cmd, arg, t0);
        if (cmd === "balance" || cmd === "sodu" || cmd === "trace") {
          const query = cmd === "trace" ? `trace ${arg}` : (arg ? `số dư ${arg}` : "số dư");
          const balanceReply = await handleTelegramBalanceFastPath(
            env,
            query,
            t0,
          );
          await sendTgText(
            env,
            chatId,
            balanceReply?.text || "💬 Bạn muốn xem tài khoản hoặc thẻ nào?",
            balanceReply?.replyMarkup || null,
          );
          return;
        }

        if (["debts", "no", "today", "recent"].includes(cmd)) return await recentFastPath(env, chatId, cmd, arg, t0);
        if (cmd === "undo") return await undoFastPath(env, chatId, cmd);
      } catch (err) {
        observer.failure({ route: "telegram", operation: "telegram_fast_path", phase: "fast_path", error: err, startedAt });
        await sendTgText(env, chatId, `⚠️ Lỗi Fast-Path: ${publicTelegramError(err, config.sensitiveValues(env))}`);
      }
    })();
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(fastWork);
    else await fastWork;
    return true;
  };
}
