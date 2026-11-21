# 📋 Kế Hoạch Thiết Kế: Chu Trình Nhắc Hạn & Tự Động Tất Toán Cụm Thẻ Tín Dụng (`card-autopay-cycle`)

> **Trạng thái:** `PLANNING / READY FOR APPROVAL` (Chưa sửa code Worker/DB)
> **Mục tiêu:** Tự động hoá 100% vòng đời thanh toán thẻ tín dụng hàng tháng qua Telegram Bot & Cloudflare Worker Cron (**0 tốn token AI** ở bước Cron & nút bấm), nối liền 3 giai đoạn:
> 1. **Giai đoạn Pre-Condition (`T - 10 ngày` trước hạn):** Nhắc tạo/nhập số tiền cần trả cho cụm thẻ sắp đến hạn.
> 2. **Giai đoạn Kiểm Tra Số Dư (`T - 1` và `T - 0` lúc `08:00 sáng`):** Đối chiếu tổng Batch với số dư Bank nguồn trên DB, hiện số tiền thiếu (**thực tế** & **làm tròn lên**), kèm nút **`✅ Đã đủ tiền ở TK thanh toán`** hoặc **`⚪ Kỳ này không nợ (0đ)`**.
> 3. **Giai đoạn Hạch Toán Auto-Pay (`T - 0` lúc `17:00 chiều`):** Hỏi xác nhận các thẻ đã được ngân hàng auto-debit xong chưa; bấm **`✅ Tạo luồng Txn Repay`** sẽ tự động sinh cặp giao dịch `expense` (Bank nguồn) → `income` (từng Thẻ) với `category = Internal Transfer` / `Credit Pay`.

---

## 1. Đánh Giá Tính Khả Thi & Lời Khuyên Thiết Kế

### 1.1. Tính khả thi: **100% Khả Thi & Rất Bền Vững**
1. **Dữ liệu nền đã khớp sẵn trong Turso DB:**
   - Hầu hết thẻ tín dụng trong `public.accounts` đã có `payment_due_day` và đặc biệt cột `account_number` của thẻ đang lưu **đúng số tài khoản Bank nguồn liên kết** (ví dụ: cụm 4 thẻ VIB `#Rei` cùng gắn `322338` của bank `VIB`; `VIB Online 2in1 - Mom` gắn `383874` của `VIB mom`; cụm MSB `#Rei` gắn `04201012971663` của `MSB`; `VPBank Diamond World` & `Vpbank Lady` gắn `8668668899` của `VPBank`; `Shinhan Supreme` gắn `0389191959` của `Shinhan`).
   - Nhờ vậy, hệ thống **tự động gom cụm thẻ theo `(source_bank_account, payment_due_day)`** mà không cần cấu hình thủ công từng thẻ!
2. **Không phụ thuộc AI ở luồng Cron & Nút bấm:**
   - Toàn bộ Cron `08:00` và `17:00` cùng các nút bấm trên Telegram đều chạy bằng **SQL + phép tính số học cố định (Deterministic)** → phản hồi `<300ms`, **0 tốn token AI**, không bao giờ bị lỗi 429 hay AI bịa số.

### 1.2. 5 Lời Khuyên Thực Tế Để Tránh Lỗi Vận Hành
1. **Về câu hỏi *"Chưa nhập batch tới ngày thanh toán có nên show 0 + nút Mark kỳ này không nợ?"* & Quy tắc Không Bỏ Sót Thẻ (No-Silent-Card Rule):**
   - **Mọi thẻ tín dụng đang active trong cụm (kể cả thẻ lẻ như `Bidv Cashback`) ĐỀU PHẢI hiện mặt trong tin nhắn** bất kể kỳ này có dư nợ hay `0 ₫` để tránh bỏ sót.
   - Với các thẻ có số tiền cần trả `= 0 ₫` hoặc chưa có dư nợ trên DB, bot vẫn liệt kê rõ:
     `• Bidv Cashback: 0 ₫ — Không có dư nợ kỳ này (💡 nhớ vô app check lại)`
   - Nếu cả cụm chưa nhập Batch (`status = 'missing_batch'`) tới ngày `T - 1` / `T - 0` lúc `08:00 sáng`, bot hiện toàn bộ danh sách thẻ kèm `utilized_debt` trên DB và nút:
     - **`⚪ Kỳ này không nợ (0đ)`:** đánh dấu `status = 'skipped_zero'` → **17:00 chiều sẽ KHÔNG hỏi lại nữa**.
     - **`✅ Đã đủ tiền ở TK thanh toán`:** đánh dấu `status = 'funded_ready'` → tạm nghỉ, chờ `17:00 chiều` ngày `T - 0` hỏi tạo luồng Repay.
