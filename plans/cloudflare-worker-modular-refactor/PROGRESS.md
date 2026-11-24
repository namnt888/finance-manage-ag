# Finance Bridge Refactor Progress

Updated: 2026-11-24

## Executive status

| Measure | Current | Target | Status |
|---|---:|---:|---|
| Planned phases completed | 4 / 4 | 4 / 4 | 100% |
| `index.js` lines | 290 | <= 300 | Achieved |
| `index.js` reduction | 6,710 / 7,000 | composition-only | 95.9% reduced |
| Full Worker tests | 260 / 260 | 100% | Pass |
| MCP tools | 46 | preserve contract | Stable |
| Registry fingerprint | `fnv1a-6655eb31` | preserve unless approved | Stable |
| Production deploy after P3 | success | smoke pass | Pass |
| Phase 4 production hardening | Done, merged + deployed | complete | Achieved |

**Core refactor: 100% complete (4 / 4).**

An optional Phase 5 extension is now planned: 0 / 3 subphases complete.

This percentage counts completed planned phases, not line count. The implementation has exceeded the line-reduction target, but production-hardening work is still required.

## Phase progress

| Phase | Status | Result |
|---|---|---|
| Phase 1 — Foundation | Done, merged | Database/core/MCP primitives extracted; D1 read fallback hardened |
| Phase 2 — Ledger isolation | Done, merged | Ledger service, reviewed writes, idempotency/approval binding, 177/177 at close |
| Phase 3 — Telegram/HTTP split | Done, merged + deployed | `index.js` reduced to 290 lines; transport/finance/MCP routing extracted; 191/191 |
| Phase 4 — Production hardening | Done, merged + deployed | Schema/release gates, observability, Telegram simulator, rollback and compatibility hardening |
| Phase 5 — Follow-up domain safety | Ready | 5A scheduler safety; 5B Auto-Pay split; 5C analytics/fullpower split |

## Current module inventory

- `index.js`: 298 lines.
- `src/*.mjs` files: 76 modules.
- Total source lines: approximately 12,910.

Total lines grew after extraction because explicit modules, contracts, comments and safety tests were added. Maintainability is now determined by module boundaries and ownership, not by minimizing total lines.

## Large modules that still need attention

| Module | Lines | Assessment |
|---|---:|---|
| `src/autopay_cycle.mjs` | 1,305 | Too large; future split into schemas, cluster resolver, service, Telegram and cron modules |
| `src/fullpower.mjs` | 1,279 | Too large; split read analytics by domain while preserving MCP tool names |
| `src/finance/reads.mjs` | 826 | Slightly above the 800-line domain soft limit; split only if Phase 4 tests identify drift risk |
| `src/finance_create.mjs` | 549 | Near route/domain limit but still coherent |
| `src/mcp/registry.mjs` | 463 | Acceptable; schema registry is intentionally centralized |
| `src/http/routes/mcp.mjs` | 402 | Acceptable |
| `src/ledger/update.mjs` | 378 | Acceptable but security-sensitive; keep focused tests |
| `src/index.js` | 290 | Achieved composition-root target |

Phase 4 should address the two clear outliers first: `autopay_cycle.mjs` and `fullpower.mjs`. `finance/reads.mjs` is a lower-priority review item.

## Gemini MCP recommendation

Do not add a fourth Gemini connector after Phase 4.

The current three-connector split is sufficient:

1. `/mcp/read` — `finance_read`
2. `/mcp/write` — `finance_write`
3. `/mcp/simulate` — `finance_simulate`

Adding another connector would increase reconnect/schema-cache risk without reducing current responsibilities. Prefer:

- strengthening `get_finance_health` / `get_finance_database_status`,
- keeping simulator isolated from Live DB,
- adding release-readiness assertions inside existing smoke tests,
- documenting operation contracts and required arguments clearly in Gemini Saved Info.

Only consider a separate connector if a future security boundary genuinely requires different credentials or permissions, not merely a new feature.

## Phase 4 exit criteria

- Architecture/file-size budgets enforced in CI.
- `autopay_cycle.mjs` and `fullpower.mjs` have approved extraction plans or are split safely.
- Telegram end-to-end simulator covers messages, callbacks, replay and provider failure.
- Migration prerequisite is checked before deploy.
- Rollback procedure is executable and documented.
- Production smoke has no warning/skip.
- Compatibility aliases have removal criteria.
- Independent review returns `APPROVE`.

## Release evidence

- Phase 3 merge: PR #14 / `7e441d9`.
- Phase 4 merge: PR #16 / `65f2323`.
- Phase 4 deploy workflow: `45366687618` completed successfully.
- Turso prerequisite `transactions.idempotency_key`: applied and verified before Phase 3 deploy.
- Turso prerequisite `account_relationships`: migration 07 applied, columns/indexes/backfill verified, and schema gate passed before Phase 4 deploy.

## Remaining follow-ups outside the completed refactor

- Scheduled settings read errors currently fall back to defaults that can enable automatic transfer; pre-existing from `62e1bea`, assigned to Phase 5A.
- Scheduled service transfer expense/income legs commit separately; pre-existing from `62e1bea`, assigned to Phase 5A.
- `autopay_cycle.mjs` remains 1,305 lines; assigned to Phase 5B.
- `fullpower.mjs` remains 1,279 lines; assigned to Phase 5C.
- These require separately approved financial-behavior changes; they do not block the refactor phases or Phase 4 deploy.
