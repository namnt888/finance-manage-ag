---
account_id: "e0000000-0000-0000-0000-000000000102"
name: "Shinhan Cashback 365"
type: "credit_card"
is_active: true
credit_limit: 103200000
effective_shared_limit: 103200000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: null
account_number: "0389191959"
receiver_name: null
linked_bank_name: "Shinhan"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "shinhan_365"
min_cycle_spend: 3000000
global_cap: 400000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 Shinhan Cashback 365

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `103,200,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `Chưa cấu hình`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **Shinhan** (`0389191959`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `supermarket`**: Rate `12%` | Max Budget: `400000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `food_drink`**: Rate `12%` | Max Budget: `400000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `bills`**: Rate `0%` | Max Budget: `0` | Min Spend: `0` | Excluded: `True` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
