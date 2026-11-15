---
account_id: "78f12876-d4e8-4748-8083-abc514060929"
name: "ACB Platinum"
type: "credit_card"
is_active: true
credit_limit: 150000000
effective_shared_limit: 150000000
family_parent_id: null
family_parent_name: null
billing_day: 24
payment_due_day: 19
account_number: "77176"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: null
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/acb-visa-platinum/"
---

# 💳 ACB Platinum

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "acb-platinum" });
```

---

## 1. Quyền Lợi ACB Visa Platinum (#Rei) (RCGV.vn 2026)
- **Hạn mức tín dụng:** `50.000.000 đ` | **Miễn lãi tối đa:** `55 ngày`.
- **Ưu thế phí ngoại tệ:** Phí giao dịch ngoại tệ rất thấp chỉ **1.2% – 1.9%** (tối thiểu `10.000 đ`).
- **Cơ chế hoàn tiền / tích điểm:** Tích điểm ACB Rewards / hoàn tiền theo chương trình ưu đãi Mua sắm & Siêu thị định kỳ của ACB.