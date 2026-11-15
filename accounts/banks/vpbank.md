---
account_id: "e72f7b1a-d7ea-4c0b-9d90-90309c03d6fc"
account_name: "VPBank"
type: "bank"
account_number: "8668668899"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781167702/u9fUwltudW3eSwh0RddQsiAzTpXWRtD8TS0TCC3s--NgUej28iWoCikXCrFLd89YgxHX_jyufbt.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["Vpbank Premier"]
linked_credit_cards: ["VPBank Diamond World", "Vpbank Lady"]
---

# 🏦 VPBank (`8668668899`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "VPBank" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **VPBank** |
| **Số tài khoản (Account No.)** | `8668668899` |
| **Số dư riêng (`Own Balance`)** | **127.418.291 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **605.431.558 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | [[accounts/yield-pockets/vpbank-premier\|🌱 Vpbank Premier]] |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `VPBank (8668668899)` chờ trích nợ tự động thẻ VPBank. Lưu ý: Tiền trong [[accounts/yield-pockets/vpbank-premier|Vpbank Premier]] phải rút về TK gốc `VPBank` trước khi chuyển khoản ra ngoài!
- ⚠️ **Quy tắc Bắt Buộc với Hũ Sinh Lời ([[accounts/yield-pockets/vpbank-premier|🌱 Vpbank Premier]]):**
  - Hũ sinh lời **KHÔNG THỂ** chuyển khoản trực tiếp ra ngoài hoặc cho người khác vay.
  - Khi ra lệnh chi tiêu / chuyển khoản từ [[accounts/yield-pockets/vpbank-premier|🌱 Vpbank Premier]], hệ thống (`submit_agent_txn`) tự động rút về [[accounts/banks/vpbank|🏦 VPBank]] trước rồi mới chuyển đi từ TK gốc.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/vpbank-diamond-world|💳 VPBank Diamond World]]
- [[accounts/cards/vpbank-lady|💳 Vpbank Lady]]
