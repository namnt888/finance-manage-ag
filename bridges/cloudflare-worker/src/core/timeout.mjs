/**
 * Purpose: Hard time limits for awaited operations.
 * Owns: withTimeout, isTimeoutError.
 * Dependencies: none.
 * Invariants:
 *  - The timeout message format "Database query timed out after <ms>ms" is matched by sanitizeDatabaseError and by
 *    the Turso client-reset logic; changing it changes fallback behaviour.
 *  - A timeout rejects the caller but cannot cancel the underlying work; the loser promise is observed so a late
 *    rejection never surfaces as an unhandled rejection.
 */

/**
 * Races `promise` against a timer.
 * @param {Promise<T>|T} promise Operation to bound.
 * @param {number} [timeoutMs=10000] Limit in milliseconds.
 * @returns {Promise<T>} Resolves/rejects like `promise`, or rejects with "Database query timed out after <ms>ms".
 * Side effects: schedules and always clears one timer. Read/write: n/a (callers decide).
 * @template T
 */
export async function withTimeout(promise, timeoutMs = 10000) {
  let timer;
  const operation = Promise.resolve(promise);
  operation.catch(() => {});
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Database query timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Recognises the error produced by withTimeout (and equivalent "timed out" driver errors).
 * @param {unknown} error
 * @returns {boolean}
 * Side effects: none.
 */
export function isTimeoutError(error) {
  return /timed out/i.test(String(error?.message || error));
}
