# Phase 1 — Completion Report

> Branch: `refactor/phase-1-foundation` · Base: `main` @ `75afa2a`
> Status: `DONE — REVIEW APPROVED — MERGED` · PR #10 · Merge: `59bbbb4` · Not deployed by the phase.

## Summary

Phase 1 is a move-only extraction of the foundation layer out of `bridges/cloudflare-worker/src/index.js`:

- `core/` — version identifiers, `BridgeError` + `sanitizeDatabaseError`, `withTimeout`/`isTimeoutError`, Vietnam/ISO date helpers.
- `infrastructure/database/` — backend selection + runtime diagnostics, Turso, D1 and legacy Postgres adapters, and the
  repository that owns the Turso-primary / D1-read-fallback / writes-fail-closed policy.
- `mcp/protocol.mjs` — base64url, HMAC-signed OAuth tokens, PKCE, HTML escaping and the JSON/MCP response builders.

No tool name, tool schema, response shape, registry fingerprint, header, financial write path or Telegram route changed. The one deliberate behaviour change is the `isReadOnlySql` hardening listed below (review finding).
`index.js` keeps every route, tool, Telegram flow and the `queryNeon` / `queryPrimary` / `executeSqlTransaction` call-site
names; it now imports the extracted modules.

### Deliberate clarifications of the plan (no behaviour impact)

| Topic | What was done | Why |
|---|---|---|
| `SCHEMA_VERSION` / `MIGRATION_VERSION` | Defined in `core/version.mjs`; `fullpower.mjs` re-exports them (and `BridgeError`). | README said "imported from the existing shared source", but `core/*` may import nothing from application modules. One definition, old import paths still work. |
| `mcpJsonResponse` | `tools` is now a required option (the old default `BRIDGE_TOOLS` was never used: all 5 call sites pass `profile.tools`). | Keeps `mcp/protocol.mjs` independent of the registry. |
| Turso execution | `turso.mjs` owns `executeTurso`/`batchTurso` (timeout, client reset on timeout); SQL translation stays in `repository.mjs`, outside the `try`, exactly as before. | README: "timeout-safe execute". Only observable nuance: in `executeSqlTransaction` statements are translated before the Turso secrets are validated (matters only if both fail at once). |
| `isTimeoutError` | Added in `core/timeout.mjs` (same `/timed out/i` check that was inline in `executeSqlTransaction`). | README: "timeout error normalization". |
| `requireIsoDate` | Moved as-is: throws a **plain `Error`** (not `BridgeError`). | Clients see `TOOL_EXECUTION_ERROR`; pinned by a test so nobody "fixes" it silently. |
| `isReadOnlySql` | **Behaviour change (review finding, approved):** the old guard was a prefix check (`^SELECT|WITH|PRAGMA`), so with Turso down the D1 fallback would have executed `WITH … UPDATE/INSERT/DELETE/REPLACE` and mutating `PRAGMA`s (`user_version = n`, `writable_schema`, `foreign_keys`, …). It now accepts exactly one statement that is `SELECT`, `WITH … SELECT` (first top-level verb after the CTE list), or an allow-listed introspection `PRAGMA` without assignment; literals/comments are ignored, stacked statements and unterminated literals are rejected (fail closed). | Pre-existing hole carried over by the move; writes must never reach D1 while Turso is primary. All 160 SELECT/WITH literals in `src/` are still classified read-only. |
| `probeFinanceDatabase` | Stays in `index.js`; it calls `executeD1`/`executePostgres`/`recordDatabaseSuccess` directly (imported). | Not in the Phase 1 symbol list. Candidate for `infrastructure/database/diagnostics.mjs`. |

## Files and symbols moved

