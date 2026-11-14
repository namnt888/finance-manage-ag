---
account_id: "5c1acec6-14bf-4a1b-b07c-cf4c6b763732"
name: "HDBank EzCard #Rei"
type: "credit_card"
is_active: true
credit_limit: 25000000
effective_shared_limit: 25000000
family_parent_id: null
family_parent_name: null
billing_day: null
payment_due_day: 5
account_number: "014704070009500"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "hdb_ezcard"
min_cycle_spend: 0
global_cap: 400000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 HDBank EzCard #Rei

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `25,000,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `Chưa cấu hình`
- **Cơ chế Batch Transfer:** `DIRECT_CARD_PAY` (Trả thẳng vào TK/Thẻ (`014704070009500`))

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `online_shopping`**: Rate `10%` | Max Budget: `400000` | Min Spend: `10000000` | Excluded: `False` | Merchant: `None`
- **Category `food_drink`**: Rate `8%` | Max Budget: `200000` | Min Spend: `10000000` | Excluded: `False` | Merchant: `None`
- **Category `online_shopping`**: Rate `6%` | Max Budget: `200000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `food_drink`**: Rate `4%` | Max Budget: `100000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
