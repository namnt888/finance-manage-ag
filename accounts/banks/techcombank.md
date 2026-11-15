---
account_id: "5cc446b8-4e14-4f57-9c76-42c62c56f51b"
account_name: "Techcombank"
type: "bank"
account_number: "—"
image_url: ""
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Techcombank (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Techcombank" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Techcombank** |
| **Số tài khoản (Account No.)** | `—` |
| **Số dư riêng (`Own Balance`)** | **75.178.032 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **75.178.032 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Thanh toán dư nợ thẻ Techcombank.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- *(Chưa liên kết thẻ tín dụng nào)*
