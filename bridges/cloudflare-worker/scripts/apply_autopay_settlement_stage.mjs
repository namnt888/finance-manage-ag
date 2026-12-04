#!/usr/bin/env node
import { createClient } from "@libsql/client";
import { pathToFileURL } from "node:url";
import fs from "node:fs";

const columns = [
  ["settlement_stage", "TEXT NOT NULL DEFAULT 'none' CHECK (settlement_stage IN ('none','disbursed_pending_paid','confirmed_paid'))"],
  ["confirmed_paid_at", "TEXT"],
  ["settlement_ref", "TEXT"],
];

export async function migrateSettlementStage(client, { apply = false } = {}) {
  const info = await client.execute("PRAGMA table_info(transactions)");
  if (!info.rows.length) throw new Error("transactions table not found");
  const existing = new Set(info.rows.map((row) => row.name));
  const missing = columns.filter(([name]) => !existing.has(name));
  const migration = fs.readFileSync(new URL("../../../database/d1/20_add_autopay_settlement_stage.sql", import.meta.url), "utf8");
  const triggerSql = migration.slice(migration.indexOf("CREATE TRIGGER"));
  if (apply) {
    await client.batch([...missing.map(([name, definition]) => ({
      sql: `ALTER TABLE transactions ADD COLUMN ${name} ${definition}`, args: [],
    })), { sql: triggerSql, args: [] }], "write");
  }
  const after = apply ? await client.execute("PRAGMA table_info(transactions)") : info;
  if (apply && columns.some(([name]) => !after.rows.some((row) => row.name === name))) {
    throw new Error("Migration verification failed");
  }
  if (apply && !(await client.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name='audit_transactions_settlement_update'")).rows.length) {
    throw new Error("Settlement audit trigger verification failed");
  }
  return { status: apply ? "applied" : "preview", missing_columns: missing.map(([name]) => name), backfill: "not performed" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== "--apply") || args.length > 1) throw new Error("Invalid arguments");
    const url = String(process.env.TURSO_DATABASE_URL || "").trim();
    const authToken = String(process.env.TURSO_AUTH_TOKEN || "").trim();
    const parsed = new URL(url);
    if (String(process.env.DB_BACKEND || "turso") !== "turso" || !authToken
        || !["libsql:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error("Invalid Turso configuration");
    }
    client = createClient({ url, authToken });
    console.log(JSON.stringify(await migrateSettlementStage(client, { apply: args.includes("--apply") })));
  } catch {
    console.error(JSON.stringify({ status: "blocked", error: "SETTLEMENT_MIGRATION_FAILED", hint: "Check arguments, Turso configuration and schema prerequisites." }));
    process.exitCode = 1;
  } finally {
    if (client) client.close();
  }
}
