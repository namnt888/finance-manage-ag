/**
 * Test-only Cloudflare D1 double backed by in-memory node:sqlite.
 * Applies the production D1 schema and implements the subset of the D1 binding API used by the Worker
 * (prepare/bind/all/run/first/batch). Every executed statement is recorded so tests can assert that
 * read-only flows never issue a write. Never touches wrangler state or any live database.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
export const SCHEMA_FILE = path.join(repoRoot, "database/d1/01_schema.sql");

// Independent of production's isReadOnlySql on purpose: this double is the oracle that proves the production guard.
const MUTATING_KEYWORDS = /\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE)\b|\bREPLACE\b(?!\s*\()/i;
const READ_ONLY_PRAGMA = /^\s*PRAGMA\s+(?:\w+\s*\.\s*)?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|database_list|collation_list|function_list|module_list|pragma_list|compile_options)\s*(?:\([^=]*\))?\s*;?\s*$/i;
const STATE_PRAGMAS = ["user_version", "application_id", "foreign_keys", "recursive_triggers", "case_sensitive_like", "writable_schema", "journal_mode"];

function maskLiterals(sql) {
  return String(sql)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/g, " ");
}

/** True when the statement text could change state (data, schema or connection pragmas). Conservative by design. */
export function looksMutating(sql) {
  const masked = maskLiterals(sql);
  if (/^\s*PRAGMA\b/i.test(masked)) return !READ_ONLY_PRAGMA.test(masked);
  return MUTATING_KEYWORDS.test(masked);
}

const pragmaValue = (db, name) => JSON.stringify(db.prepare(`PRAGMA ${name}`).get() ?? null);

function stateMarker(db) {
  const pragmas = STATE_PRAGMAS.map((name) => pragmaValue(db, name));
  return `${db.prepare("SELECT total_changes() AS n").get().n}|${db.prepare("SELECT COUNT(*) AS n FROM sqlite_master").get().n}|${pragmas.join("|")}`;
}

/** Hash of every user table row, the schema text and connection-level pragmas: equal hashes mean the real state is unchanged. */
export function stateFingerprint(db) {
  const hash = crypto.createHash("sha256");
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  for (const object of objects) {
    hash.update(JSON.stringify([object.type, object.name, object.sql]));
    if (object.type !== "table") continue;
    const rows = db.prepare(`SELECT * FROM "${object.name}"`).all().map((row) => JSON.stringify(row)).sort();
    hash.update(rows.join("\n"));
  }
  for (const name of STATE_PRAGMAS) hash.update(pragmaValue(db, name));
  return hash.digest("hex");
}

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
 * Wraps a database as a D1 binding. `log` lists every statement in execution order; `write` is true when the statement
 * text looks mutating OR the real database state changed while it ran (so `WITH … UPDATE` and mutating PRAGMAs are
 * classified correctly). `onStatement` lets a test advance a mocked clock so elapsed-time footers are deterministic.
 */
export function createD1Binding(db, { onStatement = null } = {}) {
  const log = [];

  const execute = (sql, params) => {
    const statement = db.prepare(sql);
    const values = params.map(normalizeParam);
    const entry = { sql, params: values, write: looksMutating(sql) };
    log.push(entry);
    if (onStatement) onStatement();
    const before = stateMarker(db);
    let result;
    if (statement.columns().length > 0) {
      result = { success: true, results: statement.all(...values).map((row) => ({ ...row })), meta: { changes: 0 } };
    } else {
      const info = statement.run(...values);
      result = { success: true, results: [], meta: { changes: Number(info.changes) } };
    }
    if (stateMarker(db) !== before) entry.write = true;
    return result;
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
