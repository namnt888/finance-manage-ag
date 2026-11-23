# Finance Bridge Modular Refactor Plan

> Status: `PROPOSED`  
> Owner: Finance OS Bridge  
> Strategy: Strangler Fig refactor — no big-bang rewrite

## 1. Why this sprint exists

The Worker entry point is currently `7,000` lines and the `src/` directory is about `11.3k` lines. This is already beyond the safe size for one primary module.

The current file owns unrelated concerns:

| Responsibility currently in `index.js` | Risk |
|---|---|
| Turso / D1 / legacy Postgres adapters | Database behavior is coupled to HTTP and Telegram |
| SQL compatibility and timeouts | Small DB fixes can affect MCP and webhooks |
| Transaction prepare/submit/update/delete/idempotency | Highest financial correctness risk |
| Snapshot/statements/cashback/admin reads | Repeated edits create import cycles |
| Tool registry and facade execution | Protocol contract and business logic are mixed |
| OAuth and MCP transport | Security/auth changes are hard to isolate |
| Telegram AI/provider fallback and session state | Provider outages can affect deterministic commands |
| Telegram/REST webhook routing | Routing, formatting and writes are interleaved |
| OpenAPI and mobile UI rendering | UI/API docs can accidentally become runtime dependencies |

The goal is not to “reduce lines” alone. The goal is to create explicit ownership, stable contracts and independently testable modules.

## 2. Target structure

```text
bridges/cloudflare-worker/src/
  index.js                         # composition root + fetch/cron delegate only
  core/
    version.mjs                    # bridge/schema version constants
    errors.mjs                     # structured BridgeError/serialization
    dates.mjs
    timeout.mjs
    normalization.mjs
  infrastructure/
    database/
      runtime.mjs                  # backend state
      turso.mjs
      d1.mjs
      postgres.mjs
      repository.mjs               # queryPrimary/queryNeon/execute transaction
    telegram/
      client.mjs
      sessions.mjs
    gas.mjs
    ai/
      provider_catalog.mjs
      provider_client.mjs
  ledger/
    transaction_prepare.mjs
    transaction_submit.mjs
    transaction_update.mjs
    transaction_delete.mjs
    duplicate_guard.mjs
    account_summary.mjs
    debt_summary.mjs
  finance/
    snapshots.mjs
    transactions_read.mjs
    statements.mjs
    reconciliation.mjs
    admin_records.mjs
    cashback.mjs
  autopay/
    schemas.mjs
    cluster_resolver.mjs
    service.mjs
    telegram.mjs
    cron.mjs
  mcp/
    tools/
    registry.mjs
    execute.mjs
    facades.mjs
    protocol.mjs
    oauth.mjs
  http/
    routes/
      mcp.mjs
      telegram.mjs
      snapshot.mjs
      settings.mjs
      submit.mjs
    openapi.mjs
  telegram/
    router.mjs                     # deterministic slash/natural fast paths
    agent.mjs                      # AI fallback only
    formatters.mjs
    drafts.mjs
    callbacks.mjs
  ui/
    mobile_dashboard.mjs
```

Compatibility rule: existing exported tool names and JSON response shapes stay unchanged during extraction.

## 3. Module boundaries and allowed dependencies

### 3.1 Dependency direction

```text
HTTP / Telegram / MCP
        ↓
Application services
        ↓
Repositories / external adapters
        ↓
Core utilities only
```

Forbidden:

- `ledger/*` must not import Telegram formatting or MCP protocol.
- `infrastructure/*` must not import business handlers.
- `mcp/*` must not contain SQL.
- `telegram/router.mjs` must not contain direct transaction SQL.
- UI rendering must not own balance/reconciliation calculations.

### 3.2 Dependency injection

Services receive explicit dependencies:

```js
createLedgerService({
  database,
  sheetSync,
  audit,
  clock,
})
```

This keeps tests fast and prevents modules from reaching global Worker bindings directly.

## 4. Refactor waves

| Wave | Extraction | Exit condition |
|---|---|---|
| 0 | Baseline + architecture guard | Snapshot `tools/list`, production smoke, registry fingerprint and key outputs captured |
| 1 | `core/*` + `infrastructure/database/*` | `index.js` drops DB adapter/timeout/date helpers with no behavior change |
| 2 | `ledger/*` | Submit/update/delete/idempotency/dedupe covered by characterization tests |
| 3 | `finance/*` | Snapshot/transactions/statement/reconciliation/admin reads extracted |
| 4 | `mcp/*` | Tool registry, facade, OAuth and protocol handler independent of business modules |
| 5 | `telegram/*` | Slash fast paths route without AI; callbacks/formatters/providers isolated |
| 6 | `http/routes/*` + `ui/*` | `index.js` becomes composition + dispatch, targeted under 300 lines |
| 7 | Quality gate | Architecture lint, coverage floors, API compatibility report, docs complete |

