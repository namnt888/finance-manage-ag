---
account_id: "bf0d2a3b-fd20-4e8a-82fb-5ee46e9f5441"
name: "VIB Super Card"
type: "credit_card"
is_active: true
credit_limit: 0
effective_shared_limit: 400000000
family_parent_id: "17df3cd5-a04d-4a38-8337-1ec72775cd4e"
family_parent_name: "Vib Max"
billing_day: 27
payment_due_day: 22
account_number: "322338"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "VIB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "vib_super_card"
min_cycle_spend: 0
global_cap: 1000000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/vib-super-card-american-express-platinum/"
---

# 💳 VIB Super Card

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vib-super-card" });
```

---

## 1. Cơ Chế Hoàn Tiền Linh Hoạt VIB Super Card Amex (RCGV.vn 2026)
- **Hạn mức dùng chung (`VIB Family`):** `400.000.000 đ` (Chung hạn mức với `VIB Max`, `VIB Online 2in1`, `VIB Travel Elite`).
- **Tỷ lệ hoàn tiền theo danh mục tự chọn:**
  - **Đến 15%:** Cho các danh mục đăng ký trọng tâm (**Ẩm thực, Mua sắm, Du lịch** — đặc biệt mạnh tại hệ thống Golden Gate / nhà hàng chấp nhận Amex).
  - **Đến 10%:** Cho nhóm **Giao dịch trực tuyến (Online)** hoặc **Giao dịch nước ngoài**.
- **Trần hoàn tối đa:** **`1.000.000 đ / kỳ sao kê`**.
- **Phí thường niên:** `999.000 đ/năm` | **Miễn lãi:** Tối đa 55 ngày.