#!/usr/bin/env node

import { createClient } from "@libsql/client";
import { pathToFileURL } from "node:url";
import { MIGRATION_VERSION, SCHEMA_VERSION } from "../src/core/version.mjs";
import { withTimeout } from "../src/core/timeout.mjs";

const SUPPORTED_MIGRATION = "20_add_autopay_settlement_stage";
const REQUIRED_OBJECTS = {
  table: [
    "accounts", "account_relationships", "categories", "shops", "people", "transactions", "deploy_configs",
    "admin_audit_log", "finance_idempotency", "transaction_audit_log", "reconciliation_checkpoints", "cashback_entries",
    "telegram_sessions", "card_autopay_cycles", "card_autopay_items",
  ],
  view: ["v_transactions_enriched", "v_account_available_balance", "v_person_cycle_debt", "v_card_cycle_cashback"],
  trigger: ["audit_transactions_insert", "audit_transactions_update", "audit_transactions_delete", "audit_transactions_settlement_update"],
};
const REQUIRED_COLUMNS = {
  accounts: ["id", "name", "parent_id", "is_active"],
  account_relationships: ["id", "account_id", "related_account_id", "relation_type", "label", "created_at"],
  categories: ["id", "name"],
  deploy_configs: ["id", "type", "person_id", "sheet_url", "spreadsheet_url", "config_json", "updated_at"],
  people: ["id", "name", "label", "sheet_url", "sheet_receipt_info", "sheet_show_bank_account", "sheet_show_qr_image"],
  shops: ["id", "name"],
  transactions: ["id", "account_id", "category_id", "person_id", "shop_id", "type", "subtype", "amount", "occurred_at",
    "notes", "status", "created_at", "idempotency_key", "cashback_share_percent", "cashback_share_fixed", "shop_source",
    "recon", "recon_status", "reconciled_at", "reconciled_by", "recon_checkpoint_id", "is_sync_sheet",
    "not_calculate_balance", "final_price", "from_account_id", "debt_cycle_tag", "persisted_cycle_tag",
    "settlement_stage", "confirmed_paid_at", "settlement_ref"],
  finance_idempotency: ["operation", "idempotency_key", "state", "transaction_id", "response_json", "created_at", "completed_at"],
  cashback_entries: ["id", "transaction_id", "account_id", "amount", "mode"],
};
const REQUIRED_VIEW_COLUMNS = {
  v_transactions_enriched: [
    "id", "occurred_at", "type", "subtype", "account_id", "account_name", "account_type", "person_id", "person_name",
    "person_label", "category_id", "category_name", "category_code", "shop_id", "shop_name", "shop_source", "amount",
    "final_price", "computed_sum_back", "cashback_share_percent", "cashback_share_fixed", "notes", "status", "recon",
    "created_at", "persisted_cycle_tag", "debt_cycle_tag", "effective_debt_cycle", "from_account_id", "is_sync_sheet",
    "not_calculate_balance",
  ],
  v_account_available_balance: [
    "account_id", "account_name", "type", "is_active", "parent_id", "family_root_name", "is_family", "account_number",
    "billing_day", "payment_due_day", "cashback_type", "interest_config", "own_credit_limit", "effective_credit_limit",
    "own_balance", "available_balance",
  ],
  v_person_cycle_debt: ["person_id", "person_name", "person_label", "debt_cycle_tag", "total_original", "total_cashback",
    "total_final_price", "total_repaid", "net_debt", "txn_count", "sheet_url"],
  v_card_cycle_cashback: [
    "account_id", "account_name", "billing_day", "cashback_type", "cycle_tag", "spent_amount", "min_spend_required",
    "is_min_spend_met", "min_spend_needed", "est_cashback", "max_cashback_cap", "remaining_cb_cap", "shared_cashback",
    "net_vol_profit", "real_awarded",
  ],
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
  for (const [view, columns] of Object.entries(REQUIRED_VIEW_COLUMNS)) {
    const actual = await execute("SELECT name FROM pragma_table_info(?)", [view]);
    for (const column of columns) {
      if (!actual.some((row) => row.name === column)) missing.push(`${view}.${column}`);
    }
  }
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
