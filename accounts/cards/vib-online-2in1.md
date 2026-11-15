---
account_id: "1682859b-4b4f-4a1d-81de-03fd0f2b66a4"
name: "VIB Online 2in1"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 400000000
family_parent_id: "17df3cd5-a04d-4a38-8337-1ec72775cd4e"
family_parent_name: "Vib Max"
billing_day: 27
payment_due_day: 22
account_number: "322338"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "VIB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: 600000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/vib-online-plus-2in1/"
---

# 💳 VIB Online 2in1

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vib-online-2in1" });
```

---

## 1. Cơ Chế Hoàn Tiền VIB Online Plus 2in1 (#Rei) (RCGV.vn 2026)
- **Hạn mức dùng chung (`VIB Family`):** `400.000.000 đ`.
- **Nhóm hoàn chính:** Hoàn tiền đến **6%** cho giao dịch **Mua sắm trực tuyến (Online)** trong và ngoài nước (Grab, Shopee, Lazada, dịch vụ trực tuyến), trần hoàn đến **`600.000 đ/kỳ sao kê`**.
- **Phí thường niên:** `599.000 đ/năm` | **Miễn lãi:** 55 ngày.