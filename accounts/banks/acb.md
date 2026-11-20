---
account_id: "672c1ad8-a1fd-4e71-8a2b-5c1460ac7628"
account_name: "ACB"
type: "bank"
account_number: "—"
image_url: ""
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 ACB (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "ACB" });
```
