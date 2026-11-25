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
  const suppliedReal = row?.real_cashback_earned;
  const real = isVib && isInstallmentTransaction(row)
    ? num(suppliedReal === undefined || suppliedReal === null ? row?.real_awarded ?? 0 : suppliedReal)
    : 0;
  const volunteerCost = num(Math.max(0, shared - real));
  const savingsOffset = num(row?.savings_interest_offset ?? 0);
  return {
    principal_installment: isInstallmentTransaction(row) ? amount : 0,
    real_cashback_earned: real,
    volunteer_cashback_cost: volunteerCost,
    savings_interest_offset: savingsOffset,
    net_volunteer_balance: num(real - volunteerCost + savingsOffset),
    is_volunteer_cashback: shared > real,
  };
}

export function summarizeVolunteerCashback(rows) {
  const detail = (rows || []).map((row) => ({ ...row, ...deriveVolunteerCashback(row) }));
  const sum = (field) => num(detail.reduce((total, row) => total + num(row[field]), 0));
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
