---
account_id: "88b3eb77-3a5a-4ef3-a9eb-66df5b269a30"
account_name: "MSB Saving"
type: "yield_pocket"
parent_bank: "MSB"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: MSB Saving

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/msb|🏦 MSB]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "yield_pocket", name: "MSB Saving" });
```
