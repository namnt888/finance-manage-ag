---
account_id: "776cc8a6-2abe-4aca-aabc-eaae4b8c5eb4"
name: "MSB mDigi - Mom"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 48000000
family_parent_id: "b691e96f-1b24-474e-b578-b5855672a8c7"
family_parent_name: "MSB Online - Mom"
billing_day: 25
payment_due_day: 9
account_number: "0362790199"
receiver_name: null
linked_bank_name: "MSB Mom"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "msb_mdigi"
min_cycle_spend: 0
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/msb-mastercard-mdigi/"
---

# 💳 MSB mDigi - Mom

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "msb-mdigi-mom" });
```

---

## 1. Cơ Chế Hoàn Tiền 20% MSB Mastercard mDigi (#Mom) (RCGV.vn 2026)
- **Tỷ lệ hoàn nổi bật:** **20%** cho nhóm **Ẩm thực, Du lịch, Giải trí (Dịch vụ số), ShopeeFood** đúng mã MCC.
- **Trần hoàn tối đa:** **`300.000 đ / kỳ sao kê`** (Chạm trần ở mức chi `1.500.000 đ/kỳ`).
- **Phí thường niên:** `399.000 đ/năm` | **Tài khoản liên kết:** `MSB Mom` (`0362790199`).