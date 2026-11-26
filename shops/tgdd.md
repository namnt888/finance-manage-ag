---
shop_id: "4f80756a-6f6b-499a-915a-0b91c09b08fc"
shop_name: "TGDD"
is_active: true
image_url: ""
---

# 🏪 TGDD

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "shop", name: "TGDD" });
```
