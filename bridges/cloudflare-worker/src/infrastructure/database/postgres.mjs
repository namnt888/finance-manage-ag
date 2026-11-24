/**
 * Purpose: Legacy Neon/Postgres HTTP adapter kept for recovery only (DB_BACKEND unset/"postgres").
 * Owns: executePostgres.
 * Dependencies: Dispatch outcome classification, global fetch.
 * Invariants:
 *  - Not part of the production write path: repository.executeSqlTransaction refuses atomic writes on this backend.
 *  - The connection string comes only from `env.NEON_DATABASE_URL`, is sent solely as the Neon-Connection-String
 *    header to its own host, and is never logged or returned.
 */
import { dispatch } from "./dispatch.mjs";

/**
 * Runs one SQL statement through the Neon serverless HTTP endpoint.
 * @param {{NEON_DATABASE_URL?: string}} env Worker environment.
 * @param {string} sql Postgres SQL with $1.. placeholders.
 * @param {unknown[]} [params=[]] Positional parameters.
 * @returns {Promise<Record<string, unknown>[]>} Result rows ([] when the response has none).
 * @throws {Error} "Missing or invalid legacy Postgres URL" or "Legacy Postgres HTTP <status>".
 * Side effects: network request; DML statements write to the legacy database.
 * Timeout: fixed 10s via AbortSignal.timeout; no retry. Read/write: caller-defined.
 */
export async function executePostgres(env, sql, params = [], write = false) {
  const dbUrl = (env.NEON_DATABASE_URL || "").trim();
  const match = dbUrl.match(/@([^:/?]+)/);
  if (!match) throw new Error("Missing or invalid legacy Postgres URL");
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": dbUrl,
    },
    body: JSON.stringify({ query: sql, params }),
    signal: AbortSignal.timeout(10000),
  };
  return dispatch(write, async () => {
    const res = await fetch(`https://${match[1]}/sql`, init);
    if (!res.ok) {
      const error = new Error(`Legacy Postgres HTTP ${res.status}`);
      if (write) {
        const body = await res.json().catch(() => null);
        // SQLSTATE: data, integrity, authorization, transaction rollback or syntax/access error.
        // In particular 40003 ("statement completion unknown") is NOT proof of rollback.
        error.databaseRejected = /^(?:(?:22|23|28|42)[0-9A-Z]{3}|4000[012]|40P01)$/.test(body?.code);
      }
      throw error;
    }
    const data = await res.json();
    if (write && !Array.isArray(data.rows)) throw new Error("Incomplete Postgres statement acknowledgement");
    return data.rows || [];
  });
}
