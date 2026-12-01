---
name: salary-flow
description: Quy trình vận hành chuẩn cho tài khoản nhận lương Vcb Salad (9389191959) — ghi nhận lương hàng tháng, tất toán thẻ tín dụng liên kết VCB Visa Signature và phân phối dòng tiền sang Vcb Digi / Hũ sinh lời.
triggers:
  - /salary
  - nhận lương
  - salad
  - vcb salad
  - trả vcb visa signature
---

# 💼 Skill: Luồng Nhận Lương & Phân Phối `Vcb Salad` (`/salary`)

Dùng skill này hàng tháng khi nhận lương về **Vcb Salad (`9389191959`)**, thanh toán sao kê / top-up thẻ **VCB Visa Signature**, hoặc phân phối tiền lương sang **Vcb Digi** / các ngân hàng khác.

---

## 1. Kiến Trúc & Vai Trò Tài Khoản
- **Tài khoản nhận lương:** `Vcb Salad` (`9389191959`, `type = bank`, `batch_routing_mode = LINKED_BANK_WAIT_DEBIT`)
- **Thẻ tín dụng liên kết trực tiếp:** `VCB Visa Signature` (chốt sao kê ngày **15**, hạn thanh toán ngày **30/31** — xem [vcb-visa-signature.md](../../../accounts/cards/vcb-visa-signature.md))
- **Tài khoản con nhận phân bổ dịch vụ:** `Vcb Digi` (`0441000804422`) — nuôi các gói monthly (`Google One`, `Youtube`, `iCloud`)

---

## 2. Quy Trình Vận Hành Chuẩn (3 Bước Hàng Tháng)

### Bước 1 — Ghi nhận tiền lương về `Vcb Salad`
Khi nhận lương cuối tháng (thường ngày 27–30):
- **Cách nhanh trên Obsidian:** mở trang [vcb-salad.md](../../../accounts/banks/vcb-salad.md), nhập số tiền lương (mặc định giữ nguyên lương cố định, có thể chỉnh lại nếu tháng đó có update lương) rồi bấm **`📋 Copy Prompt Salad Monthly`** để dán cho Hermes / Claude / Telegram.
- **Type:** `income`
- **Account:** `Vcb Salad`
- **Category:** `Salary`
- **Notes:** `Salad T<tháng>` (VD: `Salad T11`)

```bash
python3 scripts/neon_cli.py submit-txn \
  --amount 28839750 \
  --type income \
  --account "Vcb Salad" \
  --category "Salary" \
  --note "Salad T11"
```

### Bước 2 — Thanh toán / Top-up thẻ `VCB Visa Signature`
Khi trả sao kê (ngày 15) hoặc top-up hạn mức thẻ `VCB Visa Signature` từ `Vcb Salad`, luôn tạo **cặp 2 vế `Internal Transfer`** (hoặc dùng `submit-batch` 1 lần):
1. **Vế chi (`Vcb Salad`):** `expense`, `category = Internal Transfer`, `note = "Pay VCB Visa Signature (sao kê 15.11)"`
2. **Vế thu (`VCB Visa Signature`):** `income`, `category = Internal Transfer`, `note = "Nhận thanh toán từ Vcb Salad (sao kê 15.11)"`

```bash
python3 scripts/neon_cli.py submit-batch --json '[
  {"amount": 22004633, "type": "expense", "account": "Vcb Salad", "category": "Internal Transfer", "note": "Pay VCB Visa Signature (sao kê 15.11)"},
  {"amount": 22004633, "type": "income",  "account": "VCB Visa Signature", "category": "Internal Transfer", "note": "Nhận thanh toán từ Vcb Salad (sao kê 15.11)"}
]'
```

> **Lưu ý:** Nếu nguồn tiền trả `VCB Visa Signature` xuất phát từ `VPBank` (hoặc Hũ `Vpbank Premier`), chuyển về `Vcb Salad` trước (`Internal Transfer`) rồi mới trả vào `VCB Visa Signature` để khớp sao kê ngân hàng.

### Bước 3 — Phân phối sang `Vcb Digi` (nuôi Service Monthly) hoặc Hũ Sinh Lời
- **Chuyển sang `Vcb Digi`** để giữ chỗ trả `YouTube` / `iCloud` / `Google One`:
```bash
python3 scripts/neon_cli.py submit-batch --json '[
  {"amount": 607456, "type": "expense", "account": "Vcb Salad", "category": "Internal Transfer", "note": "Chuyển Vcb Salad -> Vcb Digi (holding paid service)"},
  {"amount": 607456, "type": "income",  "account": "Vcb Digi",  "category": "Internal Transfer", "note": "Từ Vcb Salad chuyển sang (holding paid service)"}
]'
```
- **Chuyển sang `VPBank` / `Vpbank Premier`** (tối ưu lãi suất sinh lời): thực hiện cặp `Internal Transfer` tương tự.

---

## 3. Checklist Sau Khi Ghi
1. Kiểm tra số dư `Vcb Salad` và hạn mức `VCB Visa Signature`:
   ```bash
   python3 scripts/neon_cli.py balances
   ```
2. Luôn in kèm UUID `id` trả về từ Live DB (Turso) để xác nhận đã ghi thật.
