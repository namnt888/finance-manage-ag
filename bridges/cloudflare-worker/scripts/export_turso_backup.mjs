#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL?.trim();
const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
if (!url || !authToken) throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required");

function identifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function literal(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString("hex")}'`;
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replaceAll("'", "''")}'`;
}

const client = createClient({ url, authToken });
const outputPath = path.resolve(process.env.BACKUP_PATH || "/tmp/finance-manage-ag-turso-backup.sql");
const lines = ["PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"];

try {
  const schema = await client.execute(
    "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','index','view') AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 ELSE 3 END, name"
  );
  const tableSchemas = schema.rows.filter((row) => row.type === "table" && row.sql);
  const remainingSchemas = schema.rows.filter((row) => row.type !== "table" && row.sql);

  for (const row of tableSchemas) lines.push(`${row.sql};`);
  for (const table of tableSchemas) {
    const tableName = String(table.name);
    const rows = (await client.execute(`SELECT * FROM ${identifier(tableName)}`)).rows;
    for (const row of rows) {
      const columns = Object.keys(row);
      lines.push(
        `INSERT INTO ${identifier(tableName)} (${columns.map(identifier).join(",")}) VALUES (${columns.map((column) => literal(row[column])).join(",")});`
      );
    }
  }
  for (const row of remainingSchemas) lines.push(`${row.sql};`);
  lines.push("COMMIT;", "PRAGMA foreign_keys=ON;");
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, lines.join("\n"), { mode: 0o600 });
  console.log(JSON.stringify({ output: outputPath, bytes: fs.statSync(outputPath).size, tables: tableSchemas.length }));
} finally {
  client.close();
}
