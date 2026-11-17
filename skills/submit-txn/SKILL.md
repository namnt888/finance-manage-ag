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
- **ALWAYS** call `public.submit_agent_txn(...)` via `scripts/neon_cli.py submit-txn` (or Neon HTTP SQL endpoint) so PostgreSQL computes `persisted_cycle_tag`, `debt_cycle_tag`, and `final_price` deterministically. (`submit_agent_txn` supports `p_person_name => NULL` safely via `v_person_id UUID := NULL`, so personal expenses/income/transfers without a person work directly without raw SQL fallback.)
- **FORCE — BẮT BUỘC CÓ CATEGORY:** Mọi giao dịch tạo mới hoặc cập nhật **PHẢI** có `category_id` hợp lệ (khớp bảng `public.categories`). Không được để `category_id IS NULL`. Nếu `submit_agent_txn` chưa tự map được category từ keyword/shop, phải tự suy luận category phù hợp nhất từ `public.categories` và cập nhật `category_id` ngay lập tức:
  - **Cho mượn tiền mặt / chuyển khoản ngân hàng (`subtype = lent`, không qua shop):** dùng `Withdraw` (`0f7cc99e-313e-42c8-b481-3403da00b44d`) hoặc `Uncategorized` (`650df87e-4c0a-447a-b7a9-34d258862a51`).
  - **Thu nợ (`subtype = repayment`):** dùng `Repayment` (`c1000000-0000-0000-0000-000000000012`).
  - **Hoàn tiền (`Refund`):** dùng `Refund` (`c1000000-0000-0000-0000-000000000011`).
  - **Chuyển khoản nội bộ / rút hũ (`type = transfer`):** dùng `Internal Transfer` (`e2443534-cf57-4e0b-a8f7-d797af865094`).
  - **Mượn & trả liền không muốn hiện trên Google Sheet người nợ:** giữ cả 2 giao dịch trong DB để khớp sao kê ngân hàng và đặt `is_sync_sheet = false` (rồi chạy `sync-sheet`).
  - **Dọn dữ liệu test & file tạm (CRITICAL):** Nếu quá trình kiểm thử có tạo giao dịch test, **PHẢI xoá sạch giao dịch test khỏi Neon DB** (và xoá file tạm/script test) trước khi hoàn tất hoặc `git commit` — **tuyệt đối không để giao dịch test hay commit rác lọt vào PR**.

## 2. Fast-Path Execution (Minimize Tool Calls & Latency)
1. **One-Shot Context (`1 call` instead of 8+ discovery queries):**
   - **If MCP Bridge (`finance-manage-ag-bridge`) is connected:** Call `get_finance_context` ONCE.
   - **If using Local CLI:** Run `python3 scripts/neon_cli.py context` ONCE.
   - This single call returns all active `accounts`, `people`, `categories` (with UUIDs), `shops`, and naming conventions. Do **NOT** re-read `01_rpc.sql`, `02_views.sql`, or query recent transactions unless troubleshooting an error.
2. **Resolve Entities:**
   - Match `account_name`, `person_name`, and `category` directly from the `context` output.
   - Check `accounts/cards/<slug>.md` only if cashback share % is ambiguous.
3. **Execute Atomic RPC (`batch` for 2+ txns, `single` for 1 txn):**
   - **MCP Batch (2+ txns, no Python CLI needed):** Call `submit_finance_transactions_batch` with `{ "transactions": [...] }` (supports `occurred_at`, `category_name`, `is_sync_sheet`, auto yield-pocket routing & consolidated Google Sheet sync).
   - **CLI Batch (2+ txns in 1 call):**
     ```bash
     python3 scripts/neon_cli.py submit-batch --json '[{"amount":177,"type":"income","account":"VPBank","category":"Other Income","note":"Lãi VPBank 31.10","occurred_at":"2026-10-31T12:00:00+07:00"}]'
     ```
   - **Single transaction:**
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
3. **Verify Post-Insert State & Mandatory DB Receipt (FORCE):**
   - **ALWAYS** print the exact transaction UUID `id` (and JSON receipt or `id` + `executed_account` + `updated_account.available_balance`) returned directly by `submit_agent_txn` / `submit_finance_transaction` / `submit_finance_transactions_batch` in your final response. NEVER say "Đã ghi nhận" without citing the real Neon DB `id`.
   - Query updated balance if not returned by the tool: `python3 scripts/neon_cli.py balances`
   - Query updated person debt (if `person` was set): `python3 scripts/neon_cli.py debts --person "<name>"`
