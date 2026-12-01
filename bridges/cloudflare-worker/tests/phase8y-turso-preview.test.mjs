import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { SCHEMA_FILE, createD1Binding } from "./helpers/d1.mjs";
import { createLedgerService } from "../src/ledger/service.mjs";
import { queryPrimary, executeSqlTransaction } from "../src/infrastructure/database/repository.mjs";
import { runIdempotent } from "../src/analytics/index.mjs";
import { runSubmissionPipeline } from "../src/submission_pipeline.mjs";

const script = new URL("../scripts/migrate_yield_turso.mjs", import.meta.url);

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
  const runTo = (target, ...args) => spawnSync(process.execPath, [script.pathname, ...args, "--output", target, "--backup-dir", dir], { env, encoding: "utf8" });
  const run = (...args) => runTo(output, ...args);
  return { dir, database, output, run, runTo };
}

function withdrawalResolution(f) {
  const db = new DatabaseSync(f.database);
  db.exec(`UPDATE transactions SET category_id='internal',notes='Rút Pocket -> Bank' WHERE id LIKE '%000001';
    UPDATE transactions SET notes=replace(notes,'lunch','Rút Pocket -> Bank') WHERE id NOT LIKE '%000001';
    INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,recon_status)
      VALUES ('old-unknown',1,'income','pocket','internal','2025-01-01','unverified old income','locked');`);
  db.close();
  const resolution = path.join(f.dir, "resolution.json");
  fs.writeFileSync(resolution, JSON.stringify({
    defer_group_ids: ["unmarked:old-unknown"],
    withdrawal_only: [{ root_id: "e8000000-0000-4000-8000-000000000001",
      debit_id: "e8000000-0000-4000-8000-000000000002",
      credit_id: "e8000000-0000-4000-8000-000000000003", cancelled_at: "2026-12-01T10:57:39Z" }],
  }));
  return resolution;
}

test("reviewed withdrawal correction cancels only the duplicate root, preserves UUIDs and deferred history, and replays", t => {
  const f = fixture(t);
  const resolution = withdrawalResolution(f);
  const before = new DatabaseSync(f.database);
  const deferred = before.prepare("SELECT * FROM transactions WHERE id='old-unknown'").get();
  before.close();
  assert.equal(f.run("--dry-run", "--local-test", "--resolution-file", resolution).status, 0);
  const preview = JSON.parse(fs.readFileSync(f.output, "utf8"));
  assert.equal(preview.pending_count, 1);
  assert.equal(preview.blocked_count, 0);
  assert.equal(preview.deferred_groups.length, 1);
  assert.equal(preview.expected_balances.bank.family - preview.balances_before.bank.family, 100);
  const target = path.join(f.dir, "correction-apply.json");
  const result = f.runTo(target, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output,
    "--resolution-file", resolution);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(fs.readFileSync(target, "utf8"));
  assert.deepEqual(report.balances_after, preview.expected_balances);
  const check = new DatabaseSync(f.database);
  assert.equal(check.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 4);
  assert.equal(check.prepare("SELECT status FROM transactions WHERE id LIKE '%000001'").get().status, "cancelled");
  assert.deepEqual(check.prepare("SELECT * FROM transactions WHERE id='old-unknown'").get(), deferred);
  assert.equal(check.prepare("SELECT COUNT(*) AS n FROM transactions WHERE from_account_id IS NOT NULL AND notes LIKE '%[txn:%'").get().n, 0);
  check.close();
  const replay = path.join(f.dir, "correction-replay.json");
  assert.equal(f.runTo(replay, "--dry-run", "--local-test", "--resolution-file", resolution).status, 0);
  const replayReport = JSON.parse(fs.readFileSync(replay, "utf8"));
  assert.equal(replayReport.pending_count, 0);
  assert.equal(replayReport.blocked_count, 0);
  assert.equal(replayReport.completed_corrections.length, 1);
  assert.equal(replayReport.deferred_groups.length, 1);
});

test("withdrawal correction cannot override locks or reclassify a genuine expense", t => {
  for (const change of ["recon_status='locked'", "category_id='food'"]) {
    const f = fixture(t);
    const resolution = withdrawalResolution(f);
    const db = new DatabaseSync(f.database);
    db.exec(`UPDATE transactions SET ${change} WHERE id LIKE '%000001'`);
    db.close();
    const before = fs.readFileSync(f.database);
    assert.notEqual(f.run("--dry-run", "--local-test", "--resolution-file", resolution).status, 0);
    assert.deepEqual(fs.readFileSync(f.database), before);
  }
});

