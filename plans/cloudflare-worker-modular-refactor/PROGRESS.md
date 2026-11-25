# Finance Bridge Refactor Progress

Updated: 2026-11-24

## Executive status

| Measure | Current | Target | Status |
|---|---:|---:|---|
| Planned phases completed | 4 / 4 | 4 / 4 | 100% |
| `index.js` lines | 298 | <= 300 | Achieved |
| `index.js` reduction | 6,710 / 7,000 | composition-only | 95.9% reduced |
| Full Worker tests | 303 / 303 | 100% | Pass |
| MCP tools | 47 | approved 5D addition | Updated |
| Registry fingerprint | `fnv1a-6655eb31` | preserve unless approved | Stable |
| Latest Phase 5C production deploy | merged + deployed | smoke pass | Pass after rollout convergence |
| Phase 4 production hardening | Done, merged + deployed | complete | Achieved |

**Core refactor: 100% complete (4 / 4).**

Phase 5 extension progress: 3 / 3 approved, merged and deployed. A bounded release-smoke propagation hotfix is being prepared on `fix/phase5c-release-smoke-propagation`.

This percentage counts completed planned phases, not line count. The implementation has exceeded the line-reduction target, but production-hardening work is still required.

## Phase progress

| Phase | Status | Result |
|---|---|---|
| Phase 1 — Foundation | Done, merged | Database/core/MCP primitives extracted; D1 read fallback hardened |
| Phase 2 — Ledger isolation | Done, merged | Ledger service, reviewed writes, idempotency/approval binding, 177/177 at close |
| Phase 3 — Telegram/HTTP split | Done, merged + deployed | `index.js` reduced to 290 lines; transport/finance/MCP routing extracted; 191/191 |
| Phase 4 — Production hardening | Done, merged + deployed | Schema/release gates, observability, Telegram simulator, rollback and compatibility hardening |
| Phase 5 — Follow-up domain safety | Done, merged + deployed | 5A / 5B / 5C merged; Telegram Auto-Pay batch routing and analytics split verified in production |

## Current module inventory

- `index.js`: 298 lines.
- Worker source files: 97.
- Total source lines: approximately 13,717.

Total lines grew after extraction because explicit modules, contracts, comments and safety tests were added. Maintainability is now determined by module boundaries and ownership, not by minimizing total lines.

## Large modules that still need attention

| Module | Lines | Assessment |
|---|---:|---|
| `src/finance/reads.mjs` | 826 | Slightly above the 800-line domain soft limit; split only if Phase 4 tests identify drift risk |
| `src/finance_create.mjs` | 549 | Near route/domain limit but still coherent |
| `src/mcp/registry.mjs` | 463 | Acceptable; schema registry is intentionally centralized |
| `src/http/routes/mcp.mjs` | 402 | Acceptable |
| `src/ledger/update.mjs` | 378 | Acceptable but security-sensitive; keep focused tests |
| `src/index.js` | 298 | Achieved composition-root target |

Auto-Pay is now split into six modules, all under the 800-line limit. Phase 5C split `fullpower.mjs` into 14 `analytics/*` modules (largest 212 lines).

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
- Scheduled service transfer expense/income legs commit separately; fixed in Phase 5A.
- Phase 5B Auto-Pay split: merged PR #20 / `def4b7b`; 286/286, independent review APPROVE.
- Phase 5C analytics split: `fullpower.mjs` (1,280) → 14 `analytics/*` modules; 293/293, golden parity; merged as PR #21 / `dfe81ad` and deployed.
- Latest release smoke: deploy upload succeeded and a transient stale build header caused the workflow probe to fail; manual post-convergence smoke passed. The follow-up hotfix retries only successful read-only stale-build responses within a bounded rollout window and never retries writes or HTTP/tool failures.
- These require separately approved financial-behavior changes; they do not block the refactor phases or Phase 4 deploy.
