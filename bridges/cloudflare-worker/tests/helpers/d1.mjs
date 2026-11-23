/**
 * Test-only Cloudflare D1 double backed by in-memory node:sqlite.
 * Applies the production D1 schema and implements the subset of the D1 binding API used by the Worker
 * (prepare/bind/all/run/first/batch). Every executed statement is recorded so tests can assert that
 * read-only flows never issue a write. Never touches wrangler state or any live database.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
export const SCHEMA_FILE = path.join(repoRoot, "database/d1/01_schema.sql");

const WRITE_PATTERN = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i;
const ROW_RETURNING_PATTERN = /^\s*(?:SELECT|WITH|PRAGMA)\b|\bRETURNING\b/i;

function normalizeParam(value) {
  if (value === undefined) throw new Error("D1_TYPE_ERROR: undefined cannot be bound");
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

/** Creates an in-memory database with the production schema plus optional seed SQL scripts. */
export function createSchemaDatabase(seedScripts = []) {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(SCHEMA_FILE, "utf8"));
  for (const script of seedScripts) db.exec(script);
  return db;
}

/**
 * Wraps a database as a D1 binding. `log` lists every statement in execution order;
 * `onStatement` lets a test advance a mocked clock so elapsed-time footers are deterministic.
 */
export function createD1Binding(db, { onStatement = null } = {}) {
  const log = [];

  const execute = (sql, params) => {
    const statement = db.prepare(sql);
    const values = params.map(normalizeParam);
    log.push({ sql, params: values, write: WRITE_PATTERN.test(sql) });
    if (onStatement) onStatement();
    if (ROW_RETURNING_PATTERN.test(sql)) {
      return { success: true, results: statement.all(...values).map((row) => ({ ...row })), meta: { changes: 0 } };
    }
    const info = statement.run(...values);
    return { success: true, results: [], meta: { changes: Number(info.changes) } };
  };

  const makeStatement = (sql, params = []) => ({
    sql,
    params,
    bind: (...values) => makeStatement(sql, values),
    all: async () => execute(sql, params),
    run: async () => execute(sql, params),
    first: async () => execute(sql, params).results[0] ?? null,
  });

  return {
    log,
    prepare: (sql) => makeStatement(sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) => execute(statement.sql, statement.params));
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** Rows written by the Worker itself on read-only chat flows are limited to Telegram session state. */
export function ledgerWrites(binding) {
  return binding.log.filter((entry) => entry.write && !/telegram_sessions/i.test(entry.sql));
}
