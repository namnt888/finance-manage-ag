/**
 * Purpose: Claim Telegram update IDs exactly once before asynchronous webhook processing.
 * Owns: Durable Telegram-delivery deduplication through the existing finance idempotency store.
 * Dependencies: Injected primary database query adapter.
 * Invariants: A duplicate update returns false; missing test/simulator IDs pass only when no update ID is supplied.
 */
export function createTelegramUpdateClaims({ queryPrimary }) {
  async function claim(env, updateId) {
    if (updateId === undefined || updateId === null) return true;
    if (!Number.isSafeInteger(updateId) || updateId <= 0) return false;
    const rows = await queryPrimary(
      env,
      `INSERT INTO public.finance_idempotency (operation, idempotency_key, state, response_json, completed_at)
       VALUES ('telegram_update', $1, 'processing', '{}', NULL)
       ON CONFLICT (operation, idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [String(updateId)],
    );
    return rows.length === 1;
  }
  async function complete(env, updateId) {
    if (updateId === undefined || updateId === null) return;
    await queryPrimary(
      env,
      `UPDATE public.finance_idempotency
       SET state = 'completed', completed_at = now()
       WHERE operation = 'telegram_update' AND idempotency_key = $1 AND state = 'processing'`,
      [String(updateId)],
    );
  }
  async function release(env, updateId) {
    if (updateId === undefined || updateId === null) return;
    await queryPrimary(
      env,
      `DELETE FROM public.finance_idempotency
       WHERE operation = 'telegram_update' AND idempotency_key = $1 AND state = 'processing'`,
      [String(updateId)],
    );
  }
  return { claim, complete, release };
}
