---
account_id: "2044ab3d-e848-4ac7-b1df-175c31b856b2"
name: "Mbb JCB Platinum"
type: "credit_card"
is_active: true
credit_limit: 55000000
effective_shared_limit: 55000000
family_parent_id: "7f20a018-2ef4-4b89-b451-6bac2dc8a473"
family_parent_name: "Mbb JCB Ultimate"
billing_day: 9
payment_due_day: 23
account_number: null
receiver_name: null
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "mbb_jcb"
min_cycle_spend: 2000000
global_cap: 500000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 Mbb JCB Platinum

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `55,000,000 VND` (Dùng chung hạn mức với thẻ mẹ **Mbb JCB Ultimate**)
- **Ngày chốt sao kê (`billing_day`):** `9`
- **Cơ chế Batch Transfer:** `DIRECT_CARD_PAY` (Trả thẳng vào TK/Thẻ (`Nội bộ`))

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `online_shopping`**: Rate `10%` | Max Budget: `500000` | Min Spend: `2000000` | Excluded: `False` | Merchant: `TIKTOK`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
