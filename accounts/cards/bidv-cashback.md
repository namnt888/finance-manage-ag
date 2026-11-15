---
account_id: "34b3cf8f-42c4-4447-9158-eeee614b2dd1"
name: "Bidv Cashback"
type: "credit_card"
is_active: true
credit_limit: 45000000
effective_shared_limit: 45000000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: 4
account_number: "1880352408"
receiver_name: null
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: 600000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/bidv-visa-cashback-360/"
---

# 💳 Bidv Cashback

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "bidv-cashback" });
```

---

## 1. Cơ Chế Hoàn Tiền BIDV Visa Cashback 360 (RCGV.vn 2026)
- **Hạn mức tín dụng:** `100.000.000 đ`.
- **Nhóm chi tiêu mạnh nhất:** **Giáo dục, Siêu thị, Y tế** và giao dịch ngoại tệ (phí ngoại tệ chỉ **1.0% – 2.36%**).
- **Lãi suất thẻ thấp:** Chỉ `15.6% – 16.5%/năm` | **Phí thường niên:** `1.000.000 đ/năm`.