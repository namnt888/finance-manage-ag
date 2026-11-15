---
account_id: "4c78467a-f166-4708-89a2-18923b604bfe"
account_name: "Sacombank"
type: "bank"
account_number: "—"
image_url: ""
batch_routing_mode: "DIRECT_CARD_PAY"
child_yield_pockets: []
linked_credit_cards: ["Sacombank Cashback", "Sacombank O2"]
---

# 🏦 Sacombank (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Sacombank" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Sacombank** |
| **Số tài khoản (Account No.)** | `—` |
| **Số dư riêng (`Own Balance`)** | **7.571.344 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **7.571.344 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `DIRECT_CARD_PAY` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Thanh toán trực tiếp số thẻ / TK thẻ Sacombank qua Batch.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/sacombank-cashback|💳 Sacombank Cashback]]
- [[accounts/cards/sacombank-o2|💳 Sacombank O2]]
