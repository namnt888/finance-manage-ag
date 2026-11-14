---
account_id: "688bdd49-9e2a-4cf6-9fa5-092dfb067fc1"
name: "Sacombank O2"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 40000000
family_parent_id: "3f990ca4-3b39-42a9-bb22-9cb2b4ebe776"
family_parent_name: "Sacombank Cashback"
billing_day: 7
payment_due_day: 2
account_number: null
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

# 💳 Sacombank O2

## 1. Thông Tin Hạn Mức & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `40,000,000 VND` (Dùng chung hạn mức với thẻ mẹ **Sacombank Cashback**)
- **Ngày chốt sao kê (`billing_day`):** `7`
- **Cơ chế Batch Transfer:** `DIRECT_CARD_PAY` (Trả thẳng vào TK/Thẻ (`Nội bộ`))

## 2. Cấu Hình Cashback Hiện Tại (Pre-filled từ DB cũ)
- *(Chưa có rule trong DB cũ — chờ bổ sung từ link chi tiết thẻ)*

## 3. Chi Tiết Điều Khoản & MCC Từ Ngân Hàng (TODO — Điền sau khi có link)
- **Link điều khoản ngân hàng:** *(Dán link PDF/Web của ngân hàng vào đây)*
- **MCC hợp lệ (Included MCCs):** `[]`
- **MCC loại trừ (Excluded MCCs):** `[]`
- **Ghi chú Edge Cases:** *(Cập nhật sau)*
