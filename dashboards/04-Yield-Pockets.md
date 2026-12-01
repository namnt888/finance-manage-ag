---
title: "04 — Yield Pockets"
tags: [dashboard, yield]
---

# Hũ sinh lời

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/yield_overview.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", code);
await render(dv, app);
```
