#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { createClient } from "@libsql/client";
import { withTimeout } from "../src/core/timeout.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const identifier = (name) => `"${String(name).replaceAll('"', '""')}"`;
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

async function main() {
  const { values } = parseArgs({ options: {
    "dry-run": { type: "boolean" }, apply: { type: "boolean" },
    output: { type: "string" }, "backup-dir": { type: "string" },
    "local-test": { type: "boolean" },
  } });
  if (!values["dry-run"] || values.apply || !values.output || !values["backup-dir"]) {
    throw new Error("Specify --dry-run, --output and --backup-dir. Remote apply is not implemented.");
  }
  const url = process.env.TURSO_DATABASE_URL?.trim();
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
  if (!url || !authToken) throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required.");
  const scheme = new URL(url).protocol;
  if (values["local-test"] ? scheme !== "file:" : scheme !== "libsql:" && scheme !== "https:") {
    throw new Error("Use a Turso URL, or a file URL only with --local-test.");
  }
  const backupDir = fs.realpathSync(values["backup-dir"]);
  const stat = fs.statSync(backupDir);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) {
    throw new Error("backup-dir must be a private directory (mode 0700 or stricter).");
  }
  const outputFd = fs.openSync(values.output, "wx", 0o600);
  const snapshot = path.join(backupDir, `yield-analysis-${crypto.randomUUID()}.sqlite`);
  const intermediate = path.join(backupDir, `yield-preview-${crypto.randomUUID()}.json`);
  let tx, local, client;
  let stage = "create_local_snapshot";
  try {
    fs.writeFileSync(outputFd, JSON.stringify({ status: "in_progress", message: "No remote write is performed." }));
    fs.closeSync(fs.openSync(snapshot, "wx", 0o600));
    local = new DatabaseSync(snapshot);
    local.exec("PRAGMA foreign_keys=OFF; BEGIN");
    client = createClient({ url, authToken, intMode: "bigint" });
    stage = "open_read_transaction";
    tx = await withTimeout(client.transaction("read"));
    stage = "read_source_schema";
    const schema = await withTimeout(tx.execute("SELECT type, name, sql FROM sqlite_master WHERE name IN ('accounts','categories','transactions','v_account_available_balance')"));
    const objects = new Map(schema.rows.map((row) => [String(row.name), row]));
    for (const table of ["accounts", "categories", "transactions"]) {
      stage = `snapshot_${table}`;
      const object = objects.get(table);
      if (!object || object.type !== "table" || !object.sql || /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(object.sql)) {
        throw new Error("Required source table is missing or unsupported.");
      }
      local.exec(String(object.sql));
      const columns = (await withTimeout(tx.execute(`PRAGMA table_xinfo(${identifier(table)})`))).rows
        .filter((row) => Number(row.hidden) === 0).map((row) => String(row.name));
      if (!columns.length) throw new Error("Required source table has no readable columns.");
      const columnList = columns.map(identifier).join(",");
      const insert = local.prepare(`INSERT INTO ${identifier(table)} (${columnList}) VALUES (${columns.map(() => "?").join(",")})`);
      const data = await withTimeout(tx.execute(`SELECT ${columnList} FROM ${identifier(table)}`));
      for (const row of data.rows) insert.run(...columns.map((column) => row[column]));
    }
    const view = objects.get("v_account_available_balance");
    stage = "snapshot_balance_view";
    if (!view || view.type !== "view" || !view.sql) throw new Error("Required balance view is missing.");
    local.exec(String(view.sql));
    const sourceVersion = String((await withTimeout(tx.execute("PRAGMA schema_version"))).rows[0].schema_version);
    const readTransaction = tx;
    tx = null;
    await withTimeout(readTransaction.rollback());
    local.exec("COMMIT");
    local.close();
    local = null;
    stage = "analyze_snapshot";
    const result = spawnSync("python3", [
      path.join(root, "scripts/migrate_yield_transfers.py"), "--dry-run",
      "--database", snapshot, "--output", intermediate, "--backup-dir", backupDir,
    ], { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error("Local snapshot analysis failed; inspect schema compatibility before proceeding.");
    const report = JSON.parse(fs.readFileSync(intermediate, "utf8"));
    fs.unlinkSync(intermediate);
    const manifest = {
      ...report,
      source_backend: values["local-test"] ? "local-test" : "turso",
      source_fingerprint: sha256(url),
      source_schema_version: sourceVersion,
      analysis_snapshot: { path: snapshot, sha256: sha256(fs.readFileSync(snapshot)), purpose: "analysis only; not a full restore backup" },
      apply_available: "none; remote apply is not implemented",
    };
    fs.ftruncateSync(outputFd, 0);
    fs.writeSync(outputFd, JSON.stringify(manifest, null, 2) + "\n", 0, "utf8");
    fs.fsyncSync(outputFd);
    console.log(JSON.stringify({ report: path.resolve(values.output), pending_count: report.pending_count, blocked_count: report.blocked_count, apply_available: manifest.apply_available }));
  } catch (error) {
    const rawCode = typeof error.code === "string" ? error.code : "";
    const code = /^[A-Z][A-Z0-9_]{0,40}$/.test(rawCode) ? rawCode : "UNCLASSIFIED";
    const failed = { status: "failed", stage, error_code: code, snapshot: fs.existsSync(snapshot) ? snapshot : null, remote_write_sent: false };
    fs.ftruncateSync(outputFd, 0);
    fs.writeSync(outputFd, JSON.stringify(failed, null, 2) + "\n", 0, "utf8");
    fs.fsyncSync(outputFd);
    throw new Error(`Read-only preview failed at ${stage} (${code}); see the private report.`);
  } finally {
    try {
      if (tx) await withTimeout(tx.rollback());
    } finally {
      if (local) local.close();
      if (client) client.close();
      fs.closeSync(outputFd);
    }
  }
}

main().catch((error) => {
  const known = [
    "Specify --dry-run", "TURSO_DATABASE_URL and TURSO_AUTH_TOKEN", "Use a Turso URL",
    "backup-dir must", "Read-only preview failed at ",
  ];
  const message = known.some((prefix) => error.message?.startsWith(prefix))
    ? error.message : "Snapshot preview failed; verify connectivity, permissions, output paths and source schema. No remote write was sent.";
  console.error(message);
  process.exitCode = 1;
});
