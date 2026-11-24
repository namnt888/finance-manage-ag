/**
 * Purpose: Cloudflare D1 adapter used as the read-only emergency fallback (or primary when DB_BACKEND=d1 in dev/tests).
 * Owns: executeD1, batchD1.
 * Dependencies: sql_compat.mjs (Postgres→SQLite translation), core/timeout.mjs.
 * Invariants:
 *  - D1 is NEVER written while Turso is the configured primary; that guard is enforced by repository.mjs, which only
 *    routes read-only SQL here after a Turso failure. This module itself does not decide.
 *  - Every call is bounded by withTimeout.
 */
import { translatePgToSqlite } from "../../sql_compat.mjs";
import { withTimeout } from "../../core/timeout.mjs";
import { dispatch } from "./dispatch.mjs";

/**
 * Runs one statement on D1.
 * @param {{DB?: object}} env Worker environment with the D1 binding.
 * @param {string} sql Postgres-flavoured SQL with $1.. placeholders (translated to SQLite internally).
 * @param {unknown[]} [params=[]] Positional parameters.
 * @param {number} [timeoutMs=10000] Limit in milliseconds.
 * @returns {Promise<Record<string, unknown>[]>} Result rows; [] for INSERT/UPDATE/DELETE without RETURNING.
 * @throws {Error} "D1 fallback binding is unavailable" when env.DB is missing.
 * Side effects: DML statements write to D1. Timeout: rejects with "Database query timed out after <ms>ms".
 */
export async function executeD1(env, sql, params = [], timeoutMs = 10000, write = false) {
  if (!env.DB) throw new Error("D1 fallback binding is unavailable");
  const { sql: sSql, params: sParams } = translatePgToSqlite(sql, params);
  const stmt = env.DB.prepare(sSql).bind(...sParams);
  const returnsRows = /\bRETURNING\b/i.test(sSql);
  const isWrite = /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sSql);
  return dispatch(write || isWrite, async () => {
    const res = await withTimeout(isWrite && !returnsRows ? stmt.run() : stmt.all(), timeoutMs);
    if (!res?.success || (returnsRows && !Array.isArray(res.results))) throw new Error("Incomplete D1 statement acknowledgement");
    return res.results || [];
  });
}

/**
 * Runs statements as one atomic D1 batch (all commit or none).
 * @param {{DB: object}} env Worker environment with the D1 binding.
 * @param {{sql: string, params?: unknown[]}[]} statements Postgres-flavoured statements, run in order.
 * @param {number} [timeoutMs=10000] Limit in milliseconds.
 * @returns {Promise<unknown[]>} One D1 result per statement.
 * Side effects: WRITES to D1; only legal when D1 is the selected backend (repository.mjs checks useD1).
 * Timeout: rejects with "Database query timed out after <ms>ms"; no retry.
 */
export async function batchD1(env, statements, timeoutMs = 10000) {
  const bound = statements.map(({ sql, params = [] }) => {
    const translated = translatePgToSqlite(sql, params);
    return env.DB.prepare(translated.sql).bind(...translated.params);
  });
  return dispatch(true, async () => {
    const results = await withTimeout(env.DB.batch(bound), timeoutMs);
    if (results?.length !== bound.length || results.some((r) => !r?.success || !Array.isArray(r.results))) {
      throw new Error("Incomplete D1 batch acknowledgement");
    }
    return results;
  });
}
