---
account_id: "7e8ae130-ec82-4336-97c3-1d0190833afe"
account_name: "VIB mom"
type: "bank"
account_number: "383874"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780746728/FgCxU9XrRnfxTmZ9J5mcAPFYfghbg_dEeiRZD3NdBMLC319ARXIxCll9UMTwnwlRjZnrIrS9HWWitrXPTCVEqeE_a86e1q.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["VIB Online 2in1 - Mom"]
---

# 🏦 VIB mom (`383874`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "VIB mom" });
```
