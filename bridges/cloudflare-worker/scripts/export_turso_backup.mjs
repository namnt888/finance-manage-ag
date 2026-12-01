#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createClient } from "@libsql/client";
import { withTimeout } from "../src/core/timeout.mjs";

const url = process.env.TURSO_DATABASE_URL?.trim();
const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
if (!url || !authToken) throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required");

function identifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function literal(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite backup value");
    return String(value);
  }
  if (typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return `X'${Buffer.from(value).toString("hex")}'`;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value !== "string") throw new Error("Unsupported backup value");
  return `'${String(value).replaceAll("'", "''")}'`;
}

const client = createClient({ url, authToken, intMode: "bigint" });
const outputPath = path.resolve(process.env.BACKUP_PATH || "/tmp/finance-manage-ag-turso-backup.sql");
const lines = ["PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"];
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
let transaction;

try {
  if (fs.existsSync(outputPath) || fs.existsSync(outputPath + ".manifest.json")) throw new Error("Backup output already exists");
  transaction = await withTimeout(client.transaction("read"));
  const schema = await withTimeout(transaction.execute(
    "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 ELSE 4 END, name"
  ));
  const tableSchemas = schema.rows.filter((row) => row.type === "table" && row.sql);
  const remainingSchemas = schema.rows.filter((row) => row.type !== "table" && row.sql);
  if (tableSchemas.some((row) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql))) {
    throw new Error("Virtual tables need a specialized backup");
  }
  const rowCounts = {};

  for (const row of tableSchemas) lines.push(`${row.sql};`);
  for (const table of tableSchemas) {
    const tableName = String(table.name);
    const columns = (await withTimeout(transaction.execute(`PRAGMA table_xinfo(${identifier(tableName)})`))).rows
      .filter((row) => Number(row.hidden) === 0).map((row) => String(row.name));
    if (!columns.length) throw new Error("Backup table has no readable columns");
    const rows = (await withTimeout(transaction.execute(`SELECT ${columns.map(identifier).join(",")} FROM ${identifier(tableName)}`))).rows;
    rowCounts[tableName] = rows.length;
    for (const row of rows) {
      lines.push(
        `INSERT INTO ${identifier(tableName)} (${columns.map(identifier).join(",")}) VALUES (${columns.map((column) => literal(row[column])).join(",")});`
      );
    }
  }
  const sequence = await withTimeout(transaction.execute("SELECT name FROM sqlite_master WHERE name='sqlite_sequence'"));
  if (sequence.rows.length) {
    lines.push("DELETE FROM sqlite_sequence;");
    for (const row of (await withTimeout(transaction.execute("SELECT name,seq FROM sqlite_sequence"))).rows) {
      lines.push(`INSERT INTO sqlite_sequence(name,seq) VALUES (${literal(row.name)},${literal(row.seq)});`);
    }
  }
  const balances = schema.rows.some((row) => row.type === "view" && row.name === "v_account_available_balance")
    ? (await withTimeout(transaction.execute("SELECT account_id, own_balance, available_balance FROM v_account_available_balance ORDER BY account_id"))).rows
    : null;
  for (const row of remainingSchemas) lines.push(`${row.sql};`);
  lines.push("COMMIT;", "PRAGMA foreign_keys=ON;");
  const readTransaction = transaction;
  transaction = null;
  await withTimeout(readTransaction.rollback());
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const content = lines.join("\n");
  fs.writeFileSync(outputPath, content, { mode: 0o600, flag: "wx" });
  const manifest = {
    status: "exported_restore_not_yet_verified", created_at: new Date().toISOString(),
    sha256: sha256(content), schema_sha256: sha256(JSON.stringify(schema.rows.map((row) => [row.type, row.name, row.sql]))),
    row_counts: rowCounts, schema_objects: schema.rows.map((row) => ({ type: row.type, name: row.name })),
    balances, source_fingerprint: sha256(url), consistent_read: true,
  };
  fs.writeFileSync(outputPath + ".manifest.json", JSON.stringify(manifest, (_, value) =>
    typeof value === "bigint" ? value.toString() : value, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ output: outputPath, manifest: outputPath + ".manifest.json",
    bytes: fs.statSync(outputPath).size, tables: tableSchemas.length }));
} catch (error) {
  const code = /^[A-Z][A-Z0-9_]{0,40}$/.test(error.code || "") ? error.code : "BACKUP_FAILED";
  console.error(JSON.stringify({ status: "failed", error_code: code, message: "Backup incomplete; do not use it until export and restore verification succeed." }));
  process.exitCode = 1;
} finally {
  try {
    if (transaction) await withTimeout(transaction.rollback());
  } catch {
    console.error(JSON.stringify({ status: "failed", error_code: "BACKUP_READ_CLOSE_FAILED" }));
    process.exitCode = 1;
  } finally {
    client.close();
  }
}
