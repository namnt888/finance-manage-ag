/**
 * Purpose: Resolve account selectors and normalize account identifiers.
 * Owns: Exact, alias and guarded partial account matching.
 * Dependencies: Injected query adapter and core text/error helpers.
 * Invariants: Ambiguous matches fail explicitly; account numbers retain leading zeroes.
 */
import { foldVietnameseText } from "../core/text.mjs";
import { PublicError } from "../core/errors.mjs";

function normalizeAccountText(value) {
  return foldVietnameseText(String(value ?? "").normalize("NFKC")).trim().replace(/\s+/g, " ");
}

function normalizeAccountNumber(value) {
  return normalizeAccountText(value).replace(/[\s-]+/g, "");
}

async function resolveAccountSelector(query, env, selector, { partial = false, activeOnly = false, idOnly = false } = {}) {
  const wanted = normalizeAccountText(selector);
  if (!wanted) throw new PublicError("account selector is required");
  const accounts = await query(env, `SELECT id, name, type, parent_id, initial_balance, credit_limit, billing_day,
    payment_due_day, is_active, account_number, receiver_name FROM public.accounts${activeOnly ? " WHERE is_active = true" : ""}`);
  const one = (rows) => {
    if (rows.length > 1) throw new PublicError("Account lookup is ambiguous; use account_id");
    return rows[0] || null;
  };
  let found = one(accounts.filter((row) => normalizeAccountText(row.id) === wanted));
  if (found || idOnly) return found;
  found = one(accounts.filter((row) => normalizeAccountText(row.name) === wanted));
  if (found) return found;
  const aliases = await query(env, "SELECT alias, target_name FROM public.agent_aliases WHERE target_type = 'account'");
  const targets = new Set(aliases.filter((row) => normalizeAccountText(row.alias) === wanted)
    .map((row) => normalizeAccountText(row.target_name)));
  const aliasMatches = accounts.filter((row) => targets.has(normalizeAccountText(row.name)));
  if (targets.size && !aliasMatches.length) throw new PublicError("Account alias target not found; use account_id");
  const number = normalizeAccountNumber(selector);
  found = one(accounts.filter((row) =>
    targets.has(normalizeAccountText(row.name))
    || (number && normalizeAccountNumber(row.account_number) === number)
    || (normalizeAccountText(row.receiver_name) && normalizeAccountText(row.receiver_name) === wanted)));
  if (found) return found;
  if (partial) return one(accounts.filter((row) => normalizeAccountText(row.name).includes(wanted)));
  return null;
}

export const accountLookup = { normalizeAccountText, normalizeAccountNumber, resolveAccountSelector };
