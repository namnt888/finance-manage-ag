# Phase 3 — Impact Checklist

## Telegram

- [x] Deterministic commands bypass providers.
- [x] Webhook secret and authorized chat are checked before SQL/outbound traffic.
- [x] Approval ID, fingerprint, expiry and single-use behavior preserved.
- [x] Stale/cross-chat callbacks cause no mutating SQL or GAS call; validation may read session state.
- [x] Callback and reply confirmation share the same approval service.

## AI/provider

- [x] Discovery, selection and fallback are isolated; grounding is regression-tested.
- [x] Telegram, Samsung and prompt-parser failures do not expose raw provider bodies or headers.
- [x] Existing provider budgets preserved; Samsung and model discovery now have user-approved 10s per-call limits.
- [x] Existing `/api/parse-prompt` Promise/`.slice()` failure fixed with user approval and fixture tests.

## HTTP/MCP/OAuth

- [x] 46 tools, registry fingerprint, version headers and MCP profile goldens unchanged.
- [x] OAuth discovery/PKCE/token flows, Samsung signed drafts and REST auth/confirm preserved.
- [x] Snapshot/settings/OpenAPI contracts checked; model-discovery success shape unchanged.
- [x] Model-discovery failures now include sanitized provider error fields instead of silent empty results.
- [x] Existing CLI and dashboard entry points continue to use unchanged routes; no CLI/dashboard changes.

## Architecture

- [x] No financial SQL in `telegram/*` or `http/routes/*`; legacy SQL endpoint delegates to the existing adapter.
- [x] Ledger imports no provider/transport modules; dependencies are injected by the composition root.
- [x] No import cycles; extracted modules carry required headers and public handlers describe their boundaries.
- [x] Finance read/admin/reconciliation dispatch and base registry moved as needed for a composition-only entry point.

## Safety and rollout

- [x] No live Turso transaction, DDL or migration performed.
- [x] No real Telegram/GAS/AI provider call in tests; local mock/fixture data only.
- [x] No production deploy; the unrelated snapshot remains untouched and must not be staged.
- [x] Independent full-diff review: **APPROVE / no significant issues** at `87e61ac`; post-review matrix passed.
- [ ] Production prerequisite: live Turso lacks `transactions.idempotency_key`; separately review/authorize
  [`08_add_transaction_idempotency.sql`](../../../database/d1/08_add_transaction_idempotency.sql).
- [ ] Merge: user chose to keep the PR open because a push to `main` triggers the deploy workflow.
