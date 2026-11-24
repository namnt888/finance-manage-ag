# Phase 4 — Production Hardening and Cleanup

> Branch: `refactor/phase-4-production-hardening`
> Status: `REVIEW REQUESTED CHANGES — RELEASE BLOCKED BY SCHEDULER P1s AND LIVE SCHEMA`
> Prerequisite: Phase 3 merged in PR #14 (`7e441d9`) and production deploy smoke passed

## Objective

Harden the completed modular architecture for safe long-term operation. This phase is not a feature sprint.

Target outcomes:

- remove temporary compatibility code and dead exports,
- make architecture/dependency rules enforceable in CI,
- standardize error/version/latency evidence,
- add a comprehensive Telegram E2E simulator,
- define deployment, rollback and schema migration gates.

## Scope

### 1. Compatibility cleanup

- Inventory transitional re-exports and aliases retained from Phases 1–3.
- Remove only when all callers/tests are migrated.
- Update docs and MCP connector examples.

### 2. Architecture guardrails

Add CI checks for:

- no import cycles,
- transport/finance/ledger dependency direction,
- no financial SQL in Telegram/HTTP route modules,
- file-size budgets,
- one public entry per module,
- no direct Worker env reads outside composition/infrastructure modules.

### 3. Telegram end-to-end simulator

Table-driven scenarios:

- `/batch`, `/autopay`, `/balance`, `/trace`, `/undo`, recent/debts,
- submit/update/delete approvals and stale callbacks,
- Samsung preview/confirm/tamper/expiry/replay,
- provider 429/503/timeout,
- Auto-Pay 08:00/17:00 decisions,
- webhook secret/chat rejection,
- duplicate delivery/double click.

Each case asserts:

- route selected,
- provider calls,
- SQL statements/side effects,
- idempotency claim,
- GAS/Telegram calls,
- response text/keyboard,
- cleanup.

### 4. Production observability

Standardize:

- `bridge_version`, `schema_version`, `migration_version`,
- `registry_fingerprint`,
- route/operation/timing metadata,
- sanitized error `code` and `phase`,
- no secrets/provider bodies in logs/responses.

### 5. Release and rollback

- migration-before-deploy checklist,
- compatibility window for aliases,
- rollback behavior for Worker versions,
- production smoke sequence:
  `initialize -> tools/list -> ping -> database status -> health -> simulator -> read-only previews`.
- define when a failed deploy triggers rollback.

## Non-goals

- No new ledger behavior.
- No new MCP tool.
- No new Telegram feature.
- No balance/credit/cashback formula change.
- No DB schema change unless a separate reviewed migration plan is approved.

## Comment and dependency rules

Retain Phase 1–3 module header requirements. Any compatibility shim must document:

- consumer,
- removal criterion,
- owner,
- target phase/release.

## Success metrics

- `index.js` stays under 300 lines.
- No transport module imports ledger/infrastructure internals.
- Every route has a simulator test or explicit contract test.
- Architecture violations fail CI.
- Production smoke has no warning/skip.
- Rollback checklist is executable in under one command sequence.
- Independent review returns `APPROVE`.
