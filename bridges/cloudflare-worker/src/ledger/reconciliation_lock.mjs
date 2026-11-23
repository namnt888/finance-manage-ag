/**
 * Purpose: Check reconciliation locks before a mutation.
 * Owns: Lock diagnostics for selected and cascade IDs.
 * Dependencies: Core errors and injected read.
 * Invariants: Read-only preflight; commit predicates separately protect against races.
 */
import { BridgeError } from "../core/errors.mjs";

export function createLockGuard({ queryNeon }) {
  async function assertTransactionsUnlocked(env, txnIds, overrideLock = false) {
    const ids = [...new Set((txnIds || []).filter(Boolean).map(String))];
    if (!ids.length || overrideLock === true) return;
    const refs = ids.map((_, index) => `$${index + 1}::uuid`).join(", ");
    const locked = await queryNeon(
      env,
      `SELECT t.id, t.recon_status, t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            a.name AS account_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     WHERE t.id IN (${refs})
       AND COALESCE(t.recon_status, 'unreconciled') = 'locked'`,
      ids
    );
    if (locked.length) {
      const error = new BridgeError(
        "LOCKED_RECONCILED_TXN",
        `Cannot mutate locked reconciliation transaction(s): ${locked.map((row) => row.id).join(", ")}. Repeat with override_lock=true only after explicit review.`
      );
      error.data = { locked_transactions: locked };
      throw error;
    }
  }

  return assertTransactionsUnlocked;
}
