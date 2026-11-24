# Phase 4 — Impact Checklist

## Compatibility

- [x] Inventory re-exports, active callers and unused exports.
- [x] Move OAuth base64 caller to core; retain protocol/fullpower re-exports for the Phase 5 compatibility window.
- [x] Make unused `CURRENCY` and `DEFAULT_EXCLUDED_CATEGORY_CODES` exports private; verify local callers/tests.
- [x] Update release/rollback instructions and 46-tool count.

## Architecture

- [x] Static guards cover cycles, dependency direction, financial SQL ownership and direct Worker bindings.
- [x] All source modules have Purpose/Owns/Dependencies/Invariants headers.
- [x] `index.js` remains under 300 lines; legacy oversized files have non-growing budgets.
- [x] Route/finance public-entry guards pass. These are static source checks, not a complete JavaScript parser.

## Telegram and HTTP

- [x] Table-driven simulator covers deterministic commands, approvals, replay, auth, provider failures and Auto-Pay cron.
- [x] Callback database failures are reported explicitly rather than as missing transactions.
- [x] Samsung/MCP/OAuth/REST contract tests pass.
- [x] Provider/driver failure bodies are not returned; expected domain errors remain recognizable.
- [x] Telegram photos are bounded, fetched from Telegram without redirects and passed to the provider as token-free image data.
- [x] Unknown write acknowledgements report `WRITE_OUTCOME_UNKNOWN` and reconciliation guidance; no automatic retry.
- [x] A GAS logical error or malformed response is surfaced as failure, not a successful sync.

## Operations and safety

- [x] PR tests and main-only deploy are separated; the read-only Turso schema gate and Worker deployment use the same GitHub Turso secrets.
- [x] Smoke verifies the release build ID and schema/version consistency; existing MCP payloads and tool schemas remain unchanged.
- [x] Rollback commands and read-only smoke chain documented; no rollback executed.
- [x] Structured error events include version, migration, fingerprint, route/operation/phase and elapsed time.
- [x] Simulator uses SQLite and fake network services only; live Turso writes = **0**.
- [x] Local read-only smoke passed; isolated Wrangler state removed.
- [ ] Live schema prerequisite: `account_relationships` is missing. Migration/backfill requires separate approval; later view-column checks have not run against live.
- [ ] Independent review returned REQUEST CHANGES: two pre-existing scheduled-transfer P1s require a separately approved financial-behavior fix.
- [ ] Review approval and post-deploy production smoke are pending; no deployment authorized.
- [x] Pre-existing snapshot and `.env.local` are excluded from Phase 4 changes.
