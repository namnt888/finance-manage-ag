/**
 * Purpose: Request-level idempotency for finance writes (finance_idempotency table).
 * Owns: key validation, payload fingerprinting (SHA-256 of canonical JSON without idempotency_key), claim/replay,
 *       conflict detection and completion persistence.
 * Dependencies: core/errors.mjs, core/canonical_json.mjs, analytics/common.mjs (parseJson); queryNeon per call.
 * Invariants: same key + same payload replays the stored receipt (idempotent_replay=true) without executing; a
 *             different payload fails IDEMPOTENCY_KEY_REUSED; an unfinished claim fails IDEMPOTENCY_IN_PROGRESS.
 */
import { BridgeError } from "../core/errors.mjs";
import { stableStringify } from "../core/canonical_json.mjs";
import { parseJson } from "./common.mjs";

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Runs execute(persistCompleted) at most once per (operation, idempotency_key). Confirmation: callers invoke it only
 * for confirmed writes; without a key it simply runs execute. Atomicity: execute owns the database transaction and
 * calls persistCompleted inside its commit path. Rollback: a failure before commit deletes the 'processing' claim so
 * the same key can retry, except writeOutcomeUnknown which keeps the claim (WRITE_OUTCOME_UNKNOWN). Post-commit
 * (GAS/Telegram) failures after persistCompleted return the committed receipt with post_commit_failed instead of
 * retrying, so a GAS timeout can never duplicate a write.
 */
export async function runIdempotent(queryNeon, env, operation, args, execute) {
  const rawKey = args.idempotency_key;
  if (rawKey === undefined || rawKey === null || rawKey === "") return await execute();
  const key = String(rawKey).trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new BridgeError("VALIDATION_ERROR", "idempotency_key must be 8-128 chars of letters, digits, '.', '_', ':' or '-'");
  }
  const { idempotency_key: _ignored, ...payload } = args;
  const fingerprint = await sha256Hex(stableStringify(payload));

  const existing = await queryNeon(
    env,
    "SELECT state, response_json FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 LIMIT 1",
    [operation, key]
  );
  const replay = (row) => {
    const stored = parseJson(row.response_json) || {};
    if (stored.fingerprint && stored.fingerprint !== fingerprint) {
      throw new BridgeError("IDEMPOTENCY_KEY_REUSED", "idempotency_key was already used with a different payload");
    }
    if (row.state !== "completed") {
      throw new BridgeError("IDEMPOTENCY_IN_PROGRESS", "a request with this idempotency_key is still processing; check get_finance_audit_logs before retrying with a new key");
    }
    const response = stored.response && typeof stored.response === "object" ? stored.response : { result: stored.response };
    return { ...response, idempotent_replay: true, idempotency_key: key };
  };
  if (existing.length) return replay(existing[0]);

  const claimed = await queryNeon(
    env,
    `INSERT INTO public.finance_idempotency (operation, idempotency_key, state, response_json)
     VALUES ($1, $2, 'processing', $3)
     ON CONFLICT (operation, idempotency_key) DO NOTHING
     RETURNING operation`,
    [operation, key, JSON.stringify({ fingerprint })]
  );
  if (!claimed.length) {
    const raced = await queryNeon(
      env,
      "SELECT state, response_json FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 LIMIT 1",
      [operation, key]
    );
    if (raced.length) return replay(raced[0]);
    throw new BridgeError("IDEMPOTENCY_IN_PROGRESS", "could not claim idempotency_key");
  }

  let committedReceipt;
  const persistCompleted = async (completedResponse) => {
    committedReceipt = completedResponse;
    const transactionId = completedResponse?.id
      || completedResponse?.transaction?.id
      || completedResponse?.results?.[0]?.transaction?.id
      || completedResponse?.after?.id
      || completedResponse?.deleted_backup?.id
      || completedResponse?.backup?.id
      || null;
    await queryNeon(
      env,
      `UPDATE public.finance_idempotency
       SET state = 'completed', transaction_id = $3, response_json = $4, completed_at = now()
       WHERE operation = $1 AND idempotency_key = $2`,
      [operation, key, transactionId ? String(transactionId) : null, JSON.stringify({ fingerprint, response: completedResponse })]
    );
  };

  let response;
  try {
    response = await execute(persistCompleted);
  } catch (error) {
    if (!committedReceipt) {
      if (error?.writeOutcomeUnknown) {
        throw new BridgeError("WRITE_OUTCOME_UNKNOWN", "Database acknowledgement unavailable. The idempotency claim was retained; reconcile this key before any further write.");
      }
      await queryNeon(
        env,
        "DELETE FROM public.finance_idempotency WHERE operation = $1 AND idempotency_key = $2 AND state = 'processing'",
        [operation, key]
      ).catch(() => {});
      throw error;
    }
    response = { ...committedReceipt, post_commit_warnings: [...(committedReceipt.post_commit_warnings || []), "post_commit_failed"] };
  }
  try {
    await persistCompleted(response);
  } catch (error) {
    try {
      await persistCompleted(response);
    } catch {
      const warning = "Idempotency completion could not be persisted after the database write; reconcile the original key before retrying.";
      return {
        ...(response && typeof response === "object" ? response : { result: response }),
        idempotent_replay: false,
        idempotency_key: key,
        idempotency_persisted: false,
        warning,
      };
    }
  }
  return { ...(response && typeof response === "object" ? response : { result: response }), idempotent_replay: false, idempotency_key: key };
}
