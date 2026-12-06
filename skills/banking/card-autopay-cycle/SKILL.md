---
name: card-autopay-cycle
description: End-to-end Credit Card Auto-Pay & Batch Deadline Lifecycle (T-10 Pre-Condition Batch -> T-1/T-0 08:00 AM Funding Check & Rounding -> T-0 17:00 PM Auto-Debit Repay Transaction Flow).
triggers:
  - /autopay
  - nhắc hạn thẻ
  - batch trả thẻ
  - hạn thanh toán thẻ
  - auto pay thẻ
---

# Skill: Credit Card Auto-Pay & Batch Deadline Lifecycle (`card-autopay-cycle`)

> 🔗 **Tài liệu Kế hoạch & Thiết kế DB:** Xem [plans/card-autopay-cycle/PLAN.md](../../../plans/card-autopay-cycle/PLAN.md)
> 🔗 **Skill liên quan:** [skills/banking/batch-transfer/SKILL.md](../batch-transfer/SKILL.md) • [skills/banking/salary-flow/SKILL.md](../salary-flow/SKILL.md)
> 🔗 **Credit Pay đã rải:** [autopay-settlement-stage/SKILL.md](../autopay-settlement-stage/SKILL.md) — income đã ghi không tự chứng minh paid; xác nhận theo UUID với preview/approval.

Telegram `/autopay 2026-12 MBB` lọc theo kỳ và ngân hàng xuất batch; `/autopay` không tham số hiển thị kỳ sắp tới. Dashboard chỉ tính đã paid khi có bằng chứng xác nhận; income cũ `none` cần đối soát, không tự backfill.

Nếu liên kết bank thay đổi cluster key, hệ thống chỉ khôi phục cycle cũ khi cùng kỳ, hạn và tập UUID thẻ khớp duy nhất; giữ cycle, số sao kê, export bank và bank nguồn đã lưu. Nếu nhiều cycle hoặc tập thẻ xung đột, dừng để đối soát, không tự gộp. Income đã rải mà thiếu sao kê hiển thị `income_review_required`, không suy ra số sao kê hay kỳ không nợ.

---

## 1. Tổng Quan Kiến Trúc & 3 Giai Đoạn Vận Hành

Hệ thống quản lý thanh toán dư nợ thẻ tín dụng theo **từng Cụm Thẻ (`Card Cluster`)** có chung **Bank nguồn thanh toán (`source_bank_id`)** và **Ngày đến hạn (`payment_due_day`)** (ví dụ: Cụm 4 thẻ VIB ngày 22, Cụm 2 thẻ VPBank ngày 14, Cụm thẻ MSB ngày 09):

1. **Bước Pre-Condition (`T - 10 ngày` trước deadline, lúc `08:00 sáng`):**
   - Bot tự động gửi danh sách các thẻ trong cụm sắp đến hạn trong 10 ngày tới.
   - User (hoặc Gemini Agent qua MCP tool `upsert_card_autopay_batch`) nhập số tiền sao kê cần trả cho từng thẻ → Lưu vào DB (`status = 'batch_ready'`).
2. **Bước Kiểm Tra Số Dư & Đánh Dấu Đủ Tiền (`T - 1` và `T - 0` lúc `08:00 sáng`):**
   - Đối chiếu tổng tiền Batch của cụm thẻ (`total_amount`) với số dư thực tế (`own_balance`) của Bank nguồn trên Live DB.
   - Nếu thiếu tiền: hiển thị **2 con số**:
     - **Số thiếu thực tế (`Exact Shortfall`):** `total_amount - own_balance` (VD: `2,999,000 ₫`)
     - **Số làm tròn lên (`Rounded Top-up`):** làm tròn lên mốc chẵn dễ chuyển khoản (VD: `3,000,000 ₫`)
   - Nếu tới ngày `T - 1` / `T - 0` mà chưa nhập Batch (`status = 'missing_batch'`): vẫn hiện thông báo nhắc kèm dư nợ tạm tính trên DB và nút **`⚪ Kỳ này không nợ (0đ)`**.
   - **2 Nút đánh dấu trạng thái:**
     - **`✅ Đã đủ tiền ở TK thanh toán`** → chuyển `status = 'funded_ready'`, tạm dừng nhắc buổi sáng, chờ tới `17:00 chiều` ngày `T - 0`.
     - **`⚪ Kỳ này không nợ (0đ)`** → chuyển `status = 'skipped_zero'`, **tắt luôn tin nhắn 17:00 chiều**.
