/**
 * Purpose: Resolve a parsed Vision transaction draft's account against Live DB using STK numbers first, then catalog and bank keywords.
 * Owns: STK extraction, shared-STK bank-over-card preference, bank keyword fallback and account resolution orchestration.
 * Dependencies: Pure Vietnamese text folding from core/text.mjs and injected read-only finance reads.
 * Invariants: Read-only; never writes to Live DB, never guesses balances, and never crashes when Vision puts description text in account_name.
 */
import { foldVietnameseText } from "../core/text.mjs";

const BANK_KEYWORD_RULES = Object.freeze([
  { test: (t) => /(whcvpb|\bvpbank\b|\bvpb\b)/.test(t) || (/\bekash\b/.test(t) && /(tra lai|lai ngay|sinh loi|tncn|\bhd\b)/.test(t)), preferredNames: ["vpbank"], fallbackSubstr: "vpbank" },
  { test: (t) => /\b(vietcombank|vcb)\b/.test(t), preferredNames: ["vcb digi", "vcb salad"], fallbackSubstr: "vcb" },
  { test: (t) => /\b(mbbank|mb bank|mbb)\b/.test(t), preferredNames: ["mbb bank"], fallbackSubstr: "mbb" },
  { test: (t) => /\b(techcombank|tcb)\b/.test(t), preferredNames: ["techcombank"], fallbackSubstr: "techcombank" },
  { test: (t) => /\bshinhan\b/.test(t), preferredNames: ["shinhan"], fallbackSubstr: "shinhan" },
  { test: (t) => /\bsacombank\b/.test(t), preferredNames: ["sacombank"], fallbackSubstr: "sacombank" },
  { test: (t) => /\bhdbank\b/.test(t), preferredNames: ["hdbank"], fallbackSubstr: "hdbank" },
  { test: (t) => /\btpbank\b/.test(t), preferredNames: ["tpbank"], fallbackSubstr: "tpbank" },
  { test: (t) => /\bmsb\b/.test(t), preferredNames: ["msb"], fallbackSubstr: "msb" },
  { test: (t) => /\bacb\b/.test(t), preferredNames: ["acb"], fallbackSubstr: "acb" },
  { test: (t) => /\bvib\b/.test(t), preferredNames: ["vib"], fallbackSubstr: "vib" },
  { test: (t) => /\b(zalopay|zalo pay)\b/.test(t), preferredNames: ["zalo pay"], fallbackSubstr: "zalo" },
]);

