/**
 * Purpose: Database backend selection and process-wide connection diagnostics.
 * Owns: useTurso, useD1, getDbBackend, DATABASE_RUNTIME, recordDatabaseSuccess.
 * Dependencies: none.
 * Invariants:
 *  - Backend choice is derived only from `env.DB_BACKEND` (and the presence of the D1 binding when unset); Turso is the
 *    configured primary, D1 and legacy Postgres are fallbacks.
 *  - DATABASE_RUNTIME is a single mutable object per isolate. Health/status tools and the analytics modules keep a
 *    reference to it, so it must be mutated in place and never replaced.
 */

/**
 * @param {{DB_BACKEND?: string}} env Worker environment.
 * @returns {boolean} True when Turso/libSQL is the selected backend ("turso" or "libsql").
 * Side effects: none. Read/write: n/a.
 */
export function useTurso(env) {
  const mode = String(env.DB_BACKEND || "").trim().toLowerCase();
  return mode === "turso" || mode === "libsql";
}

/**
 * @param {{DB_BACKEND?: string, DB?: unknown}} env Worker environment.
 * @returns {boolean} True when Cloudflare D1 is selected ("d1"), or when DB_BACKEND is unset and a D1 binding exists.
 * Side effects: none. Read/write: n/a.
 */
export function useD1(env) {
  const mode = String(env.DB_BACKEND || "").trim().toLowerCase();
  return mode === "d1" || (!mode && Boolean(env.DB));
}

/**
 * @param {object} env Worker environment.
 * @returns {"turso"|"d1"|"postgres"} Selected backend; anything that is neither Turso nor D1 is legacy Postgres.
 * Side effects: none. Read/write: n/a.
 */
export function getDbBackend(env) {
  if (useTurso(env)) return "turso";
  if (useD1(env)) return "d1";
  return "postgres";
}

/** Live view of which database served the last request and the last failure; reported by health/status tools. */
export const DATABASE_RUNTIME = {
  configuredPrimary: "turso",
  activeDatabase: null,
  fallbackActive: false,
  lastSuccessfulQueryAt: null,
  lastSuccessfulDatabase: null,
  lastError: null,
};

/**
 * Records that `backend` just served a query successfully.
 * @param {"turso"|"d1"|"postgres"} backend Database that answered.
 * @param {boolean} fallbackActive True when a non-primary database served the request.
 * Side effects: mutates DATABASE_RUNTIME (never clears lastError). Read/write: n/a.
 */
export function recordDatabaseSuccess(backend, fallbackActive) {
  DATABASE_RUNTIME.activeDatabase = backend;
  DATABASE_RUNTIME.fallbackActive = fallbackActive;
  DATABASE_RUNTIME.lastSuccessfulQueryAt = new Date().toISOString();
  DATABASE_RUNTIME.lastSuccessfulDatabase = backend;
}
