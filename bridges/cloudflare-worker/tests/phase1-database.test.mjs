/**
 * Phase 1 unit characterization for infrastructure/database/*: backend selection, runtime diagnostics, the D1/Postgres/Turso
 * adapters and the repository's Turso-primary / D1-read-fallback / writes-fail-closed policy.
 * Turso failures are real: an unreachable port (connection refused) and a local server that never answers (timeout).
 * D1 is an in-memory SQLite double; nothing here touches wrangler state or any live database.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { batchD1, executeD1 } from "../src/infrastructure/database/d1.mjs";
import { executePostgres } from "../src/infrastructure/database/postgres.mjs";
import { executeSqlTransaction, isReadOnlySql, queryNeon, queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { DATABASE_RUNTIME, getDbBackend, recordDatabaseSuccess, useD1, useTurso } from "../src/infrastructure/database/runtime.mjs";
import { batchTurso, getTursoClient, resetTursoClient } from "../src/infrastructure/database/turso.mjs";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const seedSql = fs.readFileSync(path.join(fixturesDir, "phase1-telegram-seed.sql"), "utf8");
const UNREACHABLE = { TURSO_DATABASE_URL: "http://127.0.0.1:9", TURSO_AUTH_TOKEN: "unreachable-test-token" };
const FIXTURE_ACCOUNTS = 8;

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  resetTursoClient();
});

function d1Fixture() {
  const db = createSchemaDatabase([seedSql]);
  return { db, binding: createD1Binding(db) };
}

const tursoDownEnv = (binding, extra = {}) => ({ DB_BACKEND: "turso", ...UNREACHABLE, DB: binding, ...extra });

test("backend selection derives only from DB_BACKEND and the D1 binding", () => {
  const table = [
    [{}, false, false, "postgres"],
    [{ DB: {} }, false, true, "d1"],
    [{ DB_BACKEND: "turso" }, true, false, "turso"],
    [{ DB_BACKEND: " LibSQL " }, true, false, "turso"],
    [{ DB_BACKEND: "d1" }, false, true, "d1"],
    [{ DB_BACKEND: "D1", DB: {} }, false, true, "d1"],
    [{ DB_BACKEND: "postgres", DB: {} }, false, false, "postgres"],
    [{ DB_BACKEND: "weird", DB: {} }, false, false, "postgres"],
    [{ DB_BACKEND: "", DB: {} }, false, true, "d1"],
  ];
  for (const [env, turso, d1, backend] of table) {
    assert.deepEqual([useTurso(env), useD1(env), getDbBackend(env)], [turso, d1, backend], JSON.stringify(env));
  }
});

test("recordDatabaseSuccess mutates the shared runtime object in place and keeps lastError", () => {
  const reference = DATABASE_RUNTIME;
  assert.equal(DATABASE_RUNTIME.configuredPrimary, "turso");
  DATABASE_RUNTIME.lastError = { code: "database_timeout", at: "t" };
  recordDatabaseSuccess("d1", true);
  assert.equal(DATABASE_RUNTIME, reference);
  assert.equal(DATABASE_RUNTIME.activeDatabase, "d1");
  assert.equal(DATABASE_RUNTIME.fallbackActive, true);
  assert.equal(DATABASE_RUNTIME.lastSuccessfulDatabase, "d1");
  assert.ok(!Number.isNaN(Date.parse(DATABASE_RUNTIME.lastSuccessfulQueryAt)));
  assert.deepEqual(DATABASE_RUNTIME.lastError, { code: "database_timeout", at: "t" });
  DATABASE_RUNTIME.lastError = null;
});

const HOSTILE_SQL = [
  "WITH x AS (SELECT 1) UPDATE accounts SET name = 'pwned'",
  "WITH x AS (SELECT 1) INSERT INTO shops (id, name) VALUES ('s-evil', 'evil')",
  "WITH x AS (SELECT 1) DELETE FROM accounts",
  "WITH x AS (SELECT 1) REPLACE INTO shops (id, name) VALUES ('s-evil', 'evil')",
  "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 3) UPDATE accounts SET name = 'pwned'",
  "with x as (select 1)\n\tupdate accounts set name = 'pwned'",
  "WITH x AS (SELECT 'a;b' AS v) /* note */ UPDATE accounts SET name = 'pwned'",
  "WITH a AS (SELECT 1), b AS (SELECT 2) DELETE FROM accounts WHERE id IN (SELECT 1)",
  "PRAGMA user_version = 42",
  "PRAGMA user_version(42)",
  "PRAGMA main.user_version = 7",
  "PRAGMA writable_schema = 1",
  "PRAGMA foreign_keys = OFF",
  "PRAGMA recursive_triggers = ON",
  "PRAGMA journal_mode = DELETE",
  "PRAGMA optimize",
  "PRAGMA wal_checkpoint(TRUNCATE)",
  "PRAGMA table_info(accounts); DROP TABLE accounts",
  "SELECT 1; DELETE FROM accounts",
  "SELECT 1; UPDATE accounts SET name = 'pwned'",
  "SELECT 'unterminated",
  "SELECT 1 /* unterminated comment",
];

