---
account_id: "b691e96f-1b24-474e-b578-b5855672a8c7"
name: "MSB Online - Mom"
type: "credit_card"
is_active: true
credit_limit: 48000000
effective_shared_limit: 48000000
family_parent_id: null
family_parent_name: null
billing_day: 25
payment_due_day: 9
account_number: "0362790199"
receiver_name: "NGUYEN THI THAO TRANG"
linked_bank_name: "MSB Mom"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "msb_online"
min_cycle_spend: 3000000
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/msb-mastercard-mdigi/"
---

# 💳 MSB Online - Mom

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "msb-online-mom" });
```

---

## 1. Cơ Chế Hoàn Tiền MSB Visa Online (#Mom)
- **Hạn mức dùng chung:** Thuộc nhóm `MSB Mom Family` (`50.000.000 đ` cùng `MSB mDigi - Mom`).
- **Tỷ lệ hoàn tiền:** **10%–20%** cho giao dịch **Mua sắm trực tuyến (Online Shopping / TMĐT)** khi đạt chi tiêu tối thiểu `3.000.000 đ/kỳ`.
- **Trần hoàn tối đa:** **`300.000 đ / kỳ sao kê`**.