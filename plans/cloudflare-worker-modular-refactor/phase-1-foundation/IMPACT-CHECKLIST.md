# Phase 1 — Impact Checklist

> Filled after implementation. Evidence: `DONE.md`, `tests/phase1-*.test.mjs`, `tests/architecture.test.mjs`.

## Moved symbols

For every moved function:

- [x] callers identified — `index.js` call sites kept their names (`queryNeon` ×106 occurrences, `queryPrimary` ×15, `executeSqlTransaction` ×10, `getDbBackend`, `DATABASE_RUNTIME`, …); injected consumers (`fullpower`, `autopay_cycle`, `finance_create`, `system_automation`) still receive the same functions through `createFullPowerTools(...)` / `createAutopayCycleTools(...)` deps.
- [x] imports updated — `index.js` import block rewritten; scratch consistency check: every moved symbol still used in `index.js` is imported, none is redefined, no unused import (48 imported symbols).
- [x] circular dependency check passed — `tests/architecture.test.mjs` (no cycles; `core` → nothing; `infrastructure/database` → `core`, `sql_compat`, siblings; `mcp/protocol` → `core`, `mcp_contract`; nothing imports `index.js`).
- [x] old definition removed — 395 lines deleted from `index.js`; `BridgeError`/`SCHEMA_VERSION`/`MIGRATION_VERSION` re-exported (not duplicated) by `fullpower.mjs`.
- [x] unit/characterization test exists — `phase1-core`, `phase1-database`, `phase1-protocol` (+ goldens in `phase1-contract/telegram/outage`).
- [x] comment header records purpose/inputs/side effects/invariants — every new module has Purpose/Owns/Dependencies/Invariants (enforced by the architecture test); every exported function documents inputs, side effects, timeout/fallback and read/write expectation.

## MCP impact

- [x] tool count unchanged — `46` (pinned: contract golden, `MCP_CONTRACT`, existing e2e `EXPECTED_TOOL_COUNT`).
- [x] required names unchanged — per-tool name + schema hash + order pinned in `phase1-golden.json`.
- [x] registry fingerprint unchanged — `fnv1a-6655eb31` (full) / `fnv1a-fb2cd30e` / `fnv1a-91b730d1` / `fnv1a-2df47c44`; identical on production.
- [x] initialize/serverInfo unchanged — golden for all 4 profiles + live comparison with production.
- [x] read/write/simulate facade behavior unchanged — one action each; `finance_read` batch, `finance_write` preview (no ledger write), `finance_simulate` (0 SQL, 0 outbound).
- [x] Cache-Control and version headers unchanged — `no-store` + 4 `X-Finance-*` headers, header precedence unit-tested.

## Database impact

- [x] Turso query path unchanged — `executeTurso`/`batchTurso` wrap the same `withTimeout(client.execute|batch)`; translation stays outside the `try`; verified on live Turso (read-only) through a local `wrangler dev` run (status, health, context, transactions, autopay…).
- [x] D1 read fallback unchanged for genuine reads — only provably read-only SQL (`SELECT`, `WITH … SELECT`, allow-listed introspection `PRAGMA`) is gated through `isReadOnlySql` (hardened in review: `WITH … DML`, mutating `PRAGMA`s and stacked statements are rejected) and `DB_READ_FALLBACK_ENABLED`; both-down case reports `PRIMARY_AND_FALLBACK_UNAVAILABLE`.
- [x] writes fail closed on fallback — D1 receives 0 statements (write SQL, failed transaction, status/health under outage); mutation test proved the guard is enforced.
- [x] timeout/cancellation behavior unchanged — `Database query timed out after <ms>ms`, loser promise observed, Turso client reset on timeout/unavailable, no background retry (real never-answering server).
- [x] runtime diagnostics retain active database and last error — `DATABASE_RUNTIME` is one shared object mutated in place; `get_finance_database_status`/`get_finance_health` goldens (D1, outage) and live Turso smoke.

## OAuth/security impact

- [x] protected-resource discovery unchanged — 7 discovery documents identical to production after origin normalisation.
- [x] authorization/token endpoints unchanged — authorize page (HTML-escaped input), POST authorize (403/302), token exchange, refresh grant, error bodies pinned.
- [x] PKCE and signed-code verification covered — RFC 7636 vector, forged/expired/tampered/foreign-secret codes, independent `node:crypto` signer.
- [x] bearer/token matching preserves exact header support — raw secret via `X-Bridge-Token`, `Authorization: Bearer`, `?token=`; signed access token accepted; refresh token/expired/tampered/foreign rejected.
- [x] no credentials added to source/docs/output — test tokens are synthetic; `.env.local` values were never printed; goldens contain no secrets.

## Telegram impact

- [x] slash fast paths still bypass AI providers — `/batch`, `/autopay`, `/balance`, `/trace`, `/undo`, typo guard: 0 provider calls with all provider keys configured.
- [x] callback routing unchanged — `draft_cancel` ×2 idempotent (`answerCallbackQuery` ×2, second edit "đã hết hạn hoặc đã được xử lý"); callback code untouched.
- [x] provider outage fallback remains compact — Groq 429 / Mistral 503 / Gemini 429 → compact "AI Agent đang tạm quá tải" message; provider body sentinel never reaches Telegram; no ledger write.
- [x] simulator does not call real Telegram — `fetch` is replaced by a recorder that rejects any unexpected host.

## GitHub Actions/workflow impact

- [x] Worker test command still resolves modules — `pnpm --dir bridges/cloudflare-worker test` runs 109 tests (CI Node 22 supports `node:sqlite` without flags).
- [x] deploy workflows use the composition root successfully — `main = "src/index.js"`; `wrangler deploy --dry-run` bundles OK (806 KiB); the workflow only triggers on `push` to `main` / `workflow_dispatch`, so pushing this branch does **not** deploy.
- [x] backup/scheduled workflows unaffected — `turso-backup.yml` runs `scripts/export_turso_backup.mjs` (imports only `src/sql_compat.mjs`, unchanged); `mcp_smoke.mjs` imports only `src/mcp_contract.mjs`; the Worker `scheduled()` keepalive is covered by a test.
- [x] no path-based workflow assumption was broken — no workflow references a moved file.

## Data safety

- [x] test data is local D1 or approved fixture only — in-memory SQLite fixtures; unchanged e2e local D1 harness.
- [x] all temporary test rows cleaned — nothing persisted; temp wrangler state and logs deleted.
- [x] no live Turso transaction created — read-only tools + `confirm=false` preview only.
- [x] no local snapshot or `.env.local` committed — `.env.local` is git-ignored; `dashboards/_data/neon_snapshot.json` (pre-existing local modification) is excluded from the commit.