const LEGIT_READ_SQL = [
  "SELECT 1",
  "select 1;",
  "-- note\nSELECT 1",
  "WITH x AS (SELECT 1) SELECT * FROM x",
  "WITH a AS (SELECT 1 AS n), b AS (SELECT 2 AS n) SELECT * FROM a, b",
  "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 3) SELECT n FROM c",
  "WITH t AS (SELECT created_at, updated_at FROM x) SELECT * FROM t",
  "WITH ranked AS (SELECT 'update; delete' AS note) SELECT note FROM ranked",
  "SELECT replace(name, 'a', 'b') AS n FROM accounts",
  "SELECT 'x;y' AS v",
  "PRAGMA table_info(accounts)",
  "PRAGMA main.table_xinfo('accounts')",
  "PRAGMA index_list(accounts);",
  "SELECT name FROM pragma_table_info('transactions')",
];

test("isReadOnlySql admits genuine reads and rejects every mutating shape", () => {
  for (const sql of LEGIT_READ_SQL) assert.equal(isReadOnlySql(sql), true, sql);
  for (const sql of HOSTILE_SQL) assert.equal(isReadOnlySql(sql), false, sql);
  for (const sql of ["INSERT INTO a VALUES (1)", "UPDATE a SET b=1", "DELETE FROM a", "CREATE TABLE x(a)", "REPLACE INTO a VALUES (1)", "", "   ", null, undefined, "selectx", "-- select", "/* c */", "EXPLAIN SELECT 1", "VACUUM", "ATTACH DATABASE 'x' AS y"]) {
    assert.equal(isReadOnlySql(sql), false, String(sql));
  }
});

test("test oracle: the D1 double flags WITH…UPDATE, mutating PRAGMA and real state changes as writes", async () => {
  const { db, binding } = d1Fixture();
  const baseline = stateFingerprint(db);
  assert.equal(stateFingerprint(db), baseline, "fingerprint is stable without changes");
  for (const sql of ["SELECT 1", "SELECT replace(name, 'a', 'b') AS n FROM accounts", "PRAGMA table_info(accounts)", "WITH x AS (SELECT 1) SELECT * FROM x", "SELECT name FROM pragma_table_info('transactions')"]) {
    await binding.prepare(sql).all();
  }
  assert.equal(binding.log.filter((entry) => entry.write).length, 0, "pure reads are never flagged as writes");
  assert.equal(stateFingerprint(db), baseline);

  await binding.prepare("WITH x AS (SELECT 1) UPDATE accounts SET name = 'changed'").run();
  assert.equal(binding.log.at(-1).write, true, "WITH … UPDATE must be classified as a write");
  assert.notEqual(stateFingerprint(db), baseline, "fingerprint detects data changes");
  const afterData = stateFingerprint(db);
  await binding.prepare("PRAGMA user_version = 42").run();
  assert.equal(binding.log.at(-1).write, true, "mutating PRAGMA must be classified as a write");
  assert.notEqual(stateFingerprint(db), afterData, "fingerprint detects pragma changes");
  await binding.prepare("PRAGMA table_info(accounts)").all();
  assert.equal(binding.log.at(-1).write, false, "read-only PRAGMA is not a write");
});

