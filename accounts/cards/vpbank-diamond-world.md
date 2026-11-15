---
account_id: "d8a9e102-3c1a-471a-bf41-477002000001"
name: "VPBank Diamond World"
type: "credit_card"
is_active: true
credit_limit: 270000000
effective_shared_limit: 270000000
family_parent_id: null
family_parent_name: null
billing_day: 28
payment_due_day: 14
account_number: "8668668899"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "VPBank"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "vpbank_diamond"
min_cycle_spend: 4000000
high_tier_cycle_spend: 30000000
global_cap: 1000000
fx_fee_rate: 0.01
annual_fee: 1199000
annual_fee_waiver_spend: 150000000
rcgv_url: "https://rcgv.vn/vpbank-diamond-world/"
rule_status: "verified_rcgv_2026"
---

# 💳 VPBank Diamond World Mastercard

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vpbank-diamond-world" });
```

---

## 1. Thông Tin Hạn Mức & Ưu Thế Đặc Biệt
- **Hạn mức tín dụng:** `270.000.000 đ` | **Kỳ sao kê:** Ngày `28` | **Hạn thanh toán:** Ngày `14`.
- **Tài khoản liên kết:** `VPBank` (`8668668899` — Kết hợp hũ [VPBank Super Sinh Lời](../yield-pockets/vpbank-premier.md)).
- **Ưu thế phí ngoại tệ:** Chỉ **1.0%** cho giao dịch Online/POS ngoại tệ (rất thấp so với mức 2.9%–3.5% của thẻ phổ thông).
- **Miễn phí thường niên (`1.199.000 đ`):** Khi tổng chi tiêu hợp lệ đạt `>= 150.000.000 đ / 12 tháng` (~12.5tr/tháng).

## 2. Bảng Quyền Lợi Hoàn Tiền Theo 2 Mốc Doanh Số Kỳ Sao Kê (RCGV.vn)
*Điều kiện tối thiểu để được xét hoàn tiền: Tổng chi tiêu kỳ sao kê đạt từ **`4.000.000 đ`** trở lên.*

| Nhóm chi tiêu | Mốc Cao (`>= 30.000.000 đ / kỳ`) | Mốc Thấp (`4.000.000 đ – < 30.000.000 đ / kỳ`) | Ghi chú tối ưu |
|---|---:|---:|---|
| **Ăn uống (Dining)** | **10.0%** | **5.0%** | Quẹt `10.000.000 đ` ở mốc >=30tr là chạm trần `1.000.000 đ` |
| **Thời trang (Fashion)** | **10.0%** | **5.0%** | Chung trần nhóm ưu đãi |
| **Siêu thị (Supermarket)** | **5.0%** | **3.0%** | Kết hợp 5tr Ăn uống (500k) + 10tr Siêu thị (500k) = 1tr |
| **Golf** | **1.0%** | **0.5%** | Chung trần nhóm ưu đãi |
| **Trần hoàn nhóm ưu đãi / kỳ** | **`1.000.000 đ / kỳ`** | **`500.000 đ / kỳ`** | |
| **Các giao dịch hợp lệ khác** | **0.3% (Không giới hạn)** | **0.3% (Không giới hạn)** | Cộng thêm ngoài trần 1 triệu |