2. **Xử lý tài khoản có Hũ Sinh Lời (`VPBank` + `Vpbank Premier`, `MSB` + `MSB Saving`, `Shinhan` + `Shinhan Premier`):**
   - Với các ngân hàng có hũ sinh lời, auto-debit của ngân hàng thường chỉ quét **Số dư riêng (`own_balance`)** của tài khoản thanh toán gốc, **không tự rút từ Hũ** (hoặc phải rút hũ trước giờ quét).
   - **Khuyên dùng:** Tin nhắn 08:00 sáng nên hiển thị rõ cả **`Số dư riêng (own_balance)`** lẫn **`Số dư trong Hũ (yield_balance)`**:
     - Nếu `Tổng khả dụng >= Tổng Batch` nhưng `Số dư riêng < Tổng Batch`, bot nhắc nhẹ: *"⚠️ Tiền đang nằm trong Hũ Sinh Lời, nhớ rút `X ₫` ra TK chính trước giờ Auto-Pay!"*.
3. **Quy tắc Làm Tròn Lên (`Rounded Top-up Amount`):**
   - Luôn hiển thị song song 2 con số khi thiếu tiền:
     - **Số thiếu thực tế (`Exact Shortfall`):** `total_batch - own_balance` (VD: `2,999,120 ₫`).
     - **Số làm tròn lên (`Rounded Up`):**
       - Nếu thiếu `< 100,000 ₫` → làm tròn lên bội số **`10,000 ₫`** (VD `42,100 ₫` → `50,000 ₫`).
       - Nếu thiếu `>= 100,000 ₫` → làm tròn lên bội số **`100,000 ₫`** (VD `2,912,000 ₫` → `3,000,000 ₫`), hoặc làm tròn lên **`1,000 ₫` / `10,000 ₫`** tuỳ chọn.
4. **Chống tạo trùng giao dịch ở bước `17:00 chiều` (Idempotency):**
   - Mỗi dòng thẻ trong chu kỳ sẽ lưu `repay_out_txn_id` (vế trừ tiền Bank) và `repay_in_txn_id` (vế cộng hạn mức Thẻ). Nếu bạn lỡ bấm nút `✅ Tạo luồng Txn` 2 lần, hệ thống kiểm tra thấy đã có UUID thì bỏ qua, tuyệt đối không trừ tiền 2 lần.
5. **Bổ sung `payment_due_day` cho 3 thẻ đang để `NULL` trong DB:**
   - Hiện tại trong DB có 3 thẻ đang `payment_due_day = NULL`: `Vpbank Lady` (cùng cụm VPBank ngày `14`), `Shinhan Cashback 365` (cùng cụm Shinhan ngày `10`), `Techcombank Spark Mom` (cùng cụm TCB ngày `5`). Khi triển khai sẽ cập nhật luôn 3 thẻ này để gom cụm đầy đủ.

---

## 2. Danh Sách Cụm Thẻ Theo Ngày Đến Hạn (`payment_due_day`) Thực Tế Trong DB

