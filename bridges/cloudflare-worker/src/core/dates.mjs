/**
 * Purpose: Vietnam-time (UTC+7, no DST) and ISO date helpers used by ledger, cycle and reporting code.
 * Owns: formatVietnamTimestamp, normalizeOccurredAt, isoDateTodayVietnam, requireIsoDate, currentFinanceMonth,
 *       previousMonths, monthDistance, computeCycleTagJs.
 * Dependencies: core/errors.mjs only.
 * Invariants:
 *  - Pure computation: no database, network or Worker bindings; the only ambient input is the system clock.
 *  - Calendar dates are Asia/Ho_Chi_Minh (UTC+7). Date-only and "YYYY-MM-DD HH:mm" inputs are interpreted in +07:00.
 *  - requireIsoDate throws a plain Error (not BridgeError): callers rely on the resulting TOOL_EXECUTION_ERROR code.
 */
import { BridgeError } from "./errors.mjs";

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Renders a stored timestamp as Vietnam local time without zone suffix.
 * @param {string|Date|null|undefined} value ISO/SQLite timestamp; empty input yields "".
 * @returns {string} "YYYY-MM-DDTHH:mm:ss" in UTC+7, or the raw text (space→T, 19 chars) when unparsable.
 * Side effects: none. Read/write: n/a.
 */
export function formatVietnamTimestamp(value) {
  if (!value) return "";
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    return String(value).replace(" ", "T").slice(0, 19);
  }
  return new Date(parsed.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 19);
}

/**
 * Normalises a user/tool supplied occurred_at into a UTC ISO string for storage.
 * Accepts ISO-8601 with offset, "YYYY-MM-DD HH:mm[:ss]" and "YYYY-MM-DD" (both interpreted as +07:00).
 * @param {string|Date|null|undefined} value Missing value means "now".
 * @returns {string} UTC ISO-8601 (toISOString) timestamp.
 * @throws {BridgeError} VALIDATION_ERROR when the text is not a recognisable date.
 * Side effects: none. Read/write: n/a.
 */
export function normalizeOccurredAt(value) {
  if (!value) return new Date().toISOString();
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(text)) {
    return new Date(`${text.replace(" ", "T")}+07:00`).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return new Date(`${text}T00:00:00+07:00`).toISOString();
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new BridgeError("VALIDATION_ERROR", `Invalid occurred_at: ${value}`);
  return parsed.toISOString();
}

/**
 * Current calendar date in Vietnam.
 * @returns {string} "YYYY-MM-DD".
 * Side effects: reads the system clock. Read/write: n/a.
 */
export function isoDateTodayVietnam() {
  return new Date(Date.now() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Validates a strict YYYY-MM-DD calendar date (rejects 2026-02-30 and similar).
 * @param {unknown} value Candidate text.
 * @param {string} fieldName Name used in the error message.
 * @returns {string} The trimmed, validated date.
 * @throws {Error} Plain Error "<field> must use YYYY-MM-DD format" / "<field> is not a valid date".
 * Side effects: none. Read/write: n/a.
 */
export function requireIsoDate(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`${fieldName} must use YYYY-MM-DD format`);
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new Error(`${fieldName} is not a valid date`);
  }
  return text;
}

/**
 * Current finance month in Vietnam.
 * @returns {string} "YYYY-MM".
 * Side effects: reads the system clock. Read/write: n/a.
 */
export function currentFinanceMonth() {
  return isoDateTodayVietnam().slice(0, 7);
}

/**
 * Lists `months` consecutive month tags ending at `anchor`, oldest first.
 * @param {number} months Count of months to return.
 * @param {string} [anchor] Last month, "YYYY-MM"; defaults to the current Vietnam month.
 * @returns {string[]} Month tags, e.g. ["2026-09","2026-10","2026-11"].
 * Side effects: none (clock only through the default anchor). Read/write: n/a.
 */
export function previousMonths(months, anchor = currentFinanceMonth()) {
  const [year, month] = anchor.split("-").map(Number);
  return Array.from({ length: months }, (_, index) => {
    const total = year * 12 + (month - 1) - index;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  }).reverse();
}

/**
 * Signed distance in months between two "YYYY-MM" tags (positive when `toMonth` is later).
 * @param {string} fromMonth
 * @param {string} toMonth
 * @returns {number|null} Months, or null when either tag is malformed.
 * Side effects: none. Read/write: n/a.
 */
export function monthDistance(fromMonth, toMonth) {
  const from = fromMonth.match(/^(\d{4})-(\d{2})$/);
  const to = toMonth.match(/^(\d{4})-(\d{2})$/);
  if (!from || !to) return null;
  return (Number(to[1]) * 12 + Number(to[2])) - (Number(from[1]) * 12 + Number(from[2]));
}

/**
 * Cashback/statement cycle tag for a transaction instant: the Vietnam month, advanced by one when the day is on or
 * after the card billing day.
 * @param {string|null|undefined} isoStr Transaction instant; missing means "now".
 * @param {number|string|null|undefined} billingDay Card billing day of month (1-31); falsy/0 disables the roll-over.
 * @returns {string} "YYYY-MM" cycle tag.
 * Side effects: none (clock only when `isoStr` is empty). Read/write: n/a.
 */
export function computeCycleTagJs(isoStr, billingDay) {
  const d = isoStr ? new Date(isoStr) : new Date();
  const vn = new Date(d.getTime() + 7 * 3600 * 1000);
  let y = vn.getUTCFullYear();
  let m = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  if (billingDay && Number(billingDay) > 0 && day >= Number(billingDay)) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}
