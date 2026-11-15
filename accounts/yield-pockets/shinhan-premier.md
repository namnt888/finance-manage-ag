---
account_id: "e0000000-0000-0000-0000-000000000103"
account_name: "Shinhan Premier"
type: "yield_pocket"
parent_bank: "Shinhan"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: Shinhan Premier

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/shinhan|🏦 Shinhan]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Biến Động Hũ Sinh Lời (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "yield_pocket", name: "Shinhan Premier" });
```

---

## 2. Thông Số & Quy Tắc Định Tuyến 2 Bước (`Yield Pocket ➔ Parent Bank ➔ Target`)
| Chỉ tiêu | Giá trị |
| :--- | :--- |
| **Tên Hũ Sinh Lời** | **Shinhan Premier** |
| **Tài khoản Ngân hàng Gốc** | [[accounts/banks/shinhan\|🏦 Shinhan]] (`0389191959`) |
| **Số dư đang gửi trong Hũ (`own_balance`)** | **15.643.491 đ** |
| **Tổng số dư khả dụng hợp nhất (`available_balance`)** | **19.804.451 đ** |
| **Lãi suất / Cơ chế sinh lời** | Tài khoản sinh lời Shinhan Premier |
| **Chuyển khoản trực tiếp ra ngoài?** | ❌ **KHÔNG ĐƯỢC PHÉP** (Tự động rút về [[accounts/banks/shinhan\|🏦 Shinhan]] trước) |
