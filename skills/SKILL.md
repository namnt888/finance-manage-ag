---
name: finance-manage-ag
description: Master Skill for Finance OS (finance-manage-ag) — Tri-Backend DB (Turso/libSQL default + Cloudflare D1 fallback + legacy Postgres/Neon) + Google Sheets + Obsidian Vault. Use for querying balances/cashback/debts, submitting/updating/deleting transactions, batch transfers, monthly salary (Vcb Salad), monthly shared services (Vcb Digi), refunds, debt rollover, and Learn-by-Me aliases via Finance OS Bridge MCP or neon_cli.py.
---

# 💎 Finance OS (`finance-manage-ag`) — Master Skill

> **Gemini upload adapter:** Đây là file master duy nhất nên upload khi Gemini chỉ nhận một file skill. Các file domain trong `skills/<domain>/<skill-name>.md` vẫn là nguồn chi tiết trong repo; không tạo lại `skills/<tên>/SKILL.md`.

## 1. Core Invariants (Bắt Buộc Tuân Thủ)
1. **Zero-Hallucination & Mandatory UUID Receipt:**
   - **NEVER** calculate `available_balance`, `own_balance`, `net_debt`, or `remaining_cb_cap` mentally. Always read exact numbers from `get_finance_snapshot` / `get_finance_context` / tool output.
   - **ALWAYS** print the exact Live DB transaction UUID `id` (and `updated_account` / `updated_accounts` from the write response) after every `submit`, `update`, or `delete`. Never claim success without a real `id`.
2. **Mandatory Category (`category_id IS NOT NULL`):**
   - Every transaction MUST have a valid `category_name` from `public.categories`:
     - Salary (`Vcb Salad`): `Salary`
     - Bank interest (`Lãi ...`): `Other Income`
     - Internal transfer / card pay / yield pocket withdraw: `Internal Transfer`
     - Personal cash/bank lending (`subtype = lent`, no shop): `Withdraw`
     - Debt repayment (`subtype = repayment`): `Repayment`
     - Refund: `Refund`
     - Shared monthly bills paid to Apple/Google (`Vcb Digi`): `Bills & Utilities`
3. **Anti-Loop & Fast-Path:**
   - Call `get_finance_context` **ONCE** before submitting transactions to get all active `accounts`, `people`, `categories`, `shops`, and `learned_aliases`.
   - Use `submit_finance_transactions_batch` whenever submitting **2+ transactions**.
   - Call `sync_person_sheet` **AT MOST ONCE** per `(person, cycle)` per turn (GAS may take 20–60s; never retry/loop).
   - For statement reconciliation, call `get_finance_transactions` with account/date/cycle filters; do not scan Google Drive, raw Sheets, or unrestricted SQL.
4. **Learn-by-Me (`save_learned_alias`):**
   - If the user uses an ambiguous abbreviation (e.g. `sh`, `tcb pre`) not in `learned_aliases`, **ask concisely** with matching candidates from `get_finance_context`.
   - Once the user clarifies (e.g. `"sh pre là Shinhan Premier"`), call `save_learned_alias(alias, target_type, target_name)` to persist it in Live DB across Gemini, Claude, Mistral, and Telegram.
5. **Strict Scope & Clean Output:**
   - Only display the exact account/person requested (if `is_exact_match = true`, do NOT list sibling cards/accounts unless asked `"tất cả"`).
   - Separate **Bank/Yield** (`Số dư riêng | Hũ | Tổng khả dụng` — never print Dư nợ/HM) from **Credit Cards** (`Khả dụng | Dư nợ | Hạn mức | CB Còn`).
6. **Gemini MCP Facade:**
   - Batch read operations through one `finance_read` call; one write operation through `finance_write`.
   - `finance_write.confirm` is controlled at the top level. Preview first, then approval, then execute.
   - Use `/mcp/simulate` only to test Gemini UI/permission flow; fake output is never Live DB evidence.

---

## 2. MCP Tools Reference (`finance-manage-ag-bridge`)

### Gemini connector mapping

Gemini should use the split facades:

- `finance_read` at `/mcp/read` for 1–12 read operations in one action:
  `{"operations":[{"name":"get_finance_context","arguments":{}},{"name":"get_finance_snapshot","arguments":{"account_name":"VIB"}}]}`
