---
account_id: "f99ff221-3db4-4219-8b11-baab682317c6"
account_name: "VIB"
type: "bank"
account_number: "322338"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780746728/FgCxU9XrRnfxTmZ9J5mcAPFYfghbg_dEeiRZD3NdBMLC319ARXIxCll9UMTwnwlRjZnrIrS9HWWitrXPTCVEqeE_a86e1q.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT / DIRECT_CARD_PAY"
child_yield_pockets: []
linked_credit_cards: ["VIB Online 2in1", "VIB Super Card", "VIB Travel Elite", "Vib Max"]
---

# 🏦 VIB (`322338`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "VIB" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **VIB** |
| **Số tài khoản (Account No.)** | `322338` |
| **Số dư riêng (`Own Balance`)** | **24.246.548 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **24.246.548 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT / DIRECT_CARD_PAY` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `VIB (322338)` chờ trích nợ hoặc trả thẳng qua Batch Excel `batches/templates/vib.xlsx`.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/vib-online-2in1|💳 VIB Online 2in1]]
- [[accounts/cards/vib-super-card|💳 VIB Super Card]]
- [[accounts/cards/vib-travel-elite|💳 VIB Travel Elite]]
- [[accounts/cards/vib-max|💳 Vib Max]]
