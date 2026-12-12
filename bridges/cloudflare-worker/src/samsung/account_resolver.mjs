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

const CATEGORY_KEYWORD_RULES = Object.freeze([
  { test: (t) => /(interest|yield|tra lai|lai ngay|lai suat|tien lai|sinh loi|ekash.*lai|lai.*ekash)/.test(t), preferredNames: ["other income", "interest & yield", "interest", "saving"] },
  { test: (t) => /(cashback|hoan tien the|thuong chi tieu)/.test(t), preferredNames: ["cashback income", "other income"] },
  { test: (t) => /(salary|\bluong\b|thu nhap luong|tra luong)/.test(t), preferredNames: ["salary", "other income"] },
  { test: (t) => /(refund|hoan tien|hoan don|hoan tra)/.test(t), preferredNames: ["refund", "other income"] },
  { test: (t) => /(repayment|tra no|thu no|tat toan)/.test(t), preferredNames: ["repayment", "other income"] },
  { test: (t) => /(credit pay|thanh toan the|tra the|du no the)/.test(t), preferredNames: ["credit pay", "internal transfer"] },
  { test: (t) => /(internal transfer|chuyen khoan noi bo|tu chuyen)/.test(t), preferredNames: ["internal transfer"] },
  { test: (t) => /(withdraw|rut tien|\batm\b)/.test(t), preferredNames: ["withdraw"] },
  { test: (t) => /(tiktok\s*shop|tiktok)/.test(t), preferredNames: ["tiktok shop", "online shopping", "shopping"] },
  { test: (t) => /(online shopping|shopee|lazada|tiki|sendo|mua online)/.test(t), preferredNames: ["online shopping", "shopping"] },
  { test: (t) => /(supermarket|sieu thi|winmart|coopmart|bach hoa xanh|bigc|lotte mart|aeon|emart|mega market)/.test(t), preferredNames: ["supermarket", "food & dining", "shopping"] },
  { test: (t) => /(food|dining|drinks|\ban\b|an uong|ca phe|coffee|cafe|tra sua|nha hang|quan an|grabfood|shopeefood|befood|\bpho\b|\bbun\b|\bcom\b|highland|starbucks|phuc long)/.test(t), preferredNames: ["food & dining", "food & drinks"] },
  { test: (t) => /(bills|utilities|tien dien|tien nuoc|internet|wifi|\bfpt\b|vnpt|viettel|hoa don|icloud|google one|youtube|netflix|spotify|apple|\bcuoc\b)/.test(t), preferredNames: ["bills & utilities"] },
  { test: (t) => /(transport|\bgrab\b|xanh sm|taxi|do xang|\bxang\b|petrolimex|pvoil|gui xe|vetc|epass)/.test(t), preferredNames: ["transport"] },
  { test: (t) => /(travel|khach san|hotel|ve may bay|flight|agoda|booking|traveloka|du lich)/.test(t), preferredNames: ["travel"] },
  { test: (t) => /(health|\by te\b|benh vien|nha thuoc|long chau|pharmacity|kham benh|thuoc)/.test(t), preferredNames: ["health"] },
  { test: (t) => /(education|hoc phi|giao duc|khoa hoc|course)/.test(t), preferredNames: ["education"] },
  { test: (t) => /(entertainment|giai tri|xem phim|\bcgv\b|lotte cinema)/.test(t), preferredNames: ["entertainment"] },
  { test: (t) => /(fashion|thoi trang|quan ao|giay|uniqlo|zara)/.test(t), preferredNames: ["fashion", "shopping"] },
  { test: (t) => /(claim bao hiem)/.test(t), preferredNames: ["claim bao hiem", "insurance"] },
  { test: (t) => /(insurance|bao hiem)/.test(t), preferredNames: ["insurance", "claim bao hiem"] },
  { test: (t) => /(foreign currency fee|phi ngoai te)/.test(t), preferredNames: ["foreign currency fee", "bank fee"] },
  { test: (t) => /(foreign spend|chi tieu ngoai te)/.test(t), preferredNames: ["foreign spend"] },
  { test: (t) => /(bank fee|phi ngan hang|phi thuong nien|phi sms|phi chuyen khoan)/.test(t), preferredNames: ["bank fee"] },
  { test: (t) => /(\bgold\b|\bvang\b|\bsjc\b|\bpnj\b|\bdoji\b)/.test(t), preferredNames: ["gold purchase", "investment"] },
  { test: (t) => /(crypto|bitcoin|usdt|binance)/.test(t), preferredNames: ["crypto", "investment"] },
  { test: (t) => /(investment|dau tu|chung khoan|chung chi quy)/.test(t), preferredNames: ["investment"] },
  { test: (t) => /(saving|tiet kiem)/.test(t), preferredNames: ["saving"] },
  { test: (t) => /(\brent\b|tien nha|thue nha)/.test(t), preferredNames: ["rent"] },
  { test: (t) => /(shopping|\bshop\b|mua sam)/.test(t), preferredNames: ["shopping", "online shopping"] },
]);

