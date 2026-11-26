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

/** A deliberate user-facing message whose existing text has no code prefix. */
export class PublicError extends Error {}

const publicCodes = new Set([
  "ACCOUNT_NOT_FOUND", "ATOMIC_WRITE_UNAVAILABLE", "CATEGORY_NOT_FOUND", "DATABASE_AUTHENTICATION_FAILED",
  "DATABASE_QUERY_ERROR", "DATABASE_QUOTA_BLOCKED", "DATABASE_TIMEOUT", "DATABASE_UNAVAILABLE",
  "DUE_DATE_MISMATCH", "DUPLICATE_GUARD_ERROR", "DUPLICATE_RESOURCE", "HAS_DEPENDENCIES",
  "IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_KEY_REUSED", "INVALID_CONFIRMATION_TOKEN",
  "LEGACY_YIELD_REVIEW_REQUIRED", "LINKED_TRANSACTION_DELETE_REJECTED", "LINKED_TRANSACTION_UPDATE_REJECTED",
  "LOCKED_RECONCILED_TXN", "MCP_TOOL_TIMEOUT", "PRIMARY_AND_FALLBACK_UNAVAILABLE", "RECONCILIATION_BALANCE_MISMATCH",
  "REVIEWED_MUTATION_CHANGED", "SERVICE_TRANSFER_RECEIPT_UNAVAILABLE", "SYSTEM_SETTINGS_INVALID",
  "SYSTEM_SETTINGS_READ_FAILED", "UNKNOWN_TOOL", "VALIDATION_ERROR", "WRITE_OUTCOME_UNKNOWN",
]);
const staleApproval = "Phiên xác nhận đã hết hạn, đã thay đổi hoặc đã được xử lý. Hãy xem lại bản nháp.";
const safeTelegramMessages = new Set([
  staleApproval, "Không thể đổi tài khoản trên thông báo thanh toán.", "Lựa chọn tài khoản không hợp lệ.",
  "Không tải được danh sách tài khoản.", "Lựa chọn không hợp lệ.",
]);
const safeMistralMessage = /^(?:Mistral HTTP [1-5]\d\d|Mistral request timed out after 10 seconds|Mistral request failed|Mistral returned invalid JSON|Mistral returned an invalid draft)$/;
const safeDatabaseMessage = /^(?:(?:DATABASE_AUTHENTICATION_FAILED|DATABASE_QUERY_ERROR|DATABASE_QUOTA_BLOCKED|DATABASE_TIMEOUT|DATABASE_UNAVAILABLE): Turso is unavailable; (?:writes are not sent to D1 fallback|stale fallback reads are disabled for post-commit sync)|PRIMARY_AND_FALLBACK_UNAVAILABLE: Turso and D1 could not serve this read request)$/;

/** Classifies only known application codes; arbitrary driver/provider error codes are never emitted. */
export function publicErrorCode(error) {
  if (error?.writeOutcomeUnknown === true) return "WRITE_OUTCOME_UNKNOWN";
  const message = typeof error?.message === "string" ? error.message : "";
  const trusted = error instanceof BridgeError || error instanceof PublicError || safeDatabaseMessage.test(message);
  const code = trusted && (typeof error?.code === "string" ? error.code : /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1]);
  if (code && publicCodes.has(code)) return code;
  if (/^SQLITE_CONSTRAINT(?:_\w+)?$/.test(error?.code || "")
      || (error?.code === "ERR_SQLITE_ERROR" && (error.errcode & 255) === 19)
      || /^D1_ERROR:[\s\S]*:\s*SQLITE_CONSTRAINT(?:_\w+)?$/.test(message)) return "DATABASE_CONSTRAINT_VIOLATION";
  if (message === staleApproval) return "STALE_APPROVAL";
  if (safeMistralMessage.test(message)) return message.includes("timed out") ? "PROVIDER_TIMEOUT" : "PROVIDER_ERROR";
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "OPERATION_TIMEOUT";
  return "TOOL_EXECUTION_ERROR";
}

/** Redacts configured credentials and URLs from trusted validation details. */
export function redactErrorText(value, secrets = []) {
  let text = String(value);
  for (const secret of secrets.filter((item) => typeof item === "string" && item.length >= 3).sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join("[redacted]");
  }
  return text.replace(/\b(?:https?|libsql|postgres(?:ql)?):\/\/[^\s"'<>]+/gi, "[redacted-url]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]");
}

/** Preserve expected validation/approval messages while suppressing untrusted driver and provider text. */
export function publicErrorMessage(error, secrets = []) {
  const message = typeof error?.message === "string" ? error.message : "";
  if (error?.writeOutcomeUnknown === true) {
    return "WRITE_OUTCOME_UNKNOWN: The write may have committed. Verify the primary database and reconcile the original idempotency key, if present, before retrying.";
  }
  if (publicErrorCode(error) === "DATABASE_CONSTRAINT_VIOLATION") {
    return "DATABASE_CONSTRAINT_VIOLATION: Database constraint rejected the operation";
  }
  if (error instanceof BridgeError || error instanceof PublicError || safeDatabaseMessage.test(message)
      || safeTelegramMessages.has(message) || safeMistralMessage.test(message)) {
    return redactErrorText(message, secrets);
  }
  return "Internal server error";
}

export function publicTelegramError(error, secrets = []) {
  const message = publicErrorMessage(error, secrets);
  return message === "Internal server error"
    ? "Không thể xác nhận kết quả. Hãy kiểm tra Live DB trước khi thử lại."
    : message;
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
