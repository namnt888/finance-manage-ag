---
account_id: "e3000000-0000-4000-a000-000000000003"
account_name: "TPBank"
type: "bank"
account_number: "—"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783248834/d20f367d19efa2135a96fa5b5fe84d87_icon_l8ta6j.png"
batch_routing_mode: "DIRECT_CARD_PAY"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 TPBank (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "TPBank" });
```
