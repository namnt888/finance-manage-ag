# Phase 1 — Foundation Extraction

> Branch: `refactor/phase-1-foundation`  
> Status: `IMPLEMENTED — PENDING REVIEW` (see [DONE.md](./DONE.md), [TEST-MATRIX.md](./TEST-MATRIX.md), [IMPACT-CHECKLIST.md](./IMPACT-CHECKLIST.md))  
> Depends on: `main` after the autopay validation fixes

## Objective

Extract low-risk foundation code from `bridges/cloudflare-worker/src/index.js` without changing external behavior.

Measured result: `index.js` shrinks by **362 lines** (7000 → 6638). Phase 1 keeps its module scope (listed symbols only); the
original 500–700 estimate is not a goal that justifies moving OAuth routes or other out-of-scope code. See `DONE.md`.

## Non-goals

- Do not change MCP tool names, request schemas or response shapes.
- Do not change financial math, transaction behavior or reconciliation semantics.
- Do not move Telegram agent/provider logic yet.
- Do not apply DB migrations.
- Do not deploy production from the phase branch until review.

## Planned modules

### `core/`

- `version.mjs`
  - `BRIDGE_VERSION`
  - schema/migration constants (single source of truth; `fullpower.mjs` re-exports them so `core/*` never imports an application module)
  - diagnostic version object
- `errors.mjs`
  - `BridgeError`
  - sanitize/serialize error helpers
- `dates.mjs`
  - ISO/Vietnam date helpers
  - occurred-at normalization
  - formatting helpers that have no DB dependency
- `timeout.mjs`
  - `withTimeout`
  - timeout error normalization

### `infrastructure/database/`

- `runtime.mjs`
  - active database/fallback/last query state
- `turso.mjs`
  - client creation/reset and timeout-safe execute
- `d1.mjs`
  - D1 adapter
- `postgres.mjs`
  - legacy Neon/Postgres adapter
- `repository.mjs`
  - `queryPrimary`
  - `queryNeon`
  - `executeSqlTransaction`
  - injected environment access only

### `mcp/`

- `protocol.mjs`
  - `base64url`, signed OAuth helpers, HTML escape, JSON/MCP response builders
  - no route business logic

## Dependency rules

- `core/*` imports nothing from application modules.
- `infrastructure/database/*` may import `core/*` only.
- `mcp/protocol.mjs` may import `core/errors.mjs`, but not ledger, Telegram or route modules.
- `index.js` composes these modules and injects Worker `env`.

## Documentation/comment contract

Every moved public function must include:

1. purpose,
2. inputs and units,
3. side effects,
4. timeout/fallback behavior,
5. write/read-only expectation.

Every new module must include a top-level header:

```js
/**
 * Purpose: ...
 * Owns: ...
 * Dependencies: ...
 * Invariants: ...
 */
```

Do not comment obvious syntax.

## Compatibility invariants

- `BRIDGE_VERSION` remains `2026.11.23.4` unless another approved behavior change is included.
- Tool count remains `46`.
- Registry fingerprint remains unchanged.
- No MCP tool changes.
- No request/response shape changes.
- Turso remains primary; D1 is read fallback only.
- Writes still fail closed when Turso is unavailable.
- Approved exception (review finding): `isReadOnlySql` is hardened so the D1 fallback can never execute `WITH … INSERT/UPDATE/DELETE/REPLACE`, mutating `PRAGMA`s (assignment forms, `optimize`, `wal_checkpoint`, …) or stacked statements. Genuine `SELECT`, `WITH … SELECT` and allow-listed introspection `PRAGMA`s are unchanged (all 160 production read queries re-checked).
- `queryNeon` name stays stable at call sites during Phase 1 if needed as an injected adapter.

## Implementation steps

1. Create characterization tests for current DB helper outputs and MCP protocol responses.
2. Move pure `core` helpers first.
3. Move database adapters with dependency injection.
4. Move MCP protocol serialization/auth primitives.
5. Update imports in `index.js`.
6. Delete duplicated old definitions.
7. Run test + simulator matrix in `TEST-MATRIX.md`.
8. Fill `IMPACT-CHECKLIST.md`.
9. Write `DONE.md`.

## Success metrics

- `index.js` decreases (measured: −362 lines, 7000 → 6638). The earlier 500–700 estimate is not a requirement; scope stays limited to the listed modules.
- Full suite passes.
- Legacy and split MCP connectors behave identically.
- Tool count is `46`.
- Production-facing contract is byte/shape compatible for sampled calls.
- No live Turso test data created.
- No production deployment from Phase 1 branch.
