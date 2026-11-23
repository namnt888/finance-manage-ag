/**
 * Purpose: Serialize JSON independently of object property insertion order.
 * Owns: The existing ledger idempotency fingerprint serialization.
 * Dependencies: None.
 * Invariants: Array order, primitive types and string contents are significant.
 */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
