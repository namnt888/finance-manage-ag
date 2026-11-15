---
person_id: "aeec512a-9478-4c17-9154-b4fc80f8e02b"
person_name: "Thắm"
person_label: "t"
image_url: ""
sheet_url: ""
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Thắm (`t`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Thắm" });
```
