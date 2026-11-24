/**
 * Purpose: Prepare a deterministic undo preview.
 * Owns: Latest-transaction lookup and reviewed delete preview.
 * Dependencies: Injected finance reads, ledger preview and approval renderer.
 * Invariants: This handler does not delete; a separately bound approval is required.
 */
import { fmtVnd } from "../formatters.mjs";
import { cascadePreviewText } from "../drafts.mjs";

export function createUndoFastPath({ reads, LEDGER, sendTgText, deleteButtons }) {
  return async function undoFastPath(env, chatId, cmd) {
    if (cmd === "undo") {
      const rows = await reads.getLatestTransaction(env);
      if (!rows.length) {
        await sendTgText(env, chatId, "⚠️ Không có giao dịch nào để hoàn tác.");
        return;
      }
      const preview = await LEDGER.previewUndo(env, rows[0]);
      const r = preview.backup;
      if (!r) throw new Error("Giao dịch không còn tồn tại.");
      await sendTgText(env, chatId, `↩️ *Hoàn tác giao dịch gần nhất?*\n• ID: \`${r.id}\`${cascadePreviewText(preview)}\n• TK: *${r.account_name || "-"}* • *${fmtVnd(r.amount)}* (${r.type})\n• Ghi chú: ${r.notes || "-"}`, await deleteButtons(env, chatId, preview));
    }

  };
}