Do not move more than one business subsystem per PR.

## 5. Required characterization tests before moving code

### MCP/bridge contract

- initialize → tools/list → ping → database status → health
- exact tool count, required names and registry fingerprint
- split read/write/simulate facade behavior
- structured validation errors include field path

### Ledger safety

- submit preview is read-only
- same fingerprint returns `DUPLICATE_TRANSACTION_SKIPPED`
- idempotency key replay returns original receipt
- transfer and yield flows remain atomic
- GAS timeout does not roll back or duplicate committed DB work
- locked reconciliation rows remain protected

### Auto-Pay parity

- `get_card_autopay_cycles` and Telegram `/autopay` return the same cycle/due/amount/status
- `/batch <card>` does not call any AI provider
- VCB Signature resolves `from_due_date=2026-11-23` to `2026-12-15`
- preview aliases and root shorthand match tool-list schema

### HTTP/Telegram

- slash command router tests for `/balance`, `/trace`, `/autopay`, `/batch`, `/undo`
- provider outage returns compact fallback without raw provider JSON
- callback double-click remains idempotent
- session state behavior is covered without real Telegram API calls

## 6. Versioning and release discipline

### Stable versions

- `bridge_version`: external Worker behavior/MCP capability release.
- `schema_version`: expected DB schema.
- `registry_fingerprint`: tool contract identity.
- Add `module_layout_version` only as diagnostic metadata, not as MCP breaking version.

### Changelog

Create `bridges/cloudflare-worker/CHANGELOG.md` per release:

- added tools/endpoints
- changed request aliases/validation
- fixed behavior
- migrations required
- rollback notes

### API compatibility

Every PR must preserve:

- operation names
- existing property names
- old accepted aliases
- default `confirm=false` behavior
- UUID receipt shape
- structured error code and `data`

Removal of aliases requires one deprecation release and a migration note.

## 7. Comments and documentation standard

Comments are for invariants, not narration.

Required at module top:

- purpose
- owned responsibility
- allowed dependencies
- important invariant(s)

Example:

```js
/**
 * Owns transaction fingerprint deduplication for confirmed ledger writes.
 * Must run inside the same atomic batch as insert statements.
 * Must never depend on MCP/Telegram formatting.
 */
```

Required for public service functions:

- inputs and units
- side effects
- confirmation expectation
- idempotency behavior

Do not add comments explaining obvious loops or assignments.

## 8. File-size guardrails

Soft limits:

- composition root: `<= 300` lines
- route/MCP/protocol modules: `<= 600` lines
- business/domain module: `<= 800` lines
- Telegram formatting/router module: `<= 600` lines

When a module exceeds the soft limit:

1. add a TODO with target extraction,
2. identify the responsibility split,
3. add the next refactor item to the sprint backlog.

Do not enforce limits with a hard failure until the first extraction wave proves the structure.

## 9. Verification checklist per extraction PR

- [ ] Move-only diff where practical; no unrelated cleanup.
- [ ] Full Worker test suite passes.
- [ ] `tools/list` count and required names unchanged.
- [ ] Registry fingerprint unchanged unless the contract intentionally changes.
- [ ] Production smoke passes initialize/tools-list/ping/health under budget.
- [ ] No secrets or local snapshot included.
- [ ] `GEMINI.md`, skills and connector docs updated only when request/output contract changes.
- [ ] New module has purpose/dependency/invariant header.
- [ ] PR includes before/after line ownership table.

## 10. Proposed first sprint

### Sprint 1 — Safe foundation

1. Extract `core/version.mjs`, `core/errors.mjs`, `core/dates.mjs`, `core/timeout.mjs`.
2. Extract database runtime to `infrastructure/database/`.
3. Extract OAuth/MCP response helpers into `mcp/protocol.mjs`.
4. Keep all routes and tool behavior in `index.js`.
5. Add architecture dependency checks.
6. Goal: reduce `index.js` by roughly 500–700 lines with near-zero behavior change.

### Sprint 2 — Ledger isolation

1. Extract transaction prepare + dedupe + submit.
2. Extract update/delete and reconciliation lock guards.
3. Add injected repository boundary.
4. Goal: isolate all financial write paths.

### Sprint 3 — Telegram/API split

1. Extract deterministic router and callbacks.
2. Extract provider agent fallback.
3. Extract REST routes and OpenAPI.
4. Goal: deterministic `/batch` cannot regress into AI fallback during provider changes.

## 11. Definition of done for the whole refactor

- [ ] `index.js` is a composition/dispatch file under 300 lines.
- [ ] Every module has one clear owner.
- [ ] No business SQL in MCP, HTTP or Telegram modules.
- [ ] Deterministic commands remain independent of AI providers.
- [ ] Full contract and production smoke tests pass.
- [ ] Architecture is documented and enforceable.
- [ ] A future agent can locate a feature from a tool name or route without opening `index.js`.
