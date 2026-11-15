---
account_id: "5c1acec6-14bf-4a1b-b07c-cf4c6b763732"
name: "HDBank EzCard #Rei"
type: "credit_card"
is_active: true
credit_limit: 25000000
effective_shared_limit: 25000000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: 5
account_number: "014704070009500"
receiver_name: "NGUYEN THANH NAM"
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

# 💳 HDBank EzCard #Rei

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "hdbank-ezcard-rei" });
```

---

## 1. Cơ Chế Hoàn Tiền HDBank Vietjet / EzCard (#Rei)
- **Hạn mức tín dụng:** `50.000.000 đ` | **Kỳ sao kê:** Ngày `25` | **Hạn thanh toán:** Ngày `15`.
- **Bảng Tỷ Lệ Hoàn Theo Mốc Doanh Số Kỳ Sao Kê:**
  - **Mốc `< 10.000.000 đ/kỳ`:** Hoàn **6%** Online Shopping, **4%** Ẩm thực (`food_drink`), trần **`200.000 đ/kỳ`**.
  - **Mốc `>= 10.000.000 đ/kỳ`:** Hoàn **10%** Online Shopping, **8%** Ẩm thực (`food_drink`), trần **`400.000 đ/kỳ`**.