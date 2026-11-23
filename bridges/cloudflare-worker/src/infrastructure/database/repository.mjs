/**
 * Purpose: The only database entry point for application code: routes reads/writes to the right backend and owns the
 * Turso-primary / D1-read-fallback policy.
 * Owns: queryPrimary, queryNeon, executeSqlTransaction, isReadOnlySql.
 * Dependencies: core/errors.mjs, sql_compat.mjs, infrastructure/database/{runtime,turso,d1,postgres}.mjs.
 * Invariants:
 *  - Turso is primary. D1 may answer ONLY read-only SQL (SELECT/WITH/PRAGMA) after a Turso failure and only while
 *    DB_READ_FALLBACK_ENABLED is not "false". Writes never fall back: no INSERT/UPDATE/DELETE/DDL is ever sent to D1
 *    while Turso is the selected backend, so the two databases cannot diverge.
 *  - queryPrimary never falls back at all (used for post-commit reads that must not observe stale data).
 *  - Atomic multi-statement writes exist only on Turso (primary) or D1 (when explicitly selected); legacy Postgres is
 *    recovery-only.
 *  - Environment is always injected (`env` parameter); nothing here reads Worker bindings from module scope.
 *  - Failure messages are fixed-format and secret-free (<CODE>: Turso is unavailable; ...).
 */
import { sanitizeDatabaseError } from "../../core/errors.mjs";
import { translatePgToSqlite } from "../../sql_compat.mjs";
import { batchD1, executeD1 } from "./d1.mjs";
import { executePostgres } from "./postgres.mjs";
import { DATABASE_RUNTIME, recordDatabaseSuccess, useD1, useTurso } from "./runtime.mjs";
import { batchTurso, executeTurso, resetTursoClient } from "./turso.mjs";

/**
 * Classifies SQL as safe to answer from the D1 fallback.
 * @param {string} sql Statement text.
 * @returns {boolean} True only when the statement starts with SELECT, WITH or PRAGMA.
 * Side effects: none. Read/write: this is the read-only gate for the fallback.
 */
export function isReadOnlySql(sql) {
  return /^\s*(?:SELECT|WITH|PRAGMA)\b/i.test(String(sql || ""));
}

/**
 * Single statement on the primary database with no stale fallback.
 * @param {object} env Worker environment.
 * @param {string} sql Postgres-flavoured SQL with $1.. placeholders.
 * @param {unknown[]} [params=[]] Positional parameters.
 * @param {number} [timeoutMs=10000] Turso limit in milliseconds.
 * @returns {Promise<Record<string, unknown>[]>} Rows (plain objects).
 * @throws {Error} "<DATABASE_*>: Turso is unavailable; stale fallback reads are disabled for post-commit sync".
 * Side effects: updates DATABASE_RUNTIME (success or lastError); resets the Turso client on timeout/unavailable.
 * Fallback: none on Turso. When Turso is not the selected backend this delegates to queryNeon. Read/write: caller's SQL.
 */
export async function queryPrimary(env, sql, params = [], timeoutMs = 10000) {
  if (!useTurso(env)) return await queryNeon(env, sql, params);
  const { sql: sSql, params: sParams } = translatePgToSqlite(sql, params);
  try {
    const rows = await executeTurso(env, { sql: sSql, args: sParams }, timeoutMs);
    recordDatabaseSuccess("turso", false);
    return rows;
  } catch (error) {
    const errorCode = sanitizeDatabaseError(error);
    if (errorCode === "database_timeout" || errorCode === "database_unavailable") resetTursoClient();
    DATABASE_RUNTIME.lastError = { code: errorCode, at: new Date().toISOString() };
    throw new Error(`${errorCode.toUpperCase()}: Turso is unavailable; stale fallback reads are disabled for post-commit sync`);
  }
}

