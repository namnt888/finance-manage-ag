---
account_id: "4c029c6e-9185-4618-ae48-3b82cf13ad15"
account_name: "MBB Bank"
type: "bank"
account_number: "005779999"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781506644/mbb.png"
batch_routing_mode: "SOURCE_BATCH_BANK"
child_yield_pockets: []
linked_credit_cards: ["Mbb JCB Platinum", "Mbb JCB Ultimate"]
---

# 🏦 MBB Bank (`005779999`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "MBB Bank" });
```
