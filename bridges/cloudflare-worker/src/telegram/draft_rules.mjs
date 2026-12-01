/**
 * Purpose: Pure rules that make Telegram transaction drafts smarter (balance matching, direction, merchant, escaping).
 * Owns: Markdown escaping, merchant token, account-number and balance-to-account matching, direction resolution, candidate ranking.
 * Dependencies: Pure text normalization only.
 * Invariants: No I/O; compares stored balances with a notification's balance deterministically and never computes a live balance.
 */
import { foldVietnameseText } from "../core/text.mjs";

/** Escapes the four legacy-Markdown specials so dynamic text cannot break a card. */
export function escapeTelegramMarkdown(value) {
  return String(value ?? "").replace(/([_*`[])/g, "\\$1");
}

/** Readable merchant name without store numbers, e.g. "7ELEVEN_1163" -> "7eleven". */
export function merchantToken({ shop_source: shop, notes } = {}) {
  for (const source of [shop, notes]) {
    const text = foldVietnameseText(source).replace(/giao dich tai|thanh toan|tai |gd[:\s]/g, " ");
    const token = text.split(/[^a-z0-9]+/).find((part) => part.length >= 3 && !/^\d+$/.test(part));
    if (token) return token;
  }
  return null;
}

const digitsOf = (value) => String(value ?? "").replace(/\D/g, "");

/** Account whose stored number equals the digits shown (or ends with a masked tail of 4+ digits); null unless unique. */
export function findAccountByNumber(accounts, shown) {
  const wanted = digitsOf(shown);
  if (wanted.length < 4) return null;
  const hits = (accounts || []).filter((account) => {
    const stored = digitsOf(account.account_number);
    return stored.length >= 4 && (stored === wanted || stored.endsWith(wanted) || wanted.endsWith(stored));
  });
  return hits.length === 1 ? hits[0] : null;
}

const same = (a, b) => Math.round(Number(a)) === Math.round(Number(b));

/**
 * Accounts whose stored available balance explains the balance shown on the notification:
 * either already recorded (balance equals it) or about to be (balance moves by exactly the amount).
 * Both directions are tested so a wrong model type is corrected by evidence, not trusted.
 * Shared-limit cards can all match; the caller must let the user choose then.
 */
export function matchBalances(balances, { balanceAfter, amount, type }) {
  const after = Number(balanceAfter);
  const value = Math.abs(Number(amount));
  if (balanceAfter === null || balanceAfter === undefined || !Number.isFinite(after) || !Number.isFinite(value) || value <= 0) return [];
  const out = [];
  for (const row of balances || []) {
    const stored = Number(row.available_balance);
    if (!Number.isFinite(stored)) continue;
    const base = { name: row.account_name, type: row.type };
    if (same(stored, after)) out.push({ ...base, direction: type || null, recorded: true });
    else if (same(stored - value, after)) out.push({ ...base, direction: "expense", recorded: false });
    else if (same(stored + value, after)) out.push({ ...base, direction: "income", recorded: false });
  }
  return out;
}

/** Combines the model's type with balance evidence; unknown direction defaults to expense but is flagged. */
export function resolveType(modelType, matches) {
  const known = ["expense", "income"].includes(modelType) ? modelType : null;
  const evidence = [...new Set((matches || []).map((match) => match.direction).filter(Boolean))];
  if (evidence.length === 1) return { type: evidence[0], corrected: Boolean(known) && known !== evidence[0], unsure: false };
  if (known) return { type: known, corrected: false, unsure: false };
  return { type: "expense", corrected: false, unsure: true };
}

/** Balance matches first, then recently used accounts, de-duplicated by name. */
export function rankAccountCandidates({ matches = [], recent = [], limit = 8 }) {
  const seen = new Set();
  const out = [];
  for (const [list, matched] of [[matches, true], [recent, false]]) {
    for (const account of list) {
      const key = foldVietnameseText(account.name);
      if (!account.name || seen.has(key)) continue;
      seen.add(key);
      out.push({ name: account.name, type: account.type, matched });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