| Old location (`index.js` @ `f52c108` unless noted) | New location | Symbols |
|---|---|---|
| `fullpower.mjs:4-5`, `index.js:2181` | `src/core/version.mjs` | `BRIDGE_VERSION`, `SCHEMA_VERSION`, `MIGRATION_VERSION`, `VERSION_INFO` (new frozen diagnostic object) |
| `fullpower.mjs:27-32`, `index.js:77-84` | `src/core/errors.mjs` | `BridgeError`, `sanitizeDatabaseError` |
| `index.js:86-100` | `src/core/timeout.mjs` | `withTimeout`, `isTimeoutError` (new, extracted from an inline check) |
| `index.js:248-273, 519-531, 1822, 1844-1854, 2285-2290, 2299-2309` | `src/core/dates.mjs` | `formatVietnamTimestamp`, `normalizeOccurredAt`, `computeCycleTagJs`, `isoDateTodayVietnam`, `requireIsoDate`, `monthDistance`, `currentFinanceMonth`, `previousMonths` |
| `index.js:24-38, 64-71, 102-107` | `src/infrastructure/database/runtime.mjs` | `useTurso`, `useD1`, `getDbBackend`, `DATABASE_RUNTIME`, `recordDatabaseSuccess` |
| `index.js:40-62` (+ inline execute/batch in `queryPrimary`/`queryNeon`/`executeSqlTransaction`) | `src/infrastructure/database/turso.mjs` | `getTursoClient`, `resetTursoClient`, `executeTurso`, `batchTurso` |
| `index.js:109-121` (+ D1 branch of `executeSqlTransaction`) | `src/infrastructure/database/d1.mjs` | `executeD1`, `batchD1` |
| `index.js:123-139` | `src/infrastructure/database/postgres.mjs` | `executePostgres` |
| `index.js:73-75, 141-235` | `src/infrastructure/database/repository.mjs` | `isReadOnlySql`, `queryPrimary`, `queryNeon`, `executeSqlTransaction` |
| `index.js:5120-5204, 5394-5408` | `src/mcp/protocol.mjs` | `base64UrlEncode`, `base64UrlDecode`, `htmlEscape`, `oauthHmacSign`, `oauthSignCode`, `oauthVerifySignedToken`, `oauthVerifyCode`, `oauthIssueTokens`, `isValidBridgeToken`, `pkceS256`, `jsonResponse`, `mcpJsonResponse` |

Not moved on purpose (outside the Phase 1 list): `handleOauthRoutes`, `handleMcpRequest`, facades/registry, `probeFinanceDatabase`,
`parseJsonObject`, `foldVietnameseText`, `clamp*`/`parseOrder`, `sqlStatementChangeCount`, `MCP_*_RESOURCE_URL`, GAS helpers.

## Behavior compatibility

- Tool count: `46` (full registry); facades expose `1` tool each (`finance_read`, `finance_write`, `finance_simulate`).
- Registry fingerprint: `fnv1a-6655eb31` (full), `fnv1a-fb2cd30e` (read), `fnv1a-91b730d1` (write), `fnv1a-2df47c44` (simulate) — unchanged. Per-tool schema hashes and order are pinned in `tests/fixtures/phase1-golden.json`.
- Bridge/schema version: `2026.11.23.4` / `2026.11.23.4`, migration `08_add_transaction_idempotency` — unchanged.
- MCP contract: `initialize` serverInfo/instructions/`_meta`, `tools/list`, `ping`, error shapes (`-32001/-32601/-32602/-32700/-32000`, `data.error_code`, `reconnect_required`) and the four `X-Finance-*` headers + `Cache-Control: no-store` are byte-identical to the pre-refactor Worker (goldens) and to production (33 live sampled calls identical).
- Database fallback: Turso primary; D1 answers only provably read-only SQL (`SELECT`, `WITH … SELECT`, allow-listed introspection `PRAGMA`) after a Turso failure and only when `DB_READ_FALLBACK_ENABLED != false`; writes — including `WITH … DML`, mutating `PRAGMA`s and stacked statements — fail closed (D1 receives zero statements, real state unchanged); `queryPrimary` never falls back; Turso client is reset on timeout/unavailable. Messages unchanged.
- OAuth: discovery documents, dynamic registration, authorize page escaping, authorization-code + PKCE S256, refresh grant, bearer acceptance (raw secret via header/Bearer/query, signed access token) and rejection (refresh token, expired, tampered, foreign secret) unchanged; token format cross-checked with an independent `node:crypto` signer.
- Telegram: `/batch`, `/autopay`, `/balance`, `/trace`, `/undo` reach zero AI providers even with all provider keys configured; provider 429/503 degrades to the compact fallback; callback double-click is idempotent. Telegram code itself was not touched.

