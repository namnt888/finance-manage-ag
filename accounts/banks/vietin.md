---
account_id: "1a819524-e7d1-4b79-ab3a-8f0924f1b367"
account_name: "Vietin"
type: "bank"
account_number: "—"
image_url: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTagm8DZfewwBWIpbM72tEQiIbOW77pBZszjkFXC9OBKx_SHuN9BWASLSDr&s=10"
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Vietin (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vietin" });
```
