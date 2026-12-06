---
name: finance-os-transactions
description: Giao dịch, ảnh chứng từ và hoàn tiền.
---

# Finance OS — Giao dịch, ảnh chứng từ và hoàn tiền

Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.

## Nghiệp vụ `refund-flow`

# ↩️ Skill: Luồng Chờ Hoàn Tiền & Xác Nhận Refund (`/refund`)

Dùng skill này khi người dùng gửi **Txn ID** (hoặc danh sách nhiều Txn IDs copy từ bảng Obsidian) và yêu cầu:
- Chuyển giao dịch sang trạng thái **Chờ hoàn tiền (`waiting_refund`)** (ví dụ: hủy đơn Shopee/TikTok/vé máy bay đang chờ ngân hàng hoàn về thẻ).
- Xác nhận **Đã hoàn tiền (`refunded`)** (hoàn toàn bộ hoặc hoàn một phần).
- Hủy trạng thái chờ hoàn (**Rollback về `posted`**) nếu giao dịch không được hoàn.

---

## 1. Quy Tắc Bất Biến (Invariants)
1. **KHÔNG bao giờ** ghi metadata refund vào cột `notes` (để tránh rò rỉ sang Google Sheet). Mọi thay đổi trạng thái dùng cột `status` (`posted` | `waiting_refund` | `refunded` | `void`) và bảng `public.transaction_events`.
2. **Bảo toàn số dư & Cashback:**
   - Khi chuyển sang `waiting_refund` hoặc `refunded`: cập nhật `status` trong `public.transactions` và tính lại hạn mức/cashback kỳ sao kê của thẻ (`cashback_cycles`).
   - Nếu thẻ có `fx_fee_on_refund = true` (ví dụ thẻ JCB) và là giao dịch ngoại tệ: tạo thêm giao dịch phí ngoại tệ hoàn tiền (`ROUND(refund_amount * fx_fee_rate)`).
3. **Đồng bộ Google Sheet & Obsidian (Chống lặp):**
   - Hàm `sync_person_sheet` lọc **`WHERE t.status = 'posted' AND COALESCE(t.is_sync_sheet, true) = true`**, nên mọi giao dịch `waiting_refund` hoặc `refunded` **tự động bị loại khỏi payload `FULL_SYNC`** gửi lên Google Sheet.
   - Nếu giao dịch có `person_id`: chạy `python3 scripts/neon_cli.py sync-sheet --person "<Tên>" --cycle "<YYYY-MM>"` **tối đa 1 lần** (GAS Web App có thể mất 30–60s; **KHÔNG** chạy lặp lại lần 2 hay `curl` probe GAS URL, và không cần đọc lại `neon_cli.py` / `Code.js`).
   - Luôn chạy `python3 scripts/neon_cli.py sync-snapshot` sau khi cập nhật DB để Obsidian cập nhật tức thì.

---

## 2. Vòng Đời Trạng Thái (`status`)

| Bước | Từ `status` | Sang `status` | Hành động trên DB (`public.transactions` + `transaction_events`) |
| :--- | :--- | :--- | :--- |
| **1. Đánh dấu Chờ Hoàn** | `posted` | `waiting_refund` | `UPDATE transactions SET status = 'waiting_refund' WHERE id = ANY(...)` + `INSERT INTO transaction_events (txn_id, event_type, actor_note) VALUES (..., 'returned', 'Waiting refund')` |
| **2. Xác nhận Đã Hoàn** | `waiting_refund` | `refunded` | `UPDATE transactions SET status = 'refunded' WHERE id = ANY(...)` + `INSERT INTO transaction_events (txn_id, event_type, actor_note) VALUES (..., 'refunded', 'Confirmed refund')` |
| **3. Hoàn Tiền Mặt / Tạo GD Hoàn** | `waiting_refund` | `refunded` | Nếu ngân hàng ghi có 1 khoản dương riêng trên sao kê: giữ trạng thái `refunded` cho GD gốc hoặc link khoản hoàn vào `metadata`, kiểm tra không bị cộng trùng vào công nợ người khác. |
| **4. Rollback (Không hoàn nữa)** | `waiting_refund` | `posted` | `UPDATE transactions SET status = 'posted' WHERE id = ANY(...)` + `INSERT INTO transaction_events (txn_id, event_type, actor_note) VALUES (..., 'confirmed', 'Rollback waiting_refund -> posted')` |

