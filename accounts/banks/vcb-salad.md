---
account_id: "e220a018-2ef4-4b89-b451-6bac2dc8a473"
account_name: "Vcb Salad"
type: "bank"
account_number: "9389191959"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780743624/Icon-Vietcombank_r9prpf.webp"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["VCB Visa Signature"]
---

# 🏦 Vcb Salad (`9389191959`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vcb Salad" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Vcb Salad** |
| **Số tài khoản (Account No.)** | `9389191959` |
| **Số dư riêng (`Own Balance`)** | **23.749.611 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **23.749.611 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `Vcb Salad (9389191959)` thanh toán thẻ VCB Visa Signature.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/vcb-visa-signature|💳 VCB Visa Signature]]