function normalizeCategoryEntries(categories = []) {
  const out = [];
  for (const item of Array.isArray(categories) ? categories : []) {
    const name = typeof item === "string" ? item.trim() : String(item?.name || "").trim();
    if (!name) continue;
    const type = typeof item === "object" && item?.type ? String(item.type).trim().toLowerCase() : null;
    out.push({ name, folded: foldVietnameseText(name), type });
  }
  return out;
}

function findCategoryByPreferred(entries, preferredNames = []) {
  for (const pref of preferredNames) {
    const foldedPref = foldVietnameseText(pref);
    const exact = entries.find((c) => c.folded === foldedPref);
    if (exact) return exact.name;
  }
  for (const pref of preferredNames) {
    const foldedPref = foldVietnameseText(pref);
    const sub = entries.find((c) => c.folded.includes(foldedPref) || foldedPref.includes(c.folded));
    if (sub) return sub.name;
  }
  return null;
}

export function resolveCategoryName(rawCategory, type = "expense", categories = [], contextText = "") {
  const trimmedRaw = String(rawCategory || "").trim();
  const entries = normalizeCategoryEntries(categories);
  if (!entries.length) {
    return trimmedRaw || undefined;
  }

  // 1. Exact case-insensitive / accent-folded match against Live DB categories (including system if explicitly requested)
  if (trimmedRaw) {
    const foldedRaw = foldVietnameseText(trimmedRaw);
    const exact = entries.find((c) => c.folded === foldedRaw);
    if (exact) return exact.name;
  }

  const userEntries = entries.filter((c) => c.type !== "system");
  const pool = userEntries.length ? userEntries : entries;
  const normalizedType = String(type || "expense").trim().toLowerCase();

  // 2. Keyword / alias match: try rawCategory first, then contextText
  const candidatesToScan = [foldVietnameseText(trimmedRaw), foldVietnameseText(contextText)].filter(Boolean);
  for (const text of candidatesToScan) {
    for (const rule of CATEGORY_KEYWORD_RULES) {
      if (!rule.test(text)) continue;
      const matched = findCategoryByPreferred(pool, rule.preferredNames);
      if (matched) return matched;
    }
  }

  // 3. Safe fallback by transaction type so Vision OCR NEVER crashes with CATEGORY_NOT_FOUND
  const typeFallbacks = normalizedType === "income"
    ? ["other income", "salary", "cashback income", "uncategorized", "other", "khac"]
    : normalizedType === "transfer"
      ? ["internal transfer", "credit pay", "uncategorized", "other", "khac"]
      : ["uncategorized", "other", "khac", "shopping", "food & dining"];

  const byTypeCol = pool.find((c) => c.type === normalizedType);
  const byFallbackName = findCategoryByPreferred(pool, typeFallbacks);
  if (byFallbackName) return byFallbackName;
  if (byTypeCol) return byTypeCol.name;
  return pool[0]?.name || entries[0]?.name;
}
