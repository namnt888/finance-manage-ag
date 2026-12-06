# Telegram Auto-Pay splash — test scenarios

Run against an isolated test Worker/SQLite fixture, not the production bot, Sheet or ledger. The following names and UUIDs are placeholders. Keep webhook/bot credentials out of payloads and logs. A real production write, Sheet sync or deployment requires a separate approved preview and test plan.

## Fixture

Create one MBB-export cycle `2026-12` with a synthetic credit card `Fixture Card`, statement `495000`, and a second zero-statement card. Use an isolated fake Sheet with the `eMB_BulkPayment` profile. The test runner invokes the existing Worker tests:

```sh
cd bridges/cloudflare-worker
node --test tests/phase5-autopay.test.mjs tests/phase1-telegram.test.mjs tests/sprint7c-batch-sheet-sync.test.mjs tests/sprint10-batch-sheet-safety.test.mjs tests/phase2-ledger.test.mjs tests/sprint10-agent-recheck.test.mjs tests/sprint10-autopay-telegram.test.mjs
```

Telegram message content for the dashboard is `/autopay 2026-12 mbb`. Navigate via the inline buttons emitted by that response; do not manufacture or reuse callback tokens from another session.

## Cases and expected results

| Case | Action | Expected |
|---|---|---|
| Before disbursement | Open dashboard and card detail. | Fixture statement visible; no paid or disbursed amount; zero item is skipped and creates no Sheet row. |
| Preview disbursement | Submit the Credit Pay payload below with `confirm:false`. | No transaction, Sheet write or status change. |
| After disbursement | On a test DB only, repeat the identical payload/key with `confirm:true`; refresh dashboard. | Real fixture UUID returned; `disbursed_pending_paid` visible separately from confirmed; no “paid” inferred from disbursement. |
| Two identical amounts | Create a second fixture Credit Pay with distinct timestamp, notes and idempotency key. | Two distinct UUIDs remain visible for evidence review; neither is selected based on amount alone. |
| Historical `none` | Set a fixture-only posted Credit Pay to `none`; preview `none → disbursed_pending_paid` and separately `none → confirmed_paid`. | Stage and timestamp change only after approval; `none` is not counted as paid. |
| Mark Paid | Review actual payment evidence and choose exact UUID; preview confirmation, then confirm. | Only reviewed transaction becomes `confirmed_paid`, timestamp set; recheck cycle and dashboard, no new ledger row; unresolved other transaction stays unresolved. |
| Recheck current cycle | Reopen `/autopay 2026-12 mbb` and read the same cycle again. | Confirmed, pending and unverified remain distinct; no false `0`/unpaid after verified settlement. |
| Vietnam month boundary | Confirm an isolated payment at `2026-12-01T00:01:00+07:00`. | Recheck and splash both place the payment in December despite its UTC timestamp being in November. |
| Re-sync | Sync same isolated cycle twice, then change a destination or amount and sync again. | Same `cycle_id:card_account_id` row updated in place; no duplicate, skipped card absent, other cycles untouched; actual error reported if sync fails. |
| Stale approval | Change fixture after preview or replay a callback. | No unreviewed mutation or duplicate transaction; return a clear stale/replay result. |

## Synthetic MCP payloads

Replace `Fixture Card` only with a card in the isolated fixture. `finance_write` top-level confirmation controls the operation:

```json
{"operation":"submit_finance_transaction","arguments":{"account_name":"Fixture Card","type":"income","category_name":"Credit Pay","amount":495000,"occurred_at":"2026-12-01T10:00:00+07:00","notes":"fixture disbursement A","idempotency_key":"s10-fixture-credit-pay-a"},"confirm":false}
```

After review, use the same arguments/key with `confirm:true` **only in the fixture**. Use the returned fixture UUID, not a guessed ID:

```json
{"operation":"update_finance_transaction","arguments":{"txn_id":"<fixture-uuid>","changes":{"settlement_stage":"confirmed_paid","settlement_ref":"fixture reviewed payment evidence"},"idempotency_key":"s10-fixture-confirm-a"},"confirm":false}
```

After payment-evidence approval, repeat the identical arguments/key with `confirm:true`, then read:

```json
{"operations":[{"name":"get_card_autopay_cycles","arguments":{"cycle_month":"2026-12","cluster_filter":"Fixture Card"}},{"name":"get_finance_transactions","arguments":{"account_name":"Fixture Card","category_name":"Credit Pay","start_date":"2026-12-01","end_date":"2026-12-31"}}]}
```

An unclassified/pending transaction that has no reviewed payment evidence must not be changed to `confirmed_paid`. Live receipts must report the actual UUID and updated account from the response; a timeout is not proof of failure or success.