---

## 3. Thao Tác Nhanh Từ Bảng Obsidian (Bulk Select + Copy IDs)
1. Trên bất kỳ bảng giao dịch nào trong Obsidian (Thẻ, Bank, Người nợ), tick **Checkbox** ở các dòng cần xử lý (hoặc bấm nút `📋` ở cột `ID` để copy từng UUID).
2. Bấm **`📋 Copy IDs (Gửi Agent sửa)`** trên thanh công cụ màu tối vừa hiện ra.
3. Dán vào Antigravity (UI hoặc CLI `agy`) kèm lệnh:
   - *"Chuyển các txn này sang waiting_refund"*
   - *"Xác nhận các txn này đã refunded và sync lại sheet"*
   - *"Đổi kỳ nợ các txn này sang 2026-11"*

---

## Nghiệp vụ `samsung-image-to-txn`

# Skill: Banking Screenshot / OCR to Transaction (`samsung-image-to-txn`)

## 1. Luồng Nhận Ảnh
- **Mặc định:** chụp màn hình thông báo/ứng dụng bank → crop chỉ vùng số tiền, số dư và thông tin cần thiết → Share vào Telegram Bot.
- **Tuỳ chọn 1 chạm:** HTTP Shortcuts/MacroDroid POST ảnh tới `/webhook/samsung` với `push_telegram: true`; Samsung Routine thuần không tự gửi HTTP.
- Telegram/Bridge dùng Vision Router theo thứ tự `Cloudflare Workers AI → Gemini → OpenRouter free → Mistral`; ảnh không gửi sang provider text-only.
- Cloudflare là lượt đầu. Sau 7 giây vẫn chưa trả kết quả thì hedge Gemini; mỗi provider tối đa 15 giây, tổng request tối đa 22 giây. Provider đầu tiên trả JSON hợp lệ thắng, không retry cùng model trong vòng UI.

## 2. Schema Bóc Tách
- `kind`: `transaction` hoặc `balance_snapshot`.
- `amount`: số VND nguyên dương, không giữ dấu `,`, `.`, `VND`, `đ`.
- `type`: `expense`, `income`, `transfer`; `null` cho ảnh số dư.
- `account_name` và `matched_account_id`: chỉ chọn từ Turso account catalog active; không gửi/hardcode STK hay số thẻ vào prompt.
- `occurred_at`, `notes`, `shop_source`, `person_name`, `cashback_share_percent`.
- `confidence`: số từ 0 đến 1; dưới `0.7` hoặc không khớp account phải mở picker, không đoán.

## 3. Phê Duyệt & Ghi Ledger
- Mọi ảnh `transaction` chỉ tạo preview `confirm=false` và approval HMAC hết hạn 5 phút.
- Không submit dù `confidence >= 0.9` nếu chưa có nút `✅ Ghi DB` hoặc request xác nhận ký hợp lệ.
- Khi submit, dùng `LEDGER.submitBound`/CLI tương ứng; receipt bắt buộc có UUID thật và balance card từ DB.
- 8C dùng `idempotency_key = img:<sha256>` của bytes ảnh Telegram sau fetch hoặc base64 HTTP. Cùng bytes replay receipt; ảnh bị nén/crop lại có thể tạo key khác và phải kiểm tra giao dịch cũ trước khi xác nhận.
- HTTP preview từ chối URL ảnh từ xa (`IMAGE_BASE64_REQUIRED`); gửi `image_base64` hoặc data URI, và `push_telegram` chỉ nhận `image_base64`. Build 8C đã deploy, nhưng E2E trên điện thoại production còn chờ 8D.