| Ngày hạn (`T-0`) | Ngày nhắc tạo Batch (`T-10`) | Cụm Thẻ Tín Dụng | Bank Nguồn Auto-Pay (`account_number`) |
|---:|---:|---|---|
| **Ngày 02** | Ngày 22 tháng trước | `Sacombank O2` | `Sacombank` |
| **Ngày 04** | Ngày 24 tháng trước | `Bidv Cashback` | `MBB Bank` / `VIB` |
| **Ngày 05** | Ngày 25 tháng trước | `HDBank EzCard #Rei`, `HDBank EzCard #mom`, `Techcombank Everyday #Rei`, `Techcombank Everyday Mom` | `Techcombank - Nam` (`8699869986`), `Techcombank - Mom` (`7555667799`) |
| **Ngày 09** | Ngày 29/30 tháng trước | `MSB Online - Rei`, `MSB mDigi - Rei` / `MSB Online - Mom`, `MSB mDigi - Mom` | `MSB` (`04201012971663`) / `MSB Mom` (`0362790199`) |
| **Ngày 10** | Ngày 30/01 | `Shinhan Supreme`, `Shinhan Cashback 365` | `Shinhan` (`0389191959`) |
| **Ngày 14** | Ngày 04 | `VPBank Diamond World`, `Vpbank Lady` | `VPBank` (`8668668899`) |
| **Ngày 15** | Ngày 05 | `VCB Visa Signature` | `Vcb Salad` (`9389191959`) |
| **Ngày 19** | Ngày 09 | `ACB Platinum`, `Acb Platinum #mom` | `ACB` |
| **Ngày 21** | Ngày 11 | `Sacombank Cashback` | `Sacombank` |
| **Ngày 22** | Ngày 12 | **Cụm 4 thẻ VIB (`#Rei`):** `Vib Max`, `VIB Online 2in1`, `VIB Super Card`, `VIB Travel Elite` <br> **Cụm VIB (`#Mom`):** `VIB Online 2in1 - Mom` | `VIB` (`322338`) <br> `VIB mom` (`383874`) |
| **Ngày 23** | Ngày 13 | `Mbb JCB Ultimate`, `Mbb JCB Platinum` | `MBB Bank` (`005779999`) |

---

## 3. Thiết Kế Database Schema Mở Rộng (Tương thích Turso/SQLite)

Để quản lý chặt chẽ trạng thái của từng cụm thẻ qua 3 mốc (`T-10`, `08:00`, `17:00`) mà không phá vỡ bảng `batches` / `batch_items` cũ, đề xuất thêm bảng **`card_autopay_cycles`** và **`card_autopay_items`** (hoặc mở rộng `batches`):

```sql
-- 1. Bảng quản lý chu kỳ thanh toán theo Cụm Thẻ (1 dòng / Cụm Bank + Ngày hạn + Tháng YYYY-MM)
CREATE TABLE IF NOT EXISTS card_autopay_cycles (
  id TEXT PRIMARY KEY,
  cycle_month TEXT NOT NULL,              -- VD: '2026-11'
  cluster_key TEXT NOT NULL,              -- VD: 'VIB_322338_DUE22'
  cluster_name TEXT NOT NULL,             -- VD: 'Cụm 4 thẻ VIB (#Rei)'
  source_bank_id TEXT NOT NULL,           -- UUID của bank nguồn (VD: VIB)
  payment_due_day INTEGER NOT NULL,       -- VD: 22
  due_date TEXT NOT NULL,                 -- VD: '2026-11-22'
  status TEXT NOT NULL DEFAULT 'draft',
  -- Các trạng thái (State Machine):
  --   'missing_batch' : Chưa nhập số tiền sao kê (hệ thống tự khởi tạo ở T-10)
  --   'batch_ready'   : Đã nhập xong số tiền cần trả cho các thẻ trong cụm
  --   'funded_ready'  : User đã bấm [✅ Đã đủ tiền ở TK thanh toán] lúc 08:00 sáng -> chờ 17:00 chiều
  --   'skipped_zero'  : User đã bấm [⚪ Kỳ này không nợ] -> không nhắc 08:00 và 17:00 nữa
  --   'completed'     : Đã bấm xác nhận lúc 17:00 chiều và tạo xong cặp giao dịch Repay trong DB
  total_amount REAL DEFAULT 0,
  funded_confirmed_at TEXT,
  completed_at TEXT,
  last_notified_stage TEXT,               -- 'T-10', 'T-1_08H', 'T-0_08H', 'T-0_17H'
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(cycle_month, cluster_key)
);

-- 2. Bảng chi tiết từng thẻ trong Cụm Thanh Toán
CREATE TABLE IF NOT EXISTS card_autopay_items (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES card_autopay_cycles(id),
  card_account_id TEXT NOT NULL REFERENCES accounts(id),
  statement_amount REAL NOT NULL DEFAULT 0, -- Số tiền cần trả kỳ này cho thẻ
  status TEXT NOT NULL DEFAULT 'pending',   -- 'pending' | 'skipped' | 'paid'
  bank_out_txn_id TEXT,                     -- UUID giao dịch trừ tiền ở Bank nguồn
  card_in_txn_id TEXT,                      -- UUID giao dịch cộng hạn mức ở Thẻ
  created_at TEXT DEFAULT (datetime('now'))
);
```

