/**
 * Golden-master helper for Phase 1 characterization tests.
 * Expected values live in tests/fixtures/phase1-golden.json and were captured from the pre-refactor Worker.
 * Regenerate deliberately (and review the diff) with: UPDATE_PHASE1_GOLDEN=1 node --test tests/<file>
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const goldenPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/phase1-golden.json");
const updating = process.env.UPDATE_PHASE1_GOLDEN === "1";

function readGolden() {
  return fs.existsSync(goldenPath) ? JSON.parse(fs.readFileSync(goldenPath, "utf8")) : {};
}

/** Replaces values that legitimately change between runs (latency, clocks) with a marker. */
export function scrubVolatile(value) {
  if (Array.isArray(value)) return value.map(scrubVolatile);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      /_ms$|^server_time$|^last_successful_query$|^at$/.test(key) ? "<volatile>" : scrubVolatile(entry),
    ]));
  }
  return value;
}

export function expectGolden(name, actual) {
  const normalized = JSON.parse(JSON.stringify(actual));
  if (updating) {
    const golden = readGolden();
    golden[name] = normalized;
    const sorted = Object.fromEntries(Object.entries(golden).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(goldenPath, `${JSON.stringify(sorted, null, 2)}\n`);
    return;
  }
  const golden = readGolden();
  assert.ok(name in golden, `missing golden "${name}" in tests/fixtures/phase1-golden.json`);
  assert.deepEqual(normalized, golden[name], `golden mismatch for "${name}"`);
}
