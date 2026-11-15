---
account_id: "06067af4-e4a6-41e2-9e32-1f3111636c04"
name: "Techcombank Everyday Mom"
type: "credit_card"
is_active: true
credit_limit: 44000000
effective_shared_limit: 44000000
family_parent_id: null
family_parent_name: null
billing_day: 0
payment_due_day: 5
account_number: "7555667799"
receiver_name: "NGUYEN THI THAO TRANG"
linked_bank_name: "Techcombank - Mom"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "techcom_everyday"
min_cycle_spend: 0
global_cap: 700000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/techcombank-everyday/"
---

# 💳 Techcombank Everyday Mom

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "techcombank-everyday-mom" });
```

---

## 1. Cơ Chế Hoàn Tiền Techcombank Everyday (#Mom) (RCGV.vn 2026)
- **Hạn mức dùng chung:** `57.000.000 đ` (Chia sẻ cùng `Techcombank Spark Mom`).
- **Tỷ lệ hoàn:** **5% Online Shopping**, **8% Ngoại tệ / Lazada / Mua sắm**.
- **Trần hoàn:** **`500.000 đ/kỳ`** (`< 15tr/kỳ`) hoặc **`700.000 đ/kỳ`** (`>= 15tr/kỳ`).