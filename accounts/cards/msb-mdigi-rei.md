---
account_id: "772c5eb1-d766-4f00-a259-8e70df2a1314"
name: "MSB mDigi - Rei"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 30000000
family_parent_id: "addd010b-14eb-4043-a72f-1a3df1d31660"
family_parent_name: "MSB Online - Rei"
billing_day: 25
payment_due_day: 9
account_number: "04201012971663"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "MSB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "msb_mdigi"
min_cycle_spend: 0
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 MSB mDigi - Rei

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `30,000,000 VND` (Dùng chung hạn mức với thẻ mẹ **MSB Online - Rei**)
- **Ngày chốt sao kê (`billing_day`):** `25`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **MSB** (`04201012971663`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `food_drink`**: Rate `20%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `food_drink`**: Rate `20%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `food_drink`**: Rate `20%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
