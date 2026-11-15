---
account_id: "772c5eb1-d766-4f00-a259-8e70df2a1314"
name: "MSB mDigi - Rei"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 30000000
family_parent_id: "addd010b-14eb-4043-a72f-1a3df1d31660"
family_parent_name: "MSB Online - Rei"
billing_day: 25
payment_due_day: 9
account_number: "04201012971663"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "MSB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "msb_mdigi"
min_cycle_spend: 0
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/msb-mastercard-mdigi/"
---

# 💳 MSB mDigi - Rei

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "msb-mdigi-rei" });
```

---

## 1. Cơ Chế Hoàn Tiền 20% MSB Mastercard mDigi (RCGV.vn 2026)
- **Tỷ lệ hoàn nổi bật:** **20%** cho nhóm **Ẩm thực, Du lịch, Giải trí (Dịch vụ số), ShopeeFood / Đi chợ online** đúng mã MCC.
- **Trần hoàn tối đa:** **`300.000 đ / kỳ sao kê`** (Chỉ cần chi `1.500.000 đ/kỳ` đúng MCC 20% là chạm trần `300.000 đ`).
- **Phí thường niên:** `399.000 đ/năm` (Chỉ cần chi ~`1.995.000 đ/năm` tương đương `166.000 đ/tháng` là hòa vốn phí thường niên).