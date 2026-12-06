/**
 * Purpose: Prepare a reviewed Telegram Credit Pay confirmation.
 * Owns: Preview receipt and approval prompt.
 * Dependencies: Injected ledger, session, approval and Telegram services.
 * Invariants: Preview does not mutate the ledger.
 */
import { approvalButtons } from "./drafts.mjs";
import { escapeTelegramMarkdown } from "./draft_rules.mjs";
import { fmtVnd } from "./formatters.mjs";

export function createAutopayPreview({ ledger, approvals, validate, saveTgSession, editTgText }) {
  return async (env, chatId, msgId, cycleId, candidate, evidence, history) => {
    const args = { txn_id: candidate.id, changes: { settlement_stage: "confirmed_paid", settlement_ref: evidence } };
    await validate(env, "update_finance_transaction", args);
    const reviewed = await ledger.previewUpdate(env, args);
    const pending = await approvals.issue(env, chatId, {
      type: "update_txn", args, reviewed, autopayCycleId: cycleId, autopayAccountId: candidate.account_id,
    });
    await saveTgSession(env, chatId, history, pending);
    const text = [
      "🧾 *Preview xác nhận thanh toán — chưa ghi DB*",
      `• UUID: \`${candidate.id}\``,
      `• Thẻ: ${escapeTelegramMarkdown(candidate.card_name)} • ${fmtVnd(candidate.amount)}`,
      `• Trạng thái: \`${candidate.settlement_stage || "none"}\` → \`confirmed_paid\``,
      `• Chứng từ: ${escapeTelegramMarkdown(evidence)}`,
      "Kiểm tra chứng từ và bấm xác nhận trong 5 phút.",
    ].join("\n");
    return editTgText(env, chatId, msgId, text, approvalButtons("upd", pending.id, "✅ Xác nhận đã thanh toán"));
  };
}
