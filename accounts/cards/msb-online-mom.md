---
account_id: "b691e96f-1b24-474e-b578-b5855672a8c7"
name: "MSB Online - Mom"
type: "credit_card"
is_active: true
credit_limit: 48000000
effective_shared_limit: 48000000
family_parent_id: null
family_parent_name: null
billing_day: 25
payment_due_day: 9
account_number: "0362790199"
receiver_name: "NGUYEN THI THAO TRANG"
linked_bank_name: "MSB Mom"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "msb_online"
min_cycle_spend: 3000000
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 MSB Online - Mom

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `48,000,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `25`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **MSB Mom** (`0362790199`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `online_shopping`**: Rate `10%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
