/**
 * Purpose: Define system automation settings schema, defaults and pure parsing/date helpers.
 * Owns: SETTINGS_CONFIG_ID, settingsSchema, DEFAULT_SYSTEM_SETTINGS, fmtVnd, mergeSettings, parseVndAmount, getVnNowDetails.
 * Dependencies: zod, autopay/index.mjs (getVnDateParts).
 * Invariants: Pure helpers only; never mutates DB or reads Worker bindings.
 */
import { z } from "zod";
import { getVnDateParts } from "./autopay/index.mjs";

export const SETTINGS_CONFIG_ID = "system_settings_v1";

const hour = z.number().int().min(0).max(23);
const day = z.number().int().min(1).max(31);
const amount = z.number().finite().nonnegative();
const accountName = z.string().trim().min(1);

export const settingsSchema = z.object({
  autopay: z.object({
    morning_hour_vn: hour.optional(), evening_hour_vn: hour.optional(),
  }).passthrough().optional(),
  salary: z.object({
    enabled: z.boolean().optional(), day_of_month: day.optional(), hour_vn: hour.optional(),
    account_name: accountName.optional(), default_amount: amount.optional(),
  }).passthrough().optional(),
  services_digi: z.object({
    source_account: accountName.optional(), target_account: accountName.optional(),
    auto_transfer_enabled: z.boolean().optional(), auto_transfer_day: day.optional(),
    pre_check_enabled: z.boolean().optional(),
    items: z.array(z.object({
      key: z.string().optional(), name: z.string().optional(), amount: amount.optional(),
      pay_day: day.optional(), enabled: z.boolean().optional(),
    }).passthrough()).optional(),
  }).passthrough().optional(),
}).passthrough();

export const DEFAULT_SYSTEM_SETTINGS = {
  autopay: {
    morning_hour_vn: 8,
    evening_hour_vn: 17,
    precondition_days: 10,
    rounding_step_small: 10000,
    rounding_step_large: 100000,
  },
  salary: {
    enabled: true,
    day_of_month: 30,
    hour_vn: 18,
    account_name: "Vcb Salad",
    default_amount: 0,
  },
  services_digi: {
    source_account: "Vcb Salad",
    target_account: "Vcb Digi",
    auto_transfer_enabled: true,
    auto_transfer_day: 1,
    pre_check_enabled: true,
    items: [
      { key: "google_one", name: "Google One", amount: 145456, pay_day: 1, enabled: true },
      { key: "icloud", name: "iCloud", amount: 308900, pay_day: 18, enabled: true },
      { key: "youtube", name: "YouTube", amount: 175456, pay_day: 20, enabled: true },
    ],
  },
};

export function fmtVnd(value) {
  return `${Math.round(Number(value || 0)).toLocaleString("vi-VN")} ₫`;
}

export function mergeSettings(raw) {
  const base = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_SETTINGS));
  if (!raw || typeof raw !== "object") return base;
  if (raw.autopay && typeof raw.autopay === "object") {
    Object.assign(base.autopay, raw.autopay);
  }
  if (raw.salary && typeof raw.salary === "object") {
    Object.assign(base.salary, raw.salary);
  }
  if (raw.services_digi && typeof raw.services_digi === "object") {
    const { items, ...rest } = raw.services_digi;
    Object.assign(base.services_digi, rest);
    if (Array.isArray(items) && items.length > 0) {
      base.services_digi.items = items.map((it) => ({
        key: String(it.key || it.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        name: String(it.name || it.key || "Service").trim(),
        amount: Math.max(0, Math.round(Number(it.amount || 0))),
        pay_day: Math.min(31, Math.max(1, Number(it.pay_day || 1))),
        enabled: it.enabled !== false,
      }));
    }
  }
  return base;
}

export function parseVndAmount(raw) {
  const cleaned = String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!cleaned) return null;
  const trMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)tr(?:(\d+))?$/);
  if (trMatch) {
    const base = Number(trMatch[1].replace(",", ".")) * 1000000;
    const tail = trMatch[2] ? Number(trMatch[2].padEnd(3, "0").slice(0, 3)) * 1000 : 0;
    return Math.round(base + tail);
  }
  const kMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)k$/);
  if (kMatch) return Math.round(Number(kMatch[1].replace(",", ".")) * 1000);
  const digits = cleaned.replace(/[.,₫đd]/g, "");
  if (/^\d+$/.test(digits)) return Number(digits);
  return null;
}

export function getVnNowDetails(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  const parts = getVnDateParts(now);
  const currentHour = vn.getUTCHours();
  const lastDayOfMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
  const tomorrowDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  const tomorrowDay = tomorrowDate.getUTCDate();
  const tomorrowIsoDate = tomorrowDate.toISOString().slice(0, 10);
  return {
    ...parts,
    hour: currentHour,
    lastDayOfMonth,
    tomorrowDay,
    tomorrowIsoDate,
    tomorrowCycleMonth: tomorrowIsoDate.slice(0, 7),
    isLastDayOfMonth: parts.day === lastDayOfMonth,
  };
}
