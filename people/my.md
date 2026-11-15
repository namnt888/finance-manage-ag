---
person_id: "6db46f7d-1e57-475e-ba62-d8ab47a64e05"
person_name: "My"
person_label: "My"
image_url: ""
sheet_url: "https://docs.google.com/spreadsheets/d/1-56IPBtp_DPiThKZYv026uQAKx5X4hAX5rB9zPyR1z4/edit"
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: My (`My`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [📊 Sheet](https://docs.google.com/spreadsheets/d/1-56IPBtp_DPiThKZYv026uQAKx5X4hAX5rB9zPyR1z4/edit)

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "My" });
```
