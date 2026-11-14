---
account_id: "34b3cf8f-42c4-4447-9158-eeee614b2dd1"
name: "Bidv Cashback"
type: "credit_card"
is_active: true
credit_limit: 45000000
effective_shared_limit: 45000000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: 4
account_number: "1880352408"
receiver_name: null
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: null
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 Bidv Cashback

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `45,000,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `Chưa cấu hình`
- **Cơ chế Batch Transfer:** `DIRECT_CARD_PAY` (Trả thẳng vào TK/Thẻ (`1880352408`))

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `online_shopping`**: Rate `6%` | Max Budget: `600000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `ALL`**: Rate `3%` | Max Budget: `300000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
