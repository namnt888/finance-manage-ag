---
account_id: "e0000000-0000-0000-0000-000000000102"
name: "Shinhan Cashback 365"
type: "credit_card"
is_active: true
credit_limit: 103200000
effective_shared_limit: 103200000
family_parent_id: null
family_parent_name: null
billing_day: 26
payment_due_day: 10
account_number: "0389191959"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "Shinhan"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "shinhan_365"
min_cycle_spend: 0
global_cap: 600000
annual_fee: 1100000
rcgv_url: "https://rcgv.vn/article/review-shinhan-365-cashback/"
rule_status: "verified_rcgv_2026"
---

# 💳 Shinhan 365 Cashback Platinum

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "shinhan-cashback-365" });
```

---

## 1. Thông Tin Hạn Mức & Chu Kỳ Sao Kê
- **Hạn mức gốc (`Shinhan Family Root`):** `103.200.000 đ` (Chia sẻ cùng `Shinhan Supreme`).
- **Vai trò chiến lược:** Thẻ chuyên **Siêu thị / Cửa hàng thực phẩm (`MCC 5411`)** và chi tiêu ngoại tệ.

## 2. Cấu Trúc Hoàn Tiền Chi Tiết (RCGV.vn)

| Nhóm chi tiêu | Tỷ lệ hoàn | Trần hoàn / kỳ sao kê | Điểm chạm trần (Max-out Spend) | Mã MCC & Lưu ý |
|---|---:|---:|---:|---|
| **Siêu thị / Thực phẩm (Cơ bản)** | **10%** | **`400.000 đ/kỳ`** | Chi đúng `4.000.000 đ` siêu thị | Phải ra đúng **MCC `5411`** (Grocery/Supermarket) |
| **Siêu thị / Thực phẩm (+ Gói Shinhan Be-SAFE)** | **12%** | **`400.000 đ/kỳ`** | Chi đúng `3.333.333 đ` siêu thị | Áp dụng khi tham gia combo bảo hiểm Shinhan Be-SAFE |
| **Giao dịch Quốc tế / Ngoại tệ** | **3%** | **`200.000 đ/kỳ`** | Chi khoảng `6.666.667 đ` ngoại tệ | Lưu ý đối chiếu phí chuyển đổi ngoại tệ |
| **Giao dịch hợp lệ khác (Lớp nền)** | **0.4%** | **Không giới hạn** | — | Áp dụng cho mọi giao dịch hợp lệ ngoài nhóm trên |

## 3. Lưu Ý Quan Trọng Khi Quẹt (`Card Advisor`)
- **Chỉ ưu tiên số 1 cho Siêu thị (`MCC 5411`)** đến khi đạt `4.000.000 đ/kỳ` (nhận đủ `400.000 đ`).
- Cẩn trọng với siêu thị nằm trong TTTM hoặc mua thực phẩm trên Shopee/Lazada/GrabMart vì thường không ra MCC `5411`.