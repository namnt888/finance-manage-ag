/**
 * Purpose: Apply the persisted key and posted-row fingerprint guard.
 * Owns: Guarded INSERT construction and decoding the transaction-local duplicate receipt.
 * Dependencies: Core errors.
 * Invariants: Capture and guards share a predicate, time window and atomic batch. No post-commit lookup.
 */
import { BridgeError } from "../core/errors.mjs";

function duplicatePredicate(params, key, matchFingerprint, fp, at) {
  const bind = value => `$${params.push(value)}`;
  const conditions = [];
  const keyRef = key && bind(key);
  if (keyRef) conditions.push(`idempotency_key = ${keyRef}`);
  if (matchFingerprint) {
    const occurred = bind(fp.occurred_at);
    const now = bind(at);
    const person = fp.person_id == null ? "person_id IS NULL" : `person_id = ${bind(fp.person_id)}`;
    conditions.push(`(status = 'posted' AND account_id = ${bind(fp.account_id)}
      AND type = ${bind(fp.type)} AND amount = ${bind(fp.amount)} AND occurred_at = ${occurred}
      AND ${person}
      AND COALESCE(notes, '') = ${bind(fp.notes || "")}
      AND (julianday(created_at) >= julianday(${now}, '-10 minutes')
        OR (date(created_at) = date(${now}) AND julianday(occurred_at) = julianday(${occurred}))))`);
  }
  return { where: conditions.join(" OR "), keyRef };
}

export function guardPreparedTransaction(prepared, parsed, batchAllowDuplicate = false) {
  const key = String(prepared.result?.idempotency_key || parsed.idempotency_key || "").trim() || null;
  const matchFingerprint = parsed.allow_duplicate !== true && !batchAllowDuplicate;
  const at = new Date().toISOString();
  const predicate = params => duplicatePredicate(params, key, matchFingerprint, prepared.primary_fingerprint, at);
  const statements = prepared.reference_check ? [prepared.reference_check] : [];
  let captureIndex = null;
  if (key || matchFingerprint) {
    captureIndex = statements.length;
    const params = [];
    const { where, keyRef } = predicate(params);
    const pair = prepared.result.type !== "transfer" ? "NULL" : `COALESCE(
      (SELECT id FROM public.transactions WHERE type='income' AND idempotency_key = root.idempotency_key || ':paired'),
      (SELECT id FROM public.transactions WHERE type='income' AND notes LIKE 'Từ % chuyển sang%'
       AND substr(notes, -length('[txn:' || root.id || ']')) = '[txn:' || root.id || ']' ORDER BY id LIMIT 1))`;
    statements.push({
      sql: `SELECT root.*, ${pair} AS captured_pair FROM (
        SELECT id, amount, type, account_id, occurred_at, notes, created_at, status,
               idempotency_key, persisted_cycle_tag, debt_cycle_tag, settlement_stage, confirmed_paid_at, settlement_ref
        FROM public.transactions WHERE ${where}
        ORDER BY ${keyRef ? `CASE WHEN idempotency_key = ${keyRef} THEN 0 ELSE 1 END,` : ""} created_at DESC, id LIMIT 1
      ) root`,
      params,
    });
  }
  const primaryIndex = statements.length + prepared.primary_statement_index;
  for (const [index, statement] of prepared.statements.entries()) {
    const returning = index === prepared.primary_statement_index ? " RETURNING id" : "";
    if (captureIndex === null) { statements.push({ ...statement, sql: statement.sql + returning }); continue; }
    const values = statement.sql.match(/\bVALUES\s*\(([\s\S]*)\)\s*$/i);
    if (!values) throw new BridgeError("DUPLICATE_GUARD_ERROR", "transaction INSERT could not be guarded");
    const params = [...statement.params];
    const { where } = predicate(params);
    const prefix = statement.sql.slice(0, values.index).trimEnd();
    // A derived key collision is not a replay: abort the whole transaction.
    const conflict = index === prepared.primary_statement_index ? " ON CONFLICT(idempotency_key) DO NOTHING" : "";
    statements.push({ sql: `${prefix} SELECT ${values[1]} WHERE NOT EXISTS (
      SELECT 1 FROM public.transactions WHERE ${where})${conflict}${returning}`, params });
  }
  return { ...prepared, guarded_statements: statements, primaryIndex, captureIndex };
}

export function submittedReceipt(entry, execution, offset = 0) {
  const primary = execution[offset + entry.primaryIndex];
  // D1 meta.changes includes audit-trigger writes. RETURNING names only the primary leg.
  const rows = primary?.rows ?? primary?.results;
  if (rows?.length === 1 && rows[0].id === entry.result.id) return { ...entry.result, inserted: true, duplicate_skipped: false };
  const capture = entry.captureIndex === null ? null : execution[offset + entry.captureIndex];
  const row = (capture?.rows ?? capture?.results)?.[0];
  if (rows?.length !== 0 || !row?.id) {
    // Never invent an ID or release a claim on an incomplete successful batch response.
    throw Object.assign(new BridgeError("WRITE_OUTCOME_UNKNOWN", "Incomplete ledger transaction receipt"), { writeOutcomeUnknown: true });
  }
  const { captured_pair, ...original } = row;
  return {
    ...entry.result,
    id: original.id,
    settlement_stage: original.settlement_stage,
    confirmed_paid_at: original.confirmed_paid_at,
    settlement_ref: original.settlement_ref,
    paired_transaction_id: captured_pair ?? null,
    duplicate_skipped: true,
    inserted: false,
    warning_code: "DUPLICATE_TRANSACTION_SKIPPED",
    warning: "A matching posted transaction already exists; no ledger row was inserted.",
    original_transaction: original,
  };
}