---

## 4. Thiết Kế Cron Triggers & MCP Tools

### 4.1. Cloudflare Worker Cron (`wrangler.toml`)
Thêm 2 mốc giờ chạy cố định hàng ngày theo giờ Việt Nam (`UTC+7`):
- `0 1 * * *` (**08:00 sáng VN**):
  1. Quét các cụm thẻ có `due_date = today + 10 days` → Gửi tin nhắn **Bước Pre-Condition (`T-10`)** nhắc nhập Batch cho cụm thẻ sắp tới hạn.
  2. Quét các cụm thẻ có `due_date = today + 1 day` (`T-1`) hoặc `due_date = today` (`T-0`) mà `status NOT IN ('funded_ready', 'skipped_zero', 'completed')`:
     - Nếu đã có Batch (`status = 'batch_ready'`): đối chiếu `total_amount` với `own_balance` của `source_bank_id`, hiện **Số thiếu thực tế** & **Số làm tròn lên**, kèm 2 nút:
       - **`✅ Đã đủ tiền ở TK thanh toán`** (`autopay_funded:<cycle_id>`)
       - **`⚪ Kỳ này không nợ (0đ)`** (`autopay_skip:<cycle_id>`)
     - Nếu chưa nhập Batch (`status = 'missing_batch'`): báo chưa có Batch, gợi ý dư nợ hiện tại trên DB và cho phép bấm **`⚪ Kỳ này không nợ (0đ)`** hoặc **`📝 Lấy theo Dư nợ DB`**.
- `0 10 * * *` (**17:00 chiều VN**):
  - Quét các cụm thẻ có `due_date = today` và `status IN ('funded_ready', 'batch_ready')` (bỏ qua `skipped_zero` và `completed`):
  - Gửi tin nhắn hỏi:
    > 🕔 **[17:00 - Kiểm tra Auto-Pay] Cụm 4 thẻ VIB (`2026-11`)**
    > Ngân hàng đã quét auto-debit xong tất cả các thẻ chưa?
    > • `Vib Max`: **3.000.000 ₫**
    > • `VIB Online 2in1`: **1.000.000 ₫**
    > • `VIB Travel Elite`: **1.000.000 ₫**
    > ➔ Tổng trích từ **`VIB`**: **5.000.000 ₫**
  - Kèm 2 nút:
    - **`✅ Đã trả xong — Tạo luồng Txn Repay`** (`autopay_exec:<cycle_id>`)
    - **`⏳ Chưa quét xong (Nhắc lại sau)`** (`autopay_snooze:<cycle_id>`)

### 4.2. MCP Tools Cho Gemini / Claude Agent
1. `upsert_card_autopay_batch`: Cho phép bạn nhắn Gemini *"Nhập batch trả thẻ VIB tháng 11: Vib Max 3tr, 2in1 1tr, Travel 1tr"* để lưu thẳng vào `card_autopay_cycles` & `card_autopay_items` (`status = 'batch_ready'`).
2. `get_card_autopay_cycles`: Xem trạng thái tất cả các cụm thẻ trong tháng (`missing_batch`, `batch_ready`, `funded_ready`, `skipped_zero`, `completed`) cùng số tiền thiếu/đủ so với số dư Bank.

---

## 5. Checklist Triển Khai (Khi Bạn Duyệt Code)
- [ ] Tạo migration SQL cho `card_autopay_cycles` & `card_autopay_items` trên Turso DB và `database/d1/01_schema.sql`.
- [ ] Cập nhật `payment_due_day` cho 3 thẻ còn thiếu (`Vpbank Lady` = 14, `Shinhan Cashback 365` = 10, `Techcombank Spark Mom` = 5).
- [ ] Viết module `bridges/cloudflare-worker/src/autopay_cycle.mjs` (MCP tools + 08:00/17:00 Cron runner + Telegram Callback handlers).
- [ ] Thêm integration test trong `bridges/cloudflare-worker/tests/bridge-upgrade.test.mjs` cho toàn bộ vòng đời `T-10` → `08:00 Funded/Skip` → `17:00 Execute Repay Txns`.
