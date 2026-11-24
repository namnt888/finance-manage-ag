/**
 * Purpose: Render and apply reviewed Telegram ledger decisions.
 * Owns: Payment/delete previews, account-picker rotation and decision replies.
 * Dependencies: Injected approval service, finance reads, session store and Telegram client.
 * Invariants: Only an authenticated current, fingerprint-bound approval may reach a confirmed ledger write.
 */
import { approvalTools } from "./approvals.mjs";
import { publicTelegramError } from "../core/errors.mjs";
import { formatDeleteResultMessage, extractWriteReceipts, formatCompactWriteSummary } from "./formatters.mjs";
import { buildDraftPreviewResult, approvalPrefixes, reviewedTransferText, approvalButtons } from "./drafts.mjs";

export function createTelegramDecisions({ TG_APPROVAL, reads, loadTgSession, saveTgSession, editTgText, observer, config }) {
  async function showPaymentDecision(env, chatId, msgId, summary, action) {
    const text = `🧾 Xem trước (chưa ghi sổ):\n${summary}\nXác nhận trong 5 phút.`;
    if (text.length > 3800) throw new Error("Bản xem trước vượt giới hạn Telegram.");
    const pending = await TG_APPROVAL.issue(env, chatId, action);
    await saveTgSession(env, chatId, (await loadTgSession(env, chatId)).history, pending);
    return editTgText(env, chatId, msgId, text, approvalButtons(action.payment ? "batch" : "draft", pending.id, "✅ Xác nhận ghi sổ"));
  }

  async function deleteButtons(env, chatId, reviewed, history) {
    const pending = await TG_APPROVAL.issue(env, chatId, { type: "delete_txn", args: { txn_id: reviewed.backup.id }, reviewed });
    await saveTgSession(env, chatId, history ?? (await loadTgSession(env, chatId)).history, pending);
    return approvalButtons("del", pending.id, "✅ Xác nhận xoá");
  }

  async function applyTelegramDecision(env, chatId, msgId, data) {
    const startedAt = performance.now();
    try {
      const [action, id, choice] = data.split(":");
      const type = approvalPrefixes[action.split("_")[0]];
      const pending = await TG_APPROVAL.inspect(env, chatId, id, type);
      if (action.endsWith("_cancel")) {
        await TG_APPROVAL.replace(env, chatId, pending);
        return await editTgText(env, chatId, msgId, "❎ Đã huỷ thao tác. DB không thay đổi.");
      }
      if (action === "draft_pick_acc" || action === "draft_acc") {
        if (pending.reminderKey) throw new Error("Không thể đổi tài khoản trên thông báo thanh toán.");
        const choosing = action === "draft_pick_acc";
        const selected = pending.candidates?.[choice];
        if (!choosing && (!pending.awaitingAccountChoice || !/^\d+$/.test(choice) || !selected?.name)) throw new Error("Lựa chọn tài khoản không hợp lệ.");
        const candidates = choosing ? await reads.listAccountCandidates(env) : [];
        if (choosing && !candidates.length) throw new Error("Không tải được danh sách tài khoản.");
        const preview = buildDraftPreviewResult({
          draft: choosing ? pending.draft : { ...pending.draft, account_name: selected.name },
          needsAccountChoice: choosing, candidates, footer: "_⚡ Fast-Path (0 token)_",
        });
        const next = await TG_APPROVAL.issue(env, chatId, preview.pendingAction);
        const text = reviewedTransferText(preview.text, next);
        await TG_APPROVAL.replace(env, chatId, pending, next);
        return await editTgText(env, chatId, msgId, text, preview.replyMarkup);
      }
      if (!action.endsWith("_ok")) throw new Error("Lựa chọn không hợp lệ.");
      const out = await TG_APPROVAL.confirm(env, chatId, pending);
      if (type === "delete_txn" && !pending.args.txn_ids) return await editTgText(env, chatId, msgId, formatDeleteResultMessage(out));
      const receipts = extractWriteReceipts(approvalTools[type], pending.draft || pending.args, out);
      const reply = receipts.length ? `${formatCompactWriteSummary(receipts)}\n\n_⚡ Fast-Path (0 token • Đã xác nhận)_`
        : `Kết quả:\n\`\`\`json\n${JSON.stringify(out).slice(0, 1200)}\n\`\`\``;
      const receipt = receipts[0]?.id;
      return await editTgText(env, chatId, msgId, reply, receipt ? { inline_keyboard: [[
        { text: "📋 Xem thêm logs", callback_data: `show_log:${receipt}` }, { text: "↩️ Hoàn tác", callback_data: `undo_ask:${receipt}` },
      ]] } : null);
    } catch (error) {
      observer.failure({ route: "telegram", operation: "telegram_callback", phase: "callback", error, startedAt });
      await editTgText(env, chatId, msgId, `⚠️ ${publicTelegramError(error, config.sensitiveValues(env))}`);
    }
  }
  return { showPaymentDecision, deleteButtons, applyTelegramDecision };
}
