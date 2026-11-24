/**
 * Purpose: Build and render Telegram transaction preview drafts.
 * Owns: Draft guardrails, account picker, approval buttons and cascade preview text.
 * Dependencies: Pure text normalization and Telegram amount formatting.
 * Invariants: A draft is not approval; generated callback IDs are bound by the approval service.
 */
import { foldVietnameseText } from "../core/text.mjs";
import { fmtVnd } from "./formatters.mjs";

function userTextMentionsDate(text = "") {
  const s = String(text || "").toLowerCase();
  return /\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b|\b20\d{2}-\d{1,2}-\d{1,2}\b|hôm\s*qua|hôm\s*kia|yesterday|ngày\s+\d{1,2}/i.test(s);
}

function buildAccountPickerKeyboard(candidates, id) {
  const rows = [];
  for (let i = 0; i < candidates.length; i += 2) {
    const row = [];
    for (const offset of [0, 1]) {
      const c = candidates[i + offset];
      if (!c) break;
      const icon = c.type === "credit_card" ? "💳" : "🏦";
      row.push({ text: `${icon} ${c.name}`.slice(0, 32), callback_data: `draft_acc:${id}:${i + offset}` });
    }
    if (row.length) rows.push(row);
  }
  rows.push([{ text: "❌ Huỷ", callback_data: `draft_cancel:${id}` }]);
  return { inline_keyboard: rows };
}

export function sanitizeTelegramTxnDraft(rawArgs = {}, { userText = "", hasImage = false, accounts = [], people = [], aliases = [] } = {}) {
  const draft = { ...rawArgs };
  const normText = foldVietnameseText(userText);

  // Guardrail 1: Never allow AI to hallucinate historical dates when user didn't mention a date
  if (!hasImage && !userTextMentionsDate(userText)) {
    delete draft.occurred_at;
  }

  // Guardrail 2: Never allow AI to attach person_name if not mentioned in user text (or alias)
  if (!hasImage && draft.person_name) {
    const wanted = foldVietnameseText(draft.person_name);
    const matchedPerson = people.find((p) =>
      foldVietnameseText(p.name) === wanted || foldVietnameseText(p.label || "") === wanted
    );
    const personTokens = matchedPerson
      ? [matchedPerson.name, matchedPerson.label].filter(Boolean).map((x) => foldVietnameseText(x))
      : [wanted];
    const aliasMatched = aliases.some((a) =>
      a.target_type === "person"
      && foldVietnameseText(a.target_name) === wanted
      && normText.includes(foldVietnameseText(a.alias))
    );
    const mentioned = aliasMatched || personTokens.some((tok) => tok && normText.includes(tok));
    if (!mentioned) {
      delete draft.person_name;
      if (draft.subtype === "lent") delete draft.subtype;
    }
  }

  // Guardrail 3: Detect ambiguous account or suspicious "Tiền mặt" fallback
  const chosenAcc = accounts.find((a) => foldVietnameseText(a.name) === foldVietnameseText(draft.account_name || ""));
  const mentionsCardOrBank = /\b(the|thẻ|card|max|vib|vcb|vpbank|vp|shinhan|sh|msb|acb|mbb|mb|tcb|tech|sacom|bidv|hdbank|ck|chuyen khoan|bank)\b/i.test(normText);
  const suspiciousCash = (!chosenAcc || chosenAcc.type === "cash") && mentionsCardOrBank;

  // Find candidate accounts matching keywords from user text
  const words = normText.split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !["vnd", "k", "tr", "tien", "mua", "the", "card", "shopee", "lazada", "tiki"].includes(w));
  const keywordMatches = accounts.filter((a) => {
    const fn = foldVietnameseText(a.name);
    return words.some((w) => fn.includes(w));
  });

  const exactInText = accounts.some((a) => normText.includes(foldVietnameseText(a.name)));
  const ambiguousMatches = !exactInText && keywordMatches.length > 1;
  const needsAccountChoice = !chosenAcc || suspiciousCash || ambiguousMatches;

  let candidates = [];
  if (needsAccountChoice) {
    candidates = (keywordMatches.length ? keywordMatches : accounts.filter((a) => a.type === "credit_card" || a.type === "bank")).slice(0, 8);
  }

  return { draft, chosenAcc, needsAccountChoice, suspiciousCash, candidates };
}

