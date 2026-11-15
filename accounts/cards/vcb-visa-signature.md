---
account_id: "7543fea2-abf8-421b-8419-cdd5056aa1f6"
name: "VCB Visa Signature"
type: "credit_card"
is_active: true
credit_limit: 150000000
effective_shared_limit: 150000000
family_parent_id: null
family_parent_name: null
billing_day: 20
payment_due_day: 15
account_number: "9389191959"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "Vcb Salad"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "standard"
min_cycle_spend: 0
global_cap: 300000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/article/review-vietcombank-visa-signature-2026/"
---

# 💳 VCB Visa Signature

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vcb-visa-signature" });
```

---

## 1. Cấu Trúc Hoàn Tiền & Quyền Lợi VCB Priority (RCGV.vn 2026)
- **Phí thường niên:** `3.000.000 đ/năm` (**Miễn phí 100%** cho khách hàng **VCB Priority**) + Phòng chờ sân bay không giới hạn lượt.
- **Nhóm 1 — Hoàn 10% Y tế & Giáo dục (Trần `300.000 đ / kỳ sao kê`):**
  - **Mã MCC Giáo dục:** `8211, 8220, 8241, 8249, 8299`.
  - **Mã MCC Y tế / Dược phẩm / Nha khoa / Bệnh viện:** `5047, 5122, 5912, 8011, 8021, 8031, 8041, 8042, 8043, 8049, 8050, 8062, 8071, 8099`.
  - **Điểm chạm trần:** Chi đúng **`3.000.000 đ/kỳ`** vào MCC Y tế / Giáo dục -> nhận tối đa **`300.000 đ/kỳ`**.
- **Nhóm 2 — Hoàn 0.5% Giao dịch khác:** **Không giới hạn** số tiền hoàn tối đa.