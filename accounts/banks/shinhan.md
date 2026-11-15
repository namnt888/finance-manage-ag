---
account_id: "e0000000-0000-0000-0000-000000000101"
account_name: "Shinhan"
type: "bank"
account_number: "0389191959"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781330568/images_jeqbj3.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["Shinhan Premier"]
linked_credit_cards: ["Shinhan Cashback 365", "Shinhan Supreme"]
---

# 🏦 Shinhan (`0389191959`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Shinhan" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Shinhan** |
| **Số tài khoản (Account No.)** | `0389191959` |
| **Số dư riêng (`Own Balance`)** | **4.160.960 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **19.804.451 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | [[accounts/yield-pockets/shinhan-premier\|🌱 Shinhan Premier]] |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `Shinhan (0389191959)` chờ trích nợ thẻ Shinhan Supreme / 365. Lưu ý: [[accounts/yield-pockets/shinhan-premier|Shinhan Premier]] phải rút về `Shinhan` trước khi chuyển ra ngoài.
- ⚠️ **Quy tắc Bắt Buộc với Hũ Sinh Lời ([[accounts/yield-pockets/shinhan-premier|🌱 Shinhan Premier]]):**
  - Hũ sinh lời **KHÔNG THỂ** chuyển khoản trực tiếp ra ngoài hoặc cho người khác vay.
  - Khi ra lệnh chi tiêu / chuyển khoản từ [[accounts/yield-pockets/shinhan-premier|🌱 Shinhan Premier]], hệ thống (`submit_agent_txn`) tự động rút về [[accounts/banks/shinhan|🏦 Shinhan]] trước rồi mới chuyển đi từ TK gốc.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/shinhan-cashback-365|💳 Shinhan Cashback 365]]
- [[accounts/cards/shinhan-supreme|💳 Shinhan Supreme]]
