# Phase 3 — Telegram and HTTP Transport Split

> Branch: `refactor/phase-3-telegram-http-split`
> Status: `IMPLEMENTED — INDEPENDENT REVIEW PENDING`
> Prerequisite: Phase 2 merged in PR #12 (`fa00523`)

## Objective

Extract transport, routing, formatting and AI-provider concerns from `index.js` while keeping Finance/ledger services independent of Telegram, HTTP and model providers.

Target: reduce `index.js` to roughly `2,000–2,500` lines by moving transport composition and handlers.

## Scope

### Telegram

```text
telegram/
  client.mjs
  sessions.mjs
  formatters.mjs
  fast_paths/
    balance.mjs
    autopay.mjs
    recent.mjs
    undo.mjs
  approvals.mjs
  callbacks.mjs
  agent/
    provider_catalog.mjs
    provider_client.mjs
    tool_selection.mjs
    runner.mjs
  drafts.mjs
  router.mjs
```

### HTTP

```text
http/
  routes/
    mcp.mjs
    oauth.mjs
    telegram_webhook.mjs
    samsung_webhook.mjs
    ledger_rest.mjs
    snapshots.mjs
    settings.mjs
    prompt_parser.mjs
  openapi.mjs
```

`index.js` must only compose dependencies and dispatch fetch/scheduled events.
The implementation also moves the finance read/admin/reconciliation dispatch and base MCP registry out of
`index.js` to satisfy that requirement without changing their underlying financial logic.

## Mandatory invariants

1. `/batch`, `/autopay`, `/balance`, `/trace`, `/debts`, `/today`, `/recent`, `/undo` are deterministic and never call AI providers.
2. Telegram webhook requires `X-Telegram-Bot-Api-Secret-Token` and configured authorized chat IDs.
3. Every destructive Telegram callback requires a valid, unexpired, single-use approval bound to the reviewed fingerprint/action.
4. Provider 429/503/timeout returns compact fallback; raw provider bodies/headers never reach Telegram.
5. Routes call finance/ledger services; they do not contain financial SQL.
6. MCP/OAuth names, schemas, headers and registry fingerprint remain unchanged.
7. Samsung confirmation remains server-bound to its signed draft/plan.
8. REST direct submit remains fail-closed without `BRIDGE_API_TOKEN`.
9. GAS, DB and AI calls remain injected and bounded by explicit timeouts.
10. No production deployment in the phase.

## Non-goals

- No tool or ledger behavior redesign.
- No new provider/model policy.
- No Telegram UX redesign except preserving existing outputs.
- No DB migration.
- No UI/OpenAPI contract change unless separately approved.

## Implementation waves

### Wave 1 — Pure transport helpers

Move Telegram API client, formatter helpers, session codec/store and provider catalog.

### Wave 2 — Deterministic router

Move slash-command and natural deterministic routing. Add table-driven webhook fixtures.

### Wave 3 — Approval callbacks

Move draft/update/delete/undo/Auto-Pay callbacks. Preserve approval IDs, expiry and CAS behavior.

### Wave 4 — AI provider fallback

Move provider discovery, tool selection, compact schema, provider calls and fallback rendering.

### Wave 5 — HTTP routes

Move MCP/OAuth/Samsung/Telegram/REST/snapshot/settings routes. `index.js` becomes composition and dispatch.

## Comments/documentation

Every module documents:

- Purpose
- Owns
- Dependencies
- Invariants

Every public handler documents request validation, side effects, timeout and authentication.

## Success metrics

- `index.js` under approximately 2,500 lines.
- No direct ledger SQL in transport modules.
- No AI provider call from deterministic slash paths.
- 46 MCP tools/fingerprints unchanged.
- Full Telegram webhook fixture matrix passes.
- Full Worker suite and Wrangler dry-run pass.
- Local/live read-only smoke passes.
- Live Turso writes = 0.
- Independent review `APPROVE`.
