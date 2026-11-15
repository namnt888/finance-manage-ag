---
person_id: "2905b832-912c-4af4-a824-9cc57133f4f8"
person_name: "Ashley"
person_label: "Ashley"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783079784/4552937_uzbe3v.png"
sheet_url: "https://docs.google.com/spreadsheets/d/160f2vROaDSfex56bAaACOnLIp0vWRbdSCSSIzlG1dJA/edit?usp=sharing"
repay_account_name: "VIB"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Ashley (`Ashley`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [📊 Sheet](https://docs.google.com/spreadsheets/d/160f2vROaDSfex56bAaACOnLIp0vWRbdSCSSIzlG1dJA/edit?usp=sharing)

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Ashley" });
```
