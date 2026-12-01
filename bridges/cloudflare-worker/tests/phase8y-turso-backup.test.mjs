import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

test("full backup restores rows, triggers, generated columns and autoincrement without precision loss", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yield-backup-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = path.join(dir, "source.sqlite");
  const db = new DatabaseSync(database);
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE records(id INTEGER PRIMARY KEY AUTOINCREMENT, n INTEGER, wide INTEGER, memo TEXT, payload BLOB,
      doubled INTEGER GENERATED ALWAYS AS (n*2) VIRTUAL);
    CREATE TABLE audit(record_id INTEGER, FOREIGN KEY(record_id) REFERENCES records(id));
    CREATE INDEX record_memo ON records(memo);
    CREATE VIEW record_view AS SELECT id,doubled FROM records;
    CREATE TRIGGER record_insert AFTER INSERT ON records BEGIN INSERT INTO audit VALUES (NEW.id); END;
  `);
  db.prepare("INSERT INTO records(id,n,wide,memo,payload) VALUES (42,3,?,?,?)")
    .run(9223372036854775806n, "quote ' and\nnewline", Buffer.from([0, 127, 255]));
  db.exec("INSERT INTO records(id,n) VALUES (100,1); DELETE FROM audit WHERE record_id=100; DELETE FROM records WHERE id=100;");
  const output = path.join(dir, "full.sql");
  const env = { ...process.env, TURSO_DATABASE_URL: pathToFileURL(database).href,
    TURSO_AUTH_TOKEN: "fixture-token", BACKUP_PATH: output };
  const run = () => spawnSync(process.execPath, [new URL("../scripts/export_turso_backup.mjs", import.meta.url).pathname],
    { env, encoding: "utf8" });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const sql = fs.readFileSync(output, "utf8");
  const manifest = JSON.parse(fs.readFileSync(output + ".manifest.json", "utf8"));
  assert.equal(manifest.sha256, createHash("sha256").update(sql).digest("hex"));
  assert.equal(manifest.consistent_read, true);
  assert.equal(fs.statSync(output).mode & 0o777, 0o600);
  assert.equal(manifest.row_counts.audit, 1);
  assert.doesNotMatch(result.stdout + result.stderr + sql + JSON.stringify(manifest), /fixture-token/);
  const restored = new DatabaseSync(path.join(dir, "restore.sqlite"));
  t.after(() => restored.close());
  restored.exec(sql);
  const sourceRows = db.prepare("SELECT * FROM records");
  const restoredRows = restored.prepare("SELECT * FROM records");
  sourceRows.setReadBigInts(true);
  restoredRows.setReadBigInts(true);
  assert.deepEqual(restoredRows.all(), sourceRows.all());
  assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM audit").get().n, 1);
  assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(restored.prepare("SELECT * FROM record_view").all().map(row => ({ ...row })), [{ id: 42, doubled: 6 }]);
  restored.exec("INSERT INTO records(n) VALUES (5)");
  assert.equal(restored.prepare("SELECT MAX(id) AS id FROM records").get().id, 101);
  assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM audit").get().n, 2);
  const before = fs.readFileSync(output);
  assert.notEqual(run().status, 0);
  assert.deepEqual(fs.readFileSync(output), before);
});