test("changed resolution or forged correction balance rejects apply before updates", t => {
  for (const mutateResolution of [true, false]) {
    const f = fixture(t);
    const resolution = withdrawalResolution(f);
    assert.equal(f.run("--dry-run", "--local-test", "--resolution-file", resolution).status, 0);
    if (mutateResolution) fs.appendFileSync(resolution, "\n");
    else {
      const report = JSON.parse(fs.readFileSync(f.output, "utf8"));
      report.expected_balances.bank.own += 1;
      fs.writeFileSync(f.output, JSON.stringify(report));
    }
    const before = fs.readFileSync(f.database);
    const result = f.runTo(path.join(f.dir, "reject-apply.json"), "--apply", "--local-test", "--confirm-local",
      "--reviewed-report", f.output, "--resolution-file", resolution);
    assert.notEqual(result.status, 0);
    assert.deepEqual(fs.readFileSync(f.database), before);
  }
});

test("post-update invariant failure rolls back root cancellation and transfer linkage together", t => {
  const f = fixture(t);
  const resolution = withdrawalResolution(f);
  const db = new DatabaseSync(f.database);
  db.exec(`CREATE TRIGGER tamper_correction AFTER UPDATE OF from_account_id ON transactions
    WHEN NEW.id LIKE '%000002' BEGIN UPDATE transactions SET amount=amount+1 WHERE id=NEW.id; END;`);
  db.close();
  assert.equal(f.run("--dry-run", "--local-test", "--resolution-file", resolution).status, 0);
  const result = f.runTo(path.join(f.dir, "rolled-back.json"), "--apply", "--local-test", "--confirm-local",
    "--reviewed-report", f.output, "--resolution-file", resolution);
  assert.notEqual(result.status, 0);
  const check = new DatabaseSync(f.database);
  assert.equal(check.prepare("SELECT status FROM transactions WHERE id LIKE '%000001'").get().status, "posted");
  assert.equal(check.prepare("SELECT from_account_id FROM transactions WHERE id LIKE '%000002'").get().from_account_id, null);
  assert.equal(check.prepare("SELECT amount FROM transactions WHERE id LIKE '%000002'").get().amount, 100);
  check.close();
});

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

test("apply requires explicit local approval and file URLs require local-test", t => {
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
  assert.equal(report.outcome, "no_transaction_updates");
  assert.doesNotMatch(result.stdout + result.stderr + JSON.stringify(report), /fixture-token/);
});

