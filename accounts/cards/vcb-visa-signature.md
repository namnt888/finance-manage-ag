---
account_id: "7543fea2-abf8-421b-8419-cdd5056aa1f6"
name: "VCB Visa Signature"
type: "credit_card"
is_active: true
credit_limit: 150000000
effective_shared_limit: 150000000
family_parent_id: null
family_parent_name: null
billing_day: 20
payment_due_day: 15
account_number: "9389191959"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "Vcb Salad"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: null
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 VCB Visa Signature

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `150,000,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `20`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **Vcb Salad** (`9389191959`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `health`**: Rate `10%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `education`**: Rate `10%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `ALL`**: Rate `0.3%` | Max Budget: `None` | Min Spend: `0` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
