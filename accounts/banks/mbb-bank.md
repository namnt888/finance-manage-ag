---
account_id: "4c029c6e-9185-4618-ae48-3b82cf13ad15"
account_name: "MBB Bank"
type: "bank"
account_number: "005779999"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781506644/mbb.png"
batch_routing_mode: "SOURCE_BATCH_BANK"
child_yield_pockets: []
linked_credit_cards: ["Mbb JCB Platinum", "Mbb JCB Ultimate"]
---

# 🏦 MBB Bank (`005779999`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "MBB Bank" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **MBB Bank** |
| **Số tài khoản (Account No.)** | `005779999` |
| **Số dư riêng (`Own Balance`)** | **2.052.689 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **2.052.689 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `SOURCE_BATCH_BANK` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Ngân hàng nguồn chạy Batch Excel `batches/templates/mbb.xlsx` + thanh toán thẻ MBB.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/mbb-jcb-platinum|💳 Mbb JCB Platinum]]
- [[accounts/cards/mbb-jcb-ultimate|💳 Mbb JCB Ultimate]]