/**
 * Default query entry point: Turso when selected (10s timeout), else D1, else legacy Postgres.
 * @param {object} env Worker environment.
 * @param {string} sql Postgres-flavoured SQL with $1.. placeholders.
 * @param {unknown[]} [params=[]] Positional parameters.
 * @returns {Promise<Record<string, unknown>[]>} Rows (plain objects).
 * @throws {Error} "<DATABASE_*>: Turso is unavailable; writes are not sent to D1 fallback" (write SQL or fallback
 *   disabled), "PRIMARY_AND_FALLBACK_UNAVAILABLE: ..." (read SQL and D1 also failed), or the backend's own error.
 * Side effects: updates DATABASE_RUNTIME; resets the Turso client on timeout/unavailable; executes the caller's SQL.
 * Fallback: read-only SQL only, to D1, when `env.DB` exists and DB_READ_FALLBACK_ENABLED !== "false".
 * Read/write: accepts both, but writes are never rerouted away from the primary.
 */
export async function queryNeon(env, sql, params = []) {
  if (useTurso(env)) {
    const { sql: sSql, params: sParams } = translatePgToSqlite(sql, params);
    try {
      const rows = await executeTurso(env, { sql: sSql, args: sParams }, 10000);
      recordDatabaseSuccess("turso", false);
      return rows;
    } catch (error) {
      const errorCode = sanitizeDatabaseError(error);
      if (errorCode === "database_timeout" || errorCode === "database_unavailable") resetTursoClient();
      DATABASE_RUNTIME.lastError = { code: errorCode, at: new Date().toISOString() };
      const allowReadFallback = String(env.DB_READ_FALLBACK_ENABLED || "true").toLowerCase() !== "false";
      if (isReadOnlySql(sql) && env.DB && allowReadFallback) {
        try {
          const fallbackRows = await executeD1(env, sql, params);
          recordDatabaseSuccess("d1", true);
          return fallbackRows;
        } catch (fallbackError) {
          DATABASE_RUNTIME.lastError = {
            code: "primary_and_fallback_unavailable",
            at: new Date().toISOString(),
            primary_error: errorCode,
            fallback_error: sanitizeDatabaseError(fallbackError),
          };
          throw new Error("PRIMARY_AND_FALLBACK_UNAVAILABLE: Turso and D1 could not serve this read request");
        }
      }
      throw new Error(`${errorCode.toUpperCase()}: Turso is unavailable; writes are not sent to D1 fallback`);
    }
  }
  if (useD1(env)) {
    const rows = await executeD1(env, sql, params);
    recordDatabaseSuccess("d1", true);
    return rows;
  }
  const rows = await executePostgres(env, sql, params);
  recordDatabaseSuccess("postgres", true);
  return rows;
}

/**
 * Executes statements as ONE atomic write transaction on the selected backend.
 * @param {object} env Worker environment.
 * @param {{sql: string, params?: unknown[]}[]} statements Non-empty list of Postgres-flavoured statements.
 * @returns {Promise<unknown[]>} Backend result per statement (libSQL ResultSet or D1 result).
 * @throws {Error} "transaction requires statements", the backend error (fail closed, no D1 reroute when Turso fails),
 *   or "atomic finance writes require Turso or D1; legacy Postgres is recovery-only".
 * Side effects: WRITES. Updates DATABASE_RUNTIME on success. Timeout: 10s, then the Turso client is reset.
 * Fallback: none; a failed Turso batch is never retried on D1.
 */
export async function executeSqlTransaction(env, statements) {
  if (!Array.isArray(statements) || !statements.length) throw new Error("transaction requires statements");
  if (useTurso(env)) {
    const results = await batchTurso(env, statements.map(({ sql, params = [] }) => {
      const translated = translatePgToSqlite(sql, params);
      return { sql: translated.sql, args: translated.params };
    }));
    recordDatabaseSuccess("turso", false);
    return results;
  }
  if (useD1(env)) {
    const results = await batchD1(env, statements);
    recordDatabaseSuccess("d1", true);
    return results;
  }
  throw new Error("atomic finance writes require Turso or D1; legacy Postgres is recovery-only");
}
