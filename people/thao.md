---
person_id: "d8bb0ad9-9be0-41bf-b9ec-40c696fde84a"
person_name: "Thảo"
person_label: "Thảo"
image_url: ""
sheet_url: ""
repay_account_name: "VPBank"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Thảo (`Thảo`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Thảo" });
```
