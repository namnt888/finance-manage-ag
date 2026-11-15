---
person_id: "164ad372-852a-4bbb-a28c-da54b382ef7b"
person_name: "Test User"
person_label: "Test User"
image_url: ""
sheet_url: "https://docs.google.com/spreadsheets/d/1cUv2shQl3WnLl1VmgpAY59P2ZU2syCYcujXJ5PGiTmk/edit?pli=1&gid=1252164137#gid=1252164137"
repay_account_name: "BATCH_CLEARING"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Test User (`Test User`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [📊 Sheet](https://docs.google.com/spreadsheets/d/1cUv2shQl3WnLl1VmgpAY59P2ZU2syCYcujXJ5PGiTmk/edit?pli=1&gid=1252164137#gid=1252164137)

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Test User" });
```
