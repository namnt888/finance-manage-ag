---
account_id: "c8b34479-d085-4144-a473-f6978ea89a65"
account_name: "MSB"
type: "bank"
account_number: "04201012971663"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["MSB Saving"]
linked_credit_cards: ["MSB Visa Online", "MSB Mastercard mDigi"]
---

# 🏦 MSB (`04201012971663`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[batches/_INDEX|📦 Lịch sử Batch Transfer]]

## 1. Thông Tin Tài Khoản & Số Dư Thực Tế
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **MSB** |
| **Số tài khoản (Account No.)** | `04201012971663` |
| **Số dư riêng (Own Balance)** | **-4.014 đ** |
| **Số dư khả dụng gộp (Consolidated Available)** | **10.005.352 đ** |
| **Hũ Sinh Lời Liên Kết (Yield Pocket)** | [[accounts/yield-pockets/msb-saving|MSB Saving]] |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 2. Quy Tắc Luồng Tiền & Batch Transfer
- **Mô tả luồng tiền:** Chuyển vào TK `MSB (04201012971663)` chờ trích nợ thẻ MSB. Lưu ý: [[accounts/yield-pockets/msb-saving|MSB Saving]] cần rút về `MSB` trước khi chuyển ra ngoài.
- ⚠️ **Quy tắc Bắt Buộc với Hũ Sinh Lời ([[accounts/yield-pockets/msb-saving|MSB Saving]]):**
  - Hũ sinh lời **KHÔNG THỂ** chuyển khoản trực tiếp ra ngoài hoặc cho người khác vay.
  - Khi ra lệnh chi tiêu / chuyển khoản từ [[accounts/yield-pockets/msb-saving|MSB Saving]], hệ thống (`submit_agent_txn`) tự động tạo **2 bước (3 bút toán)**:
    1. **Bước 1 (Rút hũ về TK gốc):** Ghi nhận `expense` trên [[accounts/yield-pockets/msb-saving|MSB Saving]] và `income` đối ứng trên [[accounts/banks/msb|MSB]].
    2. **Bước 2 (Chuyển từ TK gốc đi tiếp):** Ghi nhận giao dịch chi tiêu / cho vay trên chính TK gốc [[accounts/banks/msb|MSB]].

## 3. Danh Sách Thẻ Tín Dụng Liên Kết (Backlinks)
- 💳 [[accounts/cards/msb-visa-online|MSB Visa Online]]
- 💳 [[accounts/cards/msb-mastercard-mdigi|MSB Mastercard mDigi]]
