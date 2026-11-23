/**
 * Purpose: Apply the persisted key and posted-row fingerprint guard.
 * Owns: Guarded INSERT construction, affected-count interpretation and original receipt lookup.
 * Dependencies: Core errors and injected primary read.
 * Invariants: Does not execute DML; duplicate lookup never uses a stale fallback.
 */
import { BridgeError } from "../core/errors.mjs";

export function sqlStatementChangeCount(result) {
  return Number(result?.rowsAffected ?? result?.changes ?? result?.meta?.changes ?? 0);
}

export function guardPreparedTransaction(prepared, parsed, batchAllowDuplicate = false) {
  const fingerprint = prepared.primary_fingerprint;
  const idempotencyKey = String(prepared.result?.idempotency_key || parsed.idempotency_key || "").trim() || null;
  const allowDuplicate = parsed.allow_duplicate === true || batchAllowDuplicate === true;
  if (!idempotencyKey && allowDuplicate) return { ...prepared, guarded_statements: prepared.statements };

  const guardedStatements = prepared.statements.map((statement, index) => {
    const values = statement.sql.match(/\bVALUES\s*\(([\s\S]*)\)\s*$/i);
    if (!values) throw new BridgeError("DUPLICATE_GUARD_ERROR", "transaction INSERT could not be guarded");
    const params = [...statement.params];
    const add = (value) => { params.push(value); return `$${params.length}`; };
    const keyRef = idempotencyKey ? add(idempotencyKey) : null;
    const accountRef = add(fingerprint.account_id);
    const typeRef = add(fingerprint.type);
    const amountRef = add(fingerprint.amount);
    const occurredRef = add(fingerprint.occurred_at);
    const notesRef = add(fingerprint.notes || "");
    const conditions = [];
    if (keyRef) conditions.push(`idempotency_key = ${keyRef}`);
    if (!allowDuplicate) {
      conditions.push(`(
        status = 'posted'
        AND account_id = ${accountRef}
        AND type = ${typeRef}
        AND amount = ${amountRef}
        AND occurred_at = ${occurredRef}
        AND COALESCE(notes, '') = ${notesRef}
        AND (
          julianday(created_at) >= julianday('now', '-10 minutes')
          OR (
            date(created_at) = date('now')
            AND julianday(occurred_at) = julianday(${occurredRef})
          )
        )
      )`);
    }
    const predicate = conditions.length ? conditions.join(" OR ") : "0";
    const prefix = statement.sql.slice(0, values.index).trimEnd();
    // A collision on a derived :paired/:yield-* key is not a replay of the primary.
    // Let the constraint abort the entire batch rather than silently losing one leg.
    const conflict = index === prepared.primary_statement_index ? " ON CONFLICT(idempotency_key) DO NOTHING" : "";
    return {
      sql: `${prefix} SELECT ${values[1]} WHERE NOT EXISTS (
        SELECT 1 FROM public.transactions WHERE ${predicate}
      )${conflict}`,
      params,
    };
  });
  return { ...prepared, guarded_statements: guardedStatements };
}

export async function findDuplicateTransaction(queryPrimary, env, prepared) {
  const fingerprint = prepared.primary_fingerprint;
  const idempotencyKey = String(prepared.result?.idempotency_key || "").trim() || null;
  const rows = await queryPrimary(
    env,
    `SELECT id, amount, type, account_id, occurred_at, notes, created_at, status,
            idempotency_key, persisted_cycle_tag, debt_cycle_tag
     FROM public.transactions
     WHERE (${idempotencyKey ? "idempotency_key = $1 OR (" : ""}
              status = 'posted'
              AND account_id = ${idempotencyKey ? "$2" : "$1"}
              AND type = ${idempotencyKey ? "$3" : "$2"}
              AND amount = ${idempotencyKey ? "$4" : "$3"}
              AND occurred_at = ${idempotencyKey ? "$5" : "$4"}
              AND COALESCE(notes, '') = ${idempotencyKey ? "$6" : "$5"}
            ${idempotencyKey ? ")" : ""}
       )
     ORDER BY ${idempotencyKey ? "CASE WHEN idempotency_key = $1 THEN 0 ELSE 1 END, " : ""}created_at DESC
     LIMIT 1`,
    idempotencyKey
      ? [idempotencyKey, fingerprint.account_id, fingerprint.type, fingerprint.amount, fingerprint.occurred_at, fingerprint.notes || ""]
      : [fingerprint.account_id, fingerprint.type, fingerprint.amount, fingerprint.occurred_at, fingerprint.notes || ""],
  );
  const original = rows[0];
  if (!original?.id) throw new BridgeError("DUPLICATE_GUARD_ERROR", "Skipped insert but original transaction is unavailable.");
  const paired = prepared.result.type === "transfer" ? await queryPrimary(env,
    `SELECT id FROM public.transactions WHERE type = 'income' AND
       (idempotency_key = $2 OR (notes LIKE 'Từ % chuyển sang%' AND substr(notes, -length($1)) = $1))
       ORDER BY CASE WHEN idempotency_key = $2 THEN 0 ELSE 1 END LIMIT 1`,
    [`[txn:${original.id}]`, original.idempotency_key ? `${original.idempotency_key}:paired` : null]) : [];
  return { original, pairedId: paired[0]?.id || null };
}

export function duplicateSubmitResult(prepared, { original, pairedId }) {
  return {
    ...prepared.result,
    id: original.id,
    paired_transaction_id: pairedId,
    duplicate_skipped: true,
    inserted: false,
    warning_code: "DUPLICATE_TRANSACTION_SKIPPED",
    warning: "A matching posted transaction already exists; no ledger row was inserted.",
    original_transaction: original,
  };
}