3. **Bước Xác Nhận Auto-Pay & Sinh Giao Dịch Repay (`T - 0` lúc `17:00 chiều`):**
   - Nếu tổng Batch là `0 ₫`, bot yêu cầu kiểm tra sao kê trong app và đưa nút xác nhận không nợ; không đề xuất tạo Repay. Nút Skip chỉ hoạt động khi batch vẫn bằng 0.
   - Khi các thẻ đã được ngân hàng quét auto-debit xong, lúc `17:00 chiều` ngày đến hạn, bot gửi tin nhắn hỏi xác nhận tạo luồng giao dịch.
   - Nút **`✅ Đã trả xong — Tạo luồng Txn Repay`** chỉ mở bản xem trước, không ghi sổ.
   - Sau khi kiểm tra tài khoản nguồn, từng thẻ và số tiền, bấm **`✅ Xác nhận ghi sổ`** trong 5 phút:
     - Hệ thống tạo các cặp giao dịch trong cùng một transaction cho các thẻ chưa thanh toán có `statement_amount > 0`:
       1. Vế **Bank nguồn**: `type = 'expense'`, `category = 'Internal Transfer'` (hoặc `'Credit Pay'`), `notes = 'Auto-pay thanh toán thẻ <Tên Thẻ> kỳ <YYYY-MM>'`.
       2. Vế **Thẻ tín dụng**: `type = 'income'`, `category = 'Internal Transfer'` (hoặc `'Credit Pay'`), `notes = 'Từ <Tên Bank> thanh toán sao kê kỳ <YYYY-MM>'`.
     - Chuyển `status = 'completed'` và trả về **`Live DB Receipt`** kèm số dư mới của Bank và hạn mức khả dụng mới của toàn bộ cụm thẻ.

---

## 2. Sơ Đồ Trạng Thái Chu Kỳ (`State Diagram`)

```mermaid
stateDiagram-v2
    [*] --> missing_batch : Cron T-10 khởi tạo chu kỳ cụm thẻ
    missing_batch --> batch_ready : Gemini / User nhập số tiền Batch (upsert_card_autopay_batch)
    missing_batch --> skipped_zero : Bấm [⚪ Kỳ này không nợ (0đ)]
    batch_ready --> funded_ready : 08:00 AM (T-1/T-0) -> Bấm [✅ Đã đủ tiền ở TK thanh toán]
    batch_ready --> skipped_zero : 08:00 AM -> Bấm [⚪ Kỳ này không nợ (0đ)]
    funded_ready --> completed : 17:00 PM (T-0) -> Bấm [✅ Đã trả xong - Tạo luồng Txn Repay]
    batch_ready --> completed : 17:00 PM (T-0) -> Bấm [✅ Đã trả xong - Tạo luồng Txn Repay]
    skipped_zero --> [*] : Kết thúc kỳ (Không hỏi lúc 17:00 PM)
    completed --> [*] : Đã sinh cặp Txn Bank -> Card & cập nhật số dư
```

---

## 3. Sơ Đồ Tuần Tự End-to-End (`Sequence Diagram`)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as ⏰ CF Worker Cron
    participant DB as 🗄️ Turso Live DB
    participant TG as 📱 Telegram Bot
    participant User as 👤 User / Gemini Agent

    Note over Cron,User: GIAI ĐOẠN 1 (Pre-Condition): T - 10 ngày trước hạn (08:00 sáng)
    Cron->>DB: Quét các cụm thẻ có payment_due_day = (today + 10)
    DB-->>Cron: Cụm 4 thẻ VIB (Vib Max, 2in1, Super, Travel) - Hạn ngày 22
    Cron->>TG: 📣 [T-10] Nhắc tạo Batch thanh toán cụm thẻ VIB kỳ YYYY-MM
    User->>DB: Nhập Batch qua Gemini MCP (Vib Max 3tr, 2in1 1tr, Travel 1tr -> Tổng 5tr)
    DB-->>User: Lưu card_autopay_cycles (status = 'batch_ready', total = 5,000,000)

    Note over Cron,User: GIAI ĐOẠN 2 (Funding Check): T - 1 & T - 0 lúc 08:00 sáng
    Cron->>DB: Lấy Batch (5,000,000) & Số dư thực tế Bank VIB (own_balance = 2,001,000)
    DB-->>Cron: Thiếu thực tế: 2,999,000 ₫ | Làm tròn lên: 3,000,000 ₫
    Cron->>TG: ⚠️ [08:00 AM] Mai/Hôm nay hạn trả thẻ VIB. Cần nạp thêm: 2,999,000 ₫ (Làm tròn: 3,000,000 ₫)
    alt Kỳ này có trả thẻ & User đã nạp đủ tiền vào Bank
        User->>TG: Bấm nút [✅ Đã đủ tiền ở TK thanh toán]
        TG->>DB: UPDATE status = 'funded_ready', funded_confirmed_at = now()
        TG-->>User: ✅ Đã ghi nhận đủ tiền. Chờ 17:00 chiều ngày đến hạn để hạch toán Auto-Pay.
    else Kỳ này không phát sinh dư nợ (hoặc chưa nhập batch vì 0đ)
        User->>TG: Bấm nút [⚪ Kỳ này không nợ (0đ)]
        TG->>DB: UPDATE status = 'skipped_zero'
        TG-->>User: ⚪ Đã đánh dấu kỳ này không nợ (Sẽ không nhắc lúc 17:00 chiều).
    end

    Note over Cron,User: GIAI ĐOẠN 3 (Repay Ledger Flow): T - 0 lúc 17:00 chiều
    Cron->>DB: Quét cụm thẻ có due_date = today & status IN ('funded_ready', 'batch_ready')
    DB-->>Cron: Cụm 4 thẻ VIB (Tổng 5,000,000 ₫ từ Bank VIB)
    Cron->>TG: 🕔 [17:00 PM] Các thẻ VIB đã auto-pay xong chưa? Tạo luồng Txn Repay chứ?
    User->>TG: Bấm nút [✅ Đã trả xong — Tạo luồng Txn Repay]
    TG->>DB: Atomic Transaction: Tạo Expense trên Bank VIB + Income trên từng Thẻ VIB
    DB-->>TG: Trả về danh sách UUID giao dịch + Số dư mới của Bank VIB & 4 Thẻ
    TG-->>User: 🧾 Live DB Receipt + Nút [📎 Copy ID]
