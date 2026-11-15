---
account_id: "3f990ca4-3b39-42a9-bb22-9cb2b4ebe776"
name: "Sacombank Cashback"
type: "credit_card"
is_active: true
credit_limit: 40000000
effective_shared_limit: 40000000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: 21
account_number: "060389191959"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: 600000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/article/review-sacombank-visa-platinum-cashback/"
---

# 💳 Sacombank Cashback

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "sacombank-cashback" });
```

---

## 1. Cơ Chế Hoàn Tiền Sacombank Visa Platinum Cashback (RCGV.vn 2026)
- **Trần hoàn tổng cộng:** Tối đa **`600.000 đ / kỳ sao kê`** (tự động hoàn từ ngày 10–15 tháng kế tiếp).
- **Phí thường niên:** `599.000 đ/năm` (Thẻ phụ miễn phí).

| Nhóm giao dịch | Tỷ lệ hoàn | Điểm chạm trần (Max-out) | Lưu ý & Mã MCC loại trừ |
|---|---:|---:|---|
| **Chi tiêu Online (Trong & Ngoài nước)** | **5.0%** | `12.000.000 đ / kỳ` | Không áp dụng MCC hàng không (chỉ tính `0.5%`) |
| **Quẹt POS tại nước ngoài** | **3.0%** | Chung trần `600.000 đ` | Lưu ý phí chuyển đổi ngoại tệ |
| **Giao dịch hợp lệ khác (Gồm Hàng không)** | **0.5%** | Chung trần `600.000 đ` | |
| **MCC Loại trừ hoàn tiền** | **0%** | — | `4900` (Điện nước/tiện ích), `5944` (Vàng/trang sức), `6211, 7800, 7801, 7802, 7995, 9406`, và giao dịch trả bằng VND ở merchant quốc tế (Agoda, Amazon) |