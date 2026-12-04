/**
 * Phase 1 unit characterization for core/*: version identifiers, error classification, timeouts and Vietnam-date helpers.
 * Expected values were derived from the pre-refactor definitions (see the differential check in DONE.md) and use only
 * timezone-independent inputs so the suite is stable on any machine/CI clock.
 */
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { BridgeError as FullpowerBridgeError, MIGRATION_VERSION as FullpowerMigration, SCHEMA_VERSION as FullpowerSchema } from "../src/analytics/index.mjs";
import {
  computeCycleTagJs,
  currentFinanceMonth,
  formatVietnamTimestamp,
  isoDateTodayVietnam,
  monthDistance,
  normalizeOccurredAt,
  previousMonths,
  requireIsoDate,
} from "../src/core/dates.mjs";
import { BridgeError, sanitizeDatabaseError } from "../src/core/errors.mjs";
import { isTimeoutError, withTimeout } from "../src/core/timeout.mjs";
import { BRIDGE_VERSION, MIGRATION_VERSION, SCHEMA_VERSION, VERSION_INFO } from "../src/core/version.mjs";

test("version identifiers are frozen contract values and analytics/index keeps the fullpower re-exports", () => {
  assert.equal(BRIDGE_VERSION, "2026.12.04.1");
  assert.equal(SCHEMA_VERSION, "2026.12.04.1");
  assert.equal(MIGRATION_VERSION, "20_add_autopay_settlement_stage");
  assert.deepEqual(VERSION_INFO, { bridge_version: BRIDGE_VERSION, schema_version: SCHEMA_VERSION, migration_version: MIGRATION_VERSION });
  assert.ok(Object.isFrozen(VERSION_INFO));
  assert.equal(FullpowerSchema, SCHEMA_VERSION);
  assert.equal(FullpowerMigration, MIGRATION_VERSION);
  assert.equal(FullpowerBridgeError, BridgeError, "analytics/index must re-export the single BridgeError class");
});

test("BridgeError prefixes the code in the message and exposes the bare code", () => {
  const error = new BridgeError("VALIDATION_ERROR", "amount must be positive");
  assert.ok(error instanceof Error);
  assert.equal(error.message, "VALIDATION_ERROR: amount must be positive");
  assert.equal(error.code, "VALIDATION_ERROR");
});

test("sanitizeDatabaseError returns stable secret-free codes in a fixed precedence order", () => {
  const cases = [
    [new Error("Unauthorized"), "database_authentication_failed"],
    ["invalid token supplied", "database_authentication_failed"],
    [new Error("bad credential"), "database_authentication_failed"],
    [new Error("Database query timed out after 10000ms"), "database_timeout"],
    ["request timeout", "database_timeout"],
    [new Error("quota exceeded"), "database_quota_blocked"],
    ["rate limit hit", "database_quota_blocked"],
    ["IP blocked", "database_quota_blocked"],
    [new Error("no such table: transactions"), "database_query_error"],
    ["near \"FROM\": syntax error", "database_query_error"],
    ["fetch failed", "database_unavailable"],
    [null, "database_unavailable"],
    [undefined, "database_unavailable"],
    [{}, "database_unavailable"],
    [new Error("auth timeout"), "database_authentication_failed"],
    [new Error("timed out: quota"), "database_timeout"],
  ];
  for (const [input, expected] of cases) assert.equal(sanitizeDatabaseError(input), expected, `input: ${String(input?.message ?? input)}`);
  assert.ok(!sanitizeDatabaseError(new Error("libsql://secret-host.turso.io token=abc")).includes("secret-host"));
});

test("withTimeout resolves, rejects and times out with the fixed message", async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50), 7);
  assert.equal(await withTimeout(5, 50), 5);
  await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 50), /^Error: boom$/);
  await assert.rejects(
    withTimeout(new Promise((resolve) => setTimeout(() => resolve("late"), 200)), 20),
    (error) => error.message === "Database query timed out after 20ms",
  );
});

