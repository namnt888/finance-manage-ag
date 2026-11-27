---
title: "10 — Batch Excel Exports (MBB & VIB Tracker)"
tags: [dashboard, batch, excel, mbb, vib, autopay]
---

# 📦 10 — Batch Excel Exports & Auto-Pay Tracker (MBB · VIB)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/03-Batch-And-Wealth|📦 Batch & Wealth]] • [[dashboards/06-Accounts-Card-Grid|🗂️ Accounts Card Grid]] • [[dashboards/08-System-Settings|⚙️ System Settings]] • [[dashboards/09-Volunteer-Cashback|🤝 Volunteer Cashback]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/batch_excel.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", code);
await render(dv, app, Notice);
```
