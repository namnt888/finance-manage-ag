#!/usr/bin/env node

import { createClient } from "@libsql/client";
import { pathToFileURL } from "node:url";
import { MIGRATION_VERSION, SCHEMA_VERSION } from "../src/core/version.mjs";
import { withTimeout } from "../src/core/timeout.mjs";

const SUPPORTED_MIGRATION = "08_add_transaction_idempotency";
const REQUIRED_OBJECTS = {
  table: [
    "accounts", "account_relationships", "categories", "shops", "people", "transactions",
    "admin_audit_log", "finance_idempotency", "transaction_audit_log", "reconciliation_checkpoints",
    "telegram_sessions", "card_autopay_cycles", "card_autopay_items",
  ],
  view: ["v_transactions_enriched", "v_account_available_balance", "v_person_cycle_debt", "v_card_cycle_cashback"],
  trigger: ["audit_transactions_insert", "audit_transactions_update", "audit_transactions_delete"],
};
const REQUIRED_COLUMNS = {
  transactions: ["id", "account_id", "type", "amount", "occurred_at", "notes", "status", "created_at", "idempotency_key"],
  finance_idempotency: ["operation", "idempotency_key", "state", "transaction_id", "response_json", "created_at", "completed_at"],
};
const DUPLICATE_COLUMNS = ["account_id", "type", "amount", "occurred_at", "notes", "status", "created_at"];

class SchemaGateError extends Error {
  constructor(code, missing = []) {
    super(code);
    this.code = code;
    this.missing = missing;
  }
}

/**
 * Check structural prerequisites on the supplied primary connection using SELECT only.
 * This verifies named objects and critical columns/indexes, not a recorded migration history.
 */
export async function inspectSchema(execute) {
  if (MIGRATION_VERSION !== SUPPORTED_MIGRATION) throw new SchemaGateError("SCHEMA_GATE_UNSUPPORTED_VERSION");
  const missing = [];
  const objects = await execute("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view', 'trigger')");
  for (const [type, names] of Object.entries(REQUIRED_OBJECTS)) {
    for (const name of names) {
      if (!objects.some((object) => object.type === type && object.name === name)) missing.push(`${type}:${name}`);
    }
  }
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const actual = await execute("SELECT name FROM pragma_table_info(?)", [table]);
    for (const column of columns) {
      if (!actual.some((row) => row.name === column)) missing.push(`${table}.${column}`);
    }
  }

  const hasIndex = async (table, columns, unique = false) => {
    const indexes = await execute('SELECT name, "unique", partial FROM pragma_index_list(?)', [table]);
    for (const index of indexes) {
      if (Number(index.partial) !== 0 || (unique && Number(index.unique) !== 1)) continue;
      const actual = await execute("SELECT name FROM pragma_index_info(?) ORDER BY seqno", [index.name]);
      if (columns.every((column, i) => actual[i]?.name === column) && (!unique || actual.length === columns.length)) return true;
    }
    return false;
  };
  if (!await hasIndex("transactions", ["idempotency_key"], true)) missing.push("transactions:unique_idempotency_key");
  if (!await hasIndex("transactions", DUPLICATE_COLUMNS)) missing.push("transactions:duplicate_guard_index");
  if (!await hasIndex("finance_idempotency", ["operation", "idempotency_key"], true)) missing.push("finance_idempotency:unique_operation_key");
  if (missing.length) throw new SchemaGateError("SCHEMA_PREREQUISITE_MISSING", missing);
  return { status: "ok", schema_version: SCHEMA_VERSION, migration_target: MIGRATION_VERSION };
}

/** Fail closed without logging URLs, tokens, driver errors or database rows. */
export async function runSchemaGate({ env = process.env, clientFactory = createClient, logger = console, timeoutMs = 10000 } = {}) {
  let client;
  let result;
  let failure;
  try {
    const url = String(env.TURSO_DATABASE_URL || "").trim();
    const authToken = String(env.TURSO_AUTH_TOKEN || "").trim();
    const backend = String(env.DB_BACKEND || "turso").trim().toLowerCase();
    let parsed;
    try { parsed = new URL(url); } catch { throw new SchemaGateError("SCHEMA_GATE_CONFIGURATION_ERROR"); }
    if (!authToken || backend !== "turso" || !["libsql:", "https:"].includes(parsed.protocol)
        || !parsed.hostname || parsed.username || parsed.password) {
      throw new SchemaGateError("SCHEMA_GATE_CONFIGURATION_ERROR");
    }
    client = clientFactory({ url, authToken });
    result = await inspectSchema(async (sql, args = []) => {
      const response = await withTimeout(client.execute({ sql, args }), timeoutMs);
      return response.rows;
    });
  } catch (error) {
    const code = error instanceof SchemaGateError ? error.code : "SCHEMA_GATE_CONNECTION_ERROR";
    const missing = error instanceof SchemaGateError ? error.missing : [];
    failure = { status: "blocked", code, migration_target: MIGRATION_VERSION, ...(missing.length ? { missing } : {}) };
  }
  try { if (client) client.close(); }
  catch { failure ??= { status: "blocked", code: "SCHEMA_GATE_CLOSE_ERROR", migration_target: MIGRATION_VERSION }; }
  if (failure) {
    logger.error(JSON.stringify(failure));
    return false;
  }
  logger.log(JSON.stringify(result));
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!await runSchemaGate()) process.exitCode = 1;
}
