# Phase 5 — Follow-up Domain Safety

> Status: `5A IMPLEMENTED / REVIEW APPROVED — MERGE HELD (NO DEPLOY); 5B–5C NOT STARTED`
> Core Phases 1–4: `DONE — 100%`
> Branches:
> - `refactor/phase-5a-scheduler-safety`
> - `refactor/phase-5b-autopay-split`
> - `refactor/phase-5c-analytics-split`

Phase 5A is implemented and independently approved in PR #19. Merge it first with explicit production-deploy authorization. Phase 5B and 5C start from the resulting `main`; they are behavior-preserving extraction only.

## Objective

Close the remaining operational risks found after the four-phase refactor, then reduce the two largest legacy modules without mixing financial-behavior changes and structural extraction in one PR.

## Subphase 5A — Scheduler safety

This is a financial-behavior fix with separate approval.

### Required fixes

1. Distinguish:
   - no system-settings record → use defaults,
   - settings record read/parse failure → stop automation and surface structured error.
2. Fail closed for salary/service auto-transfer when settings cannot be trusted.
3. Replace the two independent service-transfer submissions with one logical `type=transfer` operation so expense/income legs commit atomically.
4. Use a stable idempotency key for the cycle.
5. Ensure retries replay the atomic receipt rather than creating/repairing separate legs.
6. Preserve Telegram notification only after a committed atomic result.

### Non-goals

- Do not redesign service amounts or schedule.
- Do not enable/disable user settings.
- Do not change Auto-Pay behavior.

## Subphase 5B — Auto-Pay module split

Behavior-preserving extraction of `autopay_cycle.mjs`:

```text
autopay/
  schemas.mjs
  cycle_resolver.mjs
  cluster_service.mjs
  cycle_service.mjs
  telegram.mjs
  payment_service.mjs
  cron.mjs
```

Keep tool names, inputs, outputs and state machine unchanged.

## Subphase 5C — Analytics/fullpower split

Behavior-preserving extraction of `fullpower.mjs`:

```text
analytics/
  statistics.mjs
  monthly.mjs
  categories.mjs
  accounts.mjs
  debts.mjs
  cashback.mjs
  trends.mjs
  reconciliation.mjs
  audit.mjs
  idempotency.mjs
  validation.mjs
```

Keep all 46 MCP operations, schemas and response shapes stable.

## PR rule

- One subphase per PR.
- 5A must merge independently before 5B/5C.
- 5B and 5C may run in parallel only if neither depends on unmerged 5A interfaces.
- Each PR requires full tests, simulator, MCP smoke, dry-run and independent review.

## MCP connector decision

Keep the current Read/Write/Simulate connectors. No Phase 5 connector is needed. The analytics split is internal and must preserve the existing `finance_read` facade.

## 5A implementation contract

- Only an absent settings record uses defaults. Database errors, malformed JSON and invalid settings shapes/types stop automation with safe `SYSTEM_SETTINGS_READ_FAILED` / `SYSTEM_SETTINGS_INVALID` errors.
- The monthly service transfer uses the existing ledger dispatcher with `type=transfer`, `confirm=true`, and `system:services-transfer:YYYY-MM`. Both legs commit or roll back together; the paired row key ends in `:paired`.
- The occurrence timestamp is pinned to the scheduled Vietnam hour, so a retry later in the same hour has the same payload. Changing the configured amount/accounts/schedule after a completed attempt fails with the existing key-conflict guard rather than creating another transfer.
- Legacy monthly note matches without this key remain skipped, not repaired automatically. Their prior state requires manual reconciliation.
- Transfer notifications reuse the primary summaries in the committed receipt. Replays do not repeat transfer notifications; missing summaries surface an error rather than displaying zero balances. A lost commit acknowledgement retains the key and requires reconciliation, not an automatic retry.
- Verification and release state are recorded in [DONE.md](DONE.md). Core P1–P4 remain 100% complete; Phase 5 remains 0/3 merged subphases until 5A is approved and merged.
- The current deployment workflow deploys on a `main` merge. A merge is held while production deployment is not authorized; this PR does not change or bypass that workflow.