test("Turso down: WITH … DML, mutating PRAGMA and stacked statements never reach D1 and leave real state unchanged", async () => {
  const { db, binding } = d1Fixture();
  const env = tursoDownEnv(binding);
  const baseline = stateFingerprint(db);
  for (const sql of HOSTILE_SQL) {
    await assert.rejects(queryNeon(env, sql), /^Error: DATABASE_UNAVAILABLE: Turso is unavailable; writes are not sent to D1 fallback$/, sql);
  }
  assert.equal(binding.log.length, 0, "no hostile statement may be executed by D1");
  assert.equal(stateFingerprint(db), baseline, "database state (rows, schema, pragmas) must be byte-identical");
  assert.equal(db.prepare("SELECT name FROM accounts WHERE id = 'f1000000-0000-4000-8000-000000000001'").get().name, "VIB");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shops").get().n, 0);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
});

test("Turso down: genuine WITH … SELECT and read-only PRAGMA still fall back to D1", async () => {
  const { binding } = d1Fixture();
  const env = tursoDownEnv(binding);
  assert.deepEqual(await queryNeon(env, "WITH n AS (SELECT COUNT(*) AS c FROM public.accounts) SELECT c FROM n"), [{ c: FIXTURE_ACCOUNTS }]);
  const columns = await queryNeon(env, "PRAGMA table_info(accounts)");
  assert.ok(columns.some((column) => column.name === "name"));
  assert.equal(binding.log.length, 2);
  assert.equal(binding.log.filter((entry) => entry.write).length, 0);
});

test("executeD1 translates SQL, returns rows for reads and [] for plain writes", async () => {
  const { db, binding } = d1Fixture();
  const rows = await executeD1({ DB: binding }, "SELECT name FROM public.accounts WHERE id = $1", ["f1000000-0000-4000-8000-000000000001"]);
  assert.deepEqual(rows, [{ name: "VIB" }]);
  assert.equal(binding.log[0].sql, "SELECT name FROM accounts WHERE id = ?");

  assert.deepEqual(await executeD1({ DB: binding }, "UPDATE public.accounts SET name = $1 WHERE id = $2", ["VIB renamed", "f1000000-0000-4000-8000-000000000001"]), []);
  assert.equal(db.prepare("SELECT name FROM accounts WHERE id = 'f1000000-0000-4000-8000-000000000001'").get().name, "VIB renamed");

  const returning = await executeD1({ DB: binding }, "UPDATE public.accounts SET name = $1 WHERE id = $2 RETURNING name", ["VIB", "f1000000-0000-4000-8000-000000000001"]);
  assert.deepEqual(returning, [{ name: "VIB" }]);
});

test("executeD1 fails clearly without a binding and enforces the timeout", async () => {
  await assert.rejects(executeD1({}, "SELECT 1"), /^Error: D1 fallback binding is unavailable$/);
  const hanging = { prepare: () => ({ bind: () => ({ all: () => new Promise(() => {}), run: () => new Promise(() => {}) }) }) };
  await assert.rejects(executeD1({ DB: hanging }, "SELECT 1", [], 25), /^Error: Database query timed out after 25ms$/);
});

test("batchD1 is atomic: a failing statement rolls the whole batch back", async () => {
  const { db, binding } = d1Fixture();
  await assert.rejects(batchD1({ DB: binding }, [
    { sql: "UPDATE public.accounts SET name = $1 WHERE id = $2", params: ["rolled back", "f1000000-0000-4000-8000-000000000001"] },
    { sql: "INSERT INTO public.no_such_table (a) VALUES ($1)", params: [1] },
  ]), /no such table/);
  assert.equal(db.prepare("SELECT name FROM accounts WHERE id = 'f1000000-0000-4000-8000-000000000001'").get().name, "VIB");

  const results = await batchD1({ DB: binding }, [{ sql: "UPDATE public.accounts SET name = $1 WHERE id = $2", params: ["committed", "f1000000-0000-4000-8000-000000000001"] }]);
  assert.equal(results.length, 1);
  assert.equal(db.prepare("SELECT name FROM accounts WHERE id = 'f1000000-0000-4000-8000-000000000001'").get().name, "committed");
});