export function buildDraftPreviewResult({ draft, needsAccountChoice, candidates, footer, id = crypto.randomUUID() }) {
  const amt = fmtVnd(draft.amount || 0);
  const typeLabel = draft.type || "expense";
  const catLabel = draft.category_name || "Uncategorized";
  const dateLabel = draft.occurred_at ? String(draft.occurred_at).slice(0, 10) : "Hôm nay (VN)";
  const personLine = draft.person_name ? `\n• Người: *${draft.person_name}*` : "";
  const noteLine = draft.notes ? `\n• Ghi chú: ${draft.notes}` : "";

  if (needsAccountChoice) {
    const text = [
      `❓ *Xác nhận tài khoản/thẻ cho giao dịch:*`,
      `• Số tiền: *${amt}* (${typeLabel})`,
      `• Category: *${catLabel}* • Ngày: *${dateLabel}*${personLine}${noteLine}`,
      ``,
      `👇 Chọn đúng thẻ/tài khoản bên dưới hoặc Huỷ:`,
      footer ? `\n${footer}` : "",
    ].filter(Boolean).join("\n");
    return {
      text,
      pendingAction: { type: "submit_draft", id, awaitingAccountChoice: true, draft, candidates: candidates.map((c) => ({ name: c.name, type: c.type })) },
      replyMarkup: buildAccountPickerKeyboard(candidates, id),
    };
  }

  const text = [
    `🧾 *Xác nhận ghi giao dịch (Draft):*`,
    `• Số tiền: *${amt}* (${typeLabel})`,
    `• Thẻ/TK: *${draft.account_name || "-"}*`,
    `• Category: *${catLabel}* • Ngày: *${dateLabel}*${personLine}${noteLine}`,
    footer ? `\n${footer}` : "",
  ].filter(Boolean).join("\n");
  return {
    text,
    pendingAction: { type: "submit_draft", id, awaitingAccountChoice: false, draft, candidates: [] },
    replyMarkup: {
      inline_keyboard: [
        [
          { text: "✅ Ghi DB", callback_data: `draft_ok:${id}` },
          { text: "🔄 Chọn TK khác", callback_data: `draft_pick_acc:${id}` },
        ],
        [
          { text: "❌ Huỷ", callback_data: `draft_cancel:${id}` },
        ],
      ],
    },
  };
}

export const approvalPrefixes = { draft: "submit_draft", upd: "update_txn", del: "delete_txn", batch: "submit_batch" };
export function reviewedTransferText(text, approval) {
  const routes = (approval.plans ?? [approval.plan]).flatMap((plan) => plan?.result.type === "transfer"
    ? [`${fmtVnd(plan.result.amount)}: ${plan.result.executed_account} → ${plan.result.target_account_name}`] : []);
  const result = routes.length ? `${text}\n\nChuyển khoản sẽ ghi:\n${routes.join("\n")}` : text;
  if (result.length > 3800) throw new Error("Bản xem trước quá dài. Hãy chia nhỏ yêu cầu.");
  return result;
}
export function approvalButtons(prefix, id, label) {
  return { inline_keyboard: [[{ text: label, callback_data: `${prefix}_ok:${id}` }, { text: "❌ Huỷ", callback_data: `${prefix}_cancel:${id}` }]] };
}

export function cascadePreviewText(preview) {
  return preview.cascade_deleted_ids?.length ? `\n• ID xoá kèm: ${preview.cascade_deleted_ids.map((id) => `\`${id}\``).join(", ")}` : "";
}
