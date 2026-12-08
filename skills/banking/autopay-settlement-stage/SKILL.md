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

`funded_confirmed_at` means the source account was marked funded; it does not mean the card was paid. `disbursed_pending_paid_amount` is still awaiting evidence, `confirmed_paid_amount` counts confirmed Credit Pay income, and `remaining_unpaid_amount` excludes only settled/archived items and confirmed coverage. A pending, unverified or partially covered item must not be reported as paid. The month is determined in `Asia/Ho_Chi_Minh` for the cycle, settlement guard and Sheet filter.

After a confirmed Credit Pay update or submission, the bridge rechecks the matching Auto-Pay cycle and, when its export bank is configured, requests one cycle-scoped batch Sheet sync. Inspect `autopay_recheck.cycles[].sheet_sync` separately from the transaction receipt. `error`, `timeout` or `skipped` is not proof the Sheet was cleaned; do not retry an uncertain request until the prior request has ended and the Sheet has been independently inspected.

Bank-template Sheet rows use `cycle_id:card_account_id` and are updated or removed by exact key. A sync for a new month does not automatically purge older months; review and sync the exact older cycle when removal is required. Do not blanket-delete old pending rows or manual/ambiguous rows. GAS can report a legacy conflict or partial outcome; inspect rather than blindly retry.

## Remove an ineligible MBB Sheet row

Use the `/mcp/simulate` scenario `autopay_sheet_prune` first; it is fake and does not access the database or Sheet. On production, read `get_card_autopay_cycles` and obtain the exact `cycle_id` and `card_account_id` for the relevant `cycle_month`. The operation below supports only one exact MBB cycle/card and only targets `eMB_BulkPayment`; it never marks a payment paid or writes the ledger.

Preview via `/mcp/write`:

```json
{"operation":"prune_autopay_sheet_rows","confirm":false,"arguments":{"cycle_month":"2026-12","cycle_id":"<cycle UUID>","card_account_id":"<card UUID>"}}
```

Review `filtered_rows`, actual Sheet `before`, and `after_preview`. A positive unconfirmed or disbursed income may make the item ineligible for export to prevent duplicate transfers, but that does not prove payment. Confirm only after explicit user approval by sending the same top-level `confirm:true` scope with `arguments.review_token` exactly as returned by the preview; the token expires after fifteen minutes. The v35 token is hash-only (`{version, kind, scope, before_hash, filtered_rows_hash, spreadsheet_url_hash, nonce, exp}`) — pass it back verbatim, never rebuild it; if it expired or was mangled, re-run preview (`confirm=false`) instead of retrying. The Worker rechecks DB eligibility by re-running a read-only preview and comparing hashes before deleting, and GAS checks the reviewed row snapshot + `expected_before_hash` under lock. GAS v35 with `BATCH_PRUNE` is mandatory; older GAS fails closed. Legacy rows are removed only for exactly one match on STK + exact Nội dung chuyển khoản; ambiguous or unmanaged rows are never guessed or deleted. A `sheet_row_not_found` preview is a hard stop: inspect the exact STK, amount and memo instead of confirming.

Report `sheet_sync.status`, `removed_count`, `remaining_count`, `spreadsheet_url`, and the DB item/cycle statuses separately. A timeout or invalid receipt is an unknown/incomplete outcome, not proof of removal; do not retry until the prior request has finished and the Sheet has been independently inspected. This operation does not auto-purge other cycles or unrelated manual rows.

DB and Google Sheets do not share a transaction: a concurrent DB change after the Worker recheck and before GAS deletion is still a race. Avoid concurrent cycle/transaction edits while a prune request is in flight, and independently inspect/reconcile if either side changes during that window.

## Review and confirm one transaction

1. Use `get_finance_transactions` with exact card, `category_name: "Credit Pay"`, date range and pagination; compare UUID, amount, date and evidence against `get_card_autopay_cycles`. A name and amount alone do not prove a unique transaction or a paid event; two equal payments must be reviewed separately.
2. With the exact UUID, preview `finance_write`:
   ```json
   {"operation":"update_finance_transaction","arguments":{"txn_id":"<UUID>","changes":{"settlement_stage":"confirmed_paid","settlement_ref":"<reviewed evidence reference>"},"idempotency_key":"settlement:<stable-key>"},"confirm":false}
   ```
3. Show `before` / `after_preview`, obtain explicit approval, then repeat the same arguments and key with top-level `confirm:true`. Print the actual `txn_id` and `updated_account`. Check `autopay_recheck`: an error or `no_matching_cycle` does not mean the ledger write failed, and requires review rather than another transaction. Retry after timeout only with the same key. Verify with a filtered cycle read; no new ledger row is required. Locked or linked rows follow existing ledger guards. Recheck and splash group payments by Vietnam-local calendar month, including timestamps near UTC month boundaries.

Telegram's **Mark Paid lẻ** lists unconfirmed Credit Pay UUIDs for selection; review one transaction, provide payment evidence, and confirm the preview before it changes the transaction and re-checks the cycle. Never select by amount alone. Report the actual Sheet sync response, not an assumed success.

## HDBank retest (2026-12)

Read `get_finance_health`, `get_finance_database_status`, and `get_card_autopay_cycles` for `HDBank EzCard #Rei`, payment month `2026-12`, due date `2026-12-05`. Independently read the card's Credit Pay transactions and compare UUID, amount, stage and bank evidence. A previously observed income was `288a731a-79da-4bce-b946-ee4524b44029`, amount `5941974`, stage `disbursed_pending_paid`; re-read it before use because live data may have changed. This does not establish payment.

Only after reviewing independent payment evidence, preview `finance_write` with `confirm:false`, operation `update_finance_transaction`, that exact `txn_id`, changes `{ "settlement_stage": "confirmed_paid", "settlement_ref": "<reviewed evidence reference>" }`, and a stable `idempotency_key`. Show the preview; wait for explicit user approval before repeating the same arguments/key with `confirm:true`. Never create a second Credit Pay transaction merely to test. Afterwards report transaction UUID, DB recheck item/cycle, and Sheet receipt separately; independently inspect the Sheet before claiming removal.

## Migration and historical backfill

Schema migration and Worker release are separate from classifying history. Back up and verify restore; preview the idempotent Turso schema migration from `bridges/cloudflare-worker` with `node scripts/apply_autopay_settlement_stage.mjs`. After separate approval, run the same command with `--apply`, or use the explicitly approved deployment workflow input. It adds columns only and does not backfill. Upgrade D1 fallback separately using `database/d1/20_add_autopay_settlement_stage.sql` after inspecting each column; schema gate checks Turso before deploy. `database/schema/20_add_autopay_settlement_stage.sql` covers legacy Postgres.

For December 2026, enumerate the actual Credit Pay UUIDs and current item/audit state before deciding: evidence of disbursement without payment confirmation permits `none` → `disbursed_pending_paid`; actual payment evidence permits `none` or pending → `confirmed_paid`. Preview/approve each exact transaction via `update_finance_transaction` with stable keys. Do not automatically classify every same-month income or assume the Sacombank O2 example was confirmed. Retain all other rows as `none`; do not change amounts or unlock reconciliation checkpoints.

## Verification

Before/after each approved change, compare exact UUID/stage/timestamp and amounts, and query `get_card_autopay_cycles` / `/autopay 2026-12 mbb`: pending must not appear in confirmed paid, incomplete or unclassified amounts must stay unresolved, and confirmed items must not cause another transfer. Confirm that GAS receipt reports its actual status if Sheet was synced. Local tests use synthetic data only and are not production proof.
