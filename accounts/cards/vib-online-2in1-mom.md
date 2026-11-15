---
account_id: "7b9dff13-b570-40c4-9007-c1dc65f6f848"
name: "VIB Online 2in1 - Mom"
type: "credit_card"
is_active: true
credit_limit: 58000000
effective_shared_limit: 58000000
family_parent_id: null
family_parent_name: null
billing_day: 27
payment_due_day: 22
account_number: "383874"
receiver_name: "NGUYEN THI THAO TRANG"
linked_bank_name: "VIB mom"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: 600000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/vib-online-plus-2in1/"
---

# 💳 VIB Online 2in1 - Mom

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vib-online-2in1-mom" });
```

---

## 1. Cơ Chế Hoàn Tiền VIB Online Plus 2in1 (#Mom) (RCGV.vn 2026)
- **Hạn mức độc lập:** `60.000.000 đ` | **Tài khoản liên kết:** `VIB mom` (`383874`).
- **Nhóm hoàn chính:** Hoàn tiền cho giao dịch **Mua sắm trực tuyến (Online)**, trần **`600.000 đ/kỳ sao kê`**.