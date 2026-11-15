---
account_id: "7f20a018-2ef4-4b89-b451-6bac2dc8a473"
name: "Mbb JCB Ultimate"
type: "credit_card"
is_active: true
credit_limit: 55000000
effective_shared_limit: 55000000
family_parent_id: null
family_parent_name: null
billing_day: 8
payment_due_day: 23
account_number: null
receiver_name: null
linked_bank_name: null
batch_transfer_mode: "DIRECT_CARD_PAY"
cashback_engine_type: "standard"
min_cycle_spend: 2000000
global_cap: 800000
fx_fee_rate: null
fx_fee_on_refund: false
rule_status: "verified_rcgv_2026"
rcgv_url: "https://rcgv.vn/mb-jcb-ultimate/"
---

# 💳 Mbb JCB Ultimate

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "mbb-jcb-ultimate" });
```

---

## 1. Điểm Nổi Bật & Quyền Lợi Hoàn Tiền (RCGV.vn 2026)
- **Tỷ lệ hoàn tiền:** **10%** cho 3 lĩnh vực: **Y tế, Giáo dục, Bảo hiểm**.
- **Trần hoàn theo lĩnh vực:** Tối đa **`400.000 đ / lĩnh vực / kỳ sao kê`** (Y tế, Giáo dục, Bảo hiểm tính trần riêng).
- **Trần hoàn tổng cộng:** Tối đa **`800.000 đ / kỳ sao kê`**.
- **Điều kiện kích hoạt hoàn tiền (áp dụng từ 09/10/2026):** Trong kỳ sao kê phải phát sinh **chi tiêu ở lĩnh vực khác từ `2.000.000 đ` trở lên** (ngoài Y tế, Giáo dục, Bảo hiểm).
- **Phí thường niên:** `800.000 đ/năm` (Thẻ phụ miễn phí) | **Tổng phí ngoại tệ:** Chỉ `1.5%` (`0.5%` chuyển đổi + `1.0%` xử lý).

## 2. Công Thức Tối Ưu ("Điểm Rơi" RCGV)
| Hạng mục chi tiêu trong kỳ | Số tiền tối ưu | Tỷ lệ hoàn | Tiền hoàn nhận được |
|---|---:|---:|---:|
| **Lĩnh vực 1 (VD: Bảo hiểm)** | `4.000.000 đ` | **10%** | `400.000 đ` (Max trần nhánh 1) |
| **Lĩnh vực 2 (VD: Y tế / Giáo dục)** | `4.000.000 đ` | **10%** | `400.000 đ` (Max trần nhánh 2) |
| **Chi tiêu lĩnh vực khác (ĐK bắt buộc)** | `>= 2.000.000 đ` | — | Kích hoạt điều kiện nhận `800.000 đ` |
| **Tổng cộng** | **`10.000.000 đ`** | **8.0% ròng** | **`800.000 đ / kỳ`** |