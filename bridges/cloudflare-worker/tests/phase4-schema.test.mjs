import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { inspectSchema, runSchemaGate } from "../scripts/schema_gate.mjs";
import { applyCashbackEntryModeMigration } from "../scripts/apply_cashback_entry_mode.mjs";

function fixture(t) {
  const db = createSchemaDatabase();
  const statements = [];
  t.after(() => db.close());
  const execute = async (sql, args = []) => {
    statements.push(sql);
    return db.prepare(sql).all(...args);
  };
  return { db, execute, statements };
}

test("schema gate accepts the fixture using only read-only metadata and does not change state", async (t) => {
  const { db, execute, statements } = fixture(t);
  const before = stateFingerprint(db);
  assert.equal((await inspectSchema(execute)).status, "ok");
  assert.ok(statements.every((sql) => /^SELECT\b/.test(sql)));
  assert.equal(stateFingerprint(db), before);
});

test("cashback entry mode migration preserves legacy attribution as unknown", (t) => {
  const { db } = fixture(t);
  db.exec("ALTER TABLE cashback_entries DROP COLUMN mode");
  db.exec("INSERT INTO cashback_entries (id, transaction_id, account_id, amount) VALUES ('legacy', 'txn', 'card', 42)");
  const migration = fs.readFileSync(new URL("../../../database/d1/09_add_cashback_entry_mode.sql", import.meta.url), "utf8");
  db.exec(migration);
  assert.equal(db.prepare("SELECT mode FROM cashback_entries WHERE id='legacy'").get().mode, "unknown");
});

test("manual Turso cashback migration is idempotent and preserves legacy rows", async (t) => {
  const { db } = fixture(t);
  db.exec("ALTER TABLE cashback_entries DROP COLUMN mode");
  db.exec("INSERT INTO cashback_entries (id, transaction_id, account_id, amount) VALUES ('legacy', 'txn', 'card', 42)");
  const events = [];
  const clientFactory = () => ({
    execute: async ({ sql, args = [] }) => {
      if (/^SELECT\b/.test(sql)) return { rows: db.prepare(sql).all(...args) };
      db.exec(sql);
      return { rows: [] };
    },
    close: () => {},
  });
  const options = {
    env: { TURSO_DATABASE_URL: "libsql://fixture.invalid", TURSO_AUTH_TOKEN: "fixture" },
    clientFactory,
    logger: { log: (event) => events.push(JSON.parse(event)), error: (event) => events.push(JSON.parse(event)) },
  };

  assert.equal(await applyCashbackEntryModeMigration(options), true);
  assert.equal(await applyCashbackEntryModeMigration(options), true);
  assert.deepEqual(events.map((event) => event.applied), [true, false]);
  assert.equal(db.prepare("SELECT mode FROM cashback_entries WHERE id='legacy'").get().mode, "unknown");
});

test("manual Turso cashback migration rejects the wrong backend without changing state", async (t) => {
  const { db } = fixture(t);
  db.exec("ALTER TABLE cashback_entries DROP COLUMN mode");
  const before = stateFingerprint(db);
  const events = [];
  const result = await applyCashbackEntryModeMigration({
    env: { TURSO_DATABASE_URL: "libsql://fixture.invalid", TURSO_AUTH_TOKEN: "fixture", DB_BACKEND: "d1" },
    clientFactory: () => { throw new Error("client must not be created"); },
    logger: { log: (event) => events.push(event), error: (event) => events.push(event) },
  });
  assert.equal(result, false);
  assert.equal(JSON.parse(events[0]).code, "MIGRATION_CONFIGURATION_ERROR");
  assert.equal(stateFingerprint(db), before);
});

