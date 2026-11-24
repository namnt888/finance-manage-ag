import assert from "node:assert/strict";
import { test } from "node:test";
import { createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { inspectSchema, runSchemaGate } from "../scripts/schema_gate.mjs";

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

for (const [name, change, expected] of [
  ["missing column", "ALTER TABLE transactions DROP COLUMN idempotency_key", "transactions.idempotency_key"],
  ["missing audit trigger", "DROP TRIGGER audit_transactions_delete", "trigger:audit_transactions_delete"],
  ["missing duplicate guard", "DROP INDEX idx_transactions_duplicate_guard", "transactions:duplicate_guard_index"],
  ["missing idempotency table", "DROP TABLE finance_idempotency", "table:finance_idempotency"],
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
