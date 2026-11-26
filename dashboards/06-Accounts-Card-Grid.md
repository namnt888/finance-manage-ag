---
title: "06 — Accounts & Cards Overview (Card Grid)"
tags: [dashboard, accounts, cards, family, cashback]
---

# 🗂️ Accounts & Cards Overview (Group by Family)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/01-Cards-Cashback-Cap|💳 Cards & Cashback Cap]] • [[dashboards/02-People-Debt-Matrix|🤝 People Debt]] • [[dashboards/05-Services-Subscriptions|🔁 Services & Cron]] • [[dashboards/09-Volunteer-Cashback|🤝 Volunteer Cashback]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/accounts_cards.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", code);
await render(dv, app, Notice);
```
