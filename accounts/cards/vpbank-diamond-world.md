---
account_id: "d8a9e102-3c1a-471a-bf41-477002000001"
name: "VPBank Diamond World"
type: "credit_card"
is_active: true
credit_limit: 270000000
effective_shared_limit: 270000000
family_parent_id: null
family_parent_name: null
billing_day: 28
payment_due_day: 14
account_number: "8668668899"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "VPBank"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "vpbank_diamond"
min_cycle_spend: 4000000
global_cap: null
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 VPBank Diamond World

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `270,000,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `28`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **VPBank** (`8668668899`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `food_drink`**: Rate `10%` | Max Budget: `1000000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `fashion`**: Rate `10%` | Max Budget: `1000000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `supermarket`**: Rate `5%` | Max Budget: `1000000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `golf`**: Rate `1%` | Max Budget: `1000000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `ALL`**: Rate `0.3%` | Max Budget: `None` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `bills`**: Rate `0%` | Max Budget: `None` | Min Spend: `0` | Excluded: `True` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