for (const [name, change, expected] of [
  ["missing column", "ALTER TABLE transactions DROP COLUMN idempotency_key", "transactions.idempotency_key"],
  ["missing audit trigger", "DROP TRIGGER audit_transactions_delete", "trigger:audit_transactions_delete"],
  ["missing duplicate guard", "DROP INDEX idx_transactions_duplicate_guard", "transactions:duplicate_guard_index"],
  ["missing idempotency table", "DROP TABLE finance_idempotency", "table:finance_idempotency"],
  ["missing relationship field", "DROP TABLE account_relationships; CREATE TABLE account_relationships (id TEXT)",
    "account_relationships.account_id"],
  ["missing cashback entry attribution mode", "ALTER TABLE cashback_entries DROP COLUMN mode",
    "cashback_entries.mode"],
  ["missing sheet configuration table", "DROP TABLE deploy_configs", "table:deploy_configs"],
  ["missing sheet receipt field", "ALTER TABLE people DROP COLUMN sheet_receipt_info", "people.sheet_receipt_info"],
  ["missing sheet destination field", "ALTER TABLE deploy_configs DROP COLUMN spreadsheet_url", "deploy_configs.spreadsheet_url"],
  ["missing sheet transaction field", "DROP TABLE transactions; CREATE TABLE transactions (id TEXT)", "transactions.cashback_share_percent"],
  ["missing enriched transaction view field", "DROP VIEW v_transactions_enriched; CREATE VIEW v_transactions_enriched AS SELECT id FROM transactions",
    "v_transactions_enriched.account_id"],
  ["missing card cashback view field", "DROP VIEW v_card_cycle_cashback; CREATE VIEW v_card_cycle_cashback AS SELECT id AS account_id FROM accounts",
    "v_card_cycle_cashback.est_cashback"],
  ["missing active account balance view field",
    "DROP VIEW v_account_available_balance; CREATE VIEW v_account_available_balance AS SELECT id AS account_id, name AS account_name, type FROM accounts",
    "v_account_available_balance.is_active"],
  ["missing person debt sheet link",
    `DROP VIEW v_person_cycle_debt;
     CREATE VIEW v_person_cycle_debt AS
       SELECT id AS person_id, name AS person_name, label AS person_label, '' AS debt_cycle_tag,
         0 AS total_original, 0 AS total_cashback, 0 AS total_final_price, 0 AS total_repaid,
         0 AS net_debt, 0 AS txn_count FROM people`,
    "v_person_cycle_debt.sheet_url"],
  ["missing receipt balance field", "DROP VIEW v_account_available_balance; CREATE VIEW v_account_available_balance AS SELECT id AS account_id FROM accounts",
    "v_account_available_balance.available_balance"],
]) {
  test(`schema gate blocks ${name}`, async (t) => {
    const { db, execute } = fixture(t);
    if (name === "missing column") {
      // The base schema's inline UNIQUE requires a smaller pre-migration table fixture.
      db.exec("DROP TABLE transactions; CREATE TABLE transactions (id TEXT)");
    } else {
      db.exec(change);
    }
    await assert.rejects(inspectSchema(execute), (error) =>
      error.code === "SCHEMA_PREREQUISITE_MISSING" && error.missing.includes(expected));
  });
}

test("schema gate rejects non-unique or partial idempotency indexes", async (t) => {
  const { db, execute } = fixture(t);
  db.exec(`DROP TABLE transactions;
    CREATE TABLE transactions (id TEXT, account_id TEXT, type TEXT, amount REAL, occurred_at TEXT, notes TEXT,
      status TEXT, created_at TEXT, idempotency_key TEXT);
    CREATE INDEX non_unique_key ON transactions(idempotency_key);
    CREATE UNIQUE INDEX partial_key ON transactions(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX duplicate_guard ON transactions(account_id,type,amount,occurred_at,notes,status,created_at);`);
  await assert.rejects(inspectSchema(execute), (error) =>
    error.code === "SCHEMA_PREREQUISITE_MISSING" && error.missing.includes("transactions:unique_idempotency_key"));
});

test("schema gate fails closed on bad configuration, timeout and driver errors without leaking details", async () => {
  const secret = "PRIVATE_DRIVER_TOKEN";
  const events = [];
  const logger = { log: (msg) => events.push(msg), error: (msg) => events.push(msg) };
  let closes = 0;
  const env = { TURSO_DATABASE_URL: "libsql://fixture.invalid", TURSO_AUTH_TOKEN: secret, DB_BACKEND: "turso" };
  assert.equal(await runSchemaGate({ env: { ...env, DB_BACKEND: "d1" }, logger }), false);
  assert.equal(await runSchemaGate({ env, logger, clientFactory: () => ({
    execute: async () => { throw new Error(secret); }, close: () => { closes++; },
  }) }), false);
  assert.equal(await runSchemaGate({ env, logger, timeoutMs: 5, clientFactory: () => ({
    execute: () => new Promise(() => {}), close: () => { closes++; },
  }) }), false);
  assert.equal(closes, 2);
  assert.ok(events.every((event) => !event.includes(secret)));
  assert.deepEqual(events.map((event) => JSON.parse(event).code), [
    "SCHEMA_GATE_CONFIGURATION_ERROR", "SCHEMA_GATE_CONNECTION_ERROR", "SCHEMA_GATE_CONNECTION_ERROR",
  ]);
});

test("schema gate blocks a failed client close without reporting the driver's message", async (t) => {
  const { execute } = fixture(t);
  const events = [];
  const logger = { log: (msg) => events.push(msg), error: (msg) => events.push(msg) };
  const result = await runSchemaGate({
    env: { TURSO_DATABASE_URL: "https://fixture.invalid", TURSO_AUTH_TOKEN: "fixture" },
    clientFactory: () => ({
      execute: async ({ sql, args }) => ({ rows: await execute(sql, args) }),
      close: () => { throw new Error("PRIVATE_DRIVER_ERROR"); },
    }),
    logger,
  });
  assert.equal(result, false);
  assert.equal(JSON.parse(events[0]).code, "SCHEMA_GATE_CLOSE_ERROR");
  assert.ok(!events[0].includes("PRIVATE_DRIVER_ERROR"));
});
