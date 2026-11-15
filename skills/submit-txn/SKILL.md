---
name: submit-txn
description: Submit personal expenses, income, transfers, shared bills, person debt, or repayments atomically into Neon DB via submit_agent_txn RPC and sync to Person Google Sheets.
triggers:
  - /submit
  - submit txn
  - ghi giao dịch
  - thu nợ
  - trả nợ
---

# Skill: Submit Transaction (`submit-txn`)

## 1. Zero-Hallucination & Mandatory Category Rules (FORCE)
- **NEVER** calculate `available_balance`, `net_debt`, or `remaining_cb_cap` mentally.
- **ALWAYS** call `public.submit_agent_txn(...)` via `scripts/neon_cli.py submit-txn` (or Neon HTTP SQL endpoint) so PostgreSQL computes `persisted_cycle_tag`, `debt_cycle_tag`, and `final_price` deterministically.
- **FORCE — BẮT BUỘC CÓ CATEGORY:** Mọi giao dịch tạo mới hoặc cập nhật **PHẢI** có `category_id` hợp lệ (khớp bảng `public.categories`, ví dụ `Online Shopping`, `Dining`, `Health`, `Education`, `Insurance`, `Transfer`, `Repayment`, `Refund`). Không được để `category_id IS NULL`. Nếu `submit_agent_txn` chưa tự map được category từ keyword/shop, phải tự suy luận category phù hợp nhất từ `public.categories` và cập nhật `category_id` ngay lập tức.

## 2. Step-by-Step Execution
1. **Resolve Entities (if ambiguous):**
   - Check `accounts/cards/_INDEX.md` or `accounts/banks/_INDEX.md` for exact `account_name`.
   - Check `people/_INDEX.md` for exact `person_name` (e.g., `Tuấn`, `Mom`, `Thái`).
   - Check the card's `.md` file in `accounts/cards/<slug>.md` if cashback share % is implied.
2. **Execute Atomic RPC:**
   ```bash
   python3 scripts/neon_cli.py submit-txn \
     --amount 30000000 \
     --type expense \
     --account "Shinhan Supreme" \
     --person "Tuấn" \
     --note "Cọc fpt" \
     --cashback-share-percent 0
   ```
   - For **Repayment** (person pays back debt into a bank/card):
     ```bash
     python3 scripts/neon_cli.py submit-txn \
       --amount 5000000 \
       --type income \
       --subtype repayment \
       --account "MBB Bank" \
       --person "Tuấn" \
       --note "Tuấn ck trả nợ kỳ 2026-11" \
       --debt-cycle-tag "2026-11"
     ```
3. **Verify Post-Insert State:**
   - Query updated balance: `python3 scripts/neon_cli.py balances`
   - Query updated person debt (if `person` was set): `python3 scripts/neon_cli.py debts --person "<name>"`
