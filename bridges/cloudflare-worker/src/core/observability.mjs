/**
 * Purpose: Emit structured, secret-safe Worker failure diagnostics.
 * Owns: Version/fingerprint, allowlisted route/operation/phase, error code and elapsed time.
 * Dependencies: Pure core version and error classification.
 * Invariants: Never logs URLs, request data, credentials, exception text or provider bodies.
 */
import { publicErrorCode } from "./errors.mjs";
import { VERSION_INFO } from "./version.mjs";

const routes = new Set(["http", "mcp", "telegram", "cron"]);
const phases = new Set(["request", "tool", "callback", "fast_path", "agent", "process", "scheduled"]);
const infrastructureOperations = [
  "http_request", "unknown_operation", "finance_read", "finance_write", "finance_simulate",
  "telegram_callback", "telegram_fast_path", "telegram_agent", "telegram_process", "primary_probe",
  "hourly_cron", "autopay_08h", "autopay_17h",
];

export function createBridgeObserver({ tools, fingerprint, sink = console.error }) {
  const operations = new Set(infrastructureOperations);
  function failure({ route, operation, phase, error, startedAt }) {
    const elapsed = performance.now() - startedAt;
    const registryFingerprint = fingerprint();
    if (!/^fnv1a-[0-9a-f]{8}$/.test(registryFingerprint)) throw new Error("Invalid registry fingerprint");
    sink(JSON.stringify({
      event: "bridge_error",
      ...VERSION_INFO,
      registry_fingerprint: registryFingerprint,
      route: routes.has(route) ? route : "http",
      operation: operations.has(operation) || tools.some((tool) => tool.name === operation) ? operation : "unknown_operation",
      phase: phases.has(phase) ? phase : "request",
      error_code: publicErrorCode(error),
      duration_ms: Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : 0,
    }));
  }
  function watch(promise, context) {
    const startedAt = performance.now();
    return Promise.resolve(promise).catch((error) => {
      failure({ ...context, error, startedAt });
    });
  }
  return { failure, watch };
}
