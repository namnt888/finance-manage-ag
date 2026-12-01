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
const scriptPath = fileURLToPath(import.meta.url);
const identifier = (name) => `"${String(name).replaceAll('"', '""')}"`;
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

async function main() {
  const { values } = parseArgs({ options: {
    "dry-run": { type: "boolean" }, apply: { type: "boolean" },
    output: { type: "string" }, "backup-dir": { type: "string" },
    "local-test": { type: "boolean" }, "confirm-local": { type: "boolean" },
    "confirm-production": { type: "boolean" }, "reviewed-report": { type: "string" },
    "resolution-file": { type: "string" },
  } });
  if (Boolean(values["dry-run"]) === Boolean(values.apply) || !values.output || !values["backup-dir"]) {
    throw new Error("Specify exactly one of --dry-run or --apply, plus --output and --backup-dir.");
  }
  if (values.apply && (!values["reviewed-report"] || (values["local-test"]
    ? !values["confirm-local"] || values["confirm-production"]
    : !values["confirm-production"] || values["confirm-local"]))) {
    throw new Error("Apply requires a reviewed report and the matching explicit confirmation flag.");
  }
  if (values["dry-run"] && (values["reviewed-report"] || values["confirm-local"] || values["confirm-production"])) {
    throw new Error("Confirmation and reviewed-report flags require --apply.");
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
  const reviewed = values["reviewed-report"] ? JSON.parse(fs.readFileSync(values["reviewed-report"], "utf8")) : null;
  const resolutionHash = values["resolution-file"] ? sha256(fs.readFileSync(values["resolution-file"])) : null;
  const outputFd = fs.openSync(values.output, "wx", 0o600);
  const snapshot = path.join(backupDir, `yield-analysis-${crypto.randomUUID()}.sqlite`);
  const intermediate = path.join(backupDir, `yield-preview-${crypto.randomUUID()}.json`);
  let tx, local, client, manifest;
  let stage = "create_local_snapshot";
  let writeStarted = false, commitStarted = false, committed = false;
  const writeReport = (data) => {
    fs.ftruncateSync(outputFd, 0);
    fs.writeSync(outputFd, JSON.stringify(data, null, 2) + "\n", 0, "utf8");
    fs.fsyncSync(outputFd);
  };
  try {
    writeReport({ status: "in_progress", mode: values.apply ? "apply" : "dry-run" });
    fs.closeSync(fs.openSync(snapshot, "wx", 0o600));
    local = new DatabaseSync(snapshot);
    local.exec("PRAGMA foreign_keys=OFF; BEGIN");
    client = createClient({ url, authToken, intMode: "bigint" });
    stage = values.apply ? "open_write_transaction" : "open_read_transaction";
    tx = await withTimeout(client.transaction(values.apply ? "write" : "read"));
    stage = "read_source_schema";
    const schema = await withTimeout(tx.execute("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"));
    const sourceVersion = sha256(JSON.stringify(schema.rows.map((row) =>
      [row.type, row.name, row.tbl_name, row.sql])));
    const objects = new Map(schema.rows.map((row) => [String(row.name), row]));
    const rowCounts = {};
    for (const table of ["accounts", "categories", "transactions", "reconciliation_checkpoints", "transaction_audit_log",
      ...(objects.has("agent_aliases") ? ["agent_aliases"] : [])]) {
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
      const data = await withTimeout(tx.execute(`SELECT ${columnList} FROM ${identifier(table)} ORDER BY ${identifier(table === "agent_aliases" ? "alias" : "id")}`));
      rowCounts[table] = data.rows.length;
      for (const row of data.rows) insert.run(...columns.map((column) => row[column]));
    }
    const view = objects.get("v_account_available_balance");
    stage = "snapshot_balance_view";
    if (!view || view.type !== "view" || !view.sql) throw new Error("Required balance view is missing.");
    local.exec(String(view.sql));
    local.exec("COMMIT");
    local.close();
    local = null;
    stage = "analyze_snapshot";
    const result = spawnSync("python3", [
      path.join(root, "scripts/migrate_yield_transfers.py"), "--dry-run",
      "--database", snapshot, "--output", intermediate, "--backup-dir", backupDir,
      ...(values["resolution-file"] ? ["--resolution-file", values["resolution-file"]] : []),
    ], { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error("Local snapshot analysis failed; inspect schema compatibility before proceeding.");
    if (values["resolution-file"] && sha256(fs.readFileSync(values["resolution-file"])) !== resolutionHash) {
      throw new Error("Resolution file changed during analysis.");
    }
    const report = JSON.parse(fs.readFileSync(intermediate, "utf8"));
    fs.unlinkSync(intermediate);
    manifest = {
      ...report,
      source_backend: values["local-test"] ? "local-test" : "turso",
      source_fingerprint: sha256(url),
      source_schema_version: sourceVersion,
      tool_sha256: sha256(fs.readFileSync(scriptPath)),
      resolution_sha256: resolutionHash,
      analysis_snapshot: { path: snapshot, sha256: sha256(fs.readFileSync(snapshot)), row_counts: rowCounts,
        purpose: "affected tables only; not a full restore backup" },
      apply_available: "requires matching reviewed preview and explicit confirmation",
    };
    if (!values.apply) {
      stage = "close_read_transaction";
      const readTransaction = tx;
      tx = null;
      await withTimeout(readTransaction.rollback());
      writeReport({ ...manifest, status: "preview", mode: "dry-run" });
      console.log(JSON.stringify({ report: path.resolve(values.output), pending_count: report.pending_count, blocked_count: report.blocked_count }));
      return;
    }

    stage = "verify_review";
    if (reviewed?.status !== "preview" || reviewed.mode !== "dry-run"
      || reviewed.source_backend !== manifest.source_backend
      || reviewed.source_fingerprint !== manifest.source_fingerprint
      || reviewed.source_schema_version !== manifest.source_schema_version
      || reviewed.commit !== manifest.commit || reviewed.script_sha256 !== manifest.script_sha256
      || reviewed.tool_sha256 !== manifest.tool_sha256
      || reviewed.resolution_sha256 !== manifest.resolution_sha256
      || reviewed.analysis_snapshot?.sha256 !== manifest.analysis_snapshot.sha256
      || sha256(fs.readFileSync(reviewed.analysis_snapshot.path)) !== reviewed.analysis_snapshot.sha256
      || JSON.stringify(reviewed.groups) !== JSON.stringify(manifest.groups)
      || JSON.stringify(reviewed.balances_before) !== JSON.stringify(manifest.balances_before)
      || JSON.stringify(reviewed.expected_balances) !== JSON.stringify(manifest.expected_balances)
      || JSON.stringify(reviewed.deferred_groups) !== JSON.stringify(manifest.deferred_groups)
      || JSON.stringify(reviewed.completed_corrections) !== JSON.stringify(manifest.completed_corrections)
      || report.blocked_count !== 0) {
      throw new Error("Reviewed preview is stale, incomplete or blocked.");
    }
    stage = "write_backup_manifest";
    writeReport({ ...manifest, status: "apply_in_progress", mode: "apply", backup: manifest.analysis_snapshot,
      message: "If interrupted, reconcile the source before retrying." });
    const backup = new DatabaseSync(snapshot, { readOnly: true });
    try {
      for (const group of report.groups) {
        if (group.root_update) {
          stage = "cancel_reviewed_duplicate_root";
          writeStarted = true;
          const result = await withTimeout(tx.execute({
            sql: "UPDATE transactions SET status=?,cancelled_at=?,idempotency_key=? WHERE id=? AND status='posted' AND cancelled_at IS NULL AND COALESCE(recon_status,'unreconciled')<>'locked' AND recon_checkpoint_id IS NULL",
            args: [group.root_update.status, group.root_update.cancelled_at, group.root_update.idempotency_key, group.root_expense_id],
          }));
          if (result.rowsAffected !== 1) throw new Error("A correction root changed or became sealed.");
        }
        for (const leg of group.new_legs) {
          stage = "update_legs";
          writeStarted = true;
          const result = await withTimeout(tx.execute({
            sql: `UPDATE transactions SET from_account_id=?, idempotency_key=?${leg.notes !== undefined ? ",notes=?" : ""} WHERE id=? AND COALESCE(recon_status,'unreconciled')<>'locked' AND recon_checkpoint_id IS NULL`,
            args: [leg.from_account_id, leg.idempotency_key, ...(leg.notes !== undefined ? [leg.notes] : []), leg.id],
          }));
          if (result.rowsAffected !== 1) throw new Error("A transaction changed or became sealed.");
        }
      }
      stage = "verify_rows";
      const getBefore = backup.prepare("SELECT * FROM transactions ORDER BY id");
      getBefore.setReadBigInts(true);
      const serialize = (row) => JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))), (_, value) =>
        typeof value === "bigint" ? `${value}n` : value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value);
      const beforeRows = getBefore.all();
      const afterRows = (await withTimeout(tx.execute("SELECT * FROM transactions ORDER BY id"))).rows;
      const updates = new Map();
      for (const group of report.groups) {
        if (group.root_update) updates.set(group.root_expense_id, group.root_update);
        for (const leg of group.new_legs) {
          updates.set(leg.id, { from_account_id: leg.from_account_id, idempotency_key: leg.idempotency_key,
            ...(leg.notes !== undefined ? { notes: leg.notes } : {}) });
        }
      }
      if (beforeRows.length !== afterRows.length || beforeRows.some((row, i) =>
        serialize({ ...row, ...updates.get(row.id) }) !== serialize(afterRows[i]))) {
        throw new Error("Transaction rows differ from the exact reviewed changes.");
      }
    } finally {
      backup.close();
    }
    stage = "verify_invariants";
    const balances = (await withTimeout(tx.execute("SELECT account_id, own_balance, available_balance FROM v_account_available_balance ORDER BY account_id"))).rows;
    const asNumber = (value) => {
      if (value === null) return null;
      const number = Number(value);
      if (!Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER) throw new Error("Balance is outside safe numeric range.");
      return number;
    };
    const after = Object.fromEntries(balances.map((row) => [row.account_id, { own: asNumber(row.own_balance), family: asNumber(row.available_balance) }]));
    if (JSON.stringify(after) !== JSON.stringify(report.expected_balances)) throw new Error("Reviewed account or family balance projection failed.");
    const keys = report.groups.map((group) => group.new_key);
    let malformedCount = 0;
    if (keys.length) {
      const result = await withTimeout(tx.execute({
        sql: `SELECT COUNT(*) AS n FROM transactions o
          LEFT JOIN transactions i ON i.idempotency_key=o.idempotency_key || ':paired'
          LEFT JOIN categories c ON c.id=o.category_id
          WHERE o.idempotency_key IN (${keys.map(() => "?").join(",")}) AND (
            i.id IS NULL OR o.type<>'expense' OR i.type<>'income'
            OR o.account_id<>i.from_account_id OR i.account_id<>o.from_account_id
            OR o.amount<>i.amount OR o.occurred_at<>i.occurred_at
            OR o.category_id<>i.category_id OR LOWER(COALESCE(c.name,''))<>'internal transfer'
            OR o.from_account_id IS NULL OR i.from_account_id IS NULL)`,
        args: keys,
      }));
      malformedCount = Number(result.rows[0].n);
    }
    if (malformedCount !== 0) throw new Error("Malformed migrated transfer groups remain.");
    stage = "commit";
    commitStarted = true;
    const writeTransaction = tx;
    tx = null;
    await withTimeout(writeTransaction.commit());
    committed = true;
    writeReport({ ...manifest, status: "applied", mode: "apply", backup: manifest.analysis_snapshot,
      balances_after: after, pending_count: 0, blocked_count: 0, malformed_migrated_group_count: malformedCount });
    console.log(JSON.stringify({ report: path.resolve(values.output), pending_count: 0, blocked_count: 0 }));
  } catch (error) {
    const rawCode = typeof error.code === "string" ? error.code : "";
    const code = /^[A-Z][A-Z0-9_]{0,40}$/.test(rawCode) ? rawCode : "UNCLASSIFIED";
    const outcome = committed ? "committed" : commitStarted || writeStarted ? "unknown_reconcile_before_retry" : "no_transaction_updates";
    writeReport({ status: "failed", stage, error_code: code, snapshot: fs.existsSync(snapshot) ? snapshot : null,
      backup: manifest?.analysis_snapshot ?? null, outcome });
    throw new Error(`Yield migration failed at ${stage} (${code}); see the private report and reconcile before retrying.`);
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
    "Specify exactly one", "Apply requires", "Confirmation and", "TURSO_DATABASE_URL and TURSO_AUTH_TOKEN", "Use a Turso URL",
    "backup-dir must", "Yield migration failed at ",
  ];
  const message = known.some((prefix) => error.message?.startsWith(prefix))
    ? error.message : "Yield migration failed; inspect the private report and reconcile before retrying.";
  console.error(message);
  process.exitCode = 1;
});
