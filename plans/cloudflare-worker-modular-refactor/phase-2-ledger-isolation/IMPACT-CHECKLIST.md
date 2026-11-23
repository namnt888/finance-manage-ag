# Phase 2 — Impact Checklist

## Ledger callers

- [ ] MCP `executeBridgeTool` / `executeLedgerWrite`
- [ ] `finance_write` facade
- [ ] REST `/api/submit-txn`
- [ ] Telegram submit/update/delete callbacks
- [ ] Telegram text confirmation flow
- [ ] Auto-Pay `submitRepayLeg`
- [ ] System automation `submitTxn`
- [ ] legacy tool fallback

## Financial invariants

- [ ] append-only ledger entry points
- [ ] category required
- [ ] amount/final price handling unchanged
- [ ] transfer source/target pairing atomic
- [ ] yield pocket routing atomic
- [ ] fingerprint/idempotency behavior unchanged
- [ ] reconciliation lock and `override_lock` unchanged
- [ ] Sheet timeout remains post-commit

## Contracts

- [ ] 46 MCP tool count and names
- [ ] required schemas and aliases
- [ ] UUID receipt shapes
- [ ] duplicate warning/error codes
- [ ] preview response shape
- [ ] updated account/debt outputs

## Architecture

- [ ] `ledger/*` does not import `index.js`, MCP, Telegram, OAuth or providers
- [ ] dependencies injected from composition root
- [ ] no import cycles
- [ ] every public function has purpose/input/side effects/atomicity/idempotency comments

## Safety

- [ ] no live Turso test rows
- [ ] all local fixture rows cleaned
- [ ] no secrets/snapshot in commit
- [ ] no deploy unless separately requested
