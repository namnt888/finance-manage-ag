---
account_id: "96091af6-67cf-4a95-b6c9-860ab22569d9"
account_name: "Cake"
type: "bank"
account_number: "—"
image_url: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcSpK4I44PHt9kHmQWeIbz0X5AsqiA_pvD46HdBx077Lu4H0jNjVKVDEMvO5&s=10"
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Cake (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Cake" });
```
