---
title: "09 — Volunteer Cashback & Savings Offset Tracker"
tags: [dashboard, volunteer-cashback, savings-offset, installment]
---

# 🤝 09 — Volunteer Cashback & Savings Offset Tracker

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/01-Cards-Cashback-Cap|💳 Cards & Cashback Cap]] • [[dashboards/02-People-Debt-Matrix|🤝 People Debt]] • [[dashboards/06-Accounts-Card-Grid|🗂️ Accounts Card Grid]] • [[dashboards/08-System-Settings|⚙️ System Settings]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/volunteer_cashback.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", code);
await render(dv, app, Notice);
```
