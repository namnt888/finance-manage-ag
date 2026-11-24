# Phase 5 — Impact Checklist

## 5A Scheduler

- [x] missing config and config failure are distinct
- [x] financial automation fails closed on unreadable config
- [x] one logical transfer creates both legs atomically
- [x] stable cycle idempotency key
- [x] no duplicate/partial leg after retry
- [x] Telegram notification is post-commit only
- [x] notifications reuse committed primary account summaries; errors never become zero balances
- [x] legacy unkeyed rows are not repaired; lost acknowledgements keep their cycle claim
- [x] valid enabled settings, amounts and schedule preserved; invalid types stop automation
- [x] no Auto-Pay extraction, analytics extraction or new MCP connector

## 5B Auto-Pay

- [x] tool schemas and aliases unchanged (golden tool definitions, 46 tools, `fnv1a-6655eb31`)
- [x] Telegram and MCP cycle resolver parity (single `cycle_resolver.mjs` used by both)
- [x] 08/17 cron state machine unchanged (golden DML + messages)
- [x] payment/receipt/bookkeeping atomicity unchanged (`payment_service.mjs` moved without code change; ledger tests)
- [x] Telegram `/autopay`, `/batch` and callbacks call no AI provider; `autopay/telegram.mjs` owns no SQL
- [x] callers rewired: `index.js`, `system_automation.mjs`, `telegram/approvals.mjs`, tests; old modules deleted
- [x] no migration, no new MCP tool or connector

## 5C Analytics

- [x] all operation names and schemas unchanged (46 tools, `fnv1a-6655eb31`; `tools` array copied verbatim into `analytics/index.mjs`)
- [x] totals/filter/pagination parity (131-step golden with raw SQL/params/results)
- [x] read-only behavior preserved (state-unchanged test; architecture test forbids DML outside `analytics/idempotency.mjs`)
- [x] idempotency/validation compatibility preserved (golden covers every `runIdempotent` path and `validateWriteArgs` branch)
- [x] callers rewired: `index.js`, tests, `RELEASE-CHECKLIST.md`, `runtime.mjs` comment; `fullpower.mjs` deleted
- [x] `analytics/*` imports only `core/*` and siblings; no packages; no migration, new tool or connector

## Safety for every subphase

- [x] no live Turso writes in 5A tests
- [x] no real GAS/Telegram/provider call in 5A tests
- [x] full tests and dry-run pass for 5A
- [x] live-primary MCP smoke is read-only through local Wrangler; no production deploy
- [x] independent read-only review APPROVE for 5A (`6fb2d69`); no unresolved P0/P1
- [x] no migration
- [x] 5A merged (#19, `30b7cba`)
- [x] no live Turso writes, real GAS/Telegram/provider call or migration in 5B tests
- [x] 5B full tests, dry-run and local read-only smoke pass
- [x] 5B independent review approval (APPROVE, #20) — merge held for user (auto-deploy)
