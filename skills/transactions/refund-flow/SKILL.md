---
name: refund-flow
description: Quy trình xử lý giao dịch Chờ Hoàn Tiền (waiting_refund), Xác Nhận Đã Hoàn (refunded), Hoặc Hủy Chờ Hoàn (rollback về posted), bao gồm ghi log transaction_events, tính phí ngoại tệ hoàn tiền (fx_fee_on_refund), làm mới cashback kỳ sao kê và đồng bộ lại Google Sheet.
---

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
