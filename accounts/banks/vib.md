---
account_id: "f99ff221-3db4-4219-8b11-baab682317c6"
account_name: "VIB"
type: "bank"
account_number: "322338"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780746728/FgCxU9XrRnfxTmZ9J5mcAPFYfghbg_dEeiRZD3NdBMLC319ARXIxCll9UMTwnwlRjZnrIrS9HWWitrXPTCVEqeE_a86e1q.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT / DIRECT_CARD_PAY"
child_yield_pockets: []
linked_credit_cards: ["VIB Online 2in1", "VIB Super Card", "VIB Travel Elite", "Vib Max"]
---

# 🏦 VIB (`322338`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "VIB" });
```