function digitsOnly(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function looksLikeDateDigits(digits) {
  if (digits.length !== 8) return false;
  const first4 = Number(digits.slice(0, 4));
  const last4 = Number(digits.slice(4));
  return (first4 >= 2020 && first4 <= 2035) || (last4 >= 2020 && last4 <= 2035);
}

export function extractStkCandidates(parsed = {}, noteHint = "", type = "expense") {
  const out = [];
  const add = (raw) => {
    const digits = digitsOnly(raw);
    if (digits.length >= 4 && !looksLikeDateDigits(digits) && !out.includes(digits)) {
      out.push(digits);
    }
  };

  add(parsed?.account_number);
  add(parsed?.source_account_number);
  if (type !== "transfer") add(parsed?.target_account_number);

  const textSources = [parsed?.raw_text, parsed?.ocr_text, parsed?.notes, parsed?.shop_source, parsed?.account_name, noteHint]
    .filter((v) => typeof v === "string" && v.trim());

  for (const src of textSources) {
    const folded = foldVietnameseText(src);
    const labeled = folded.matchAll(/(?:tai khoan|so tai khoan|so tk|stk|\btk\b|account(?:\s*no|\s*number)?)\s*[:#.-]?\s*([0-9][0-9\s.-]{3,22}[0-9])/gi);
    for (const m of labeled) add(m[1]);
    const standalone = src.matchAll(/(?<![A-Za-z0-9])\d{6,18}(?![A-Za-z0-9])/g);
    for (const m of standalone) add(m[0]);
  }
  return out;
}

export function pickBestStkAccount(accounts = [], { contextText = "", type = "expense" } = {}) {
  if (!accounts.length) return null;
  if (accounts.length === 1) return accounts[0];

  const folded = foldVietnameseText(contextText);
  const bankSignal = type === "income"
    || /(tra lai|lai ngay|ekash|whcvpb|sinh loi|tncn|tai khoan|so du|stk|luong|chuyen khoan)/.test(folded);
  const cardSignal = !bankSignal
    && /(the tin dung|credit card|hm con lai|han muc|quet the|\bpos\b|\bvisa\b|\bmastercard\b|\bjcb\b)/.test(folded);

  const banks = accounts.filter((a) => a.type === "bank");
  const cards = accounts.filter((a) => a.type === "credit_card");

  let pool = accounts;
  if (cardSignal && cards.length) pool = cards;
  else if (banks.length) pool = banks;

  if (pool.length === 1) return pool[0];
  const exactInContext = pool.find((a) => a.name && folded.includes(foldVietnameseText(a.name)));
  if (exactInContext) return exactInContext;
  return [...pool].sort((a, b) => String(a.name || "").length - String(b.name || "").length)[0];
}

export function matchBankKeywordFallback(activeAccounts = [], contextText = "") {
  if (!activeAccounts.length) return null;
  const folded = foldVietnameseText(contextText);
  if (!folded) return null;
  for (const rule of BANK_KEYWORD_RULES) {
    if (!rule.test(folded)) continue;
    for (const pref of rule.preferredNames) {
      const exactBank = activeAccounts.find((a) => a.type === "bank" && foldVietnameseText(a.name) === pref)
        || activeAccounts.find((a) => foldVietnameseText(a.name) === pref);
      if (exactBank) return exactBank;
    }
    const subBank = activeAccounts.find((a) => a.type === "bank" && foldVietnameseText(a.name).includes(rule.fallbackSubstr))
      || activeAccounts.find((a) => foldVietnameseText(a.name).includes(rule.fallbackSubstr));
    if (subBank) return subBank;
  }
  return null;
}

export async function resolveImageAccount(env, {
  reads,
  parsed = {},
  explicitAccount = "",
  noteHint = "",
  type = "expense",
  contextText = "",
} = {}) {
  const activeAccounts = typeof reads?.listActiveAccounts === "function"
    ? (await reads.listActiveAccounts(env).catch(() => [])) || []
    : [];
  const byName = (name) => {
    const folded = foldVietnameseText(name);
    if (!folded) return null;
    return activeAccounts.find((a) => foldVietnameseText(a.name) === folded) || null;
  };

  const trimmedExplicit = String(explicitAccount || "").trim();
  if (trimmedExplicit) {
    const matched = byName(trimmedExplicit);
    return { accountName: matched ? matched.name : trimmedExplicit, source: "user", stkCandidates: [] };
  }

  const stkCandidates = extractStkCandidates(parsed, noteHint, type);
  if (stkCandidates.length) {
    let stkMatches = [];
    if (typeof reads?.resolveAccountNumbers === "function") {
      const resolvedList = (await reads.resolveAccountNumbers(env, stkCandidates).catch(() => [])) || [];
      for (const num of stkCandidates) {
        const hit = resolvedList.find((entry) => entry?.number === num && Array.isArray(entry.accounts) && entry.accounts.length);
        if (hit) {
          stkMatches = hit.accounts;
          break;
        }
      }
    }
    if (!stkMatches.length && activeAccounts.length) {
      for (const num of stkCandidates) {
        const localHits = activeAccounts.filter((acc) => {
          const vals = [acc.account_number, acc.bank_number].map(digitsOnly);
          return vals.some((s) => s.length >= 4 && (s === num || s.endsWith(num) || num.endsWith(s)));
        });
        if (localHits.length) {
          stkMatches = localHits;
          break;
        }
      }
    }
    const bestStk = pickBestStkAccount(stkMatches, { contextText, type });
    if (bestStk?.name) {
      return { accountName: bestStk.name, source: "stk", stkCandidates };
    }
  }

  if (activeAccounts.length) {
    const byId = parsed?.matched_account_id
      ? activeAccounts.find((a) => a.id === parsed.matched_account_id)
      : null;
    if (byId?.name) return { accountName: byId.name, source: "id", stkCandidates };

    const byParsedName = byName(parsed?.account_name);
    if (byParsedName?.name) return { accountName: byParsedName.name, source: "name", stkCandidates };

    const byKeyword = matchBankKeywordFallback(activeAccounts, contextText);
    if (byKeyword?.name) return { accountName: byKeyword.name, source: "keyword", stkCandidates };

    return { accountName: "", source: "unresolved", stkCandidates };
  }

  const rawName = String(parsed?.account_name || "").trim();
  return { accountName: rawName, source: rawName ? "parsed" : "unresolved", stkCandidates };
}
