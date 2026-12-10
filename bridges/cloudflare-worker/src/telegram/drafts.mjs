/**
 * Purpose: Build and render Telegram transaction preview drafts.
 * Owns: Draft guardrails, the draft card, its pickers and approval buttons, and cascade preview text.
 * Dependencies: Pure text normalization, Telegram amount formatting and Markdown escaping.
 * Invariants: A draft is not approval; generated callback IDs are bound by the approval service.
 */
import { foldVietnameseText } from "../core/text.mjs";
import { fmtVnd } from "./formatters.mjs";
import { escapeTelegramMarkdown } from "./draft_rules.mjs";

function userTextMentionsDate(text = "") {
  const s = String(text || "").toLowerCase();
  return /\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b|\b20\d{2}-\d{1,2}-\d{1,2}\b|hôm\s*qua|hôm\s*kia|yesterday|ngày\s+\d{1,2}/i.test(s);
}

/** Legacy Markdown allows no escapes inside bold, so specials are dropped from bold values. */
const bold = (value) => `*${String(value ?? "").replace(/[*_`[]/g, "")}*`;
const TYPE_LABEL = { expense: "chi", income: "thu", transfer: "chuyển khoản" };
const CATEGORY_SOURCE = { history: "theo lịch sử", ai: "AI gợi ý", rule: "theo quy tắc", user: "bạn chọn" };

function pickerRows(candidates, id, action, label) {
  const rows = [];
  for (let i = 0; i < candidates.length; i += 2) {
    const row = [];
    for (const offset of [0, 1]) {
      const candidate = candidates[i + offset];
      if (!candidate) break;
      row.push({ text: label(candidate).slice(0, 32), callback_data: `draft_${action}:${id}:${i + offset}` });
    }
    if (row.length) rows.push(row);
  }
  return rows;
}

const accountLabel = (account) => `${account.matched ? "⭐" : account.type === "credit_card" ? "💳" : "🏦"} ${account.name}`;
const cancelRow = (id) => [{ text: "❌ Huỷ", callback_data: `draft_cancel:${id}` }];
const backRow = (id) => [{ text: "⬅️ Quay lại", callback_data: `draft_back:${id}` }];

function pickerKeyboard(kind, candidates, id, hints) {
  if (kind === "category") return [...pickerRows(candidates, id, "cat", (c) => `🏷 ${c.name}`), backRow(id), cancelRow(id)];
  if (kind === "person") {
    return [...pickerRows(candidates, id, "ppl", (c) => `👤 ${c.label || c.name}`),
      [{ text: "🚫 Không gắn người", callback_data: `draft_ppl:${id}:x` }], backRow(id), cancelRow(id)];
  }
  const rows = pickerRows(candidates, id, "acc", accountLabel);
  if (hints.transferSide) {
    return [...rows, [{ text: "🔄 Tài khoản khác", callback_data: `draft_pick_acc:${id}` }],
      [{ text: "📋 Copy lệnh", callback_data: `draft_copy:${id}` }], cancelRow(id)];
  }
  if (hints.fullList) return [...rows, backRow(id), cancelRow(id)];
  return [...rows, [{ text: "➕ Tài khoản khác", callback_data: `draft_pick_acc:${id}` }],
    [{ text: "🏷 Category", callback_data: `draft_pick_cat:${id}` }, { text: "👤 Người", callback_data: `draft_pick_ppl:${id}` }], cancelRow(id)];
}

function mainKeyboard(draft, id) {
  if (draft.type === "transfer") {
    return [[{ text: "✅ Ghi DB", callback_data: `draft_ok:${id}` }, { text: "❌ Huỷ", callback_data: `draft_cancel:${id}` }]];
  }
  const flip = draft.type === "income" ? "expense" : "income";
  const rows = [
    [{ text: "✅ Ghi DB", callback_data: `draft_ok:${id}` }, { text: "🔄 Đổi TK", callback_data: `draft_pick_acc:${id}` }],
    [{ text: "🏷 Category", callback_data: `draft_pick_cat:${id}` },
      { text: draft.person_name ? "👤 Đổi người" : "👤 Gắn người", callback_data: `draft_pick_ppl:${id}` }],
  ];
  const options = [];
  if (draft.type !== "transfer") options.push({ text: flip === "income" ? "↔️ Đổi thành thu" : "↔️ Đổi thành chi", callback_data: `draft_typ:${id}:${flip}` });
  if (draft.person_name && draft.type === "expense") {
    options.push(draft.subtype === "lent"
      ? { text: "🧾 Đổi thành chi hộ", callback_data: `draft_sub:${id}:none` }
      : { text: "🤝 Đổi thành cho mượn", callback_data: `draft_sub:${id}:lent` });
  }
  if (options.length) rows.push(options);
  rows.push(cancelRow(id));
  return rows;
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

function reasonLine(hints) {
  if (hints.accountReason === "balance") {
    const left = hints.balanceAfter != null ? ` (số dư/hạn mức còn ${fmtVnd(hints.balanceAfter)})` : "";
    return `\n_✅ Thẻ/TK khớp số dư Live DB${left}_`;
  }
  if (hints.accountReason === "number") return "\n_✅ Khớp số tài khoản nguồn và nhận trong ảnh với danh sách của bạn_";
  if (hints.typeCorrected) return "\n_↔️ Đã sửa chi/thu theo biến động số dư_";
  if (hints.typeUnsure) return "\n_⚠️ Chưa chắc là chi hay thu, hãy kiểm tra nút ↔️_";
  return "";
}

/**
 * Renders the draft card. `pickKind` selects a picker (account, category, person); otherwise an unresolved account
 * shows the account picker and a resolved one shows the confirm card. Pickers keep `awaitingAccountChoice` so the
 * approval service refuses to write until a normal card is reached.
 */
export function buildDraftPreviewResult({ draft, needsAccountChoice, candidates = [], footer, id = crypto.randomUUID(),
  pickKind = null, accountCandidates = null, hints = {} }) {
  const kind = pickKind || (needsAccountChoice ? "account" : null);
  const savedAccounts = (accountCandidates || candidates).map((c) => ({ name: c.name, type: c.type, ...(c.matched ? { matched: true } : {}) }));
  const source = CATEGORY_SOURCE[hints.categorySource];
  const personKind = draft.subtype === "lent" ? "cho mượn" : draft.subtype === "repayment" ? "thu nợ" : "chi hộ";
  const details = [
    `• Số tiền: ${bold(fmtVnd(draft.amount || 0))} (${TYPE_LABEL[draft.type || "expense"] || draft.type})`,
    ...(draft.type !== "transfer" && (kind === "account" || !draft.account_name) ? []
      : [draft.type === "transfer"
        ? `• Chuyển: ${bold(draft.account_name || `TK …${String(hints.transferNumbers?.source || "").replace(/\D/g, "").slice(-4) || "nguồn"}`)} → ${bold(draft.target_account_name || `TK …${String(hints.transferNumbers?.target || "").replace(/\D/g, "").slice(-4) || "nhận"}`)}`
        : `• Thẻ/TK: ${bold(draft.account_name)}`]),
    `• Category: ${bold(draft.category_name || "Uncategorized")}${source ? ` _(${source})_` : ""} • Ngày: ${bold(draft.occurred_at ? String(draft.occurred_at).slice(0, 10) : "Hôm nay (VN)")}`,
    ...(draft.person_name ? [`• Người: ${bold(draft.person_name)} (${personKind})`] : []),
    ...(draft.notes ? [`• Ghi chú: ${escapeTelegramMarkdown(draft.notes)}`] : []),
  ];
  const titles = {
    account: draft.type === "transfer"
      ? hints.transferSide === "target" ? "❓ *Chọn tài khoản nhận:*" : "❓ *Chọn tài khoản nguồn:*"
      : "❓ *Chọn thẻ/tài khoản cho giao dịch:*",
    category: "🏷 *Chọn category:*",
    person: "👤 *Chọn người liên quan:*",
  };
  const prompts = {
    account: draft.type === "transfer"
      ? `👇 AI/OCR đọc TK …${String((hints.transferSide === "target" ? hints.transferNumbers?.target : hints.transferNumbers?.source) || "").replace(/\D/g, "").slice(-4) || "????"}; chọn đúng hoặc mở danh sách khác:`
      : hints.fullList ? "👇 Chọn từ toàn bộ tài khoản:" : "👇 Chọn đúng thẻ/tài khoản (⭐ = khớp số dư) hoặc Huỷ:",
    category: "👇 Chọn category bên dưới:",
    person: "👇 Chọn người (chi hộ, cho mượn hoặc thu nợ):",
  };
  const text = [
    kind ? titles[kind] : "🧾 *Xác nhận ghi giao dịch (Draft):*",
    ...details,
    kind ? `\n${prompts[kind]}` : reasonLine(hints),
    footer ? `\n${footer}` : "",
  ].filter(Boolean).join("\n");
  const keyboard = kind ? pickerKeyboard(kind, candidates, id, hints) : mainKeyboard(draft, id);
  return {
    text,
    pendingAction: {
      type: "submit_draft", id, awaitingAccountChoice: Boolean(kind), pickKind: kind, draft,
      candidates: kind ? candidates.map((c) => ({ name: c.name, ...(c.type ? { type: c.type } : {}), ...(c.label ? { label: c.label } : {}), ...(c.matched ? { matched: true } : {}) })) : [],
      accountCandidates: savedAccounts, hints,
    },
    replyMarkup: { inline_keyboard: keyboard },
  };
}

export const approvalPrefixes = { draft: "submit_draft", upd: "update_txn", del: "delete_txn", batch: "submit_batch", rows: "prune_batch_sheet_rows", bal: "balance_snapshot" };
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
