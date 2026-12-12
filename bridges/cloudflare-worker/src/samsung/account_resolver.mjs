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
  { test: (t) => /(tiktok\s*shop|tiktok)/.test(t), preferredNames: ["online shopping", "tiktok shop", "shopping"] },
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

const PROMPT_STOP_WORDS = new Set([
  "txn", "the", "card", "bank", "tk", "tai", "khoan", "stk",
  "cho", "cua", "giup", "ho", "mua", "chi", "thu", "tra", "no", "ung",
  "back", "cb", "cashback", "hoan", "tien", "don", "bill", "anh",
  "shopee", "lazada", "tiki", "tiktok", "grab", "online", "shopping",
  "visa", "mastercard", "jcb", "credit", "debit", "world", "plus", "pro",
  "an", "uong", "ngay", "hom", "nay", "voi", "tu", "den", "va",
]);

const PROMPT_ACCOUNT_ALIASES = Object.freeze({
  vpb: ["vpbank", "vpbank diamond world"],
  vpbank: ["vpbank", "vpbank diamond world"],
  vcb: ["vcb visa signature", "vcb salad", "vcb digi"],
  vcbsig: ["vcb visa signature"],
  sig: ["vcb visa signature"],
  signature: ["vcb visa signature"],
  salad: ["vcb salad"],
  digi: ["vcb digi"],
  mbb: ["mbb bank"],
  mb: ["mbb bank"],
  tcb: ["techcombank"],
  max: ["vib max"],
  vib: ["vib max", "vib super card", "vib online 2in1", "vib bank"],
  super: ["vib super card"],
  "2in1": ["vib online 2in1"],
  travel: ["vib travel elite"],
  elite: ["vib travel elite"],
  diamond: ["vpbank diamond world"],
  shinhan: ["shinhan supreme", "shinhan"],
  sh: ["shinhan supreme", "shinhan"],
  supreme: ["shinhan supreme"],
  acb: ["acb platinum", "acb"],
  sacom: ["sacombank cashback", "sacombank"],
  stb: ["sacombank cashback", "sacombank"],
  msb: ["msb"],
  zalo: ["zalo pay"],
});

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWholePhrase(foldedText, foldedPhrase) {
  if (!foldedText || !foldedPhrase) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(foldedPhrase)}(?:$|[^a-z0-9])`);
  return re.test(foldedText);
}

function tokenizeFolded(text) {
  return String(text || "").split(/[^a-z0-9]+/).filter(Boolean);
}

function normalizePeopleList(people = []) {
  const out = [];
  for (const p of Array.isArray(people) ? people : []) {
    if (!p) continue;
    const rawName = typeof p === "string" ? p : (p.name || p.person_name || "");
    const name = String(rawName).trim();
    if (!name) continue;
    const rawLabel = typeof p === "object" ? (p.label || p.person_label || "") : "";
    const termSet = new Set();
    for (const candidate of [rawLabel, name]) {
      const folded = foldVietnameseText(candidate).trim();
      if (!folded) continue;
      termSet.add(folded);
      const spaced = folded.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
      if (spaced) termSet.add(spaced);
    }
    out.push({
      name,
      terms: [...termSet].sort((a, b) => b.length - a.length),
    });
  }
  return out;
}

/**
 * Resolve a raw person name/label (with or without Vietnamese diacritics) to the canonical Live DB `people.name`.
 * E.g. "Lâm" -> "Lam", "Tuan" -> "Tuấn" (or "Tuan" depending on DB `name`).
 */
export function resolvePersonName(rawPerson, people = []) {
  const trimmed = String(rawPerson || "").trim();
  if (!trimmed) return "";
  const normalizedPeople = normalizePeopleList(people);
  if (!normalizedPeople.length) return trimmed;
  const folded = foldVietnameseText(trimmed).replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!folded) return trimmed;

  const exact = normalizedPeople.find((p) => p.terms.includes(folded));
  if (exact) return exact.name;

  const sub = normalizedPeople.find((p) => p.terms.some((t) => t.length >= 2 && (t.includes(folded) || folded.includes(t))));
  return sub ? sub.name : trimmed;
}

function resolveAccountFromAliasToken(token, activeAccounts, { preferCard = false, preferBank = false } = {}) {
  const targets = PROMPT_ACCOUNT_ALIASES[token];
  if (!targets || !activeAccounts.length) return null;
  const rankType = (acc) => {
    if (preferCard && acc.type === "credit_card") return -10;
    if (preferBank && acc.type === "bank") return -10;
    return 0;
  };
  const matches = [];
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    for (const acc of activeAccounts) {
      if (acc.foldedName === target) {
        matches.push({ acc, rank: i * 2 + rankType(acc) });
      } else if (acc.foldedName.includes(target)) {
        matches.push({ acc, rank: 20 + i * 2 + rankType(acc) });
      }
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => a.rank - b.rank || a.acc.foldedName.length - b.acc.foldedName.length);
  return matches[0].acc.name;
}

/**
 * Extract structured account, person, and cashback hints from a user's natural-language prompt
 * (e.g. "Txn thẻ Max cho Lâm, back 8%" -> { account_name: "Vib Max", person_name: "Lam", subtype: "lent", is_sync_sheet: true, cashback_share_percent: 8 }).
 */
export function parsePromptHints(promptText, accounts = [], people = []) {
  const empty = {
    account_name: null,
    person_name: null,
    subtype: null,
    is_sync_sheet: false,
    cashback_share_percent: null,
  };
  const raw = String(promptText || "").trim();
  if (!raw) return empty;

  const folded = foldVietnameseText(raw);

  // 1. Cashback share percent: e.g. "back 8%", "cb 5.5%", "cashback 10%", "hoàn 8%", "8% back", "back 8"
  let cashback_share_percent = null;
  const cbMatch = folded.match(/(?:^|[^a-z0-9])(?:back|cb|cashback|hoan)\s*(\d+(?:[.,]\d+)?)\s*%/i)
    || folded.match(/(?:^|[^a-z0-9])(\d+(?:[.,]\d+)?)\s*%\s*(?:back|cb|cashback|hoan)(?:$|[^a-z0-9])/i)
    || folded.match(/(?:^|[^a-z0-9])(?:back|cb|cashback)\s*(\d+(?:[.,]\d+)?)(?=$|[^a-z0-9%])/i);
  if (cbMatch) {
    const parsedPct = Number(cbMatch[1].replace(",", "."));
    if (Number.isFinite(parsedPct) && parsedPct >= 0 && parsedPct <= 100) {
      cashback_share_percent = parsedPct;
    }
  }

  // 2. Person match against Live DB people (name or Vietnamese label without diacritics)
  let person_name = null;
  let subtype = null;
  let is_sync_sheet = false;
  const matchedPersonTokens = new Set();

  const normalizedPeople = normalizePeopleList(people);
  const personCandidates = [];
  for (const person of normalizedPeople) {
    for (const term of person.terms) {
      if (term.length < 2) continue;
      const prepRe = new RegExp(
        `(?:^|[^a-z0-9])(?:cho|cua|giup|mua ho|tra ho|ho|ung|no|thu|tu)\\s+(?:(?:anh|chi|em|be|ban|co|chu|bac|a|c|e)\\s+)?${escapeRegExp(term)}(?:$|[^a-z0-9])`,
      );
      if (prepRe.test(folded)) {
        personCandidates.push({ person, term, score: 100 + term.length });
        break;
      }
      if (!PROMPT_STOP_WORDS.has(term) && hasWholePhrase(folded, term)) {
        personCandidates.push({ person, term, score: 10 + term.length });
        break;
      }
    }
  }
  if (personCandidates.length) {
    personCandidates.sort((a, b) => b.score - a.score);
    person_name = personCandidates[0].person.name;
    subtype = /(?:tra no|thu no|tat toan|repay)/.test(folded) ? "repayment" : "lent";
    is_sync_sheet = true;
    for (const tok of tokenizeFolded(personCandidates[0].term)) matchedPersonTokens.add(tok);
  }

  // 3. Account match against active accounts (smart preference for credit_card when "thẻ" is mentioned)
  let account_name = null;
  const activeAccounts = (Array.isArray(accounts) ? accounts : [])
    .filter((acc) => acc && String(acc.name || "").trim())
    .map((acc) => {
      const name = String(acc.name).trim();
      const foldedName = foldVietnameseText(name);
      return {
        name,
        type: String(acc.type || "").toLowerCase(),
        foldedName,
        tokens: tokenizeFolded(foldedName),
      };
    });

  if (activeAccounts.length) {
    const preferCard = /\b(?:the|card|credit|visa|mastercard|jcb)\b/.test(folded);
    const preferBank = !preferCard && /\b(?:tk|tai khoan|bank|stk)\b/.test(folded);
    const typeBonus = (acc) => {
      if (preferCard && acc.type === "credit_card") return 4;
      if (preferBank && acc.type === "bank") return 4;
      return 0;
    };

    // 3a. Exact full account name match in prompt
    const fullMatches = activeAccounts
      .filter((acc) => hasWholePhrase(folded, acc.foldedName))
      .sort((a, b) => (b.foldedName.length + typeBonus(b)) - (a.foldedName.length + typeBonus(a)));
    if (fullMatches.length) {
      account_name = fullMatches[0].name;
    }

    // 3b. Phrase right after "thẻ" / "card" / "tk" / "tài khoản"
    if (!account_name) {
      const cueMatch = folded.match(/(?:^|[^a-z0-9])(?:the|card|tai khoan|tk)\s+([a-z0-9][a-z0-9\s-]{0,30})/);
      if (cueMatch) {
        const stopAt = cueMatch[1].split(/(?:,|;|\.|\n|\b(?:cho|cua|giup|back|cb|cashback|hoan|mua|chi|thu|tra|voi|ngay|luc)\b)/)[0].trim();
        const phraseTokens = tokenizeFolded(stopAt).filter((tok) => !PROMPT_STOP_WORDS.has(tok) && !matchedPersonTokens.has(tok));
        if (phraseTokens.length) {
          const scored = activeAccounts
            .map((acc) => {
              let score = 0;
              for (const tok of phraseTokens) {
                if (acc.tokens.includes(tok)) score += 10 + tok.length;
                else if (tok.length >= 3 && acc.foldedName.includes(tok)) score += 5 + tok.length;
              }
              if (score > 0) score += typeBonus(acc);
              return { acc, score };
            })
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score || a.acc.foldedName.length - b.acc.foldedName.length);
          if (scored.length) {
            account_name = scored[0].acc.name;
          } else {
            for (const tok of phraseTokens) {
              const aliased = resolveAccountFromAliasToken(tok, activeAccounts, { preferCard, preferBank });
              if (aliased) {
                account_name = aliased;
                break;
              }
            }
          }
        }
      }
    }

    // 3c. Distinctive standalone token or shortcut alias match (e.g. "Max cho Lâm" or "vpb cho Lâm")
    if (!account_name) {
      const allPromptTokens = tokenizeFolded(folded).filter(
        (tok) => !PROMPT_STOP_WORDS.has(tok) && !matchedPersonTokens.has(tok),
      );
      const promptTokens = allPromptTokens.filter((tok) => tok.length >= 3);
      const scored = activeAccounts
        .map((acc) => {
          let score = 0;
          for (const tok of promptTokens) {
            if (acc.tokens.includes(tok)) score += 10 + tok.length;
          }
          if (score > 0) score += typeBonus(acc);
          return { acc, score };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score);
      if (scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score)) {
        account_name = scored[0].acc.name;
      } else {
        for (const tok of allPromptTokens) {
          if (tok.length < 2) continue;
          const aliased = resolveAccountFromAliasToken(tok, activeAccounts, { preferCard, preferBank });
          if (aliased) {
            account_name = aliased;
            break;
          }
        }
      }
    }
  }

  return {
    account_name,
    person_name,
    subtype,
    is_sync_sheet,
    cashback_share_percent,
  };
}

export const ECOMMERCE_SHOPS = Object.freeze(["Shopee", "TikTok", "Lazada", "Tiki"]);

const KNOWN_MERCHANT_RULES = Object.freeze([
  { name: "Shopee", test: (f) => /\bshopee(?:\s*food|\s*pay|\s*mall)?\b/.test(f) },
  { name: "TikTok", test: (f) => /\btiktok(?:\s*shop)?\b/.test(f) },
  { name: "Lazada", test: (f) => /\blazada\b/.test(f) },
  { name: "Tiki", test: (f) => /\btiki(?:\.vn)?\b/.test(f) },
  { name: "Xanh SM", test: (f) => /\bxanh\s*sm\b/.test(f) },
  { name: "Bách Hóa Xanh", test: (f) => /\b(?:bach\s*hoa\s*xanh|bhx)\b/.test(f) },
  { name: "WinMart", test: (f) => /\bwinmart\+?\b/.test(f) },
  { name: "Grab", test: (f) => /\bgrab(?:\s*food|\s*mart|\s*car|\s*bike|\s*express)?\b/.test(f) },
  { name: "Highlands", test: (f) => /\bhighlands?(?:\s*coffee)?\b/.test(f) },
  { name: "Starbucks", test: (f) => /\bstarbucks\b/.test(f) },
  { name: "Phúc Long", test: (f) => /\bphuc\s*long\b/.test(f) },
  { name: "The Coffee House", test: (f) => /\bthe\s*coffee\s*house\b/.test(f) },
  { name: "Katinat", test: (f) => /\bkatinat\b/.test(f) },
  { name: "Co.opmart", test: (f) => /\bco\.?op\s*mart\b/.test(f) },
  { name: "AEON", test: (f) => /\baeon(?:\s*mall)?\b/.test(f) },
  { name: "Lotte Mart", test: (f) => /\blotte\s*mart\b/.test(f) },
  { name: "Circle K", test: (f) => /\bcircle\s*k\b/.test(f) },
  { name: "GS25", test: (f) => /\bgs25\b/.test(f) },
  { name: "FamilyMart", test: (f) => /\bfamily\s*mart\b/.test(f) },
  { name: "Long Châu", test: (f) => /\blong\s*chau\b/.test(f) },
  { name: "Pharmacity", test: (f) => /\bpharmacity\b/.test(f) },
  { name: "CellphoneS", test: (f) => /\bcellphones\b/.test(f) },
  { name: "FPT Shop", test: (f) => /\bfpt\s*shop\b/.test(f) },
  { name: "Thế Giới Di Động", test: (f) => /\b(?:the\s*gioi\s*di\s*dong|tgdd)\b/.test(f) },
  { name: "Điện Máy Xanh", test: (f) => /\b(?:dien\s*may\s*xanh|dmx)\b/.test(f) },
  { name: "Uniqlo", test: (f) => /\buniqlo\b/.test(f) },
  { name: "Zara", test: (f) => /\bzara\b/.test(f) },
  { name: "CGV", test: (f) => /\bcgv\b/.test(f) },
  { name: "Agoda", test: (f) => /\bagoda\b/.test(f) },
  { name: "Traveloka", test: (f) => /\btraveloka\b/.test(f) },
  { name: "Booking.com", test: (f) => /\bbooking(?:\.com)?\b/.test(f) },
  { name: "Apple", test: (f) => /\b(?:apple(?:\.com)?|app\s*store|icloud)\b/.test(f) },
  { name: "Google", test: (f) => /\b(?:google(?:\s*one|\s*play)?|youtube)\b/.test(f) },
  { name: "Netflix", test: (f) => /\bnetflix\b/.test(f) },
  { name: "Spotify", test: (f) => /\bspotify\b/.test(f) },
  { name: "Petrolimex", test: (f) => /\bpetrolimex\b/.test(f) },
  { name: "PVOIL", test: (f) => /\bpvoil\b/.test(f) },
  { name: "Be", test: (f, raw) => /\bbe(?:food|car|bike|delivery|group)\b/.test(f) || (/\bbe\b/.test(f) && !/\bbé\b/i.test(raw) && !/(?:cho|cua|em|mua ho)\s+be\b/.test(f)) },
]);

const DEFAULT_ACCOUNT_BLOCKLIST = new Set([
  "vib max", "vib super card", "vib online 2in1", "vib travel elite", "vib bank",
  "vcb visa signature", "vcb salad", "vcb digi", "vpbank", "vpbank diamond world",
  "mbb bank", "mbb jcb platinum", "techcombank", "shinhan", "shinhan supreme",
  "sacombank", "hdbank", "tpbank", "msb", "acb", "zalo pay",
]);

export function isEcommerceShop(shopSource) {
  const folded = foldVietnameseText(shopSource).trim();
  if (!folded) return false;
  return ECOMMERCE_SHOPS.some((s) => foldVietnameseText(s) === folded);
}

function isAccountOrCardName(candidate, accounts = []) {
  const folded = foldVietnameseText(candidate).trim();
  if (!folded) return false;
  if (DEFAULT_ACCOUNT_BLOCKLIST.has(folded)) return true;
  for (const acc of Array.isArray(accounts) ? accounts : []) {
    const name = typeof acc === "string" ? acc : (acc?.name || acc?.account_name || "");
    const foldedAcc = foldVietnameseText(name).trim();
    if (foldedAcc && foldedAcc === folded) return true;
  }
  return false;
}

function foldWithIndexMap(raw) {
  const str = String(raw || "");
  let folded = "";
  const indexMap = [];
  for (let i = 0; i < str.length; i += 1) {
    const f = foldVietnameseText(str[i]);
    for (let j = 0; j < f.length; j += 1) {
      folded += f[j];
      indexMap.push(i);
    }
  }
  indexMap.push(str.length);
  return { folded, indexMap };
}

/**
 * Strip command/routing directive tokens ("txn", "thẻ <name>", "cho <person>", "back <X>%", "cb <X>%", "hoàn <X>%")
 * from a user prompt before ever falling back to transaction notes.
 */
export function stripPromptDirectives(rawText = "", {
  accountName = "",
  personName = "",
  accounts = [],
  people = [],
} = {}) {
  const str = String(rawText || "").trim();
  if (!str) return "";

  const { folded, indexMap } = foldWithIndexMap(str);
  const ranges = [];
  const addRegexMatches = (re) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(folded)) !== null) {
      if (!m[0]) break;
      const start = indexMap[m.index] ?? 0;
      const end = indexMap[m.index + m[0].length] ?? str.length;
      if (end > start) ranges.push([start, end]);
    }
  };

  // 1. Leading /txn or txn directive token
  addRegexMatches(/(?:^|[\s•|,;:-])\/?txn(?=$|[\s•|,;:-])/g);

  // 2. Cashback share directives: back 8%, cb 5.5%, cashback 10%, hoàn 8%, 8% back, back 8
  addRegexMatches(/(?:^|[^a-z0-9])(?:back|cb|cashback|hoan)\s*\d+(?:[.,]\d+)?\s*%?(?=$|[^a-z0-9])/g);
  addRegexMatches(/(?:^|[^a-z0-9])\d+(?:[.,]\d+)?\s*%\s*(?:back|cb|cashback|hoan)(?=$|[^a-z0-9])/g);

  // 3. Account directives: "thẻ <account/alias>", "card <account/alias>", "tk <account/alias>"
  const accountTerms = new Set(Object.keys(PROMPT_ACCOUNT_ALIASES));
  const addAccountTerm = (name) => {
    const f = foldVietnameseText(name).trim();
    if (!f) return;
    accountTerms.add(f);
    for (const tok of tokenizeFolded(f)) {
      if (tok.length >= 2 && !PROMPT_STOP_WORDS.has(tok)) accountTerms.add(tok);
    }
  };
  addAccountTerm(accountName);
  for (const acc of Array.isArray(accounts) ? accounts : []) {
    addAccountTerm(typeof acc === "string" ? acc : (acc?.name || acc?.account_name || ""));
  }
  const sortedAccTerms = [...accountTerms].filter((t) => t.length >= 2).sort((a, b) => b.length - a.length);
  if (sortedAccTerms.length) {
    const accAlt = sortedAccTerms.map(escapeRegExp).join("|");
    addRegexMatches(new RegExp(`(?:^|[^a-z0-9])(?:the|card|tai\\s+khoan|tk)\\s+(?:${accAlt})(?:\\s+(?:${accAlt}))*(?=$|[^a-z0-9])`, "g"));
  } else {
    addRegexMatches(/(?:^|[^a-z0-9])(?:the|card|tai\s+khoan|tk)\s+[a-z0-9]+(?=$|[^a-z0-9])/g);
  }

  // 4. Person directives: "cho <person>", "mua hộ <person>", "của <person>", etc.
  const personTerms = new Set();
  if (personName) {
    const f = foldVietnameseText(personName).trim();
    if (f) personTerms.add(f);
  }
  for (const p of normalizePeopleList(people)) {
    for (const term of p.terms) {
      if (term.length >= 2) personTerms.add(term);
    }
  }
  const sortedPersonTerms = [...personTerms].filter((t) => t.length >= 2).sort((a, b) => b.length - a.length);
  if (sortedPersonTerms.length) {
    const personAlt = sortedPersonTerms.map(escapeRegExp).join("|");
    addRegexMatches(
      new RegExp(`(?:^|[^a-z0-9])(?:cho|cua|giup|mua\\s+ho|tra\\s+ho|ho|ung)\\s+(?:(?:anh|chi|em|be|ban|co|chu|bac|a|c|e)\\s+)?(?:${personAlt})(?=$|[^a-z0-9])`, "g"),
    );
  }

  if (!ranges.length) return str;

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [s, e] of ranges) {
    if (!merged.length || s > merged[merged.length - 1][1]) merged.push([s, e]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
  }

  let out = "";
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out += str.slice(cursor, s);
    out += " ";
    cursor = e;
  }
  if (cursor < str.length) out += str.slice(cursor);

  return out
    .replace(/[\s,.;:•|/-]+/g, (sep) => (sep.includes(",") || sep.includes("•") || sep.includes("|") ? " " : sep))
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:•|()/-]+|[\s,.;:•|()/-]+$/g, "")
    .trim();
}

/**
 * Deterministically resolve shop_source from text & Vision merchant while NEVER allowing an account/card name.
 */
export function resolveShopSource(text = "", merchant = "", accounts = []) {
  const rawMerchant = String(merchant || "").trim();
  const safeMerchant = rawMerchant && !isAccountOrCardName(rawMerchant, accounts) ? rawMerchant : "";

  if (safeMerchant) {
    const foldedMerchant = foldVietnameseText(safeMerchant);
    for (const rule of KNOWN_MERCHANT_RULES) {
      if (rule.test(foldedMerchant, safeMerchant)) return rule.name;
    }
  }

  const combinedRaw = [safeMerchant, String(text || "")].filter(Boolean).join(" ");
  if (combinedRaw) {
    const foldedCombined = foldVietnameseText(combinedRaw);
    for (const rule of KNOWN_MERCHANT_RULES) {
      if (rule.test(foldedCombined, combinedRaw)) return rule.name;
    }
  }

  if (safeMerchant) {
    const cleaned = stripPromptDirectives(safeMerchant, { accounts });
    if (cleaned && !isAccountOrCardName(cleaned, accounts)) return cleaned;
  }

  return "";
}
