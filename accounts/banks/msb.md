---
account_id: "c8b34479-d085-4144-a473-f6978ea89a65"
account_name: "MSB"
type: "bank"
account_number: "04201012971663"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783247761/msb.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["MSB Saving"]
linked_credit_cards: ["MSB Online - Rei", "MSB mDigi - Rei"]
---

# 🏦 MSB (`04201012971663`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "MSB" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **MSB** |
| **Số tài khoản (Account No.)** | `04201012971663` |
| **Số dư riêng (`Own Balance`)** | **-4.014 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **10.005.352 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | [[accounts/yield-pockets/msb-saving\|🌱 MSB Saving]] |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `MSB (04201012971663)` chờ trích nợ thẻ MSB. Lưu ý: [[accounts/yield-pockets/msb-saving|MSB Saving]] cần rút về `MSB` trước khi chuyển ra ngoài.
- ⚠️ **Quy tắc Bắt Buộc với Hũ Sinh Lời ([[accounts/yield-pockets/msb-saving|🌱 MSB Saving]]):**
  - Hũ sinh lời **KHÔNG THỂ** chuyển khoản trực tiếp ra ngoài hoặc cho người khác vay.
  - Khi ra lệnh chi tiêu / chuyển khoản từ [[accounts/yield-pockets/msb-saving|🌱 MSB Saving]], hệ thống (`submit_agent_txn`) tự động rút về [[accounts/banks/msb|🏦 MSB]] trước rồi mới chuyển đi từ TK gốc.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/msb-online-rei|💳 MSB Online - Rei]]
- [[accounts/cards/msb-mdigi-rei|💳 MSB mDigi - Rei]]
