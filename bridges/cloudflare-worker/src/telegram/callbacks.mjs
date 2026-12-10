/**
 * Purpose: Render and apply reviewed Telegram ledger decisions.
 * Owns: Payment/delete previews, draft edit buttons (account, category, person, direction) and decision replies.
 * Dependencies: Injected approval service, finance reads, session store and Telegram client.
 * Invariants: Only an authenticated current, fingerprint-bound approval may reach a confirmed ledger write.
 */
import { approvalTools } from "./approvals.mjs";
import { PublicError, publicTelegramError } from "../core/errors.mjs";
import { formatDeleteResultMessage, extractWriteReceipts, formatCompactWriteSummary } from "./formatters.mjs";
import { buildDraftPreviewResult, approvalPrefixes, reviewedTransferText, approvalButtons } from "./drafts.mjs";
import { createDraftEnrichment } from "./draft_enrichment.mjs";

const DRAFT_EDIT_ACTIONS = new Set(["draft_pick_acc", "draft_acc", "draft_pick_cat", "draft_cat", "draft_pick_ppl", "draft_ppl",
  "draft_sub", "draft_typ", "draft_back"]);

export function createTelegramDecisions({ TG_APPROVAL, reads, loadTgSession, saveTgSession, sendTgText, editTgText, observer, config }) {
  const { applyDraftAction } = createDraftEnrichment({ reads });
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
      if (action === "bal_draft") {
        const row = await reads.getSnapshotBalance(env, pending.accountId);
        const rawBalance = pending.family ? row?.available_balance : row?.own_balance;
        if (rawBalance == null || !Number.isSafeInteger(Number(rawBalance)) || Number(rawBalance) !== pending.balance ||
            row.type !== pending.accountType || (row.parent_id || null) !== pending.parentId ||
            Boolean(Number(row.has_children)) !== pending.hasChildren) {
          throw new PublicError("Số dư đã thay đổi; hãy đối soát lại ảnh trước khi tạo nháp.");
        }
        if (pending.family && (pending.parentId || pending.hasChildren)) {
          throw new PublicError("Chênh lệch tổng family chưa xác định tài khoản gây lệch; hãy đối soát số dư riêng trước.");
        }
        if (row.parent_id && ["bank", "savings"].includes(row.type) && pending.gap < 0) {
          throw new PublicError("Với hũ sinh lời, hãy xem trước chuyển khoản về bank rồi nhập chi ngoài riêng.");
        }
        const catalog = await reads.getAgentCatalog(env);
        const candidates = (catalog.categories || [])
          .filter((category) => category.name && !/^(?:uncategorized|balance adjustment)$/i.test(category.name))
          .slice(0, 10);
        if (!candidates.length) throw new PublicError("Không tải được category; không thể tạo nháp.");
        const preview = buildDraftPreviewResult({
          draft: {
            account_name: row.account_name, amount: Math.abs(pending.gap),
            type: pending.gap > 0 ? "income" : "expense",
            notes: "Nháp đối soát ảnh: cần xác minh nguyên nhân",
          },
          pickKind: "category", candidates, needsAccountChoice: true,
          footer: "_⚠️ Chọn category và kiểm tra chứng từ; chưa ghi DB._",
        });
        preview.pendingAction.snapshotReview = {
          accountId: pending.accountId, accountType: pending.accountType, parentId: pending.parentId,
          hasChildren: pending.hasChildren, family: pending.family, balance: pending.balance,
        };
        const issued = await TG_APPROVAL.issue(env, chatId, preview.pendingAction);
        await TG_APPROVAL.replace(env, chatId, pending, issued);
        return await editTgText(env, chatId, msgId, preview.text, preview.replyMarkup);
      }
      if (action === "draft_copy") {
        const draft = pending.draft || {};
        const from = draft.account_name || pending.hints?.transferNumbers?.source || "<TK nguồn>";
        const to = draft.target_account_name || pending.hints?.transferNumbers?.target || "<TK nhận>";
        const command = `chuyển ${Math.round(Number(draft.amount || 0))} từ ${from} sang ${to}`;
        await sendTgText(env, chatId, `📋 *Lệnh sửa* (chạm giữ để sao chép):\n\`${command}\`\n\nCard vẫn còn, Live DB chưa thay đổi.`);
        return;
      }
      if (DRAFT_EDIT_ACTIONS.has(action)) {
        if (pending.reminderKey) throw new Error("Không thể đổi tài khoản trên thông báo thanh toán.");
        const next = await applyDraftAction(env, pending, action.slice("draft_".length), choice);
        const preview = buildDraftPreviewResult({
          draft: next.draft, pickKind: next.pickKind, candidates: next.candidates,
          accountCandidates: next.accountCandidates, hints: next.hints,
          needsAccountChoice: !next.draft.account_name || (next.draft.type === "transfer" && !next.draft.target_account_name),
          footer: "_⚡ Fast-Path (0 token)_",
        });
        if (pending.imageKey) preview.pendingAction.imageKey = pending.imageKey;
        if (pending.snapshotReview) preview.pendingAction.snapshotReview = pending.snapshotReview;
        const issued = await TG_APPROVAL.issue(env, chatId, preview.pendingAction);
        const text = reviewedTransferText(preview.text, issued);
        await TG_APPROVAL.replace(env, chatId, pending, issued);
        return await editTgText(env, chatId, msgId, text, preview.replyMarkup);
      }
      if (!action.endsWith("_ok")) throw new Error("Lựa chọn không hợp lệ.");
      const out = await TG_APPROVAL.confirm(env, chatId, pending);
      if (type === "prune_batch_sheet_rows") {
        return await editTgText(env, chatId, msgId, out?.status === "completed"
          ? `✅ Đã xóa ${out.removed_count} dòng Batch trong tab \`${out.target_tab || "Sheet"}\`.`
          : `⚠️ Không xác nhận được thao tác xóa dòng Batch (${out?.sheet_sync?.error || out?.status || "unknown"}). Kiểm tra Sheet; không tự chạy lại.`);
      }
      if (type === "delete_txn" && !pending.args.txn_ids) return await editTgText(env, chatId, msgId, formatDeleteResultMessage(out));
      if (pending.autopayCycleId && type === "update_txn") {
        let summary;
        try {
          const checked = out.autopay_recheck?.cycles?.find((row) => row.cycle?.id === pending.autopayCycleId);
          if (!checked) throw new PublicError("Không xác minh được cycle Auto-Pay sau ghi.");
          const item = checked.persistedItems.find((row) => row.card_account_id === pending.autopayAccountId);
          const projectedItem = checked.cluster?.cards.find((row) => row.card_account_id === pending.autopayAccountId);
          summary = [
            `• DB item: \`${item?.status || "unknown"}\` • cycle: \`${checked.cycle?.status || "unknown"}\``,
            `• Hiển thị item: \`${projectedItem?.item_status || "unknown"}\` • cycle: \`${checked.cluster?.status || "unknown"}\``,
          ].join("\n");
        } catch (error) {
          observer.failure({ route: "telegram", operation: "autopay_recheck", phase: "post_commit", error, startedAt });
          summary = "⚠️ Đã cập nhật giao dịch nhưng kiểm tra Auto-Pay thất bại; đối soát DB, không xác nhận lại giao dịch.";
        }
        return await editTgText(env, chatId, msgId,
          `✅ *Đã xác nhận Credit Pay:* \`${pending.args.txn_id}\`\n${summary}`);
      }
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
