import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { SCHEMA_FILE } from "./helpers/d1.mjs";

const script = new URL("../scripts/yield_turso_preview.mjs", import.meta.url);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yield-preview-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = path.join(dir, "source.sqlite");
  const db = new DatabaseSync(database);
  db.exec(fs.readFileSync(SCHEMA_FILE, "utf8"));
  db.exec(`
    INSERT INTO accounts(id,name,type,initial_balance) VALUES ('bank','Bank','bank',1000);
    INSERT INTO accounts(id,name,type,parent_id,initial_balance) VALUES ('pocket','Pocket','savings','bank',500);
    INSERT INTO categories(id,name) VALUES ('internal','Internal Transfer'),('food','Food');
    INSERT INTO transactions(id,amount,final_price,type,account_id,category_id,occurred_at,notes,status,idempotency_key)
    VALUES
      ('e8000000-0000-4000-8000-000000000001',100,100,'expense','bank','food','2026-01-01','lunch','posted','request-key'),
      ('e8000000-0000-4000-8000-000000000002',100,100,'expense','pocket','internal','2026-01-01',
       'Rút Pocket -> Bank (lunch) [txn:e8000000-0000-4000-8000-000000000001]','posted','request-key:yield-out'),
      ('e8000000-0000-4000-8000-000000000003',100,100,'income','bank','internal','2026-01-01',
       'Từ Pocket chuyển sang (lunch) [txn:e8000000-0000-4000-8000-000000000001]','posted','request-key:yield-in');
  `);
  db.close();
  const output = path.join(dir, "preview.json");
  const env = { ...process.env, TURSO_DATABASE_URL: pathToFileURL(database).href, TURSO_AUTH_TOKEN: "fixture-token" };
  const run = (...args) => spawnSync(process.execPath, [script.pathname, ...args, "--output", output, "--backup-dir", dir], { env, encoding: "utf8" });
  return { dir, database, output, run };
}

test("libSQL read transaction exports a private analysis snapshot without mutating its source", t => {
  const f = fixture(t);
  const before = fs.readFileSync(f.database);
  const result = f.run("--dry-run", "--local-test");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(fs.readFileSync(f.output, "utf8"));
  assert.equal(report.source_backend, "local-test");
  assert.equal(report.pending_count, 1);
  assert.equal(report.blocked_count, 0);
  assert.equal(report.groups[0].root_expense_id, "e8000000-0000-4000-8000-000000000001");
  assert.match(report.analysis_snapshot.purpose, /not a full restore backup/);
  assert.equal(fs.statSync(report.analysis_snapshot.path).mode & 0o777, 0o600);
  assert.equal(fs.statSync(f.output).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(f.database), before);
  assert.doesNotMatch(result.stdout + result.stderr + JSON.stringify(report), /fixture-token/);
});

test("remote preview rejects apply and file URLs without explicit local-test", t => {
  const f = fixture(t);
  const before = fs.readFileSync(f.database);
  assert.notEqual(f.run("--apply", "--local-test").status, 0);
  assert.notEqual(f.run("--dry-run").status, 0);
  assert.equal(fs.existsSync(f.output), false);
  assert.deepEqual(fs.readFileSync(f.database), before);
});

test("locked source rows remain blocked in the exported preview", t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.database);
  db.exec("UPDATE transactions SET recon_status='locked' WHERE id='e8000000-0000-4000-8000-000000000002'");
  db.close();
  const before = fs.readFileSync(f.database);
  const result = f.run("--dry-run", "--local-test");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(fs.readFileSync(f.output, "utf8"));
  assert.equal(report.pending_count, 0);
  assert.equal(report.blocked_count, 1);
  assert.ok(report.groups[0].blockers.includes("sealed_leg"));
  assert.deepEqual(fs.readFileSync(f.database), before);
});

test("failed preview records its stage without leaking credentials", t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.database);
  db.exec("DROP VIEW v_account_available_balance");
  db.close();
  const result = f.run("--dry-run", "--local-test");
  assert.notEqual(result.status, 0);
  const report = JSON.parse(fs.readFileSync(f.output, "utf8"));
  assert.equal(report.status, "failed");
  assert.equal(report.stage, "snapshot_balance_view");
  assert.equal(report.remote_write_sent, false);
  assert.doesNotMatch(result.stdout + result.stderr + JSON.stringify(report), /fixture-token/);
});