- `finance_write` at `/mcp/write` for one mutation:
  `{"operation":"submit_finance_transaction","arguments":{...},"confirm":false}`
- `/mcp/simulate` only for permission/UI QA; its output is fake and never proves Live DB state.
- Do not attach the legacy `/mcp` endpoint to Gemini when the split connectors are available.

The operations below are names inside `finance_read.operations[].name` or `finance_write.operation`. They are not separate Gemini actions on the split connectors.

- `get_finance_context()`: 1-shot load of active accounts, people, categories, shops, `learned_aliases`, and conventions.
- `get_finance_snapshot(account_name?, person_name?, cycle_tag?, include_debts=false, cashback_cycles=1)`: Compact live balances and latest cashback cycle. Debts are omitted unless `include_debts=true` or `person_name` is provided.
- `get_finance_transactions(account_name?, account_id?, exact_match=false, type?, category_name?, person_name?, shop_source?, keyword?, start_date|from_date?, end_date|to_date?, cycle_tag?, sort_by=occurred_at, sort_order|order=desc, limit=20 (max 100), offset=0)`: Paginated transaction research. Returns `total_count`, `has_more`, `next_offset`, `applied_filters`, `served_by`, amount/final-price difference explanation and future-date warnings.
- `submit_finance_transaction(...)`: Single txn submit (auto-routes Yield Pockets like `Vpbank Premier` → `VPBank`, auto-syncs Google Sheet if `person_name` is set).
- `submit_finance_transactions_batch(transactions, sync_sheet)`: Batch submit 2+ txns in one call.
- `update_finance_transaction(txn_id, type?, subtype?, target_account_name?, to_account_id?, linked_account_id?, occurred_at?, notes?, shop_source?, amount?, category_name?, is_sync_sheet?)`: Partially update any existing transaction in-place (supports converting `expense` → `transfer`, linking target account/card into `from_account_id` so UI renders `🔄 Transfer` + `➡️ To [Card]`, updating/clearing `subtype`, fixing `occurred_at`, toggling `is_sync_sheet`). Auto-syncs Google Sheet and returns `before`, `after`, `updated_account`, and `updated_target_account`.
- `delete_finance_transaction(txn_id, confirm)`: `confirm=false` returns backup; `confirm=true` deletes (+ cascades yield-withdraw legs) & syncs Sheet.
- `sync_person_sheet(person_name, cycle_tag)`: Manual `FULL_SYNC` to Person Google Sheet (max 1 call per person/cycle).
- `get_finance_health()`: Backend/auth diagnostics, record counts, schema/bridge version, latency and live tool list. Use it as the MCP ping/refresh check.
- `get_finance_statement(account_name|account_id, from_date, to_date, group_by=month, order=desc)`: Opening balance, monthly totals, chronological `seq`, and running balance.
- `get_finance_credit_pay_coverage(months=4)`: Card/payment-period coverage, ending debt, and category-mismatch warnings.
- `get_finance_data_quality(limit=50)`: Future-date, final-price mismatch, missing-category and stale cashback-cycle issues.
- `set_account_opening_balance(...)`: Preview/confirm an append-only `Balance Adjustment` transaction at a chosen opening timestamp. Never modifies `initial_balance`.
- `get_finance_accounts(...)` / `update_finance_account(...)`: Read or update allowlisted account configuration, including billing/payment days, account links and credit settings. Updates require a preview plus `confirm=true`.
- `get_finance_cashback_rules(...)` / `update_finance_cashback_rule(...)`: Read or update allowlisted cashback rule fields by rule UUID.
- `get_finance_people(...)` / `update_finance_person(...)`: Read or update allowlisted person and Sheet-sync metadata.
- `get_finance_deploy_configs(...)` / `update_finance_deploy_config(...)`: Read or update allowlisted GAS/Sheet deployment metadata.
- `get_finance_admin_audit(...)`: Read approved configuration change history (`before`, `after`, reason, actor).
- `save_learned_alias(alias, target_type, target_name)`: Persist abbreviation permanently in `public.agent_aliases`.
- Research/analytics/audit (read-only, see [reports/research-analytics.md](reports/research-analytics.md)): `ping`, `get_finance_database_status`, `get_finance_statistics`, `get_finance_categories`, `get_finance_shops`, `get_finance_aliases`, `get_finance_reconciliation`, `get_finance_audit_logs`, `get_finance_monthly_summary`, `get_finance_category_summary`, `get_finance_account_summary`, `get_finance_person_debts`, `get_finance_cashback_summary`, `get_finance_spending_trends`.
- Ledger write tools accept optional `idempotency_key` (repeat = `idempotent_replay=true`, no duplicate) and validate amount/type/account/category. Every transaction insert/update/delete is recorded by DB triggers in `transaction_audit_log`. Writes never go to the D1 fallback.

