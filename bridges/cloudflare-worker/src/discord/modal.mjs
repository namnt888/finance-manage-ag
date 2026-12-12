/**
 * Purpose: Parse and resolve Discord Quick-Edit Modal submissions (account fuzzy matching and person/cashback parsing).
 * Owns: Modal field extraction, account alias/fuzzy lookup, person+CB% prefill/parser helpers.
 * Dependencies: Pure Vietnamese text folding from core/text.mjs.
 * Invariants: Read-only pure helpers; never mutates Live DB or leaks secrets.
 */
import { foldVietnameseText } from "../core/text.mjs";

const ACCOUNT_SHORTCUT_ALIASES = Object.freeze({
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
  online: ["vib online 2in1"],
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

function tokenize(text) {
  return String(text || "").split(/[^a-z0-9]+/).filter(Boolean);
}

export function extractModalValues(interaction) {
  const values = {};
  const rows = Array.isArray(interaction?.data?.components) ? interaction.data.components : [];
  for (const row of rows) {
    const inputs = Array.isArray(row?.components) ? row.components : [];
    for (const input of inputs) {
      if (input && typeof input.custom_id === "string") {
        values[input.custom_id] = String(input.value ?? "");
      }
    }
  }
  return values;
}

export function fuzzyMatchAccount(query, accounts = []) {
  const raw = String(query || "").trim();
  if (!raw) return null;
  const list = (Array.isArray(accounts) ? accounts : []).filter((acc) => acc && String(acc.name || "").trim());
  if (!list.length) return null;

  const foldedQuery = foldVietnameseText(raw);
  const indexed = list.map((acc) => {
    const name = String(acc.name).trim();
    const folded = foldVietnameseText(name);
    return { name, folded, tokens: tokenize(folded), type: String(acc.type || "").toLowerCase() };
  });

  // 1. Exact folded match
  const exact = indexed.find((a) => a.folded === foldedQuery);
  if (exact) return exact.name;

  // 2. Shortcut alias match (e.g. "max" -> "Vib Max", "vcb" -> "VCB Visa Signature", "vpb" -> "VPBank")
  const aliasTargets = ACCOUNT_SHORTCUT_ALIASES[foldedQuery];
  if (aliasTargets) {
    for (const target of aliasTargets) {
      const exactAlias = indexed.find((a) => a.folded === target);
      if (exactAlias) return exactAlias.name;
    }
    for (const target of aliasTargets) {
      const subAlias = indexed.find((a) => a.folded.includes(target));
      if (subAlias) return subAlias.name;
    }
  }

  // 3. Token & substring scoring across all active accounts
  const queryTokens = tokenize(foldedQuery);
  const scored = indexed
    .map((acc) => {
      let score = 0;
      if (acc.folded.includes(foldedQuery)) score += 30;
      for (const tok of queryTokens) {
        if (acc.tokens.includes(tok)) score += 20 + tok.length;
        else if (acc.tokens.some((t) => t.startsWith(tok))) score += 12 + tok.length;
        else if (tok.length >= 2 && acc.folded.includes(tok)) score += 6 + tok.length;
      }
      return { acc, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.acc.folded.length - b.acc.folded.length);

  return scored.length ? scored[0].acc.name : null;
}

export function formatPersonCbPrefill(personName = "", cbPercent = null) {
  const name = String(personName || "").trim();
  const pct = Number(cbPercent);
  const hasPct = Number.isFinite(pct) && pct > 0;
  if (name && hasPct) return `${name} ${pct}%`;
  if (name) return name;
  if (hasPct) return `${pct}%`;
  return "";
}

export function formatBackPrefill(cbPercent = null, cbFixed = null) {
  const fixed = Number(cbFixed);
  if (Number.isFinite(fixed) && fixed > 0) return String(Math.round(fixed));
  const pct = Number(cbPercent);
  if (Number.isFinite(pct) && pct > 0) return `${pct}%`;
  return "";
}

function matchPersonFromList(cleanedName, people = []) {
  if (!cleanedName) return null;
  const foldedQuery = foldVietnameseText(cleanedName);
  const list = (Array.isArray(people) ? people : []).filter((p) => p && String(p.name || "").trim());
  const exact = list.find(
    (p) => foldVietnameseText(p.name) === foldedQuery || (p.label && foldVietnameseText(p.label) === foldedQuery),
  );
  const sub = exact || list.find(
    (p) => foldVietnameseText(p.name).includes(foldedQuery) || (p.label && foldVietnameseText(p.label).includes(foldedQuery)),
  );
  return sub ? String(sub.name).trim() : cleanedName;
}

export function parseBackInput(rawInput) {
  const raw = String(rawInput || "").trim();
  if (!raw || /^0+(?:[.,]0+)?\s*(?:%|k|tr|m|đ|d|vnd)?$/i.test(raw)) {
    return { cashback_share_percent: 0, cashback_share_fixed: 0 };
  }

  const pctMatch = raw.match(/^(\d+(?:[.,]\d+)?)\s*%$/i);
  if (pctMatch) {
    const val = Number(pctMatch[1].replace(",", "."));
    if (Number.isFinite(val) && val > 0 && val <= 100) {
      return { cashback_share_percent: val, cashback_share_fixed: 0 };
    }
    return { cashback_share_percent: 0, cashback_share_fixed: 0 };
  }

  const kMatch = raw.match(/^(\d+(?:[.,]\d+)?)\s*k$/i);
  if (kMatch) {
    const val = Number(kMatch[1].replace(",", "."));
    if (Number.isFinite(val) && val > 0) {
      return { cashback_share_percent: 0, cashback_share_fixed: Math.round(val * 1000) };
    }
  }

  const trMatch = raw.match(/^(\d+(?:[.,]\d+)?)\s*(?:tr|m)$/i);
  if (trMatch) {
    const val = Number(trMatch[1].replace(",", "."));
    if (Number.isFinite(val) && val > 0) {
      return { cashback_share_percent: 0, cashback_share_fixed: Math.round(val * 1_000_000) };
    }
  }

  if (/^\d{1,3}(?:[.,]\d{3})+(?:\s*(?:đ|d|vnd))?$/i.test(raw)) {
    const fixed = Number(raw.replace(/[^\d]/g, ""));
    if (Number.isFinite(fixed) && fixed > 0) {
      return { cashback_share_percent: 0, cashback_share_fixed: Math.round(fixed) };
    }
  }

  const numMatch = raw.match(/^(\d+(?:[.,]\d+)?)\s*(đ|d|vnd)?$/i);
  if (numMatch) {
    const val = Number(numMatch[1].replace(",", "."));
    const hasCurrency = Boolean(numMatch[2]);
    if (Number.isFinite(val) && val > 0) {
      if (!hasCurrency && val <= 25) {
        return { cashback_share_percent: val, cashback_share_fixed: 0 };
      }
      return { cashback_share_percent: 0, cashback_share_fixed: Math.round(val) };
    }
  }

  return { cashback_share_percent: 0, cashback_share_fixed: 0 };
}

export function parsePersonCbInput(rawInput, people = []) {
  const raw = String(rawInput || "").trim();
  if (!raw) {
    return { cleared: true, person_name: null, cashback_share_percent: null, subtype: null, is_sync_sheet: false };
  }

  let cashback_share_percent = null;
  let working = raw;

  const pctWithSign = working.match(/(?:^|\s|,)(?:back|cb|cashback|hoàn|hoan)?\s*(\d+(?:[.,]\d+)?)\s*%/i);
  if (pctWithSign) {
    const val = Number(pctWithSign[1].replace(",", "."));
    if (Number.isFinite(val) && val >= 0 && val <= 100) {
      cashback_share_percent = val;
      working = working.replace(pctWithSign[0], " ");
    }
  } else {
    const trailingNum = working.match(/(?:^|\s|,)(?:back|cb|cashback|hoàn|hoan)?\s*(\d+(?:[.,]\d+)?)\s*$/i);
    if (trailingNum) {
      const val = Number(trailingNum[1].replace(",", "."));
      if (Number.isFinite(val) && val >= 0 && val <= 100) {
        cashback_share_percent = val;
        working = working.replace(trailingNum[0], " ");
      }
    }
  }

  const cleanedName = working
    .replace(/\b(?:back|cb|cashback|hoàn|hoan)\b/gi, " ")
    .replace(/[,;:-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const person_name = matchPersonFromList(cleanedName, people);

  return {
    cleared: false,
    person_name,
    cashback_share_percent,
    subtype: person_name ? "lent" : null,
    is_sync_sheet: Boolean(person_name),
  };
}

export function parseModalPersonAndBack(values = {}, people = []) {
  const hasSeparate = Object.prototype.hasOwnProperty.call(values, "person")
    || Object.prototype.hasOwnProperty.call(values, "back");
  if (!hasSeparate && Object.prototype.hasOwnProperty.call(values, "person_cb")) {
    return parsePersonCbInput(values.person_cb, people);
  }

  const rawPerson = String(values.person || "").trim();
  const person_name = matchPersonFromList(rawPerson, people);
  const { cashback_share_percent, cashback_share_fixed } = parseBackInput(values.back);
  const cleared = !person_name && !(cashback_share_percent > 0) && !(cashback_share_fixed > 0);

  return {
    cleared,
    person_name,
    cashback_share_percent,
    cashback_share_fixed,
    subtype: person_name ? "lent" : null,
    is_sync_sheet: Boolean(person_name),
  };
}

export function applyModalPatch(base, { resolvedAccount, personPatch, nextNotes, updateNotes }) {
  const { idempotency_key: _oldKey, final_price: _oldFp, ...rest } = base || {};
  const next = { ...rest };
  if (resolvedAccount) next.account_name = resolvedAccount;
  if (personPatch.cleared) {
    delete next.person_name;
    delete next.cashback_share_percent;
    delete next.cashback_share_fixed;
    delete next.subtype;
    delete next.is_sync_sheet;
  } else {
    if (personPatch.person_name) {
      next.person_name = personPatch.person_name;
      next.subtype = personPatch.subtype || "lent";
      next.is_sync_sheet = true;
    } else {
      delete next.person_name;
      delete next.subtype;
      delete next.is_sync_sheet;
    }
    if (Number.isFinite(personPatch.cashback_share_fixed) && personPatch.cashback_share_fixed > 0) {
      next.cashback_share_fixed = Math.round(personPatch.cashback_share_fixed);
      delete next.cashback_share_percent;
    } else if (Number.isFinite(personPatch.cashback_share_percent) && personPatch.cashback_share_percent > 0) {
      next.cashback_share_percent = personPatch.cashback_share_percent;
      delete next.cashback_share_fixed;
    } else {
      delete next.cashback_share_percent;
      delete next.cashback_share_fixed;
    }
  }
  if (updateNotes && nextNotes) {
    next.notes = nextNotes;
  }
  return next;
}