test("executePostgres sends one authenticated HTTP request to the connection-string host", async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    return Response.json({ rows: [{ ok: 1 }] });
  };
  const env = { NEON_DATABASE_URL: " postgresql://user:secret@ep-test-123.neon.tech/db?sslmode=require " };
  assert.deepEqual(await executePostgres(env, "SELECT $1", [1]), [{ ok: 1 }]);
  assert.equal(seen[0].url, "https://ep-test-123.neon.tech/sql");
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.headers["Neon-Connection-String"], env.NEON_DATABASE_URL.trim());
  assert.deepEqual(JSON.parse(seen[0].init.body), { query: "SELECT $1", params: [1] });
  assert.ok(seen[0].init.signal instanceof AbortSignal);

  globalThis.fetch = async () => Response.json({});
  assert.deepEqual(await executePostgres(env, "SELECT 1"), []);
  globalThis.fetch = async () => new Response("nope", { status: 502 });
  await assert.rejects(executePostgres(env, "SELECT 1"), /^Error: Legacy Postgres HTTP 502$/);
  await assert.rejects(executePostgres({}, "SELECT 1"), /^Error: Missing or invalid legacy Postgres URL$/);
  await assert.rejects(executePostgres({ NEON_DATABASE_URL: "not-a-url" }, "SELECT 1"), /Missing or invalid legacy Postgres URL/);
});

test("getTursoClient validates secrets, caches per credential pair and resets on demand", () => {
  assert.throws(() => getTursoClient({}), /^Error: Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN secret$/);
  assert.throws(() => getTursoClient({ TURSO_DATABASE_URL: "http://127.0.0.1:9" }), /Missing TURSO_DATABASE_URL/);
  const first = getTursoClient(UNREACHABLE);
  assert.equal(getTursoClient({ ...UNREACHABLE }), first, "same credentials reuse the client");
  assert.doesNotThrow(() => getTursoClient({
    TURSO_DATABASE_URL: "libsql://fixture.invalid",
    TURSO_AUTH_TOKEN: "fixture-token",
  }), "the web client expands libsql:// to its HTTPS transport");
  const rotated = getTursoClient({ ...UNREACHABLE, TURSO_AUTH_TOKEN: "rotated-token" });
  assert.notEqual(rotated, first, "a rotated token creates a new client");
  resetTursoClient();
  assert.notEqual(getTursoClient({ ...UNREACHABLE, TURSO_AUTH_TOKEN: "rotated-token" }), rotated, "reset discards the cached client");
  const stale = getTursoClient(UNREACHABLE);
  stale.close = () => { throw new Error("close failed"); };
  assert.doesNotThrow(() => resetTursoClient(), "errors from closing a stale client are swallowed");
});

test("D1 backend: queryNeon/queryPrimary read from D1 and record it as fallback-class service", async () => {
  const { binding } = d1Fixture();
  const env = { DB_BACKEND: "d1", DB: binding };
  const rows = await queryNeon(env, "SELECT COUNT(*) AS n FROM public.accounts");
  assert.deepEqual(rows, [{ n: FIXTURE_ACCOUNTS }]);
  assert.equal(DATABASE_RUNTIME.activeDatabase, "d1");
  assert.equal(DATABASE_RUNTIME.fallbackActive, true);
  assert.deepEqual(await queryPrimary(env, "SELECT COUNT(*) AS n FROM public.accounts"), [{ n: FIXTURE_ACCOUNTS }], "queryPrimary delegates when Turso is not selected");
});

test("D1 backend: executeSqlTransaction commits atomically, rejects empty input and refuses legacy Postgres", async () => {
  const { db, binding } = d1Fixture();
  const env = { DB_BACKEND: "d1", DB: binding };
  await assert.rejects(executeSqlTransaction(env, []), /^Error: transaction requires statements$/);
  await assert.rejects(executeSqlTransaction(env, null), /^Error: transaction requires statements$/);
  const results = await executeSqlTransaction(env, [
    { sql: "UPDATE public.accounts SET name = $1 WHERE id = $2", params: ["tx-a", "f1000000-0000-4000-8000-000000000001"] },
    { sql: "UPDATE public.accounts SET name = $1 WHERE id = $2", params: ["tx-b", "f1000000-0000-4000-8000-000000000008"] },
  ]);
  assert.equal(results.length, 2);
  assert.deepEqual(db.prepare("SELECT name FROM accounts WHERE id IN ('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-000000000008') ORDER BY id").all().map((row) => row.name), ["tx-a", "tx-b"]);
  assert.equal(DATABASE_RUNTIME.activeDatabase, "d1");

  await assert.rejects(
    executeSqlTransaction({ DB_BACKEND: "postgres" }, [{ sql: "SELECT 1" }]),
    /^Error: atomic finance writes require Turso or D1; legacy Postgres is recovery-only$/,
  );
});

