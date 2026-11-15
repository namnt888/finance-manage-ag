---
account_id: "e0000000-0000-0000-0000-000000000101"
account_name: "Shinhan"
type: "bank"
account_number: "0389191959"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["Shinhan Premier"]
linked_credit_cards: ["Shinhan Supreme", "Shinhan Cashback 365"]
---

# 🏦 Shinhan (`0389191959`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[batches/_INDEX|📦 Lịch sử Batch Transfer]]

## 1. Thông Tin Tài Khoản & Số Dư Thực Tế
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **Shinhan** |
| **Số tài khoản (Account No.)** | `0389191959` |
| **Số dư riêng (Own Balance)** | **4.160.960 đ** |
| **Số dư khả dụng gộp (Consolidated Available)** | **19.804.451 đ** |
| **Hũ Sinh Lời Liên Kết (Yield Pocket)** | [[accounts/yield-pockets/shinhan-premier|Shinhan Premier]] |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 2. Quy Tắc Luồng Tiền & Batch Transfer
- **Mô tả luồng tiền:** Chuyển vào TK `Shinhan (0389191959)` chờ trích nợ thẻ Shinhan Supreme / 365. Lưu ý: [[accounts/yield-pockets/shinhan-premier|Shinhan Premier]] phải rút về `Shinhan` trước khi chuyển ra ngoài.
- ⚠️ **Quy tắc Bắt Buộc với Hũ Sinh Lời ([[accounts/yield-pockets/shinhan-premier|Shinhan Premier]]):**
  - Hũ sinh lời **KHÔNG THỂ** chuyển khoản trực tiếp ra ngoài hoặc cho người khác vay.
  - Khi ra lệnh chi tiêu / chuyển khoản từ [[accounts/yield-pockets/shinhan-premier|Shinhan Premier]], hệ thống (`submit_agent_txn`) tự động tạo **2 bước (3 bút toán)**:
    1. **Bước 1 (Rút hũ về TK gốc):** Ghi nhận `expense` trên [[accounts/yield-pockets/shinhan-premier|Shinhan Premier]] và `income` đối ứng trên [[accounts/banks/shinhan|Shinhan]].
    2. **Bước 2 (Chuyển từ TK gốc đi tiếp):** Ghi nhận giao dịch chi tiêu / cho vay trên chính TK gốc [[accounts/banks/shinhan|Shinhan]].

## 3. Danh Sách Thẻ Tín Dụng Liên Kết (Backlinks)
- 💳 [[accounts/cards/shinhan-supreme|Shinhan Supreme]]
- 💳 [[accounts/cards/shinhan-cashback-365|Shinhan Cashback 365]]
