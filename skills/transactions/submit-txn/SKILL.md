---
name: submit-txn
description: Submit personal expenses, income, transfers, shared bills, person debt, or repayments through the Finance Bridge into Turso/libSQL and sync Person Google Sheets.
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
- **ALWAYS** call Finance OS Bridge MCP (`submit_finance_transaction` / `submit_finance_transactions_batch`) or `scripts/neon_cli.py submit-txn`. Turso/libSQL uses the deterministic SQLite path; legacy Postgres uses `submit_agent_txn`. Do not insert raw SQL directly.
- **FORCE — BẮT BUỘC CÓ CATEGORY:** Mọi giao dịch tạo mới hoặc cập nhật **PHẢI** có `category_id` hợp lệ (khớp bảng `categories`). Không được để `category_id IS NULL`. Nếu write tool chưa nhận category rõ ràng, tra `get_finance_context` và truyền đúng `category_name` từ `categories`:
  - **Cho mượn tiền mặt / chuyển khoản ngân hàng (`subtype = lent`, không qua shop):** dùng `Withdraw` (`0f7cc99e-313e-42c8-b481-3403da00b44d`) hoặc `Uncategorized` (`650df87e-4c0a-447a-b7a9-34d258862a51`).
  - **Thu nợ (`subtype = repayment`):** dùng `Repayment` (`c1000000-0000-0000-0000-000000000012`).
  - **Hoàn tiền (`Refund`):** dùng `Refund` (`c1000000-0000-0000-0000-000000000011`).
  - **Chuyển khoản nội bộ / rút hũ (`type = transfer`):** dùng `Internal Transfer` (`e2443534-cf57-4e0b-a8f7-d797af865094`).
  - **Chuẩn hóa `shop_source` & Category TMĐT (FORCE):** Luôn bóc đúng tên merchant / sàn TMĐT thật vào `shop_source` (`--shop Shopee`, `TikTok`, `Lazada`, `Tiki`, `Grab`, `Be`, `Xanh SM`, `Bách Hóa Xanh`, `WinMart`, `Highlands`, `Starbucks`...). Với sàn TMĐT (`Shopee`, `TikTok`, `Lazada`, `Tiki`), mặc định category là `Online Shopping` trừ khi user chỉ định khác. **TUYỆT ĐỐI KHÔNG** điền tên thẻ hoặc ngân hàng (như `Vib Max`, `VCB Visa Signature`, `VPBank`) vào `shop_source` / `--shop`.
  - **Sạch hóa `notes` (FORCE):** **TUYỆT ĐỐI KHÔNG** copy nguyên câu lệnh/directive của user (như `txn`, `thẻ Max cho Lâm, back 8%`, `cb 8%`, `hoàn 8%`) vào trường `notes`. Chỉ lưu tên merchant hoặc mô tả nội dung chi tiêu sạch (ví dụ `Shopee`, `Shopee 07:46`, `Cọc fpt`).
  - **Mượn & trả liền không muốn hiện trên Google Sheet người nợ:** giữ cả 2 giao dịch trong DB để khớp sao kê ngân hàng và đặt `is_sync_sheet = false` (rồi chạy `sync-sheet`).
  - **Dọn dữ liệu test & file tạm (CRITICAL):** Nếu quá trình kiểm thử có tạo giao dịch test, **PHẢI xoá sạch giao dịch test khỏi Live DB (Turso)** (và xoá file tạm/script test) trước khi hoàn tất hoặc `git commit` — **tuyệt đối không để giao dịch test hay commit rác lọt vào PR**.

## 2. Fast-Path Execution (Minimize Tool Calls & Latency)
1. **One-Shot Context (`1 call` instead of 8+ discovery queries):**
   - **If MCP Bridge (`finance-manage-ag-bridge`) is connected:** Call `get_finance_context` ONCE.
   - **If using Local CLI:** Run `python3 scripts/neon_cli.py context` ONCE.
   - This single call returns all active `accounts`, `people`, `categories` (with UUIDs), `shops`, and naming conventions. Do **NOT** re-read `01_rpc.sql`, `02_views.sql`, or query recent transactions unless troubleshooting an error.
2. **Resolve Entities:**
   - Match `account_name`, `person_name`, and `category` directly from the `context` output.
   - Check `accounts/cards/<slug>.md` only if cashback share % is ambiguous.
3. **Execute Deterministic Write (`batch` for 2+ txns, `single` for 1 txn):**
   - **Preview/Approval:** cả `submit_finance_transaction` và `submit_finance_transactions_batch` chỉ preview khi `confirm` bị bỏ trống hoặc `false`. Sau khi user duyệt mới gọi lại cùng payload với `confirm=true`.
   - **Strict Idempotency:** request retry dùng lại đúng `idempotency_key`. Bridge tự khóa fingerprint `(account_id, type, amount, occurred_at, notes)`; nếu nhận `DUPLICATE_TRANSACTION_SKIPPED`, trả UUID gốc và không báo đã ghi mới. Không dùng `allow_duplicate=true` trừ khi user xác nhận rõ.
   - **MCP timeout:** nếu quá 10 giây, dừng; không retry write bằng key mới.
   - **Sửa ngày:** `update_finance_transaction` nhận `changes.occurred_at`. Nếu ngày mới đổi kỳ và tag cũ không có provenance, chọn rõ `cycle_update_mode: "preserve"` để giữ tag thủ công hoặc `"recalculate"` để tính lại theo billing day/giờ Việt Nam; cũng có thể truyền tag cần sửa trực tiếp. Xem `before`/`after_preview` trước khi duyệt. Đổi account/người và ngày phải review riêng; giao dịch locked/linked vẫn tuân thủ guard.
   - **Bank ↔ Yield:** preview a single `transfer` with `Internal Transfer` and the real source and `target_account_name`; it creates two legs. Do not add a compensating income. A real external expense is separate and belongs to the account that actually paid.
   - **MCP Batch (2+ txns, no Python CLI needed):** Call `submit_finance_transactions_batch` with `{ "transactions": [...] }` (supports `occurred_at`, `category_name`, `is_sync_sheet` and consolidated Google Sheet sync).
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
   - **ALWAYS** print the exact transaction UUID `id` (and JSON receipt or `id` + `executed_account` + `updated_account.available_balance`) returned directly by `submit_finance_transaction` / `submit_finance_transactions_batch` / the CLI in your final response. NEVER say "Đã ghi nhận" without citing the real Turso `id`.
   - Query updated balance if not returned by the tool: `python3 scripts/neon_cli.py balances`
   - Query updated person debt (if `person` was set): `python3 scripts/neon_cli.py debts --person "<name>"`
