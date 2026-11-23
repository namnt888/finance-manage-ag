# Phase 2 — Ledger Write Isolation

> Branch: `refactor/phase-2-ledger-isolation`
> Status: implemented; Samsung confirmation binding fixed. See [completion report](DONE.md) for the review and release decision.
> Prerequisite: Phase 1 merged in PR #10 (`59bbbb4`)

## Objective

Extract all transaction-ledger write orchestration from `bridges/cloudflare-worker/src/index.js` behind an injected service boundary, while preserving financial behavior and external contracts.

Target: reduce `index.js` by roughly `1,500–2,000` lines and isolate the highest-risk finance code.

## In scope

Create a `ledger/` domain:

```text
ledger/
  category.mjs
  prepare.mjs
  duplicate_guard.mjs
  submit.mjs
  mutation_resolver.mjs
  update.mjs
  delete.mjs
  reconciliation_lock.mjs
  summaries.mjs
  service.mjs
```

Move/own:

- `prepareParsedTxnToSqlite`
- `guardPreparedTransaction`
- `findDuplicateTransaction`
- `duplicateSubmitResult`
- `submitParsedTxnToSqlite`
- `submitParsedTxnToNeon`
- `submitBatchTxnsToNeon`
- `resolveTransactionForMutation`
- `updateTxnInNeon`
- `deleteTxnFromNeon`
- `deleteTxnsBatchFromNeon`
- `assertTransactionsUnlocked`
- transaction-facing summaries used after confirmed writes

## Service boundary

Create one composition entry:

```js
createLedgerService({
  repository,
  queryPrimary,
  queryNeon,
  executeSqlTransaction,
  normalizeOccurredAt,
  foldVietnameseText,
  runSubmissionPipeline,
  syncPersonSheet,
  gasSyncTimeoutMs,
  clock,
  uuid,
})
```

Required public methods:

- `previewSubmit`
- `submit`
- `submitBatch`
- `previewUpdate`
- `update`
- `previewDelete`
- `delete`
- `deleteBatch`

`index.js`, MCP facade, Telegram and Auto-Pay must call the service; they must not own ledger preparation SQL.

## Invariants

1. Turso primary; D1 is allowed only when `DB_BACKEND=d1` in local/test or read fallback. Writes never fall back from Turso to D1.
2. `confirm !== true` causes no transaction DML and no GAS/Telegram side effect.
3. Every confirmed insert is atomic.
4. Transfer and yield-pocket flows insert all legs or none.
5. Fingerprint and `idempotency_key` dedupe remains unchanged.
6. Duplicate retries return the original UUID and `DUPLICATE_TRANSACTION_SKIPPED`.
7. `GAS` timeout happens after DB commit and cannot cause a retry/duplicate insert.
8. Locked reconciled transactions reject update/delete unless `override_lock=true`.
9. Batch partial duplicate outcomes return exact `inserted_count` and `duplicate_skipped_count`.
10. `category_name/category_id` remains mandatory.
11. MCP/Telegram receipt shapes remain unchanged.

## Explicit non-goals

- No schema/migration changes.
- No Auto-Pay behavior changes.
- No statement analytics/read queries.
- No balance/debt math redesign.
- No OAuth, HTTP, provider or UI refactor.
- No production deploy unless explicitly requested separately.

## Dependency rules

- `ledger/*` may import `core/*`, shared pure helpers and injected interfaces only.
- `ledger/*` must not import `index.js`, MCP routes, Telegram formatting, provider clients or OAuth.
- `ledger/service.mjs` receives database/GAS dependencies; child modules do not read Worker bindings globally.
- SQL belongs in ledger repositories/service modules; HTTP/Telegram/MCP remain orchestration only.
- `infrastructure/database/*` must not import `ledger/*`.

## Documentation/comment contract

Every module:

- has `Purpose / Owns / Dependencies / Invariants`.
- exposes a documented side-effect model.

Every exported write function documents:

- confirmation requirement,
- atomic boundary,
- duplicate/idempotency behavior,
- rollback behavior,
- post-commit GAS/read behavior.

## Implementation waves

### Wave 1 — Preparation and guard

- Extract category resolution, normalization lookup and SQL preparation.
- Extract duplicate guard.
- Add unit tests without network.

### Wave 2 — Submit

- Extract single and batch submit.
- Preserve `runSubmissionPipeline`.
- Preserve transfer/yield atomicity and duplicate outcomes.

### Wave 3 — Mutations

- Extract resolver, update, delete and batch delete.
- Preserve smart resolver ambiguity behavior and reconciliation locks.

### Wave 4 — Service composition

- Add `ledger/service.mjs`.
- Rewire MCP, Telegram, Auto-Pay and REST call sites.
- Remove old functions from `index.js`.

## Success metrics

- `index.js` loses approximately `1,500–2,000` lines.
- Full suite passes.
- 46 tools and registry fingerprint remain unchanged unless an explicitly documented schema change is required.
- No live Turso transaction is created during verification.
- Simulator/MCP/Telegram output remains contract-compatible.
- `DONE.md` is complete.
- Independent code-review agent reports `APPROVE` or no significant issues.

## Caller migration notes

- `POST /api/submit-txn` and `POST /webhook/samsung` now require **boolean** `confirm: true` in the request body to commit. Without it, read the preview under `result` (REST) or `inserted` (Samsung). The parser's output is not authorization. Update external shortcuts/connectors before deploying.
- Samsung: preview once, review the returned `parsed` and `inserted` preview, then send `{"confirm":true,"confirmation_token":"<returned token>"}`. An optional `parsed` echo must match exactly (object key order is irrelevant). No other confirm fields are accepted. Retry the same token within five minutes; a completed request returns its stored UUID. On expiry, check the prior receipt before starting another preview. Tokens contain signed, **not encrypted**, transaction data; do not log them.
- Before a future deployment, provision `SAMSUNG_DRAFT_SIGNING_KEY` as an independent high-entropy Worker secret (at least 32 characters), never the client-visible bridge token. Missing signing configuration disables only Samsung (`503`); rotation invalidates outstanding previews. No production secrets were provisioned for this PR.
- Telegram: select the account before approving an ambiguous draft. Drafts created before this change without a persistent ID must be recreated. Single-delete preview lists linked cascade UUIDs when present; unlinked notes alone are not authorization to delete a row.
- Postgres recovery still serves reads, but rejects single and batch ledger submissions: it cannot provide the atomic libSQL/D1 batch contract. No automatic switch to another write backend.
- After review, leave the PR open. A push of these changes to `main` triggers the production deploy workflow.
