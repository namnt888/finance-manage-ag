---
account_id: "861aa9be-3d4d-4c2a-b40a-af4dfea1684f"
account_name: "Techcombank - Nam"
type: "bank"
account_number: "8699869986"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781013358/images_xtve2i.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["Techcombank Everyday #Rei"]
---

# 🏦 Techcombank - Nam (`8699869986`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Techcombank - Nam" });
```
