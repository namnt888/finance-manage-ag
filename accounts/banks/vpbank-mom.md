---
account_id: "62e5f593-61c4-4ff9-b40e-8a49641d16bb"
account_name: "Vpbank mom"
type: "bank"
account_number: "0362790199"
image_url: ""
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Vpbank mom (`0362790199`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vpbank mom" });
```
