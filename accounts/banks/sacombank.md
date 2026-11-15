---
account_id: "4c78467a-f166-4708-89a2-18923b604bfe"
account_name: "Sacombank"
type: "bank"
account_number: "—"
image_url: ""
batch_routing_mode: "DIRECT_CARD_PAY"
child_yield_pockets: []
linked_credit_cards: ["Sacombank Cashback", "Sacombank O2"]
---

# 🏦 Sacombank (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Sacombank" });
```
