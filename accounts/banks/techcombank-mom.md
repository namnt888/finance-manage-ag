---
account_id: "75016de8-693f-4105-bc50-9ff1e8d4e0d7"
account_name: "Techcombank - Mom"
type: "bank"
account_number: "7555667799"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1781013358/images_xtve2i.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["Techcombank Everyday Mom", "Techcombank Spark Mom"]
---

# 🏦 Techcombank - Mom (`7555667799`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Techcombank - Mom" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Techcombank - Mom** |
| **Số tài khoản (Account No.)** | `7555667799` |
| **Số dư riêng (`Own Balance`)** | **30.523.183 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **30.523.183 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `Techcombank - Mom (7555667799)` chờ trích nợ thẻ Techcombank Everyday Mom.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/techcombank-everyday-mom|💳 Techcombank Everyday Mom]]
- [[accounts/cards/techcombank-spark-mom|💳 Techcombank Spark Mom]]