## Tests

Command (CI-equivalent): `pnpm --dir bridges/cloudflare-worker test` = `node --test --test-force-exit tests/*.test.mjs`.

- Full Worker suite: **109 / 109 pass** (30 pre-existing end-to-end + 79 new Phase 1 tests), ~19 s. Baseline before any change: 30 / 30.
  - `phase1-contract` (10) · `phase1-telegram` (9) · `phase1-outage` (3): characterization of the externally visible behaviour. Goldens were captured from the **unmodified** Worker, and all 22 tests also pass unchanged against the pre-refactor source (`f52c108` checked out as a temporary git worktree), so they describe the old behaviour, not the new code.
  - `phase1-core` (13) · `phase1-database` (23) · `phase1-protocol` (13): unit tests of the extracted modules (real libSQL client against a refused port and a never-answering local server for the outage/timeout paths; in-memory SQLite D1 double).
  - `architecture` (8): import graph has no cycles, layer allow-lists, nothing imports `index.js`, DI modules do not import infrastructure, every extracted module has the Purpose/Owns/Dependencies/Invariants header.
- Characterization before deletion: goldens + unit tests ran green before any old definition was removed from `index.js`. A one-off differential check evaluated the **old** definitions straight from `git show HEAD:…` and compared them with the new modules over 383 inputs (dates, errors, backend selection, base64url, HMAC/OAuth tokens, PKCE, response builders, `withTimeout`): 0 differences. (Scratch script, not committed.)
- Mutation sanity: 4 deliberate regressions (writes allowed to fall back to D1, refresh token accepted as bearer, tool-count header drift, no client reset after a batch timeout) were each caught; the last one exposed a gap, closed by the `batchTurso` timeout test.
- `isReadOnlySql` review fix: written test-first. Against the old prefix guard the new tests failed (`WITH … UPDATE` resolved and executed on D1). Now 22 hostile statements (`WITH … UPDATE/INSERT/DELETE/REPLACE` incl. recursive/commented/multiline, `PRAGMA user_version = n`, `PRAGMA user_version(n)`, `writable_schema`, `foreign_keys`, `journal_mode`, `optimize`, `wal_checkpoint`, stacked statements, unterminated literals/comments) are rejected with the standard fail-closed error, D1 receives 0 statements and a fingerprint of the **real** in-memory database (all rows, schema text, connection pragmas, `user_version`) is byte-identical before/after; 14 genuine reads (incl. CTEs with `update`/`;` inside literals, `replace()`, `pragma_table_info`) still fall back. The D1 test double previously classified `WITH … UPDATE` and mutating PRAGMAs as non-writes; it now flags a statement as a write by independent text analysis **or** by observed state change (`total_changes`, schema count, pragmas), and a sensitivity test proves the fingerprint detects data and pragma changes.
- Simulator (`finance_simulate`): all 7 scenarios incl. `all` and `autopay_batch` (`due_date=2026-12-15`, `preview_only=true`) return the pinned payloads with **0 SQL statements and 0 outbound calls** (recording D1 double + recording fetch). Production vs local responses identical for all 7 scenarios.
- MCP chain `initialize → tools/list → ping → get_finance_database_status → get_finance_health`:
  in-process (D1 double), local `wrangler dev` on the refactored code against live Turso (read-only), and production — all consistent: `active_database=turso`, `is_primary_connected=true`, `is_fallback_active=false`, 46 tools.
- MCP production smoke: `npm run smoke:mcp` (production, `main` still deployed) exit 0; the same smoke on the local refactored Worker (live Turso, read-only) exit 0 with an identical summary (durations excluded).
- Live comparison production vs local refactored Worker (both on live Turso): 33 sampled read-only calls (`tools/list`/`initialize`/`ping` × 4 profiles, 7 simulator scenarios, status, health, context, statistics, transactions, autopay cycles, accounts, people, categories, data quality, 2 error shapes, 7 OAuth documents after origin normalisation) — all identical after scrubbing latency/timestamps.
- Telegram fixtures (in-process webhook, recorded Telegram API, no provider reachable except the 429/503 doubles): `/batch vcb signature`, `/batch vcb visa`, `/autopay`, `/balance VIB`, `/trace VIB 224284848`, `/undo`, typo guard, provider outage (Groq 429, Mistral 503, Gemini 429 with a sentinel body that must never reach Telegram), callback double-click (`draft_cancel` ×2).
- GitHub workflow impact: see `IMPACT-CHECKLIST.md`. `wrangler deploy --dry-run` bundles the new layout from `src/index.js` (806 KiB / 168 KiB gzip).

