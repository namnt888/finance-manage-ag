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
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/article/review-mb-jcb-platinum/"
---

# 💳 Mbb JCB Platinum

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "mbb-jcb-platinum" });
```

---

## 1. Cấu Trúc Hoàn Tiền Shopee & TikTok Shop (RCGV.vn 2026)
- **Tỷ lệ hoàn tiền:** **10%** khi mua hàng hóa tại **Shopee** và **TikTok Shop**.
- **Trần hoàn tổng 2 sàn:** Tối đa **`500.000 đ / kỳ sao kê`**.
- **Điều kiện bắt buộc (áp dụng từ 09/10/2026):**
  1. Doanh số tại **Shopee >= `2.000.000 đ/kỳ`** (Merchant name chứa `SHOPEE`, mua hàng hóa thật, không áp dụng nạp thẻ/hóa đơn/dịch vụ).
  2. Doanh số tại **TikTok Shop >= `2.000.000 đ/kỳ`** (Merchant name chứa `TIKTOK SHOP` và **MCC = `5399`**).
  3. **Chi tiêu ở lĩnh vực khác trong kỳ sao kê >= `2.000.000 đ`** (ngoài Shopee/TikTok Shop; loại trừ MCC `4111, 4131, 4789, 4829, 6011`).
- **Điểm rơi tối ưu:** `2.000.000 đ` Shopee (`200k`) + `3.000.000 đ` TikTok Shop (`300k`) + `2.000.000 đ` chi tiêu khác = Nhận trọn **`500.000 đ/kỳ`**.