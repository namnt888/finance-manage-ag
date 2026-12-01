/**
 * Purpose: Compare a balance-only image with the selected account's primary database balance.
 * Owns: Strict account/scope resolution, deterministic diff and bounded read-only evidence.
 * Dependencies: Injected finance reads and pure formatting.
 * Invariants: A snapshot never creates a ledger plan or guesses between own and family balances.
 */
import { foldVietnameseText } from "../core/text.mjs";
import { fmtVnd } from "./formatters.mjs";
import { escapeTelegramMarkdown } from "./draft_rules.mjs";

const unknown = (text) => ({ text: `⚠️ ${text}\nLive DB không thay đổi.`, pendingAction: null, replyMarkup: null });
const number = (value) => {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
  if (typeof value === "string" && !/^-?\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

export async function reconcileBalanceSnapshot(env, { parsed, catalog, text, reads }) {
  const shown = number(parsed.balance_after);
  if (shown === null) return unknown("Không đọc được số dư hợp lệ từ ảnh; hãy gửi lại ảnh rõ hơn.");
  const confidence = Number(parsed.confidence);
  if (!Number.isFinite(confidence) || confidence < 0.7 || confidence > 1) return unknown("Chưa đủ chắc chắn về ảnh hoặc tài khoản; hãy gửi lại ảnh rõ hơn kèm tên tài khoản.");
  const accounts = catalog?.accounts || [];
  const byId = parsed.matched_account_id ? accounts.filter((a) => String(a.id) === String(parsed.matched_account_id)) : [];
  const byName = parsed.account_name ? accounts.filter((a) => foldVietnameseText(a.name) === foldVietnameseText(parsed.account_name)) : [];
  if (byId.length > 1 || byName.length > 1 || (byId.length && byName.length && byId[0].id !== byName[0].id)) {
    return unknown("Tài khoản trong ảnh chưa xác định duy nhất; hãy gửi tên đầy đủ.");
  }
  const account = byId[0] || byName[0];
  if (!account || (parsed.matched_account_id && !byId.length) || (parsed.account_name && !byName.length)) {
    return unknown("Không tìm thấy tài khoản chính xác trong Live DB; hãy gửi tên đầy đủ.");
  }
  const row = await reads.getSnapshotBalance(env, account.id);
  if (!row) return unknown("Không tải được số dư tài khoản từ Live DB.");
  const own = number(row.own_balance), available = number(row.available_balance);
  if (own === null || available === null) return unknown("Live DB chưa có đủ số dư để đối soát.");
  const words = foldVietnameseText(text || "");
  const ownRequested = /\b(rieng|chi rieng|so du hu)\b/.test(words);
  const familyRequested = /\b(tong|ca hu|gom hu|bao gom hu|kha dung)\b/.test(words);
  if (ownRequested && familyRequested) return unknown("Hãy chọn một phạm vi số dư: riêng hoặc tổng gồm hũ.");
  if (row.type === "credit_card" && ownRequested) return unknown("Ảnh thẻ cần số dư khả dụng của hạn mức chung; hãy xác nhận phạm vi này.");
  const hasFamily = Boolean(row.parent_id || Number(row.has_children));
  if (row.type !== "credit_card" && hasFamily && own !== available && !ownRequested && !familyRequested) {
    return unknown(`Số dư riêng ${fmtVnd(own)} khác tổng gồm hũ ${fmtVnd(available)}. Gửi lại ảnh kèm “riêng” hoặc “tổng gồm hũ”.`);
  }
  const family = row.type === "credit_card" || familyRequested;
  const balance = family ? available : own;
  const gap = shown - balance;
  if (!Number.isSafeInteger(gap)) return unknown("Chênh lệch vượt giới hạn tính toán an toàn.");
  const scope = row.type === "credit_card" ? "khả dụng thẻ" : family ? "tổng gồm hũ" : "số dư riêng";
  const lines = [
    `${gap === 0 ? "✅ *Khớp" : "⚠️ *Lệch"} số dư* — ${escapeTelegramMarkdown(row.account_name)}`,
    `• Phạm vi: ${scope}`,
    `• Ảnh: *${fmtVnd(shown)}* · Live DB: *${fmtVnd(balance)}*`,
    `• Ảnh − DB: *${fmtVnd(gap)}*`,
  ];
  if (!gap) return { text: `${lines.join("\n")}\n_Live DB không thay đổi._`, pendingAction: null, replyMarkup: null };
  const evidence = await reads.getSnapshotEvidence(env, {
    accountId: row.account_id, rootId: row.parent_id || row.account_id, accountType: row.type, family, gap,
  });
  const summarize = (items) => items.map((item) =>
    `${String(item.occurred_at || "").slice(0, 10)} ${item.type === "income" ? "+" : "−"}${fmtVnd(item.amount)} (${escapeTelegramMarkdown(item.account_name)})`).join("; ");
  lines.push(`• Checkpoint: ${evidence.checkpointAt ? String(evidence.checkpointAt).slice(0, 10) : "chưa có"}`);
  if (evidence.recent.length) lines.push(`• Gần nhất${evidence.checkpointAt ? " sau checkpoint" : ""}: ${summarize(evidence.recent)}`);
  if (evidence.pending.length) lines.push(`• Pending: ${summarize(evidence.pending)}`);
  if (evidence.matching.length) lines.push(`• Cùng số tiền trong 7 ngày: ${summarize(evidence.matching)}`);
  lines.push("_Chưa xác định nguyên nhân; kiểm tra cashback, phí hoặc lãi chưa ghi. Live DB không thay đổi._");
  const id = crypto.randomUUID();
  return {
    text: lines.join("\n"),
    pendingAction: { type: "balance_snapshot", id, accountId: row.account_id, accountType: row.type,
      parentId: row.parent_id || null, hasChildren: Boolean(Number(row.has_children)), shown, balance, gap, family },
    replyMarkup: { inline_keyboard: [[{ text: "📝 Tạo nháp giao dịch bù", callback_data: `bal_draft:${id}` }]] },
  };
}
