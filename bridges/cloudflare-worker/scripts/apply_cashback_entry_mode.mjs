#!/usr/bin/env node

import { createClient } from "@libsql/client";
import { pathToFileURL } from "node:url";
import { withTimeout } from "../src/core/timeout.mjs";

const MIGRATION_TARGET = "09_add_cashback_entry_mode";

class MigrationError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function applyCashbackEntryModeMigration({
  env = process.env,
  clientFactory = createClient,
  logger = console,
  timeoutMs = 10000,
} = {}) {
  let client;
  let result;
  let failure;

  try {
    const url = String(env.TURSO_DATABASE_URL || "").trim();
    const authToken = String(env.TURSO_AUTH_TOKEN || "").trim();
    let parsed;
    try { parsed = new URL(url); } catch { throw new MigrationError("MIGRATION_CONFIGURATION_ERROR"); }
    if (!authToken || String(env.DB_BACKEND || "turso").trim().toLowerCase() !== "turso"
        || !["libsql:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
      throw new MigrationError("MIGRATION_CONFIGURATION_ERROR");
    }

    client = clientFactory({ url, authToken });
    const execute = async (sql, args = []) => (await withTimeout(client.execute({ sql, args }), timeoutMs)).rows;
    const table = await execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", ["cashback_entries"]);
    if (!table.length) throw new MigrationError("MIGRATION_PREREQUISITE_MISSING");

    let columns = await execute("SELECT name FROM pragma_table_info(?)", ["cashback_entries"]);
    const applied = !columns.some((column) => column.name === "mode");
    if (applied) {
      await execute("ALTER TABLE cashback_entries ADD COLUMN mode TEXT NOT NULL DEFAULT 'unknown'");
      columns = await execute("SELECT name FROM pragma_table_info(?)", ["cashback_entries"]);
    }
    if (!columns.some((column) => column.name === "mode")) {
      throw new MigrationError("MIGRATION_VERIFICATION_FAILED");
    }
    result = { status: "ok", migration_target: MIGRATION_TARGET, applied };
  } catch (error) {
    failure = {
      status: "blocked",
      code: error instanceof MigrationError ? error.code : "MIGRATION_EXECUTION_ERROR",
      migration_target: MIGRATION_TARGET,
    };
  }

  try {
    if (client) client.close();
  } catch {
    failure ??= { status: "blocked", code: "MIGRATION_CLOSE_ERROR", migration_target: MIGRATION_TARGET };
  }

  if (failure) {
    logger.error(JSON.stringify(failure));
    return false;
  }
  logger.log(JSON.stringify(result));
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!await applyCashbackEntryModeMigration()) process.exitCode = 1;
}
