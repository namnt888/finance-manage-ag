---
account_id: "688bdd49-9e2a-4cf6-9fa5-092dfb067fc1"
name: "Sacombank O2"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 40000000
family_parent_id: "3f990ca4-3b39-42a9-bb22-9cb2b4ebe776"
family_parent_name: "Sacombank Cashback"
billing_day: 7
payment_due_day: 2
account_number: null
receiver_name: null
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/sacombank-visa-platinum-o2/"
---

# 💳 Sacombank O2

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "sacombank-o2" });
```

---

## 1. Cơ Chế Hoàn Tiền Xanh Sacombank Visa Platinum O2 (RCGV.vn 2026)
- **Nhóm mạnh nhất:** Di chuyển xanh (**Xanh SM, Grab, Be**), **Siêu thị**, Mua sắm xanh.
- **Trần hoàn:** Tối đa **`300.000 đ / kỳ sao kê`** theo danh mục đối tác Xanh của Sacombank.
- **Phí thường niên:** `599.000 đ/năm` | **Phí ngoại tệ:** `2.99%` | **Miễn lãi:** Tối đa 55 ngày.