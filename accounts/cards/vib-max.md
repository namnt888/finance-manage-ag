---
account_id: "17df3cd5-a04d-4a38-8337-1ec72775cd4e"
name: "Vib Max"
type: "credit_card"
is_active: true
credit_limit: 400000000
effective_shared_limit: 400000000
family_parent_id: null
family_parent_name: null
billing_day: 27
payment_due_day: 22
account_number: "322338"
receiver_name: "NGUYEN THANH NAM"
linked_bank_name: "VIB"
batch_transfer_mode: "LINKED_BANK_WAIT_DEBIT"
cashback_engine_type: "vib_max_elite"
active_package: "Elite"
package_monthly_fee: 333333
package_fee_waiver_spend: 100000000
min_cycle_spend: 0
global_cap: 1500000
rcgv_url: "https://rcgv.vn/article/review-the-tin-dung-vib-max-card-bat-ngo-cua-vib/"
rule_status: "verified_rcgv_2026"
---

# 💳 VIB Max Card (Gói đang đăng ký: **Elite**)

## 📊 Bảng Điều Khiển Hạn Mức & Lịch Sử Giao Dịch (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "vib-max" });
```

---

## 1. Thông Tin Hạn Mức, Gói Hội Viên & Thanh Toán Batch (`/batch`)
- **Hạn mức hiệu lực:** `400.000.000 đ` (Dùng chung nhóm hạn mức thẻ VIB).
- **Kỳ sao kê:** Ngày `27` hàng tháng | **Hạn thanh toán:** Ngày `22`.
- **Tài khoản nhận Batch Transfer:** `322338` (`VIB` — Chờ trích nợ tự động `LINKED_BANK_WAIT_DEBIT`).
- **Gói hội viên đang dùng:** **Gói Elite** (`333.333 đ/tháng` + `5.000 đ/tháng` phí thường niên, thời hạn gói 3 tháng).
  - **Tỷ lệ hoàn danh mục:** **10%** (tối đa **1.500.000 đ/tháng** -> chạm trần khi chi `15.000.000 đ` đúng MCC).
  - **Tỷ lệ thực nhận sau phí gói (khi chạm trần 15tr):** `(1.500.000 - 338.333) / 15.000.000 = 7.74%` (`1.161.667 đ` tiền mặt ròng + **2 lượt phòng chờ sân bay miễn phí**).
  - **Hoàn phí hội viên:** Khi tổng chi tiêu đạt **> 100.000.000 đ/tháng**.

## 2. Bảng So Sánh 4 Gói Hội Viên VIB Max Card (RCGV.vn)

| Gói hội viên | Phí gói/tháng | Tỷ lệ hoàn danh mục | Hoàn chi tiêu khác | Trần hoàn/tháng | ĐK hoàn phí gói | Phòng chờ sân bay |
|---|---:|---:|---:|---:|---|---:|
| **Starter** | `0 đ` | `0.5%` | `0.1%` | `500.000 đ` | Miễn phí | 0 |
| **Plus** | `100.000 đ` | `5.0%` | `0.1%` | `700.000 đ` | Chi tiêu > 30 triệu/tháng | +1 lượt / 30tr ngoại tệ |
| **Pro** | `166.666 đ` | `8.0%` | `0.1%` | `1.000.000 đ` | Chi tiêu > 50 triệu/tháng | +1 lượt / 30tr ngoại tệ |
| **Elite (Đang dùng)** | **`333.333 đ`** | **`10.0%`** | **`0.1%`** | **`1.500.000 đ`** | **Chi tiêu > 100 triệu/tháng** | **2 lượt miễn phí** (+1/30tr ngoại tệ) |

## 3. Danh Mục & Mã MCC Hợp Lệ Nhận 10% (Gói Elite)

| Nhóm ngành | Tỷ lệ hoàn | Mã MCC hợp lệ / Điều kiện |
|---|---:|---|
| **Ẩm thực (Dining)** | **10%** | `5811, 5812, 5813, 5814, 5966, 5967, 5968, 5969, 7311` (Nhà hàng, quán ăn, cafe) |
| **Mua sắm (Shopping)** | **10%** | `7296, 7251, 5999, 5998, 5997, 5996, 5995, 5994, 5993, 5992, 5977, 5950, 5949, 5948, 5947, 5946, 5945, 5944, 5943, 5942, 5941, 5940, 5937, 5935, 5933, 5699, 5698, 5697, 5691, 5681, 5661, 5655, 5651, 5641, 5631, 5621, 5611, 5331, 5311, 5310, 5309, 5301, 5300, 5298, 5296, 5262, 5200, 5193, 5192, 5139, 5137, 5131, 5111, 5099, 5094, 5021, 0046` |
| **Du lịch (Travel)** | **10%** | Đặt vé máy bay, khách sạn, đại lý du lịch (`7011`, `4511`, `4722`, dải `3000–3998`, `0010`, `0070`) |
| **Giải trí (Entertainment)** | **10%** | Rạp chiếu phim, karaoke, khu vui chơi: `5815, 5816, 7829, 7832, 7841, 7911, 7922, 7929, 7932, 7933, 7941, 7991, 7992, 7993, 7994, 7996, 7997, 7998, 7999` |
| **Giao dịch trực tuyến (Online)** | **10%** | Mọi giao dịch E-commerce / Online **NGOẠI TRỪ** các MCC loại trừ: `6300` (Bảo hiểm), `7399`, `4181`, `7311`, `4900` (Điện nước/tiện ích), `5969` |
| **Chi tiêu hợp lệ khác** | **0.1%** | Ngoài danh mục trên |