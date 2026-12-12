import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SCHEMA_PATH = path.join(REPO_ROOT, "database/d1/09_agent_memory.sql");
const CLI_PATH = path.join(REPO_ROOT, "scripts/neon_cli.py");
const LOCAL_AGENT_PATH = path.join(REPO_ROOT, "LOCAL-AGENT.md");

test("09_agent_memory.sql applies idempotently in SQLite and enforces schema + UNIQUE(scope, key)", () => {
  const sql = fs.readFileSync(SCHEMA_PATH, "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_memories/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_episodes/i);

  const db = new DatabaseSync(":memory:");
  try {
    // Apply twice to guarantee idempotency
    db.exec(sql);
    db.exec(sql);

    const memCols = db
      .prepare("PRAGMA table_info(agent_memories)")
      .all()
      .map((col) => col.name);
    assert.deepEqual(memCols, [
      "id",
      "scope",
      "key",
      "content",
      "confidence",
      "updated_at",
    ]);

    const epCols = db
      .prepare("PRAGMA table_info(agent_episodes)")
      .all()
      .map((col) => col.name);
    assert.deepEqual(epCols, [
      "id",
      "channel",
      "summary",
      "entities_json",
      "created_at",
    ]);

    // Insert and enforce UNIQUE(scope, key)
    db.prepare(
      "INSERT INTO agent_memories (id, scope, key, content, confidence) VALUES (?, ?, ?, ?, ?)"
    ).run("m-1", "global", "alias:sh", "Shinhan", 0.95);

    assert.throws(() => {
      db.prepare(
        "INSERT INTO agent_memories (id, scope, key, content, confidence) VALUES (?, ?, ?, ?, ?)"
      ).run("m-2", "global", "alias:sh", "Duplicate", 0.5);
    });

    // ON CONFLICT (scope, key) DO UPDATE works as expected
    db.prepare(
      `INSERT INTO agent_memories (id, scope, key, content, confidence, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (scope, key) DO UPDATE SET
         content = excluded.content,
         confidence = excluded.confidence,
         updated_at = excluded.updated_at`
    ).run("m-3", "global", "alias:sh", "Shinhan Bank", 1.0, "2026-12-12T00:00:00Z");

    const updated = db
      .prepare("SELECT id, scope, key, content, confidence, updated_at FROM agent_memories WHERE scope = ? AND key = ?")
      .get("global", "alias:sh");
    assert.equal(updated.id, "m-1");
    assert.equal(updated.content, "Shinhan Bank");
    assert.equal(updated.confidence, 1.0);
    assert.equal(updated.updated_at, "2026-12-12T00:00:00Z");

    // Episode insert & query
    db.prepare(
      "INSERT INTO agent_episodes (id, channel, summary, entities_json) VALUES (?, ?, ?, ?)"
    ).run("ep-1", "discord", "Reconciling VIB statement Dec 2026", '["Vib Max"]');
    const ep = db
      .prepare("SELECT id, channel, summary, entities_json, created_at FROM agent_episodes WHERE id = ?")
      .get("ep-1");
    assert.equal(ep.channel, "discord");
    assert.equal(ep.summary, "Reconciling VIB statement Dec 2026");
    assert.equal(ep.entities_json, '["Vib Max"]');
    assert.ok(ep.created_at);
  } finally {
    db.close();
  }
});

test("scripts/neon_cli.py memory --help and subcommand --help succeed", () => {
  const topHelp = spawnSync("python3", [CLI_PATH, "memory", "--help"], {
    encoding: "utf8",
  });
  assert.equal(topHelp.status, 0, topHelp.stderr);
  for (const subcmd of ["set", "get", "delete", "episode", "episodes"]) {
    assert.ok(
      topHelp.stdout.includes(subcmd),
      `Expected memory --help to list subcommand '${subcmd}'`
    );
  }

  const expectedFlags = {
    set: ["--scope", "--key", "--content", "--confidence"],
    get: ["--scope", "--key"],
    delete: ["--scope", "--key"],
    episode: ["--channel", "--summary", "--entities"],
    episodes: ["--limit", "--channel"],
  };

  for (const [subcmd, flags] of Object.entries(expectedFlags)) {
    const res = spawnSync("python3", [CLI_PATH, "memory", subcmd, "--help"], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `memory ${subcmd} --help failed: ${res.stderr}`);
    for (const flag of flags) {
      assert.ok(
        res.stdout.includes(flag),
        `Expected memory ${subcmd} --help to include ${flag}`
      );
    }
  }
});

test("LOCAL-AGENT.md documents neon_cli.py memory commands", () => {
  const doc = fs.readFileSync(LOCAL_AGENT_PATH, "utf8");
  assert.match(doc, /neon_cli\.py memory get/);
  assert.match(doc, /memory set/);
  assert.match(doc, /memory delete/);
  assert.match(doc, /memory episode/);
  assert.match(doc, /memory episodes/);
});
