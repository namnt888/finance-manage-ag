---
account_id: "e0000000-0000-0000-0000-000000000101"
account_name: "Shinhan"
type: "bank"
account_number: "0389191959"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781330568/images_jeqbj3.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["Shinhan Premier"]
linked_credit_cards: ["Shinhan Cashback 365", "Shinhan Supreme"]
---

# 🏦 Shinhan (`0389191959`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Shinhan" });
```
