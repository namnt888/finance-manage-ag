---
account_id: "ed7f2ca3-9c3d-4a43-96b3-76eff66813af"
account_name: "Vpbank Debit"
type: "bank"
account_number: "—"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781166665/images_u8bk4n.jpg"
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Vpbank Debit (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vpbank Debit" });
```
