---
account_id: "88b3eb77-3a5a-4ef3-a9eb-66df5b269a30"
account_name: "MSB Saving"
type: "yield_pocket"
parent_bank: "MSB"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: MSB Saving

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/msb|🏦 MSB]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Biến Động Hũ Sinh Lời (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "yield_pocket", name: "MSB Saving" });
```

---

## 2. Thông Số & Quy Tắc Định Tuyến 2 Bước (`Yield Pocket ➔ Parent Bank ➔ Target`)
| Chỉ tiêu | Giá trị |
| :--- | :--- |
| **Tên Hũ Sinh Lời** | **MSB Saving** |
| **Tài khoản Ngân hàng Gốc** | [[accounts/banks/msb\|🏦 MSB]] (`04201012971663`) |
| **Số dư đang gửi trong Hũ (`own_balance`)** | **10.009.366 đ** |
| **Tổng số dư khả dụng hợp nhất (`available_balance`)** | **10.005.352 đ** |
| **Lãi suất / Cơ chế sinh lời** | ~3.8%/năm hũ sinh lời MSB |
| **Chuyển khoản trực tiếp ra ngoài?** | ❌ **KHÔNG ĐƯỢC PHÉP** (Tự động rút về [[accounts/banks/msb\|🏦 MSB]] trước) |
