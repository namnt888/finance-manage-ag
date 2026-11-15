---
account_id: "197ee58b-0e39-4da3-8192-951924fc1771"
account_name: "MSB Mom"
type: "bank"
account_number: "0362790199"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783247761/msb.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["MSB Online - Mom", "MSB mDigi - Mom"]
---

# 🏦 MSB Mom (`0362790199`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "MSB Mom" });
```