test("withTimeout observes a late rejection so it never becomes an unhandled rejection", async () => {
  const unhandled = [];
  const listener = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", listener);
  try {
    await assert.rejects(
      withTimeout(new Promise((_, reject) => setTimeout(() => reject(new Error("late failure")), 60)), 10),
      /timed out after 10ms/,
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
  } finally {
    process.off("unhandledRejection", listener);
  }
  assert.deepEqual(unhandled, []);
});

test("isTimeoutError recognises withTimeout failures and driver 'timed out' errors only", () => {
  assert.equal(isTimeoutError(new Error("Database query timed out after 10ms")), true);
  assert.equal(isTimeoutError("Request TIMED OUT"), true);
  assert.equal(isTimeoutError(new Error("timeout")), false, "plain 'timeout' is classified by sanitizeDatabaseError, not here");
  assert.equal(isTimeoutError(null), false);
});

test("formatVietnamTimestamp renders UTC+7 and falls back to raw text", () => {
  assert.equal(formatVietnamTimestamp("2026-11-23T10:00:00Z"), "2026-11-23T17:00:00");
  assert.equal(formatVietnamTimestamp("2026-11-23T20:30:15.999+07:00"), "2026-11-23T20:30:15");
  assert.equal(formatVietnamTimestamp(null), "");
  assert.equal(formatVietnamTimestamp(""), "");
  assert.equal(formatVietnamTimestamp("garbage garbage garbage garbage"), "garbageTgarbage gar");
});

test("normalizeOccurredAt interprets date-only and space-separated input in +07:00", () => {
  assert.equal(normalizeOccurredAt("2026-11-23T10:00:00+07:00"), "2026-11-23T03:00:00.000Z");
  assert.equal(normalizeOccurredAt("2026-11-23T10:00:00Z"), "2026-11-23T10:00:00.000Z");
  assert.equal(normalizeOccurredAt("2026-11-23 10:30"), "2026-11-23T03:30:00.000Z");
  assert.equal(normalizeOccurredAt("2026-11-23 10:30:15"), "2026-11-23T03:30:15.000Z");
  assert.equal(normalizeOccurredAt("2026-11-23"), "2026-11-22T17:00:00.000Z");
  assert.equal(normalizeOccurredAt("  2026-11-23  "), "2026-11-22T17:00:00.000Z");
  assert.equal(normalizeOccurredAt("Nov 23, 2026 10:00 UTC"), "2026-11-23T10:00:00.000Z");
});

test("normalizeOccurredAt defaults to now and rejects garbage with VALIDATION_ERROR", () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T10:00:00Z") });
  try {
    assert.equal(normalizeOccurredAt(undefined), "2026-11-23T10:00:00.000Z");
    assert.equal(normalizeOccurredAt(""), "2026-11-23T10:00:00.000Z");
  } finally {
    mock.timers.reset();
  }
  assert.throws(() => normalizeOccurredAt("garbage"), (error) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.equal(error.message, "VALIDATION_ERROR: Invalid occurred_at: garbage");
    return true;
  });
});

test("isoDateTodayVietnam and currentFinanceMonth roll over at UTC+7 midnight", () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T16:59:59Z") });
  try {
    assert.equal(isoDateTodayVietnam(), "2026-11-23");
    assert.equal(currentFinanceMonth(), "2026-11");
    mock.timers.setTime(new Date("2026-11-23T17:00:00Z").getTime());
    assert.equal(isoDateTodayVietnam(), "2026-11-24");
    mock.timers.setTime(new Date("2026-11-30T17:00:00Z").getTime());
    assert.equal(isoDateTodayVietnam(), "2026-12-01");
    assert.equal(currentFinanceMonth(), "2026-12");
    assert.deepEqual(previousMonths(3), ["2026-10", "2026-11", "2026-12"]);
  } finally {
    mock.timers.reset();
  }
});

test("previousMonths and monthDistance handle year boundaries and malformed tags", () => {
  assert.deepEqual(previousMonths(3, "2026-02"), ["2025-12", "2026-01", "2026-02"]);
  assert.deepEqual(previousMonths(2, "2026-01"), ["2025-12", "2026-01"]);
  assert.deepEqual(previousMonths(0, "2026-01"), []);
  assert.equal(monthDistance("2026-01", "2026-12"), 11);
  assert.equal(monthDistance("2026-12", "2026-01"), -11);
  assert.equal(monthDistance("2025-12", "2026-01"), 1);
  assert.equal(monthDistance("x", "2026-01"), null);
  assert.equal(monthDistance("2026-01", "2026-1"), null);
});

test("requireIsoDate throws plain Errors (not BridgeError) for malformed or impossible dates", () => {
  assert.equal(requireIsoDate(" 2026-11-23 ", "start_date"), "2026-11-23");
  for (const [input, message] of [
    ["2026-11-3", "start_date must use YYYY-MM-DD format"],
    ["23/11/2026", "start_date must use YYYY-MM-DD format"],
    [null, "start_date must use YYYY-MM-DD format"],
    ["2026-02-30", "start_date is not a valid date"],
    ["2026-13-01", "start_date is not a valid date"],
  ]) {
    assert.throws(() => requireIsoDate(input, "start_date"), (error) => {
      assert.equal(error.constructor, Error);
      assert.equal(error.code, undefined, "must not carry a BridgeError code (clients expect TOOL_EXECUTION_ERROR)");
      assert.equal(error.message, message);
      return true;
    });
  }
});

test("computeCycleTagJs advances the cycle on/after the billing day in Vietnam time", () => {
  assert.equal(computeCycleTagJs("2026-11-19T10:00:00+07:00", 20), "2026-11");
  assert.equal(computeCycleTagJs("2026-11-20T10:00:00+07:00", 20), "2026-12");
  assert.equal(computeCycleTagJs("2026-12-25T10:00:00+07:00", 20), "2027-01");
  assert.equal(computeCycleTagJs("2026-12-25T10:00:00+07:00", "20"), "2027-01");
  assert.equal(computeCycleTagJs("2026-11-20T10:00:00+07:00", 0), "2026-11");
  assert.equal(computeCycleTagJs("2026-11-20T10:00:00+07:00", null), "2026-11");
  assert.equal(computeCycleTagJs("2026-11-30T20:00:00Z", 0), "2026-12", "UTC evening is already the next Vietnam day");
});

before(() => {
  mock.timers.reset();
});

after(() => {
  mock.timers.reset();
});
