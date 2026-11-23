/**
 * Purpose: Turso/libSQL adapter: client lifecycle and timeout-bounded execution of already-translated SQLite SQL.
 * Owns: getTursoClient, resetTursoClient, executeTurso, batchTurso and the cached client (one per isolate).
 * Dependencies: @libsql/client/web, core/timeout.mjs.
 * Invariants:
 *  - Callers translate Postgres-flavoured SQL (sql_compat) before calling; this module never rewrites SQL.
 *  - Every network round trip is bounded by withTimeout; a timed-out batch discards the cached client so the next
 *    request opens a fresh connection (a hung stream must not poison later requests).
 *  - Credentials come only from `env.TURSO_DATABASE_URL` / `env.TURSO_AUTH_TOKEN` and are never logged or returned.
 *  - No fallback policy lives here: choosing D1 for reads (never for writes) is repository.mjs's responsibility.
 */
import { createClient } from "@libsql/client/web";
import { isTimeoutError, withTimeout } from "../../core/timeout.mjs";
import { dispatch } from "./dispatch.mjs";

let tursoClient = null;
let tursoClientKey = null;

/**
 * Returns the cached libSQL client, creating (or replacing, when credentials changed) it on demand.
 * @param {{TURSO_DATABASE_URL?: string, TURSO_AUTH_TOKEN?: string}} env Worker environment.
 * @returns {import("@libsql/client/web").Client}
 * @throws {Error} "Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN secret" when either secret is absent.
 * Side effects: may allocate a client; no network I/O until a statement runs. Read/write: n/a.
 */
export function getTursoClient(env) {
  const url = String(env.TURSO_DATABASE_URL || "").trim();
  const authToken = String(env.TURSO_AUTH_TOKEN || "").trim();
  if (!url || !authToken) throw new Error("Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN secret");
  const key = url + "\n" + authToken;
  if (!tursoClient || tursoClientKey !== key) {
    tursoClient = createClient({ url, authToken });
    tursoClientKey = key;
  }
  return tursoClient;
}

/**
 * Drops the cached client and closes it in the background; errors from close are ignored.
 * Called after a timeout/unavailable error so the next statement reconnects.
 * Side effects: closes the stale connection. Read/write: n/a.
 */
export function resetTursoClient() {
  const staleClient = tursoClient;
  tursoClient = null;
  tursoClientKey = null;
  try {
    const closeResult = staleClient?.close();
    if (closeResult && typeof closeResult.catch === "function") closeResult.catch(() => {});
  } catch {}
}

/**
 * Executes one SQLite statement on Turso with a hard timeout.
 * @param {object} env Worker environment (Turso secrets).
 * @param {{sql: string, args: unknown[]}} statement Already translated SQL and positional arguments.
 * @param {number} [timeoutMs=10000] Limit in milliseconds.
 * @returns {Promise<Record<string, unknown>[]>} Rows copied into plain objects.
 * Side effects: network round trip; the statement may write if it is DML (callers decide). Timeout: rejects with
 * "Database query timed out after <ms>ms" without resetting the client (caller policy).
 */
export async function executeTurso(env, { sql, args }, timeoutMs = 10000, write = false) {
  const client = getTursoClient(env);
  return dispatch(write, async () => {
    const result = await withTimeout(client.execute({ sql, args }), timeoutMs);
    return result.rows.map((row) => ({ ...row }));
  });
}

/**
 * Executes statements atomically (libSQL "write" batch: all commit or none) with a hard timeout.
 * @param {object} env Worker environment (Turso secrets).
 * @param {{sql: string, args: unknown[]}[]} statements Already translated statements, run in order.
 * @param {number} [timeoutMs=10000] Limit in milliseconds.
 * @returns {Promise<unknown[]>} One libSQL result set per statement.
 * Side effects: WRITES to the primary database. Timeout: rejects, and discards the cached client so the next call
 * reconnects. Failure of any statement rolls the whole batch back; there is no retry.
 */
export async function batchTurso(env, statements, timeoutMs = 10000) {
  const client = getTursoClient(env);
  try {
    return await dispatch(true, async () => {
      const results = await withTimeout(client.batch(statements, "write"), timeoutMs);
      if (results?.length !== statements.length || results.some((r) => !Array.isArray(r?.rows))) {
        throw new Error("Incomplete Turso batch acknowledgement");
      }
      return results;
    });
  } catch (error) {
    if (isTimeoutError(error)) resetTursoClient();
    throw error;
  }
}
