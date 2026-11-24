# Phase 4 — Test Matrix

| ID | Verification | Result |
|---|---|---|
| P4-ARCH-1 | Import graph, layer direction, no cycles | PASS; static source guards |
| P4-ARCH-2 | Financial SQL ownership and injected configuration | PASS; static source guards |
| P4-ARCH-3 | Headers and file budgets | PASS; `index.js` 298 lines; legacy budgets ratcheted |
| P4-COMPAT-1 | Legacy re-exports and OAuth callers | PASS; Phase 1 protocol/core and contract tests |
| P4-COMPAT-2 | Two unused exports made private | PASS; caller search and full suite |
| P4-TG-1 | Telegram E2E simulator corpus | PASS; 33 cases, isolated SQLite and network doubles |
| P4-TG-2 | Webhook auth, stale/double callbacks, Samsung replay | PASS; no unreviewed ledger write |
| P4-AI-1 | 429/503/timeout, provider-body redaction and Telegram photos | PASS; JPEG/PNG/WebP bytes use token-free data URLs; invalid/oversized downloads fail visibly |
| P4-MCP-1 | OAuth/Samsung/REST and MCP registry contract | PASS; 46 tools, `fnv1a-6655eb31` |
| P4-ROLL-1 | Rollback procedure | PASS for documented CLI syntax; no production rollback executed |
| P4-SCHEMA-1 | Negative fixture and live primary metadata gate | Fixture PASS; gate checks required output columns for all four runtime views; **live gate BLOCKED:** `table:account_relationships` missing, so live view-column checks are not reached |
| P4-OBS-1 | Structured metadata, error codes, elapsed time and redaction | PASS; lost acknowledgements expose `WRITE_OUTCOME_UNKNOWN`; post-commit warnings omit driver text |
| P4-SAFETY-1 | Isolated test side effects and read-only live smoke | PASS; live Turso writes `0`; no real GAS/Telegram/provider calls in simulator |
| P4-BUILD-1 | Full suite and Wrangler dry-run | PASS: **259/259**; dry-run with fake streamed secrets and synthetic build ID successful |
| P4-RELEASE-1 | Production deploy and post-deploy smoke | NOT RUN: no production deploy authorized; live schema gate blocks release |
| P4-REVIEW-1 | Independent branch review | **REQUEST CHANGES**; two pre-existing scheduled-transfer P1s remain unresolved |

## Executed commands

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
node --test --test-force-exit tests/architecture.test.mjs tests/phase4-schema.test.mjs \
  tests/phase4-simulator.test.mjs tests/phase4-observability.test.mjs tests/phase4-release.test.mjs \
  tests/phase1-contract.test.mjs tests/phase1-outage.test.mjs tests/phase1-protocol.test.mjs \
  tests/phase2-ledger.test.mjs tests/reviewed-mutations.test.mjs \
  tests/phase2-atomic-receipts.test.mjs
```

The focused command passed **179/179**. Wrangler deployment was also dry-run with synthetic secrets piped to `--secrets-file /dev/stdin` and a synthetic build SHA; neither fake secret appeared in the log or bundle. An authenticated local Wrangler instance using the live Turso primary passed `initialize → tools/list → ping → database status → health → simulator (all, autopay_batch) → Auto-Pay confirm=false → read facade`; fallback was false. The expected local build ID matched, an incorrect ID was rejected, and the isolated Wrangler instance and state were removed.

The live schema gate ran read-only and returned `SCHEMA_PREREQUISITE_MISSING`; it does not verify migration history. No migration, backfill, production deployment, or live ledger write was performed.
