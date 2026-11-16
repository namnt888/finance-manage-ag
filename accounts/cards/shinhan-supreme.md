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
high_tier_cycle_spend: 15000000
global_cap: 1000000
fx_fee_rate: 0.029
annual_fee: 550000
rcgv_url: "https://rcgv.vn/shinhan-supreme/"
rcgv_detail_url: "https://rcgv.vn/article/shinhan-supreme-2026-phi-uu-dai-diem-thuong/"
rule_status: "verified_rcgv_2026"
---

# 💳 Shinhan Supreme Visa

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "card", name: "Shinhan Supreme" });
```

---

## 1. Thông Tin Hạn Mức & Chu Kỳ Sao Kê
- **Hạn mức dùng chung (`Shinhan Family`):** `103.200.000 đ` (Dùng chung với `Shinhan Cashback 365`).
- **Kỳ sao kê:** Ngày `26` hàng tháng | **Hạn thanh toán:** Ngày `10`.
- **Phí thường niên:** `550.000 đ/năm` | **Phí ngoại tệ:** `2.9%`.

## 2. Trần Điểm Thưởng Đặc Biệt Theo Tổng Chi Tiêu Kỳ Sao Kê

| Tổng chi tiêu hợp lệ trong kỳ sao kê | Trạng thái kích hoạt | Trần điểm thưởng đặc biệt tối đa/kỳ |
|---|---|---:|
| **Dưới 3.000.000 đ** | ❌ Chưa kích hoạt điểm đặc biệt (chỉ tính `0.3%` cơ bản) | `0 điểm` |
| **Từ 3.000.000 đ đến dưới 15.000.000 đ** | ✅ Kích hoạt Mốc 1 | **`300.000 điểm`** |
| **Từ 15.000.000 đ trở lên** | 🔥 Kích hoạt Mốc 2 (Tối ưu nhất) | **`1.000.000 điểm`** |

## 3. Tỷ Lệ Tích Điểm & Danh Sách Mã MCC (RCGV.vn)

| Nhóm chi tiêu                 |   Tỷ lệ tích điểm | Mã MCC hợp lệ                                          | Thương hiệu tiêu biểu (cần đúng MCC)                                      |
| ----------------------------- | ----------------: | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| **Thương mại điện tử**        |           **12%** | `5262`                                                 | Shopee                                                                    |
| **Điện máy & Công nghệ**      |           **12%** | `5732, 5722`                                           | Thế Giới Di Động, CellphoneS, FPT Shop, Apple, Samsung, Nguyễn Kim, Dyson |
| **Giáo dục & Học phí**        |           **12%** | `8211, 8220, 8241, 8244, 8249, 8299`                   | Vinschool, VAS, RMIT, Fulbright, Văn Lang, BUV, VUS, Udemy, Pearson       |
| **Nhà sách**                  |           **12%** | `5942, 5192`                                           | Fahasa, Phương Nam, Cá Chép, NXB Kim Đồng, Google Play Books              |
| **Bệnh viện & Y tế**          |            **6%** | `8011, 8062, 8099`                                     | Vinmec, Việt Pháp, CarePlus, Jio Health, Victoria Healthcare              |
| **Bảo hiểm**                  |            **6%** | `6300, 5960, 6381, 6399`                               | Dai-ichi, Chubb, FWD, Bảo Việt, PVI, PJICO, AIA                           |
| **Subscription định kỳ**      |           **50%** | Netflix, Spotify, ChatGPT                              | Trần riêng: tối đa **`50.000 điểm/kỳ sao kê`**                            |
| **Thưởng tháng sinh nhật**    | **+100.000 điểm** | Chi tiêu hợp lệ >= `3.000.000 đ` trong tháng sinh nhật | Cộng gộp cả thẻ chính và thẻ phụ                                          |
| **Điểm cơ bản (Mọi GD khác)** |          **0.3%** | Tất cả MCC hợp lệ còn lại                              | **Không giới hạn**                                                        |
|                               |                   |                                                        |                                                                           |