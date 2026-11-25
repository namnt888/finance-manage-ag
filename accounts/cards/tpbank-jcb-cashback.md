---
account_id: "ddd67737-e332-4bec-8ed8-367ffc4c9299"
name: "Tpbank Jcb Cashback"
type: "credit_card"
is_active: true
credit_limit: 30000000
effective_shared_limit: 30000000
family_parent_id: "e3000000-0000-4000-a000-000000000003"
family_parent_name: "TPBank"
billing_day: 1
payment_due_day: 15
account_number: ""
receiver_name: ""
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "tiered"
min_cycle_spend: 0
global_cap: null
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "pending_verify"
---

# 💳 Tpbank Jcb Cashback

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/cards/_INDEX|💳 Danh Sách Thẻ]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "Tpbank Jcb Cashback" });
```
