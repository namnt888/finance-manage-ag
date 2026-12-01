---
title: "04 — Yield Pockets"
tags: [dashboard, yield]
---

# Hũ sinh lời

[[accounts/yield-pockets/vpbank-premier|Vpbank Premier]] · [[accounts/yield-pockets/msb-saving|MSB Saving]] · [[accounts/yield-pockets/shinhan-premier|Shinhan Premier]]

> Snapshot không phải chứng nhận migration hay đối soát production. Chỉ hiển thị lãi đã gắn `subtype=interest`; thu cũ chưa phân loại được tách riêng.

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/yield_overview.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", code);
await render(dv, app);
```
