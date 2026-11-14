---
account_id: "435a79c3-7476-4789-acbc-284cbfd4e55b"
name: "Shinhan Supreme"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 103200000
family_parent_id: "e0000000-0000-0000-0000-000000000102"
family_parent_name: "Shinhan Cashback 365"
billing_day: 26
payment_due_day: 10
account_number: "0389191959"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "Shinhan"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "shinhan_supreme"
min_cycle_spend: 3000000
global_cap: 1000000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "skeleton_prefilled_from_db"
---

# 💳 Shinhan Supreme

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `103,200,000 VND` (Dùng chung hạn mức với thẻ mẹ **Shinhan Cashback 365**)
- **Ngày chốt sao kê (`billing_day`):** `26`
- **Cơ chế Batch Transfer:** `LINKED_BANK_WAIT_DEBIT` (Chuyển vào TK ngân hàng liên kết **Shinhan** (`0389191959`) chờ auto-debit)

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- **Category `education`**: Rate `12%` | Max Budget: `1000000` | Min Spend: `15000000` | Excluded: `False` | Merchant: `None`
- **Category `entertainment`**: Rate `12%` | Max Budget: `1000000` | Min Spend: `15000000` | Excluded: `False` | Merchant: `None`
- **Category `online_shopping`**: Rate `12%` | Max Budget: `1000000` | Min Spend: `15000000` | Excluded: `False` | Merchant: `None`
- **Category `health`**: Rate `6%` | Max Budget: `1000000` | Min Spend: `15000000` | Excluded: `False` | Merchant: `None`
- **Category `insurance`**: Rate `6%` | Max Budget: `1000000` | Min Spend: `15000000` | Excluded: `False` | Merchant: `None`

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