```

---

## 4. Quy Tắc Bắt Buộc Khi Thực Thi (`Invariants`)

1. **Một Nguồn Dữ Liệu Cho MCP và Telegram:**
   - `/autopay`, `/batch <tên thẻ/cụm>` và MCP `get_card_autopay_cycles` phải dùng chung `discoverUpcomingClusters`.
   - Khi hỏi kỳ sắp tới, dùng `from_due_date` để chọn `due_date >= from_due_date`; không mặc định suy đoán `cycle_month` hiện tại nếu due date đã qua.
   - `cycle_month` trong `card_autopay_cycles` là tháng thanh toán (`due_date.slice(0, 7)`). Ví dụ VCB Signature kỳ statement đóng 20/11 nhưng hạn 15/12 phải lưu `cycle_month=2026-12`, `due_date=2026-12-15`.
2. **Input Thân Thiện Cho `upsert_card_autopay_batch`:**
   - Nhận `cluster_key` hoặc `account_name`/`card_name` để resolve cụm.
   - Nhận `due_date` hoặc `cycle_month`.
   - Nhận `items` hoặc `entries`, mỗi item có `card_name`/`account_name`/`card_account_id` và `amount`/`statement_amount`.
   - Hỗ trợ shorthand root `{account_name, statement_amount, due_date}` cho cụm/thẻ một.
   - Metadata như `notes`, `source_account_name`, `source_bank_id` được phép; không dùng strict rejection cho các field mở rộng.
   - Luôn preview khi `confirm` thiếu/false. `confirm=true` mới ghi và vẫn dùng same logical payload để retry.
3. **Telegram Fast-Path Không Dựa AI:**
   - `/batch <tên thẻ/cụm>` và `/autopay` phải trả từ Turso trực tiếp, không gọi 9-provider fallback.
   - Khi AI provider lỗi ở chat tự nhiên, chỉ báo ngắn “AI đang quá tải, DB không đổi” và đề nghị slash command; tuyệt đối không paste danh sách stack/JSON provider.
   - Câu cluster-only `Lưu/Nhập batch <tên cụm/thẻ> kỳ YYYY-MM` mở đúng cụm qua `/autopay` fast-path.
   - Nếu câu có số tiền (`8.608.133 đ`, `500k`, `1,5 tr`), phải đi qua provider/tool preview và approval; không được bị nhầm thành tìm cluster read-only.
4. **Zero Mental Arithmetic:**
   - Số tiền thiếu (`exact_shortfall`) và số làm tròn (`rounded_shortfall`) luôn được tính từ `total_amount` trong DB trừ đi `own_balance` từ view `public.v_account_available_balance`.
5. **Idempotent Repay Ledger:**
   - Mỗi dòng `card_autopay_items` lưu `bank_out_txn_id` và `card_in_txn_id`. Khi chạy bước 17:00 chiều, chỉ sinh giao dịch cho các item chưa có `bank_out_txn_id` (`status = 'pending'`).
6. **Bắt buộc Category hợp lệ:**
   - Mọi giao dịch Repay sinh ra ở bước 17:00 chiều phải gắn `category_id` của `Internal Transfer` (`e2443534-cf57-4e0b-a8f7-d797af865094`) hoặc `Credit Pay` (`c1000000-0000-0000-0000-000000000010`), tuyệt đối không để `NULL`.
7. **Quy tắc Không Bỏ Sót Thẻ (`No-Silent-Card Rule`):**
   - Mọi thẻ tín dụng đang active thuộc cụm đến hạn (kể cả thẻ đứng một mình như `Bidv Cashback`) **BẮT BUỘC phải xuất hiện trong tin nhắn** ở cả 3 mốc (`T-10`, `08:00`, `17:00`), không bao giờ ẩn thẻ có dư nợ `0 ₫`.
   - Thẻ không có dư nợ kỳ này phải kèm nhắc nhở nhỏ: `0 ₫ — Không có dư nợ kỳ này (💡 nhớ vô app check lại)`.
