---
account_id: "197ee58b-0e39-4da3-8192-951924fc1771"
account_name: "MSB Mom"
type: "bank"
account_number: "0362790199"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783247761/msb.png"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["MSB Online - Mom", "MSB mDigi - Mom"]
---

# 🏦 MSB Mom (`0362790199`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]

## 1. Bảng Điều Khiển Số Dư & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "MSB Mom" });
```

---

## 2. Thông Tin Định Tuyến & Liên Kết Hệ Sinh Thái (Backlinks)
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **MSB Mom** |
| **Số tài khoản (Account No.)** | `0362790199` |
| **Số dư riêng (`Own Balance`)** | **5.166.000 đ** |
| **Số dư khả dụng gộp (`Consolidated Available`)** | **5.166.000 đ** |
| **Hũ Sinh Lời Liên Kết (`Yield Pocket`)** | *(Không có hũ sinh lời)* |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 3. Quy Tắc Luồng Tiền & Thẻ Tín Dụng Liên Kết
- **Mô tả luồng tiền:** Chuyển vào TK `MSB Mom (0362790199)` chờ trích nợ dàn thẻ MSB của Mom.

### Thẻ Tín Dụng Liên Kết Trích Nợ / Thanh Toán
- [[accounts/cards/msb-online-mom|💳 MSB Online - Mom]]
- [[accounts/cards/msb-mdigi-mom|💳 MSB mDigi - Mom]]
