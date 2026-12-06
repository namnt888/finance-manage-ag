---
account_id: "9763a219-6169-4860-a98a-02eba2cfdbe0"
account_name: "HDBank"
type: "bank"
account_number: "014704070009500"
image_url: ""
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 HDBank (`014704070009500`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "HDBank" });
```
