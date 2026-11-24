# Phase 5 — Impact Checklist

## 5A Scheduler

- [ ] missing config and config failure are distinct
- [ ] financial automation fails closed on unreadable config
- [ ] one logical transfer creates both legs atomically
- [ ] stable cycle idempotency key
- [ ] no duplicate/partial leg after retry
- [ ] Telegram notification is post-commit only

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

- [ ] no live Turso writes in test
- [ ] no real GAS/Telegram/provider call
- [ ] full tests and dry-run pass
- [ ] production smoke read-only
- [ ] independent review approve
- [ ] no migration unless separately approved
