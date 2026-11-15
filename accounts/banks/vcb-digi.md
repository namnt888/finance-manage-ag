---
account_id: "80f93443-44d3-479f-8d35-f94ced10f087"
account_name: "Vcb Digi"
type: "bank"
account_number: "0441000804422"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780741181/vcb-digicard_mqwji5.webp"
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Vcb Digi (`0441000804422`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vcb Digi" });
```
