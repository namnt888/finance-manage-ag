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

const READ_ONLY_PRAGMAS = new Set([
  "table_info", "table_xinfo", "table_list", "index_list", "index_info", "index_xinfo", "foreign_key_list",
  "database_list", "collation_list", "function_list", "module_list", "pragma_list", "compile_options",
]);

/**
 * Blanks string literals, quoted identifiers and comments so keyword/`;` scans cannot be fooled by text inside them.
 * Returns null on an unterminated literal/comment (callers must treat that as "not read-only").
 */
function maskSqlLiterals(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      out += " ";
      i = end === -1 ? sql.length : end + 1;
    } else if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) return null;
      out += " ";
      i = end + 2;
    } else if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const close = ch === "[" ? "]" : ch;
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) return null;
        if (sql[j] === close) {
          if (close !== "]" && sql[j + 1] === close) { j += 2; continue; }
          break;
        }
        j += 1;
      }
      out += " ";
      i = j + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/**
 * Classifies SQL as safe to answer from the D1 fallback. Fails closed: anything not provably read-only is rejected.
 * Accepts exactly one statement that is
 *  - SELECT;
 *  - WITH … whose main statement (first top-level verb after the CTE list) is SELECT — `WITH … UPDATE/INSERT/DELETE/REPLACE` is rejected;
 *  - PRAGMA limited to an allow-list of introspection pragmas without assignment (`PRAGMA user_version = 1`,
 *    `PRAGMA writable_schema = 1`, `PRAGMA optimize`, … are rejected).
 * String literals, quoted identifiers and comments are ignored; a second statement after `;` or an unterminated
 * literal/comment makes the SQL non-read-only.
 * @param {string} sql Statement text.
 * @returns {boolean} True only when the statement is provably read-only.
 * Side effects: none. Read/write: this is the read-only gate for the fallback.
 */
export function isReadOnlySql(sql) {
  const masked = maskSqlLiterals(String(sql || ""));
  if (masked === null) return false;
  const text = masked.trim();
  const semicolon = text.indexOf(";");
  if (semicolon !== -1 && text.slice(semicolon + 1).trim() !== "") return false;
  const body = (semicolon === -1 ? text : text.slice(0, semicolon)).trim();
  const verb = /^(SELECT|WITH|PRAGMA)\b/i.exec(body)?.[1].toUpperCase();
  if (verb === "SELECT") return true;
  if (verb === "PRAGMA") {
    const pragma = /^PRAGMA\s+(?:[A-Za-z_]\w*\s*\.\s*)?([A-Za-z_]\w*)\s*(?:\([^=;]*\))?$/i.exec(body);
    return Boolean(pragma) && READ_ONLY_PRAGMAS.has(pragma[1].toLowerCase());
  }
  if (verb === "WITH") {
    let depth = 0;
    for (const match of body.matchAll(/[()]|[A-Za-z_]\w*/g)) {
      const token = match[0];
      if (token === "(") depth += 1;
      else if (token === ")") {
        depth -= 1;
        if (depth < 0) return false;
      } else if (depth === 0) {
        const keyword = token.toUpperCase();
        if (keyword === "SELECT") return true;
        if (keyword === "INSERT" || keyword === "UPDATE" || keyword === "DELETE" || keyword === "REPLACE") return false;
      }
    }
  }
  return false;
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
    const rows = await executeTurso(env, { sql: sSql, args: sParams }, timeoutMs, !isReadOnlySql(sql));
    recordDatabaseSuccess("turso", false);
    return rows;
  } catch (error) {
    const errorCode = sanitizeDatabaseError(error);
    if (errorCode === "database_timeout" || errorCode === "database_unavailable") resetTursoClient();
    DATABASE_RUNTIME.lastError = { code: errorCode, at: new Date().toISOString() };
    throw Object.assign(new Error(`${errorCode.toUpperCase()}: Turso is unavailable; stale fallback reads are disabled for post-commit sync`), { writeOutcomeUnknown: error?.writeOutcomeUnknown === true });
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
      const rows = await executeTurso(env, { sql: sSql, args: sParams }, 10000, !isReadOnlySql(sql));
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
      throw Object.assign(new Error(`${errorCode.toUpperCase()}: Turso is unavailable; writes are not sent to D1 fallback`), { writeOutcomeUnknown: error?.writeOutcomeUnknown === true });
    }
  }
  if (useD1(env)) {
    const rows = await executeD1(env, sql, params, 10000, !isReadOnlySql(sql));
    recordDatabaseSuccess("d1", true);
    return rows;
  }
  const rows = await executePostgres(env, sql, params, !isReadOnlySql(sql));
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
