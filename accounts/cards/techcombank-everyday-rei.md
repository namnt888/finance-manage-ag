---
account_id: "f17d8ce4-4695-435d-ac4d-cf904020a3f2"
name: "Techcombank Everyday #Rei"
type: "credit_card"
is_active: true
credit_limit: 85000000
effective_shared_limit: 85000000
family_parent_id: null
family_parent_name: null
billing_day: 0
payment_due_day: 5
account_number: "8699869986"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "Techcombank - Nam"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "techcom_everyday"
min_cycle_spend: 0
global_cap: 700000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/techcombank-everyday/"
---

# 💳 Techcombank Everyday #Rei

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "techcombank-everyday-rei" });
```

---

## 1. Cơ Chế Hoàn Tiền Techcombank Everyday (#Rei) (RCGV.vn 2026)
- **Nhóm hoàn chính:**
  - **8%** cho chi tiêu **Ngoại tệ / Quốc tế** và đối tác trọng điểm (Lazada, Shopee, Mua sắm).
  - **5%** cho giao dịch **Mua sắm trực tuyến (Online Shopping) / Ăn uống / Siêu thị** theo gói ưu đãi Techcombank Rewards.
- **Trần hoàn theo mốc chi tiêu kỳ sao kê:**
  - Chi tiêu `< 15.000.000 đ/kỳ`: Trần **`500.000 đ/kỳ`**.
  - Chi tiêu `>= 15.000.000 đ/kỳ`: Trần **`700.000 đ/kỳ`**.
- **Phí thường niên:** `599.000 đ/năm` (Miễn phí khi đạt điều kiện chi tiêu hoặc hạng hội viên Techcombank Inspire/Priority).