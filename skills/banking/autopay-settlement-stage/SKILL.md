---
name: autopay-settlement-stage
description: Reconcile disbursed Credit Pay transactions with independently confirmed card payments.
triggers:
  - /autopay
  - xác nhận thanh toán thẻ
  - chờ confirmed paid
---

# Auto-Pay settlement stage

## Meaning and safety

`none` means unclassified, not paid. `disbursed_pending_paid` means Credit Pay card income was recorded but the card payment has not been confirmed. `confirmed_paid` means the user approved confirmation backed by a payment reference; `confirmed_paid_at` and `settlement_ref` record it. None of these fields changes `amount`, `final_price`, or account balances.

New posted `Credit Pay` card income defaults to `disbursed_pending_paid`; request `confirmed_paid` at creation only when evidence has already been reviewed and the user approves the preview. For an Auto-Pay bank-to-card pair the separate signed Telegram payment approval remains the evidence; do not generate another pair if income already exists.

`get_card_autopay_cycles` reports confirmed and pending amounts separately. Other posted income, historical `none`, and old `settlement_source=ledger_match` do **not** prove payment: review them rather than treating them as zero or confirmed. Explicit historical `manual_confirmed` and linked Auto-Pay receipts remain valid. The batch Sheet/export conservatively excludes any card with posted income in the month, including partial income, to prevent a duplicate transfer; an excluded row does not imply paid.

## Review and confirm one transaction

1. Use `get_finance_transactions` with exact card, `category_name: "Credit Pay"`, date range and pagination; compare UUID, amount, date and evidence against `get_card_autopay_cycles`. A name and amount alone do not prove a unique transaction or a paid event; two equal payments must be reviewed separately.
2. With the exact UUID, preview `finance_write`:
   ```json
   {"operation":"update_finance_transaction","arguments":{"txn_id":"<UUID>","changes":{"settlement_stage":"confirmed_paid","settlement_ref":"<reviewed evidence reference>"},"idempotency_key":"settlement:<stable-key>"},"confirm":false}
   ```
3. Show `before` / `after_preview`, obtain explicit approval, then repeat the same arguments and key with top-level `confirm:true`. Print the actual `txn_id` and `updated_account`. Check `autopay_recheck`: an error or `no_matching_cycle` does not mean the ledger write failed, and requires review rather than another transaction. Retry after timeout only with the same key. Verify with a filtered cycle read; no new ledger row is required. Locked or linked rows follow existing ledger guards. Recheck and splash group payments by Vietnam-local calendar month, including timestamps near UTC month boundaries.

Telegram's **Mark Paid lẻ** lists unconfirmed Credit Pay UUIDs for selection; review one transaction, provide payment evidence, and confirm the preview before it changes the transaction and re-checks the cycle. Never select by amount alone. Sheet re-sync is only needed if the user requests it or the row was not previously removed; report the actual sync response, not an assumed success.

## Migration and historical backfill

Schema migration and Worker release are separate from classifying history. Back up and verify restore; preview the idempotent Turso schema migration from `bridges/cloudflare-worker` with `node scripts/apply_autopay_settlement_stage.mjs`. After separate approval, run the same command with `--apply`, or use the explicitly approved deployment workflow input. It adds columns only and does not backfill. Upgrade D1 fallback separately using `database/d1/20_add_autopay_settlement_stage.sql` after inspecting each column; schema gate checks Turso before deploy. `database/schema/20_add_autopay_settlement_stage.sql` covers legacy Postgres.

For December 2026, enumerate the actual Credit Pay UUIDs and current item/audit state before deciding: evidence of disbursement without payment confirmation permits `none` → `disbursed_pending_paid`; actual payment evidence permits `none` or pending → `confirmed_paid`. Preview/approve each exact transaction via `update_finance_transaction` with stable keys. Do not automatically classify every same-month income or assume the Sacombank O2 example was confirmed. Retain all other rows as `none`; do not change amounts or unlock reconciliation checkpoints.

## Verification

Before/after each approved change, compare exact UUID/stage/timestamp and amounts, and query `get_card_autopay_cycles` / `/autopay 2026-12 mbb`: pending must not appear in confirmed paid, incomplete or unclassified amounts must stay unresolved, and confirmed items must not cause another transfer. Confirm that GAS receipt reports its actual status if Sheet was synced. Local tests use synthetic data only and are not production proof.
