---
account_id: "d8a9e102-3c1a-471a-bf41-4770020000aa"
name: "Vpbank Lady"
type: "credit_card"
is_active: true
credit_limit: 54000000
effective_shared_limit: 54000000
family_parent_id: null
family_parent_name: null
billing_day: 28
payment_due_day: 14
account_number: "8668668899"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "VPBank"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "vpbank_lady"
min_cycle_spend: 0
high_tier_cycle_spend: 15000000
global_cap: 1000000
fx_fee_rate: 0.035
annual_fee: 599000
annual_fee_waiver_spend: 120000000
rcgv_url: "https://rcgv.vn/vpbank-lady-mastercard/"
rule_status: "verified_rcgv_2026"
---

# 💳 VPBank Lady Mastercard

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vpbank-lady" });
```

---

## 1. Thông Tin Hạn Mức & Chu Kỳ Sao Kê
- **Hạn mức tín dụng:** `54.000.000 đ`.
- **Phí thường niên:** `599.000 đ/năm` (Miễn phí năm tiếp theo khi tổng chi tiêu thẻ chính + phụ đạt `>= 120.000.000 đ/năm` ~ 10tr/tháng).
- **Cơ chế nhận tiền hoàn:** Tiền hoàn ghi nhận vào *Tài khoản hoàn tiền* trên VPBank NEO (cần chủ động bấm chuyển về tài khoản thẻ tín dụng khi đủ hạn mức tối thiểu).

## 2. Bảng Tỷ Lệ Hoàn & Trần Riêng Từng Nhóm Theo Kỳ Sao Kê (RCGV.vn)

| Nhóm chi tiêu | Từ `15.000.000 đ/kỳ` trở lên | Dưới `15.000.000 đ/kỳ` | Chi tiêu tối ưu để chạm trần (Mốc >= 15tr) |
|---|---|---|---|
| **Bảo hiểm (Insurance)** | **15%** (tối đa **`300.000 đ`**) | **7.5%** (tối đa `150.000 đ`) | Quẹt `2.000.000 đ` Bảo hiểm -> nhận `300.000 đ` |
| **Giáo dục (Education)** | **15%** (tối đa **`200.000 đ`**) | **7.5%** (tối đa `100.000 đ`) | Quẹt `1.333.333 đ` Học phí -> nhận `200.000 đ` |
| **Y tế & Làm đẹp (Healthcare / Spa)** | **10%** (tối đa **`300.000 đ`**) | **5.0%** (tối đa `150.000 đ`) | Quẹt `3.000.000 đ` Y tế/Spa -> nhận `300.000 đ` |
| **Siêu thị (Supermarket)** | **5%** (tối đa **`200.000 đ`**) | **2.5%** (tối đa `100.000 đ`) | Quẹt `4.000.000 đ` Siêu thị -> nhận `200.000 đ` |
| **Giao dịch hợp lệ khác** | **0.1%** (Không giới hạn) | **0.1%** (Không giới hạn) | Dùng để gom thêm ~`4.670.000 đ` cho đủ mốc 15tr/kỳ |
| **Tổng trần 4 nhóm chính** | **`1.000.000 đ / kỳ`** | **`500.000 đ / kỳ`** | `10,34tr` đúng nhóm + `4,67tr` khác = `15tr/kỳ` |