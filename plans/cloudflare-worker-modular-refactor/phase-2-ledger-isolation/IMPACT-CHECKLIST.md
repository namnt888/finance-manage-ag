# Phase 2 — Impact Checklist

## Ledger callers

- [x] MCP `executeBridgeTool` / `executeLedgerWrite`
- [x] `finance_write` facade
- [x] REST `/api/submit-txn`
- [x] Samsung `/webhook/samsung`: authenticated signed preview; caller echoes are checked, not used as commit input. Configure the server-only signing secret and update shortcuts **before** any future deployment. No changes to REST/MCP/Telegram write contracts for this fix.
- [x] Telegram submit/update/delete callbacks
- [x] Telegram text confirmation flow
- [x] Auto-Pay reminder → fresh bound batch → atomic statement and ledger update
- [x] System automation `submitTxn`
- [x] legacy tool fallback (unreachable duplicate ledger dispatch removed; same commands routed before fallback)

## Financial invariants

- [x] append-only ledger entry points
- [x] category required
- [x] amount/final price handling unchanged
- [x] transfer source/target pairing atomic
- [x] yield pocket routing atomic
- [x] fingerprint/idempotency behavior unchanged
- [x] reconciliation lock and `override_lock` unchanged
- [x] Sheet timeout remains post-commit

## Contracts

- [x] 46 MCP tool count and names
- [x] required schemas and aliases
- [x] UUID receipt shapes
- [x] duplicate warning/error codes
- [x] preview response shape
- [x] updated account/debt outputs

## Architecture

- [x] `ledger/*` does not import `index.js`, MCP, Telegram, OAuth or providers
- [x] dependencies injected from composition root
- [x] no import cycles
- [x] every public function has purpose/input/side effects/atomicity/idempotency comments

## Safety

- [x] no live Turso test rows
- [x] all local fixture rows cleaned
- [x] no secrets/snapshot in commit
- [x] no deploy unless separately requested

## Caller and workflow disposition

**Final-review delta (`15f0ffb`):** Telegram now needs a webhook secret and chat allowlist; old
interactive ledger buttons must be regenerated. An unthreaded `ok` no longer approves; a reply to
the reviewed keyboard or its button does. SQL/session state is primary-only for approval consumption.
No schema, tool registry, provider or deployment workflow edits. Samsung signing format unchanged.
Independent review found unresolved impacts in automated payment confirmations, linked groups,
mutation races, REST authentication and post-commit outcomes; the passing checks above are not
approval to release (see [DONE.md](DONE.md)).

At `87e9214`, MCP retains its registry and `finance_write` confirm gate. Direct REST rejects missing
token configuration before dispatch. Samsung and Telegram commit server-bound IDs; linked single
and batch mutations verify the exact reviewed group inside DML. Scheduled salary/service/Auto-Pay
reminders open a new preview; neither the old button nor a bare text reply posts money. Auto-Pay
receipt legs cannot be edited or deleted independently of their statement, and manual coverage is
rechecked in the writing transaction. Ordinary scheduled automation is separate from this interactive flow.

**Rollout gate:** The live MCP chain passed, but the extra delete preview exposed a missing pre-existing
migration 08 column. No database schema or deploy workflow was changed; do not enable the release until
the owner verifies the deployment schema and repeats the read-only check.

The import graph check resolves the full Worker tree and rejects cycles or infrastructure/transport imports from ledger. `wrangler.toml` still points at the same composition root for fetch and scheduled events. The main-push deploy workflow runs the Worker suite, bundles and deploys; Pages also runs on main push. Monthly automation, services and Turso backup use scheduled/manual triggers and were not invoked or edited. **A normal merge is not a no-deploy operation.** Leave this PR unmerged.
