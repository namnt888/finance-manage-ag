/**
 * Purpose: Make Telegram image drafts smarter from live data and handle the draft's edit buttons.
 * Owns: Account/category/type resolution for a parsed image and the account, category, person, subtype and direction pickers.
 * Dependencies: Injected read-only finance reads and pure draft rules.
 * Invariants: Never writes or approves; every suggestion is shown for review, a user choice is never overridden by a later automatic one.
 */
import { PublicError } from "../core/errors.mjs";
import { foldVietnameseText } from "../core/text.mjs";
import { findAccountByNumber, matchBalances, merchantToken, rankAccountCandidates, resolveType } from "./draft_rules.mjs";

const invalid = () => new Error("Lựa chọn không hợp lệ.");
const EVIDENCE_FIELDS = ["kind", "confidence", "matched_account_id", "balance_after", "balance_before", "confirm", "category_name", "source_account_number", "target_account_number", "target_account_name"];
const attempt = async (call, fallback) => { try { return await call(); } catch { return fallback; } };

function validTimestamp(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

export function createDraftEnrichment({ reads }) {
  async function suggestCategory(env, draft, catalogNames, aiName) {
    const token = merchantToken(draft);
    const history = token ? await attempt(() => reads.suggestCategory?.(env, { token, type: draft.type }), null) : null;
    if (history?.name) return { name: history.name, source: "history" };
    const ai = catalogNames.get(foldVietnameseText(aiName));
    if (ai && foldVietnameseText(ai) !== "uncategorized") return { name: ai, source: "ai" };
    return { name: "Uncategorized", source: "none" };
  }

  async function transferView({ env, parsed, catalog, amount, source, target, sourceCandidates, targetCandidates }) {
    const internal = (catalog?.categories || []).find((row) => foldVietnameseText(row.name) === "internal transfer");
    const draft = { amount, type: "transfer", account_name: source?.name || null, target_account_name: target?.name || null, category_name: internal?.name || "Internal Transfer" };
    const occurredAt = validTimestamp(parsed.occurred_at);
    if (occurredAt) draft.occurred_at = occurredAt;
    if (parsed.notes) draft.notes = parsed.notes;
    if (source && target && source.id !== target.id) {
      return { draft, hints: { accountReason: "number" }, pickKind: null, candidates: [], accountCandidates: [], needsAccountChoice: false };
    }
    const allAccounts = sourceCandidates.length && targetCandidates.length
      ? [...sourceCandidates, ...targetCandidates]
      : (await attempt(() => reads.listAccountCandidates?.(env, { limit: 16 }), [])) || [];
    const transferSide = source ? "target" : "source";
    const candidates = (transferSide === "source" ? sourceCandidates : targetCandidates).length
      ? (transferSide === "source" ? sourceCandidates : targetCandidates)
      : allAccounts;
    return {
      draft,
      hints: {
        transferSide,
        transferCandidates: { source: sourceCandidates, target: targetCandidates },
        transferNumbers: { source: parsed.source_account_number || null, target: parsed.target_account_number || null },
      },
      pickKind: "account",
      candidates,
      accountCandidates: candidates,
      needsAccountChoice: true,
    };
  }

  /** Builds the first preview of an image: type from evidence, account from the balance, category from history. */
  async function enrichImageDraft(env, { parsed, catalog, text }) {
    const accounts = catalog?.accounts || [];
    const confident = Number(parsed.confidence) >= 0.7;
    let amount = Math.abs(Number(parsed.amount));
    let modelType = ["expense", "income"].includes(parsed.type) ? parsed.type : null;
    const before = parsed.balance_before == null ? Number.NaN : Number(parsed.balance_before);
    const afterValue = parsed.balance_after == null ? Number.NaN : Number(parsed.balance_after);
    if (!(amount > 0) && Number.isFinite(before) && Number.isFinite(afterValue) && before !== afterValue) {
      amount = Math.abs(afterValue - before);
      modelType = afterValue > before ? "income" : "expense";
    }
    if (!(amount > 0)) throw new PublicError("Không đọc được số tiền giao dịch từ ảnh. Hãy chụp rõ vùng số tiền rồi gửi lại; Live DB không thay đổi.");
    const byName = (name) => accounts.find((account) => foldVietnameseText(account.name) === foldVietnameseText(name));
    const transferNumbers = [parsed.source_account_number, parsed.target_account_number].filter(Boolean);
    const freshMatches = transferNumbers.length
      ? (await attempt(() => reads.resolveAccountNumbers?.(env, transferNumbers), [])) || []
      : [];
    const candidatesFor = (number) => {
      const local = (accounts || []).filter((account) => findAccountByNumber([account], number));
      const digits = String(number ?? "").replace(/\D/g, "");
      const fresh = freshMatches.find((entry) => entry.number === digits)?.accounts || [];
      return [...new Map([...fresh, ...local].map((account) => [account.id || account.name, account])).values()];
    };
    const sourceCandidates = candidatesFor(parsed.source_account_number);
    const targetCandidates = candidatesFor(parsed.target_account_number);
    const source = sourceCandidates.length === 1 ? sourceCandidates[0] : null;
    const target = targetCandidates.length === 1
      ? targetCandidates[0]
      : (confident && parsed.target_account_name ? byName(parsed.target_account_name) : null);
    if ((source && target && source.id !== target.id)
        || (parsed.type === "transfer" && (source || target || sourceCandidates.length || targetCandidates.length))) {
      return transferView({ env, parsed, catalog, amount, source, target, sourceCandidates, targetCandidates });
    }

    const balances = await attempt(() => reads.listAccountBalances?.(env), []);
    const found = matchBalances(balances, { balanceAfter: parsed.balance_after, amount, type: modelType });
    const { type, corrected, unsure } = resolveType(modelType, found);
    const matches = found.filter((match) => match.recorded || match.direction === type);

    const modelAccount = accounts.find((account) => account.id === parsed.matched_account_id) || (confident ? byName(parsed.account_name) : null);
    const balanceAccount = matches.length === 1 ? byName(matches[0].name) : null;
    const guess = balanceAccount || modelAccount || null;
    const accountReason = balanceAccount ? "balance" : modelAccount ? "model" : null;
    const needsAccountChoice = !guess || (!confident && accountReason !== "balance");
    const account = needsAccountChoice ? null : guess;

    const recent = await attempt(() => reads.listAccountCandidates?.(env, { limit: 8 }), accounts.slice(0, 8));
    const candidates = rankAccountCandidates({ matches, recent: guess && needsAccountChoice ? [guess, ...recent] : recent });

    const draft = Object.fromEntries(Object.entries(parsed).filter(([key]) => !EVIDENCE_FIELDS.includes(key)));
    draft.amount = amount;
    draft.type = type;
    draft.account_name = account?.name || null;
    draft.occurred_at = validTimestamp(parsed.occurred_at);
    if (!draft.occurred_at) delete draft.occurred_at;
    const foldedText = foldVietnameseText(text);
    if (!draft.person_name || !foldedText.includes(foldVietnameseText(draft.person_name))) {
      delete draft.person_name;
      delete draft.subtype;
    }

    const catalogNames = new Map((catalog?.categories || []).map((row) => [foldVietnameseText(row.name), row.name]));
    const category = await suggestCategory(env, draft, catalogNames, parsed.category_name);
    draft.category_name = category.name;

    const hints = {
      accountReason, typeCorrected: corrected, typeUnsure: unsure, categorySource: category.source,
      balanceAfter: Number.isFinite(Number(parsed.balance_after)) ? Number(parsed.balance_after) : null,
    };
    return { draft, hints, pickKind: needsAccountChoice ? "account" : null, candidates, accountCandidates: candidates, needsAccountChoice };
  }

  async function categoryNames(env) {
    const catalog = await attempt(() => reads.getAgentCatalog?.(env), { categories: [] });
    return new Map((catalog.categories || []).map((row) => [foldVietnameseText(row.name), row.name]));
  }

  async function categoryChoices(env, pending) {
    const type = pending.draft.type;
    const recent = (await attempt(() => reads.listRecentCategories?.(env, type, 8), [])).map((row) => row.name);
    const skip = new Set(["balance adjustment", "uncategorized"]);
    const names = [...new Set([...recent, ...(await categoryNames(env)).values()])].filter((name) => !skip.has(foldVietnameseText(name)));
    return names.slice(0, 10).map((name) => ({ name }));
  }

  /** Applies one button action to a pending draft and returns the next view; throws on anything not offered. */
  async function applyDraftAction(env, pending, action, arg) {
    const draft = { ...pending.draft };
    const hints = { ...(pending.hints || {}) };
    const view = (extra = {}) => ({
      draft, hints, pickKind: null, candidates: [], accountCandidates: pending.accountCandidates || [], ...extra,
    });
    const chosen = () => {
      const entry = pending.candidates?.[arg];
      if (!/^\d+$/.test(String(arg)) || !entry?.name) throw invalid();
      return entry;
    };

    switch (action) {
      case "pick_acc": {
        const candidates = await attempt(() => reads.listAccountCandidates?.(env, { limit: 16 }), []);
        if (!candidates.length) throw new Error("Không tải được danh sách tài khoản.");
        hints.fullList = true;
        return view({ pickKind: "account", candidates });
      }
      case "acc": {
        if (pending.pickKind !== "account") throw invalid();
        const entry = chosen();
        if (draft.type === "transfer") {
          const side = hints.transferSide === "target" ? "target" : "source";
          if (side === "source") draft.account_name = entry.name;
          else draft.target_account_name = entry.name;
          hints.accountReason = "user";
          if (side === "source" && !draft.target_account_name) {
            hints.transferSide = "target";
            const targetCandidates = hints.transferCandidates?.target || [];
            const candidates = targetCandidates.length
              ? targetCandidates
              : (await attempt(() => reads.listAccountCandidates?.(env, { limit: 16 }), [])) || [];
            return view({ pickKind: "account", candidates });
          }
          return view();
        }
        draft.account_name = entry.name;
        hints.fullList = false;
        hints.accountReason = "user";
        return view();
      }
      case "pick_cat":
        return view({ pickKind: "category", candidates: await categoryChoices(env, pending) });
      case "cat": {
        if (pending.pickKind !== "category") throw invalid();
        draft.category_name = chosen().name;
        hints.categorySource = "user";
        return view();
      }
      case "pick_ppl": {
        const people = await attempt(() => reads.listRecentPeople?.(env, 8), []);
        return view({ pickKind: "person", candidates: people.map((row) => ({ name: row.name, label: row.label || null })) });
      }
      case "ppl": {
        if (pending.pickKind !== "person") throw invalid();
        if (arg === "x") {
          delete draft.person_name;
          delete draft.subtype;
          return view();
        }
        draft.person_name = chosen().name;
        if (draft.type === "income") {
          draft.subtype = "repayment";
          const repayment = (await categoryNames(env)).get("repayment");
          if (repayment && hints.categorySource !== "user") { draft.category_name = repayment; hints.categorySource = "rule"; }
        } else delete draft.subtype;
        return view();
      }
      case "sub": {
        if (!draft.person_name || !["lent", "none"].includes(arg)) throw invalid();
        if (arg === "lent") draft.subtype = "lent"; else delete draft.subtype;
        return view();
      }
      case "typ": {
        if (!["expense", "income"].includes(arg)) throw invalid();
        draft.type = arg;
        hints.typeCorrected = false;
        hints.typeUnsure = false;
        if (draft.person_name) { if (arg === "income") draft.subtype = "repayment"; else delete draft.subtype; }
        if (hints.categorySource !== "user") {
          const category = await suggestCategory(env, draft, await categoryNames(env), null);
          draft.category_name = category.name;
          hints.categorySource = category.source;
        }
        return view();
      }
      case "back": {
        hints.fullList = false;
        return draft.account_name ? view() : view({ pickKind: "account", candidates: pending.accountCandidates || [] });
      }
      default:
        throw invalid();
    }
  }

  return { enrichImageDraft, applyDraftAction };
}
