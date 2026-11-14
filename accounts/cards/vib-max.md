---
account_id: "17df3cd5-a04d-4a38-8337-1ec72775cd4e"
name: "Vib Max"
type: "credit_card"
is_active: true
credit_limit: 400000000
effective_shared_limit: 400000000
family_parent_id: null
family_parent_name: null
billing_day: 27
payment_due_day: 22
account_number: "322338"
receiver_name: null
linked_bank_name: "VIB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: null
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 Vib Max

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `400,000,000 VND` (Hạn mức độc lập)
- **Ngày chốt sao kê (`billing_day`):** `27`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **VIB** (`322338`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `online_shopping`**: Rate `10%` | Max Budget: `1500000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `food_drink`**: Rate `10%` | Max Budget: `1500000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `shopping`**: Rate `10%` | Max Budget: `1500000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`
- **Category `entertainment`**: Rate `10%` | Max Budget: `1500000` | Min Spend: `0` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
