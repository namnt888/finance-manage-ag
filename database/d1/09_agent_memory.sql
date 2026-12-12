-- Milestone 2C: Shared Turso Memory Layer (agent_memories + agent_episodes)
-- SQLite / Turso (libSQL) compatible, idempotent migration.

CREATE TABLE IF NOT EXISTS agent_memories (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'global',
  key TEXT NOT NULL,
  content TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1.0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scope, key)
);

CREATE INDEX IF NOT EXISTS idx_agent_memories_scope_updated
  ON agent_memories (scope, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_episodes (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  summary TEXT NOT NULL,
  entities_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_agent_episodes_channel_created
  ON agent_episodes (channel, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_episodes_created
  ON agent_episodes (created_at DESC);
