---
account_id: "75016de8-693f-4105-bc50-9ff1e8d4e0d7"
account_name: "Techcombank - Mom"
type: "bank"
account_number: "7555667799"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781013358/images_xtve2i.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["Techcombank Everyday Mom", "Techcombank Spark Mom"]
---

# 🏦 Techcombank - Mom (`7555667799`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Techcombank - Mom" });
```
