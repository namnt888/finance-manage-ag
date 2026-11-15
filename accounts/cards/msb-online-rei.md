---
account_id: "addd010b-14eb-4043-a72f-1a3df1d31660"
name: "MSB Online - Rei"
type: "credit_card"
is_active: true
credit_limit: 30000000
effective_shared_limit: 30000000
family_parent_id: null
family_parent_name: null
billing_day: 25
payment_due_day: 9
account_number: "04201012971663"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "MSB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "msb_online"
min_cycle_spend: 3000000
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/msb-mastercard-mdigi/"
---

# 💳 MSB Online - Rei

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "msb-online-rei" });
```

---

## 1. Cơ Chế Hoàn Tiền MSB Visa Online (#Rei)
- **Hạn mức dùng chung:** Thuộc nhóm `MSB Family` (`100.000.000 đ` cùng `MSB mDigi - Rei`).
- **Tỷ lệ hoàn tiền:** **10%–20%** cho giao dịch **Mua sắm trực tuyến (Online Shopping / TMĐT)** khi đạt điều kiện chi tiêu tối thiểu `3.000.000 đ/kỳ`.
- **Trần hoàn tối đa:** **`300.000 đ / kỳ sao kê`**.