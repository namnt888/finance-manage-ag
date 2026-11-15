---
account_id: "e72f7b1a-d7ea-4c0b-9d90-90309c03d6fc"
account_name: "VPBank"
type: "bank"
account_number: "8668668899"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781167702/u9fUwltudW3eSwh0RddQsiAzTpXWRtD8TS0TCC3s--NgUej28iWoCikXCrFLd89YgxHX_jyufbt.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["Vpbank Premier"]
linked_credit_cards: ["VPBank Diamond World", "Vpbank Lady"]
---

# 🏦 VPBank (`8668668899`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "VPBank" });
```