test("legacy Postgres backend serves reads through the HTTP adapter and records it", async () => {
  globalThis.fetch = async () => Response.json({ rows: [{ n: 3 }] });
  const env = { DB_BACKEND: "postgres", NEON_DATABASE_URL: "postgresql://u:p@ep-legacy.neon.tech/db" };
  assert.deepEqual(await queryNeon(env, "SELECT 3 AS n"), [{ n: 3 }]);
  assert.equal(DATABASE_RUNTIME.activeDatabase, "postgres");
  assert.equal(DATABASE_RUNTIME.fallbackActive, true);
});

test("Turso down: read-only SQL falls back to D1 and the runtime reports the primary error", async () => {
  const { binding } = d1Fixture();
  const env = tursoDownEnv(binding);
  const clientBefore = getTursoClient(env);
  const rows = await queryNeon(env, "SELECT COUNT(*) AS n FROM public.accounts");
  assert.deepEqual(rows, [{ n: FIXTURE_ACCOUNTS }]);
  assert.equal(DATABASE_RUNTIME.activeDatabase, "d1");
  assert.equal(DATABASE_RUNTIME.fallbackActive, true);
  assert.equal(DATABASE_RUNTIME.lastError.code, "database_unavailable");
  assert.notEqual(getTursoClient(env), clientBefore, "an unavailable error must discard the cached client");
});

test("Turso down: write SQL fails closed and D1 receives no statement at all", async () => {
  const { binding } = d1Fixture();
  const env = tursoDownEnv(binding);
  for (const sql of [
    "INSERT INTO public.shops (id, name) VALUES ('s1', 'x')",
    "UPDATE public.accounts SET name = 'x'",
    "DELETE FROM public.shops",
    "CREATE TABLE IF NOT EXISTS public.x (a TEXT)",
  ]) {
    await assert.rejects(queryNeon(env, sql), /^Error: DATABASE_UNAVAILABLE: Turso is unavailable; writes are not sent to D1 fallback$/, sql);
  }
  assert.equal(binding.log.length, 0, "no statement may reach D1 while Turso is the selected backend");
});

test("Turso down with DB_READ_FALLBACK_ENABLED=false: reads are rejected without querying D1", async () => {
  const { binding } = d1Fixture();
  for (const flag of ["false", "FALSE"]) {
    await assert.rejects(
      queryNeon(tursoDownEnv(binding, { DB_READ_FALLBACK_ENABLED: flag }), "SELECT 1"),
      /^Error: DATABASE_UNAVAILABLE: Turso is unavailable; writes are not sent to D1 fallback$/,
    );
  }
  assert.equal(binding.log.length, 0);
});

test("Turso down without a D1 binding: reads fail with the primary error", async () => {
  await assert.rejects(
    queryNeon({ DB_BACKEND: "turso", ...UNREACHABLE }, "SELECT 1"),
    /^Error: DATABASE_UNAVAILABLE: Turso is unavailable; writes are not sent to D1 fallback$/,
  );
});

test("Turso and D1 both down: reports PRIMARY_AND_FALLBACK_UNAVAILABLE with both causes", async () => {
  const brokenD1 = { prepare: () => { throw new Error("no such table: accounts"); } };
  const env = { DB_BACKEND: "turso", ...UNREACHABLE, DB: brokenD1 };
  await assert.rejects(queryNeon(env, "SELECT 1"), /^Error: PRIMARY_AND_FALLBACK_UNAVAILABLE: Turso and D1 could not serve this read request$/);
  assert.equal(DATABASE_RUNTIME.lastError.code, "primary_and_fallback_unavailable");
  assert.equal(DATABASE_RUNTIME.lastError.primary_error, "database_unavailable");
  assert.equal(DATABASE_RUNTIME.lastError.fallback_error, "database_query_error");
});

