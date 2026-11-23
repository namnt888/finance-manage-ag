/**
 * Purpose: Structured error type and secret-safe error classification shared by every layer.
 * Owns: BridgeError, sanitizeDatabaseError.
 * Dependencies: none.
 * Invariants:
 *  - BridgeError.message is always "<CODE>: <detail>" and .code is the bare code; the MCP transport derives
 *    error.data.error_code from either form.
 *  - sanitizeDatabaseError returns only a stable code, never driver text, URLs or credentials.
 */

export class BridgeError extends Error {
  /**
   * @param {string} code Stable UPPER_SNAKE code, for example VALIDATION_ERROR.
   * @param {string} message Human-readable detail; the code is prefixed automatically.
   * Side effects: none. Read/write: n/a.
   */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/**
 * Maps any database or driver failure to a stable code that is safe to log and return to clients.
 * Pattern order is significant: authentication wins over timeout, then quota, then query errors;
 * anything else is reported as unavailable.
 * @param {unknown} error Error, string or any thrown value.
 * @returns {"database_authentication_failed"|"database_timeout"|"database_quota_blocked"|"database_query_error"|"database_unavailable"}
 * Side effects: none. Timeout/fallback: n/a (classification only). Read/write: n/a.
 */
export function sanitizeDatabaseError(error) {
  const message = String(error?.message || error || "Unknown database error");
  if (/unauthorized|auth|token|credential/i.test(message)) return "database_authentication_failed";
  if (/timeout|timed out/i.test(message)) return "database_timeout";
  if (/quota|limit|blocked/i.test(message)) return "database_quota_blocked";
  if (/no such|syntax|input error/i.test(message)) return "database_query_error";
  return "database_unavailable";
}