## Test data cleanup

- Local rows created: only inside in-memory SQLite databases created per test (fixtures `tests/fixtures/phase1-telegram-seed.sql`); the existing end-to-end harness keeps using its own local D1 fixtures.
- Local rows removed: in-memory databases are discarded at process exit; the temporary `wrangler dev` state directory used for the live read-only run (`/tmp/p1-live-state`) and its log were deleted; the local Worker was stopped.
- Live Turso rows created: `0` (only read-only tools and `upsert_card_autopay_batch confirm=false`, the same calls as the deploy smoke).
- Secrets: read from `.env.local` only by the local process (`--env-file` / env var); never printed, logged, copied or committed. `.env.local` and `dashboards/_data/neon_snapshot.json` are not part of the commit.

## Line-count delta

- `index.js` before: `7000` · after: `6638` · **−362** (395 removed, 33 added: imports + layout note).
- `fullpower.mjs`: `1283 → 1278` (class/constants now imported and re-exported).
- New source modules: `core` 250 · `infrastructure/database` 375 · `mcp/protocol.mjs` 200 (≈ 825 lines, mostly the required headers/contracts).
- Main extraction: the database layer incl. error/timeout/runtime helpers (≈ 212 lines), OAuth/MCP primitives (≈ 102), date helpers (≈ 76).
- Result: Phase 1 reduces `index.js` by **362 lines** (7000 → 6638). That is the honest outcome of the listed scope; the earlier 500–700 estimate was not met and is not claimed. Reaching it would require moving route handlers (`handleOauthRoutes` ≈ 190 lines, `probeFinanceDatabase` ≈ 76 lines), which the Phase 1 rules ("no route business logic", fixed file list) exclude; those stay candidates for later phases.

## Remaining risks / next phase

- **Pre-existing, unchanged — `/batch vcb signature`:** the production card/cluster is named `VCB Visa Signature` and the Telegram filter is a plain substring match, so `/batch vcb signature` answers "Không tìm thấy cụm Auto-Pay" while `/batch vcb visa` and `/batch signature` match (verified read-only on production data and pinned in the goldens). Worth a small follow-up (token-based match) outside the refactor.
- **Pre-existing, unchanged — OAuth `exp`:** `oauthVerifySignedToken` rejects `exp < now` but accepts a signed token that has no `exp`. Only a holder of `BRIDGE_API_TOKEN` can sign one, so risk is low; revisit when OAuth moves to `mcp/oauth.mjs` (Wave 4).
- Test suite needs Node ≥ 22.13 (`node:sqlite` without flags); CI pins Node 22 (latest 22.x). The new in-process tests import `src/index.js` as an ES module from a package without `"type"`, which prints Node's `MODULE_TYPELESS_PACKAGE_JSON` warning (stderr only).
- `DATABASE_RUNTIME` and the Turso client are per-isolate singletons by design; they are exported from one module each so there is still exactly one instance per Worker isolate.
- Next phase (Phase 2 — ledger isolation) can start from `repository.mjs` as the injected database boundary. Natural follow-ups: `infrastructure/database/diagnostics.mjs` (`probeFinanceDatabase`), `core/normalization.mjs` (`parseJsonObject`, `foldVietnameseText`, `clamp*`), and `mcp/oauth.mjs` (`handleOauthRoutes`) for the line-count goal.

## Independent final review

- Review result: `APPROVE — no significant issues`.
- Full post-fix suite: `109 / 109 pass`.
- Review blocker fixed in `cc8ea34`: mutating `WITH` CTE and PRAGMA can no longer reach D1 fallback.
- Final documentation cleanup: `096ce2c`.