test("reviewed libSQL local apply preserves balances and expense; rerun has no pending groups", t => {
  const f = fixture(t);
  const preview = f.run("--dry-run", "--local-test");
  assert.equal(preview.status, 0, preview.stderr);
  const applyPath = path.join(f.dir, "apply.json");
  const apply = f.runTo(applyPath, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.equal(apply.status, 0, apply.stderr);
  const report = JSON.parse(fs.readFileSync(applyPath, "utf8"));
  assert.equal(report.status, "applied");
  assert.deepEqual(report.balances_before, report.balances_after);
  assert.equal(report.pending_count, 0);
  assert.equal(report.backup.row_counts.transactions, 3);
  assert.equal(createHash("sha256").update(fs.readFileSync(report.backup.path)).digest("hex"), report.backup.sha256);
  const db = new DatabaseSync(f.database);
  const rows = db.prepare("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").all();
  db.close();
  assert.equal(rows.length, 3);
  assert.equal(rows[0].idempotency_key, "request-key");
  assert.equal(rows[1].from_account_id, "bank");
  assert.equal(rows[2].from_account_id, "pocket");
  assert.equal(rows[2].idempotency_key, rows[1].idempotency_key + ":paired");
  const replayPath = path.join(f.dir, "replay.json");
  const replay = f.runTo(replayPath, "--dry-run", "--local-test");
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(JSON.parse(fs.readFileSync(replayPath, "utf8")).pending_count, 0);
  const staleReplay = f.runTo(path.join(f.dir, "stale-replay.json"), "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.notEqual(staleReplay.status, 0);
  const emptyApply = f.runTo(path.join(f.dir, "empty-apply.json"), "--apply", "--local-test", "--confirm-local", "--reviewed-report", replayPath);
  assert.equal(emptyApply.status, 0, emptyApply.stderr);
  const finalDb = new DatabaseSync(f.database);
  assert.deepEqual(finalDb.prepare("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").all(), rows);
  finalDb.close();
});

test("standalone Yield pair migrates without touching unrelated locked bank-card history", t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.database);
  db.exec(`DELETE FROM transactions WHERE id LIKE '%000001';
    UPDATE transactions SET idempotency_key=NULL;
    UPDATE transactions SET notes='Chuyển pk -> Bank' WHERE type='expense';
    UPDATE transactions SET notes='Từ Pocket chuyển sang' WHERE type='income';
    INSERT INTO agent_aliases(alias,target_type,target_name) VALUES ('PK','account','Pocket');
    INSERT INTO accounts(id,name,type) VALUES ('card','Card','credit_card');
    INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,status,recon_status)
      VALUES ('unrelated',1,'income','card','internal','2026-02-01','Từ Bank chuyển sang','posted','locked');`);
  db.close();
  assert.equal(f.run("--dry-run", "--local-test").status, 0);
  const preview = JSON.parse(fs.readFileSync(f.output, "utf8"));
  assert.equal(preview.pending_count, 1);
  assert.equal(preview.blocked_count, 0);
  assert.equal(preview.scope_exclusions[0].id, "unrelated");
  const applyPath = path.join(f.dir, "standalone-apply.json");
  const apply = f.runTo(applyPath, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.equal(apply.status, 0, apply.stderr);
  const report = JSON.parse(fs.readFileSync(applyPath, "utf8"));
  assert.deepEqual(report.balances_before, report.balances_after);
  assert.equal(report.malformed_migrated_group_count, 0);
  const check = new DatabaseSync(f.database);
  assert.equal(check.prepare("SELECT recon_status FROM transactions WHERE id='unrelated'").get().recon_status, "locked");
  assert.equal(check.prepare("SELECT COUNT(*) AS n FROM transactions WHERE from_account_id IS NOT NULL").get().n, 2);
  check.close();
});

for (const mutation of ["changed", "locked"]) {
  test(`libSQL apply rejects ${mutation} data after review`, t => {
    const f = fixture(t);
    assert.equal(f.run("--dry-run", "--local-test").status, 0);
    const db = new DatabaseSync(f.database);
    db.exec(mutation === "locked"
      ? "UPDATE transactions SET recon_status='locked' WHERE id='e8000000-0000-4000-8000-000000000002'"
      : "UPDATE transactions SET notes='changed' WHERE id='e8000000-0000-4000-8000-000000000001'");
    const before = db.prepare("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").all();
    db.close();
    const applyPath = path.join(f.dir, "stale.json");
    const apply = f.runTo(applyPath, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
    assert.notEqual(apply.status, 0);
    const report = JSON.parse(fs.readFileSync(applyPath, "utf8"));
    assert.equal(report.stage, "verify_review");
    assert.equal(report.outcome, "no_transaction_updates");
    const check = new DatabaseSync(f.database);
    assert.deepEqual(check.prepare("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").all(), before);
    check.close();
  });
}

test("libSQL apply rejects schema-only drift outside the exported tables", t => {
  const f = fixture(t);
  assert.equal(f.run("--dry-run", "--local-test").status, 0);
  const db = new DatabaseSync(f.database);
  db.exec("CREATE INDEX yield_review_fixture ON transactions(notes)");
  db.close();
  const applyPath = path.join(f.dir, "schema-drift.json");
  assert.notEqual(f.runTo(applyPath, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output).status, 0);
  const report = JSON.parse(fs.readFileSync(applyPath, "utf8"));
  assert.equal(report.stage, "verify_review");
  assert.equal(report.outcome, "no_transaction_updates");
});

test("libSQL apply rolls back both legs if a later update fails", t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.database);
  db.exec(`CREATE TRIGGER reject_second BEFORE UPDATE ON transactions
    WHEN NEW.id='e8000000-0000-4000-8000-000000000003'
    BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  const before = db.prepare("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").all();
  db.close();
  assert.equal(f.run("--dry-run", "--local-test").status, 0);
  const applyPath = path.join(f.dir, "failure.json");
  const apply = f.runTo(applyPath, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.notEqual(apply.status, 0);
  const report = JSON.parse(fs.readFileSync(applyPath, "utf8"));
  assert.equal(report.stage, "update_legs");
  assert.equal(report.outcome, "unknown_reconcile_before_retry");
  assert.ok(report.backup.sha256);
  const check = new DatabaseSync(f.database);
  assert.deepEqual(check.prepare("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").all(), before);
  check.close();
});

test("libSQL apply refuses a modified reviewed snapshot and a blocked preview", t => {
  const f = fixture(t);
  assert.equal(f.run("--dry-run", "--local-test").status, 0);
  const report = JSON.parse(fs.readFileSync(f.output, "utf8"));
  fs.appendFileSync(report.analysis_snapshot.path, "changed");
  const tampered = f.runTo(path.join(f.dir, "tampered.json"), "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.notEqual(tampered.status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, "tampered.json"), "utf8")).stage, "verify_review");

  const db = new DatabaseSync(f.database);
  db.exec("UPDATE transactions SET recon_status='locked' WHERE id='e8000000-0000-4000-8000-000000000002'");
  db.close();
  const blockedPath = path.join(f.dir, "blocked-preview.json");
  assert.equal(f.runTo(blockedPath, "--dry-run", "--local-test").status, 0);
  const blocked = f.runTo(path.join(f.dir, "blocked-apply.json"), "--apply", "--local-test", "--confirm-local", "--reviewed-report", blockedPath);
  assert.notEqual(blocked.status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, "blocked-apply.json"), "utf8")).outcome, "no_transaction_updates");
});

test("libSQL apply rolls back if a trigger alters the external expense", t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.database);
  db.exec(`CREATE TRIGGER alter_root AFTER UPDATE ON transactions
    WHEN NEW.id='e8000000-0000-4000-8000-000000000002'
    BEGIN UPDATE transactions SET notes='unexpected' WHERE id='e8000000-0000-4000-8000-000000000001'; END`);
  db.close();
  assert.equal(f.run("--dry-run", "--local-test").status, 0);
  const failedPath = path.join(f.dir, "trigger-apply.json");
  const apply = f.runTo(failedPath, "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.notEqual(apply.status, 0);
  assert.equal(JSON.parse(fs.readFileSync(failedPath, "utf8")).stage, "verify_rows");
  const check = new DatabaseSync(f.database);
  assert.equal(check.prepare("SELECT notes FROM transactions WHERE id='e8000000-0000-4000-8000-000000000001'").get().notes, "lunch");
  check.close();
});

test("migrated markerless legacy group retains linked update/delete safeguards", async t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.database);
  db.exec(`UPDATE transactions SET notes='Rút Pocket -> Bank (lunch)', idempotency_key=NULL WHERE id LIKE '%000002';
    UPDATE transactions SET notes='Từ Pocket chuyển sang (lunch)', idempotency_key=NULL WHERE id LIKE '%000003';
    UPDATE transactions SET occurred_at='2026-01-01T00:00:01Z' WHERE id LIKE '%000001'`);
  db.close();
  assert.equal(f.run("--dry-run", "--local-test").status, 0);
  const apply = f.runTo(path.join(f.dir, "legacy-apply.json"), "--apply", "--local-test", "--confirm-local", "--reviewed-report", f.output);
  assert.equal(apply.status, 0, apply.stderr);
  const migrated = new DatabaseSync(f.database);
  t.after(() => migrated.close());
  const env = { DB: createD1Binding(migrated), DB_BACKEND: "d1" };
  const ledger = createLedgerService({
    queryPrimary, queryNeon: queryPrimary, executeSqlTransaction, runIdempotent, runSubmissionPipeline,
    getDbBackend: () => "d1", normalizeOccurredAt: (s) => s, foldVietnameseText: (s) => s.toLowerCase(),
    clock: { now: () => 1, todayVietnam: () => "2026-01-01" },
  });
  const ids = ["e8000000-0000-4000-8000-000000000001", "e8000000-0000-4000-8000-000000000002",
    "e8000000-0000-4000-8000-000000000003"];
  for (const id of ids) {
    await assert.rejects(ledger.previewUpdate(env, { txn_id: id, changes: { notes: "changed" } }), /LINKED_TRANSACTION|LEGACY_YIELD/);
    await assert.rejects(ledger.previewDelete(env, { txn_id: id }), /LINKED_TRANSACTION|LEGACY_YIELD/);
  }
  const preview = await ledger.previewDelete(env, { txn_ids: ids });
  assert.equal(preview.status, "confirmation_required");
});
