/**
 * Purpose: Derive installment real-cashback, volunteer cost and savings-offset fields.
 * Owns: VIB-only real-cashback policy and volunteer/savings aggregation helpers.
 * Dependencies: analytics/common.mjs and injected database/runtime only.
 * Invariants: all non-VIB accounts earn zero real cashback for installment transactions; live values come from DB.
 */
import { CURRENCY, num } from "./common.mjs";

export const VIB_INSTALLMENT_CARD_NAMES = Object.freeze([
  "Vib Max",
  "VIB Online 2in1",
  "VIB Online 2in1 - Mom",
  "VIB Super Card",
  "VIB Travel Elite",
]);

export function isInstallmentTransaction(row) {
  const subtype = String(row?.subtype || "").trim().toLowerCase();
  const notes = String(row?.notes || "").toLowerCase();
  return subtype === "installment"
    || /(góp|trả góp|installment)/i.test(notes);
}

export function deriveVolunteerCashback(row) {
  const amount = num(row?.amount);
  const shared = num(row?.shared_cashback ?? row?.cashback_share_amount ?? 0);
  const isVib = VIB_INSTALLMENT_CARD_NAMES.some((name) => name.toLowerCase() === String(row?.account_name || "").trim().toLowerCase());
  const installment = isInstallmentTransaction(row);
  const subtype = String(row?.subtype || "").trim().toLowerCase();
  const suppliedReal = row?.real_cashback_earned ?? row?.real_awarded;
  const real = installment && !isVib ? 0 : suppliedReal == null ? null : num(suppliedReal);
  const volunteerCost = real == null ? null : num(Math.max(0, shared - real));
  const savingsOffset = row?.savings_interest_offset == null ? null : num(row.savings_interest_offset);
  return {
    principal_installment: installment && subtype === "lent" ? amount : 0,
    real_cashback_earned: real,
    volunteer_cashback_cost: volunteerCost,
    savings_interest_offset: savingsOffset,
    net_volunteer_balance: real == null || savingsOffset == null ? null : num(real - shared + savingsOffset),
    is_volunteer_cashback: real == null ? null : shared > real,
  };
}

export function summarizeVolunteerCashback(rows) {
  const detail = (rows || []).map((row) => ({ ...row, ...deriveVolunteerCashback(row) }));
  const sum = (field) => detail.some((row) => row[field] == null)
    ? null : num(detail.reduce((total, row) => total + num(row[field]), 0));
  return {
    currency: CURRENCY,
    total_principal_installment: sum("principal_installment"),
    total_shared_cashback: sum("shared_cashback"),
    total_real_cashback: sum("real_cashback_earned"),
    total_volunteer_cashback_cost: sum("volunteer_cashback_cost"),
    total_savings_interest_offset: sum("savings_interest_offset"),
    net_volunteer_balance: sum("net_volunteer_balance"),
    detail,
  };
}