## 4. Ảnh Số Dư — Phase 8C
- Bridge tính deterministic `diff = số dư app - Live DB`; model không được tính. Build 8C đã deploy nhưng chưa xác minh E2E bằng ảnh thật.
- Không tự tạo `Balance Adjustment`, không ghi ledger/audit/Sheet. Lệch chỉ hiện evidence + nút nháp giao dịch bù; nháp vẫn cần `✅` mới ghi.
- Telegram cần chọn rõ số dư riêng/tổng khi có hũ; lệch tổng family không tự quy vào một tài khoản.

## 5. Bảo Mật
- Không log ảnh, base64/data URI, API key, số thẻ hoặc STK.
- Chỉ log provider/model/latency và trạng thái fallback.
- Provider Cloudflare dùng Worker binding `AI`, không PAT. Model Meta cần xác nhận license một lần bằng prompt `agree` trước lần chạy production đầu tiên.

## Chỉnh bản nháp trên Telegram
Sau khi đọc ảnh, thẻ nháp có nút `🏷 Category`, `👤 Gắn người`, `↔️ Đổi thành thu/chi`, `🔄 Đổi TK`. Các nút này chỉ sửa nháp; giao dịch chỉ được ghi sau `✅ Ghi DB` và phải in UUID thật từ Live DB.

## Mọi ngân hàng, phiếu chuyển khoản & timeout
- Parser không gắn với một bank: đọc theo nhãn (Debit/Credit Account, Tài khoản nguồn/nhận, số dư, +/-). Số tài khoản chỉ được đối chiếu trong Worker (không gửi số TK DB cho model).
- Phiếu có cả TK nguồn và TK nhận khớp Live DB duy nhất → auto-suggest draft `Internal Transfer` (ví dụ `Vcb Salad → Vcb Digi`, chỉ nút `✅ Ghi DB`/`❌ Huỷ`).
- OCR/catalog thiếu hoặc có nhiều khớp → không đoán: mở picker riêng cho TK nguồn rồi TK nhận, có `🔄 Tài khoản khác` để mở full list. `📋 Copy lệnh` chỉ gửi câu để user giữ/chỉnh, không thay đổi Live DB.
- Không khớp hai phía nào mà hình là chuyển cho bên thứ ba → rơi về luồng expense bình thường và user chọn tài khoản nguồn/category.

---

## Nghiệp vụ `submit-txn`

# Skill: Submit Transaction (`submit-txn`)

## 1. Zero-Hallucination & Mandatory Category Rules (FORCE)
- **NEVER** calculate `available_balance`, `net_debt`, or `remaining_cb_cap` mentally.
- **ALWAYS** call Finance OS Bridge MCP (`submit_finance_transaction` / `submit_finance_transactions_batch`) or `scripts/neon_cli.py submit-txn`. Turso/libSQL uses the deterministic SQLite path; legacy Postgres uses `submit_agent_txn`. Do not insert raw SQL directly.
- **FORCE — BẮT BUỘC CÓ CATEGORY:** Mọi giao dịch tạo mới hoặc cập nhật **PHẢI** có `category_id` hợp lệ (khớp bảng `categories`). Không được để `category_id IS NULL`. Nếu write tool chưa nhận category rõ ràng, tra `get_finance_context` và truyền đúng `category_name` từ `categories`:
  - **Cho mượn tiền mặt / chuyển khoản ngân hàng (`subtype = lent`, không qua shop):** dùng `Withdraw` (`0f7cc99e-313e-42c8-b481-3403da00b44d`) hoặc `Uncategorized` (`650df87e-4c0a-447a-b7a9-34d258862a51`).
  - **Thu nợ (`subtype = repayment`):** dùng `Repayment` (`c1000000-0000-0000-0000-000000000012`).
  - **Hoàn tiền (`Refund`):** dùng `Refund` (`c1000000-0000-0000-0000-000000000011`).
  - **Chuyển khoản nội bộ / rút hũ (`type = transfer`):** dùng `Internal Transfer` (`e2443534-cf57-4e0b-a8f7-d797af865094`).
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
