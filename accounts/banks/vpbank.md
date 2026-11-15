---
account_id: "e72f7b1a-d7ea-4c0b-9d90-90309c03d6fc"
account_name: "VPBank"
type: "bank"
account_number: "8668668899"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: ["Vpbank Premier"]
linked_credit_cards: ["VPBank Diamond World", "Vpbank Lady", "VPBank StepUP", "VPBank Shopee Platinum", "VPBank Z JCB", "Vpbank - Mom"]
---

# 🏦 VPBank (`8668668899`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[batches/_INDEX|📦 Lịch sử Batch Transfer]]

## 1. Thông Tin Tài Khoản & Số Dư Thực Tế
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên tài khoản** | **VPBank** |
| **Số tài khoản (Account No.)** | `8668668899` |
| **Số dư riêng (Own Balance)** | **127.418.291 đ** |
| **Số dư khả dụng gộp (Consolidated Available)** | **605.431.558 đ** |
| **Hũ Sinh Lời Liên Kết (Yield Pocket)** | [[accounts/yield-pockets/vpbank-premier|Vpbank Premier]] |
| **Chế độ Batch Transfer** | `LINKED_BANK_WAIT_DEBIT` |

## 2. Quy Tắc Luồng Tiền & Batch Transfer
- **Mô tả luồng tiền:** Chuyển vào TK `VPBank (8668668899)` chờ trích nợ tự động thẻ VPBank. Lưu ý: Tiền trong [[accounts/yield-pockets/vpbank-premier|Vpbank Premier]] phải rút về TK gốc `VPBank` trước khi chuyển khoản ra ngoài!
- ⚠️ **Quy tắc Bắt Buộc với Hũ Sinh Lời ([[accounts/yield-pockets/vpbank-premier|Vpbank Premier]]):**
  - Hũ sinh lời **KHÔNG THỂ** chuyển khoản trực tiếp ra ngoài hoặc cho người khác vay.
  - Khi ra lệnh chi tiêu / chuyển khoản từ [[accounts/yield-pockets/vpbank-premier|Vpbank Premier]], hệ thống (`submit_agent_txn`) tự động tạo **2 bước (3 bút toán)**:
    1. **Bước 1 (Rút hũ về TK gốc):** Ghi nhận `expense` trên [[accounts/yield-pockets/vpbank-premier|Vpbank Premier]] và `income` đối ứng trên [[accounts/banks/vpbank|VPBank]].
    2. **Bước 2 (Chuyển từ TK gốc đi tiếp):** Ghi nhận giao dịch chi tiêu / cho vay trên chính TK gốc [[accounts/banks/vpbank|VPBank]].

## 3. Danh Sách Thẻ Tín Dụng Liên Kết (Backlinks)
- 💳 [[accounts/cards/vpbank-diamond-world|VPBank Diamond World]]
- 💳 [[accounts/cards/vpbank-lady|Vpbank Lady]]
- 💳 [[accounts/cards/vpbank-stepup|VPBank StepUP]]
- 💳 [[accounts/cards/vpbank-shopee-platinum|VPBank Shopee Platinum]]
- 💳 [[accounts/cards/vpbank-z-jcb|VPBank Z JCB]]
- 💳 [[accounts/cards/vpbank-mom|Vpbank - Mom]]
