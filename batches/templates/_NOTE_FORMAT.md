---
doc_type: batch_note_format
version: 2.0-draft
updated_at: 2026-12-09
status: proposed (chưa implement — T1)
---

# Chuẩn `note` (Payment Detail) cho bank batch

Memo là thứ duy nhất đọc được trên app ngân hàng và trên Sheet, nên nó phải trả lời trong **một dòng**:
**due bao giờ – thẻ nào – cụm nào – phase – nạp từ bank nào**.

## 1. Format chuẩn (v2)

```
{due_label} {cluster_code} {card_label} {phase_tag} by {bank_label}
```

Ví dụ thật:

| Trường hợp | Note |
|---|---|
| Đủ thông tin | `12 Dec 2026 O2 MSB mDigi Rei Before5 by Mbb` |
| Không có cluster code | `12 Dec 2026 MSB mDigi Before5 by Mbb` |
| Due giữa tháng | `25 Dec 2026 O2 VPBank Super After20 by Mbb` |
| Bank thứ 2 (VPB) | `12 Dec 2026 O2 MSB mDigi Rei Before5 by Vpb` |

Độ dài mục tiêu **≤ 60 ký tự**. Nhiều cổng chuyển tiền cắt memo ở 120–250 ký tự và một số app
banking từ chối ký tự ngoài ASCII.

### Placeholder

| Placeholder | Nguồn dữ liệu | Ví dụ | Ghi chú |
|---|---|---|---|
| `{due_label}` | `card_autopay_cycles.due_date`, fallback `cycle_month + payment_due_day` | `12 Dec 2026` | format `DD MMM YYYY`, không có giây/phẩy |
| `{cluster_code}` | `card_autopay_cycles.cluster_key` (chuẩn hoá in đậm, bỏ `_`) | `O2`, `CL1` | bỏ trống + bỏ space nếu không có |
| `{card_label}` | `accounts.name` của thẻ | `MSB mDigi` | giữ tên viết tắt tự nhiên, bỏ dấu tiếng Việt |
| `{holder}` | `accounts.receiver_name` của thẻ | `Rei` | tuỳ chọn; dùng khi 2 người cùng dùng 1 loại thẻ |
| `{phase_tag}` | `payment_due_day` | `Before5`, `Due15`, `After20` | viết liền, không space |
| `{bank_label}` | `bank_type` của nguồn nạp | `Mbb`, `Vib`, `Vpb` | `.title()`, khớp `bank_type` trong profile |

Giữ `{bank_type}` là nguồn **nạp tiền** (credit/autopay) — không phải ngân hàng phát hành thẻ.
`MSB mDigi` là thẻ, `by Mbb` là bank chi tiền.

## 2. Sanitization (bắt buộc, một hàm dùng chung)

Trước khi ghi memo, cả Python (`batch_xlsx.py`) và Worker (`gas.mjs`) phải chạy cùng quy tắc:

1. `unicodedata.normalize("NFD")` rồi bỏ dấu → `Nguyễn` → `Nguyen`.
2. Whitelist ký tự: `[A-Za-z0-9 .-]`; mọi ký tự khác thay bằng `-`.
3. Gộp space liên tiếp, trim, bỏ `-` ở đầu/cuối.
4. Truncate 60 ký tự (cắt ở ranh giới space nếu được).
5. Rỗng sau sanitize → fallback `Batch {cycle_month} {card_label}`.

Không dùng: `/ \ : * ? " < > | # % & @ ( ) [ ] { } emoji`.
Lý do: memo là key legacy (`bankBatchKey = account_number + memo`) — ký tự lạ làm key trôi giữa
các lần sync, sinh dòng trùng trên Sheet.

## 3. Sort thứ tự hiển thị

Sheet/đầu file luôn sắp: `due_date ASC, bank_label ASC, card_label ASC`.
Mục tiêu: mở Sheet thấy ngay thẻ nào sắp tới hạn ở trên cùng.
Trong `Code.js`, sort theo `due_date` đã có trong payload (không sort theo `payment_due_day` trần
vì nó chỉ là số ngày trong tháng, không so được qua nhiều cycle).

## 4. Liên quan tới "remark paid"

- Memo **không** chứa trạng thái `paid`. Lý do: đổi memo theo trạng thái sẽ làm `bankBatchKey`
  legacy đổi → row cũ không khớp, sinh dòng trùng.
- Luồng đúng: user chat `remark paid <card/cluster>` → tạo `transactions` income `credit_pay`
  (UUID receipt bắt buộc in ra) → item chuyển `paid`/`manual_paid` → prune có review token
  (`preview` rồi `confirm`) xoá rows khỏi Sheet.
- Vì vậy với row đã paid: **row biến mất** khỏi Sheet, không phải row đổi chữ.

## 5. Migration từ format cũ

Profile hiện tại (`batch_export_profiles.note_template`) đang là:

```
{card_name} {phase} {month_label} by {bank_label}
```

→ `MSB mDigi Due 12 Nov2026 by Mbb`

Khi chuyển sang v2 (T1):

1. Thêm `due_label`, `cluster_code`, `holder`, `phase_tag` vào `render_batch_note` (Python) và
   `formatBatchNote` (Worker). Thiếu key → render chuỗi rỗng, không raise.
2. Cập nhật `batch_export_profiles.note_template` + bump `profile_version`.
3. Giữ mapping legacy: nếu profile_version cũ, GAS vẫn nhận diện row cũ bằng `account_number + memo`;
   không cần backfill memo đã ghi trong quá khứ.
