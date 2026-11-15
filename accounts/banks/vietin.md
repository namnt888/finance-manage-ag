---
account_id: "1a819524-e7d1-4b79-ab3a-8f0924f1b367"
account_name: "Vietin"
type: "bank"
account_number: "—"
image_url: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTagm8DZfewwBWIpbM72tEQiIbOW77pBZszjkFXC9OBKx_SHuN9BWASLSDr&s=10"
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Vietin (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vietin" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Vietin** |
| **Số tài khoản (Account No.)** | `—` |
| **Số dư riêng (`Own Balance`)** | **67.034.515 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **67.034.515 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `STANDARD_BANK` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Tài khoản thanh toán / chuyển khoản cá nhân.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- *(Chưa liên kết thẻ tín dụng nào)*
