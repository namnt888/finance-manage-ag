---
account_id: "e3000000-0000-4000-a000-000000000003"
account_name: "TPBank"
type: "bank"
account_number: "—"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783248834/d20f367d19efa2135a96fa5b5fe84d87_icon_l8ta6j.png"
batch_routing_mode: "DIRECT_CARD_PAY"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 TPBank (`—`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "TPBank" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **TPBank** |
| **Số tài khoản (Account No.)** | `—` |
| **Số dư riêng (`Own Balance`)** | **11.583.444 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **11.583.444 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `DIRECT_CARD_PAY` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Thanh toán dư nợ thẻ TPBank EVO Visa.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- *(Chưa liên kết thẻ tín dụng nào)*