test("queryPrimary never falls back to D1 even for reads", async () => {
  const { binding } = d1Fixture();
  await assert.rejects(
    queryPrimary(tursoDownEnv(binding), "SELECT 1"),
    /^Error: DATABASE_UNAVAILABLE: Turso is unavailable; stale fallback reads are disabled for post-commit sync$/,
  );
  assert.equal(binding.log.length, 0);
});

test("Turso down: executeSqlTransaction fails closed and never calls D1 batch", async () => {
  const { binding } = d1Fixture();
  let batchCalls = 0;
  const spy = { ...binding, prepare: (sql) => { batchCalls += 1; return binding.prepare(sql); }, batch: async () => { batchCalls += 1; return []; } };
  await assert.rejects(executeSqlTransaction(tursoDownEnv(spy), [{ sql: "INSERT INTO public.shops (id, name) VALUES ($1, $2)", params: ["s1", "x"] }]));
  assert.equal(batchCalls, 0, "D1 must not receive any part of a failed Turso transaction");
});

test("Turso timeout: sanitized error, client reset and no uncontrolled retry", async () => {
  let requests = 0;
  const hanging = http.createServer(() => { requests += 1; });
  await new Promise((resolve) => hanging.listen(0, "127.0.0.1", resolve));
  const env = { DB_BACKEND: "turso", TURSO_DATABASE_URL: `http://127.0.0.1:${hanging.address().port}`, TURSO_AUTH_TOKEN: "hang-test-token" };
  try {
    const clientBefore = getTursoClient(env);
    const started = Date.now();
    await assert.rejects(
      queryPrimary(env, "SELECT 1", [], 150),
      /^Error: DATABASE_TIMEOUT: Turso is unavailable; stale fallback reads are disabled for post-commit sync$/,
    );
    assert.ok(Date.now() - started < 3000, "timeout must fire near the requested limit");
    assert.equal(DATABASE_RUNTIME.lastError.code, "database_timeout");
    assert.notEqual(getTursoClient(env), clientBefore, "a timeout must discard the cached client");
    const seenAtTimeout = requests;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(requests, seenAtTimeout, "no background retry after the timeout");
    assert.ok(seenAtTimeout >= 1);
  } finally {
    resetTursoClient();
    hanging.closeAllConnections?.();
    await new Promise((resolve) => hanging.close(resolve));
  }
});

test("Turso batch timeout: rejects, resets the client and does not retry; other batch failures keep the client", async () => {
  let requests = 0;
  const hanging = http.createServer(() => { requests += 1; });
  await new Promise((resolve) => hanging.listen(0, "127.0.0.1", resolve));
  const hangEnv = { DB_BACKEND: "turso", TURSO_DATABASE_URL: `http://127.0.0.1:${hanging.address().port}`, TURSO_AUTH_TOKEN: "hang-test-token" };
  try {
    const clientBefore = getTursoClient(hangEnv);
    await assert.rejects(
      batchTurso(hangEnv, [{ sql: "INSERT INTO shops (id, name) VALUES (?, ?)", args: ["s1", "x"] }], 150),
      /^Error: Database query timed out after 150ms$/,
    );
    assert.notEqual(getTursoClient(hangEnv), clientBefore, "a timed-out batch must discard the cached client");
    const seenAtTimeout = requests;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(requests, seenAtTimeout, "no background retry after the timeout");
  } finally {
    resetTursoClient();
    hanging.closeAllConnections?.();
    await new Promise((resolve) => hanging.close(resolve));
  }

  const refusedClient = getTursoClient(UNREACHABLE);
  await assert.rejects(batchTurso(UNREACHABLE, [{ sql: "SELECT 1", args: [] }], 2000));
  assert.equal(getTursoClient(UNREACHABLE), refusedClient, "non-timeout batch failures are surfaced without resetting the client");
  await assert.rejects(batchTurso({}, [{ sql: "SELECT 1", args: [] }]), /^Error: Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN secret$/);
});

after(() => {
  resetTursoClient();
});
