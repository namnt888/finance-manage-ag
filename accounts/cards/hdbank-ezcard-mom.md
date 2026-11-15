---
account_id: "c1be0f0b-ec11-4ce7-852c-51e878241374"
name: "HDBank EzCard #mom"
type: "credit_card"
is_active: true
credit_limit: 30000000
effective_shared_limit: 30000000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: 5
account_number: null
receiver_name: null
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "hdb_ezcard"
min_cycle_spend: 0
global_cap: 400000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/hdbank-jcb-ultimate/"
---

# 💳 HDBank EzCard #mom

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "hdbank-ezcard-mom" });
```

---

## 1. Cơ Chế Hoàn Tiền HDBank EzCard (#Mom)
- **Hạn mức tín dụng:** `70.000.000 đ` | **Kỳ sao kê:** Ngày `20` | **Hạn thanh toán:** Ngày `10`.
- **Bảng Tỷ Lệ Hoàn Theo Mốc Doanh Số Kỳ Sao Kê:**
  - **Mốc `< 10.000.000 đ/kỳ`:** Hoàn **6%** Online Shopping, **4%** Ẩm thực (`food_drink`), trần **`200.000 đ/kỳ`**.
  - **Mốc `>= 10.000.000 đ/kỳ`:** Hoàn **10%** Online Shopping, **8%** Ẩm thực (`food_drink`), trần **`400.000 đ/kỳ`**.