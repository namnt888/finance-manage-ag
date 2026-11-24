/**
 * Purpose: Keep a committed mutation replayable before optional receipt enrichment.
 * Owns: Checkpoint ordering and degradation after commit.
 * Dependencies: Injected persistence, summary and sheet callbacks.
 * Invariants: Never retries or rolls back ledger DML.
 */
export async function finishMutation(receipt, onCommitted, enrich) {
  const warnings = [];
  if (onCommitted) {
    try { await onCommitted(receipt); }
    catch (error) { warnings.push(`idempotency_checkpoint_failed: ${error.message}`); }
  }
  let result = { ...receipt };
  try {
    Object.assign(result, await enrich());
    const syncs = [result.sheet_sync, result.sheet_syncs].flat().filter(Boolean);
    if (syncs.some((s) => ["error", "timeout"].includes((s.result ?? s).status))) warnings.push("post_commit_sheet_failed");
  } catch (error) {
    warnings.push(`post_commit_enrichment_failed: ${error.message}`);
  }
  if (warnings.length) result.post_commit_warnings = [...(result.post_commit_warnings || []), ...warnings];
  return result;
}
