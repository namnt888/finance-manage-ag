---
name: reconcile-statement
description: Reconcile bank or credit card monthly statements (PDF/CSV/image/text) against Live DB transactions for a specific persisted_cycle_tag.
triggers:
  - /reconcile
  - đối soát sao kê
  - kiểm tra sao kê
---

# Skill: Statement Reconciliation (`reconcile-statement`)

## 1. Reconciliation Steps
1. **Query Recorded Transactions for Card & Cycle:**
   - Prefer MCP: `get_finance_transactions(account_name, cycle_tag, from_date?, to_date?, limit=20)` with `limit <= 50`.
   - Do not scan Google Drive or request unrestricted SQL for a normal reconciliation.
   - Keep one bank/card group per chat and attach only that group's statements.
   - CLI fallback:
   ```bash
   python3 scripts/neon_cli.py sql "SELECT id, occurred_at, amount, final_price, notes, shop_source, person_name FROM public.v_transactions_enriched WHERE LOWER(account_name) = LOWER($1) AND persisted_cycle_tag = $2 AND status = 'posted' ORDER BY occurred_at ASC" --params '["Shinhan Supreme", "2026-11"]'
   ```
2. **Compare Against Statement Lines:**
   - Match by `(Date ± 2 days, Exact Amount)`.
   - Flag **Missing in DB** (unrecorded transactions or auto FX/annual fees).
   - Flag **Amount Drift** (FX fee difference or tip).
   - Flag **Duplicate in DB**.
   - Bank ↔ Yield: đối chiếu hai leg `Internal Transfer` theo nguồn/đích, số tiền và thời gian; khoản chi ngoài legacy là giao dịch riêng, không xóa để ép nhóm còn hai dòng. Nhóm mơ hồ phải review thủ công.
3. **Propose Fixes:** Present a clean markdown diff table and ask for user confirmation before inserting missing rows via `scripts/neon_cli.py submit-txn`.

## 4. Reconciliation Checkpoint & Lock

1. After statement and Live DB are fully matched, call `seal_account_reconciliation` with `confirm=false`.
2. The verified available/debt values must exactly match `get_finance_snapshot`; do not seal a mismatched balance.
3. On approval, call again with `confirm=true` and the same account/scope. The tool creates a checkpoint and marks posted transactions through `as_of_at` as `locked` (or `reconciled` when `lock_existing_txns=false`).
4. Future-period research uses `get_finance_transactions(after_checkpoint=true)` so old locked history is not reread.
5. Update/delete of a locked transaction returns `LOCKED_RECONCILED_TXN`; use `override_lock=true` only with explicit user review. Override clears that transaction's lock metadata.
