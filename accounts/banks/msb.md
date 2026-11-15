---
account_id: "c8b34479-d085-4144-a473-f6978ea89a65"
account_name: "MSB"
type: "bank"
account_number: "04201012971663"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783247761/msb.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["MSB Saving"]
linked_credit_cards: ["MSB Online - Rei", "MSB mDigi - Rei"]
---

# 🏦 MSB (`04201012971663`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "MSB" });
```
