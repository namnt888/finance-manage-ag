---
account_id: "ee53d222-314d-43b6-bb81-7d0086213814"
account_name: "Vpbank Premier"
type: "yield_pocket"
parent_bank: "VPBank"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: Vpbank Premier

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/vpbank|🏦 VPBank]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Biến Động Hũ Sinh Lời (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "yield_pocket", name: "Vpbank Premier" });
```

---

## 2. Thông Số & Quy Tắc Định Tuyến 2 Bước (`Yield Pocket ➔ Parent Bank ➔ Target`)
| Chỉ tiêu | Giá trị |
| :--- | :--- |
| **Tên Hũ Sinh Lời** | **Vpbank Premier** |
| **Tài khoản Ngân hàng Gốc** | [[accounts/banks/vpbank\|🏦 VPBank]] (`8668668899`) |
| **Số dư đang gửi trong Hũ (`own_balance`)** | **478.013.267 đ** |
| **Tổng số dư khả dụng hợp nhất (`available_balance`)** | **605.431.558 đ** |
| **Lãi suất / Cơ chế sinh lời** | ~3.5% - 4.5%/năm theo kỳ hạn ngày |
| **Chuyển khoản trực tiếp ra ngoài?** | ❌ **KHÔNG ĐƯỢC PHÉP** (Tự động rút về [[accounts/banks/vpbank\|🏦 VPBank]] trước) |