### Guarded Configuration Administration
- Never use unrestricted SQL MCP or raw Turso/D1/Postgres writes for normal Gemini operations.
- Configuration updates require exactly two calls: update tool with `confirm=false`, show `before` and `changes` to the user, then call the same tool with `confirm=true` and a clear `reason` only after approval.
- `set_account_opening_balance` is the only approved way to establish an opening balance after migration; it creates a ledger transaction, never edits `initial_balance`.
- Admin tools cannot modify `transactions`, `initial_balance`, IDs, database secrets, or arbitrary SQL. Ledger changes still use the dedicated transaction tools.
- Use UUID lookups from the corresponding read tool when names could be ambiguous. Verify later with `get_finance_admin_audit`.

### Google Sheets projection rule

- Turso is the source of truth; Google Sheets is a projection for person-cycle review.
- Never let Gemini write cells directly or use a raw Sheets connector for normal transactions.
- Submit/update/delete in Turso first through `finance_write`; then the Worker may call `sync_person_sheet`.
- `sync_person_sheet` performs a guarded `FULL_SYNC` rebuild from posted DB rows and preserves Apps Script formatting/formulas.
- Call Sheet sync at most once per `(person, cycle)` per turn. If it fails, retain the real DB UUID and report the Sheet failure; never retry in the same turn.
- Direct Sheet/code changes belong in [`scripts/sheet-sync/Code.js`](../scripts/sheet-sync/Code.js), through a docs/code branch and manual review.

### Token-Safe Reconciliation
- Use one chat per bank/card group and attach only the statements for that group.
- Prefer `get_finance_transactions` for ledger evidence and `get_finance_snapshot` only for live balances/cashback/debts.
- After a write, use the returned UUID and `updated_account`/`updated_accounts`; do not call the snapshot again unless checking another entity.
- Keep Turso as primary and D1 as temporary fallback. Legacy Postgres remains fallback only for recovery. Direct SQL MCP is for controlled read-only debugging, not normal Gemini workflows.

---

## 3. Domain Workflows (`skills/<domain>/<skill-name>.md`)
- **Transactions (`skills/transactions/`):**
  - `submit-txn.md`: Standard submit, lending/repayment, `is_sync_sheet=false` for same-day borrow+repay.
  - `samsung-image-to-txn.md`: Parse bank/VietQR screenshots into transactions.
  - `refund-flow.md`: `posted` ↔ `waiting_refund` ↔ `refunded` (`sync_person_sheet` filters `WHERE status = 'posted'`, so `waiting_refund` is automatically excluded from Sheet).
- **Banking (`skills/banking/`):**
  - `salary-flow.md` (`Vcb Salad` `9389191959`): Monthly salary (`Salary`, `"Salad T<m>"`) → pay `VCB Visa Signature` (2-leg `Internal Transfer`) → distribute to `Vcb Digi` / `VPBank`.
  - `services-cron.md` (`Vcb Digi` `0441000804422`): Automated 100% via GitHub Actions (`services-autopay.yml` daily 07:10 VN for `Vcb Salad -> Vcb Digi` + `Bills & Utilities`; `services-member-split.yml` 1st monthly 07:15 VN for `run-services-cron --execute` + Sheet sync).
  - `batch-transfer.md`: MBB/VIB batch Excel export (`scripts/batch_xlsx.py`).
  - `yield-interest.md`: Yield Pockets (`Vpbank Premier`, `MSB Saving`, `Shinhan Premier`).
- **Debt (`skills/debt/`):** `repay-debt.md`, `debt-rollover.md`.
- **Cards (`skills/cards/`):** `card-advisor.md`, `card-rule-fetcher.md`.
- **Reports & Wealth (`skills/reports/`, `skills/wealth/`):** `monthly-report.md`, `reconcile-statement.md`, `wealth-gold.md`.
