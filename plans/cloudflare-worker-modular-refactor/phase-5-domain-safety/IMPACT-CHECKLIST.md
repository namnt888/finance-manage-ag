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

- [ ] tool schemas and aliases unchanged
- [ ] Telegram and MCP cycle resolver parity
- [ ] 08/17 cron state machine unchanged
- [ ] payment/receipt/bookkeeping atomicity unchanged

## 5C Analytics

- [ ] all operation names and schemas unchanged
- [ ] totals/filter/pagination parity
- [ ] read-only behavior preserved
- [ ] idempotency/validation compatibility preserved

## Safety for every subphase

- [x] no live Turso writes in 5A tests
- [x] no real GAS/Telegram/provider call in 5A tests
- [x] full tests and dry-run pass for 5A
- [x] live-primary MCP smoke is read-only through local Wrangler; no production deploy
- [x] independent read-only review APPROVE for 5A (`6fb2d69`); no unresolved P0/P1
- [x] no migration
- [ ] merge after approval without violating the no-production-deploy requirement (main merge currently triggers deployment)
