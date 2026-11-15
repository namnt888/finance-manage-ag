# 🗺️ Master Cheat Sheet: Hệ Thống Ngân Hàng, Hũ Sinh Lời & Định Tuyến Batch Transfer

> 🔗 **Đi tới nhanh:** [[dashboards/00-Command-Center|🏠 00-Command-Center Dashboard]] • [[accounts/cards/_INDEX|💳 Danh mục 26 Thẻ Tín Dụng]] • [[batches/templates/_TEMPLATE_SCHEMAS|📐 Schema Batch Excel (MBB / VIB)]]

---

## 1. Bảng Cheat Sheet Tổng Hợp (Bank ⇄ Hũ Sinh Lời ⇄ Thẻ Liên Kết ⇄ Batch Transfer)

| Ngân hàng Gốc (File riêng) | Số TK | Số dư riêng (`Own`) | Tổng khả dụng (`Consolidated`) | Hũ Sinh Lời Liên Kết | Thẻ Tín Dụng Liên Kết (Backlinks) | Cơ chế Batch Transfer |
| :--- | :--- | ---: | ---: | :--- | :--- | :--- |
| [[accounts/banks/cake\|🏦 Cake]] | `—` | 14.177.274 đ | **14.177.274 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/mbb-bank\|🏦 MBB Bank]] | `005779999` | 2.052.689 đ | **2.052.689 đ** | — | [[accounts/cards/mbb-jcb-ultimate\|MBB JCB Ultimate]], [[accounts/cards/mbb-visa-modern-youth\|MBB Visa Modern Youth]] | `SOURCE_BATCH_BANK` |
| [[accounts/banks/msb\|🏦 MSB]] | `04201012971663` | -4.014 đ | **10.005.352 đ** | [[accounts/yield-pockets/msb-saving\|MSB Saving]] | [[accounts/cards/msb-visa-online\|MSB Visa Online]], [[accounts/cards/msb-mastercard-mdigi\|MSB Mastercard mDigi]] | `LINKED_BANK_WAIT_DEBIT` |
| [[accounts/banks/msb-mom\|🏦 MSB Mom]] | `0362790199` | 5.166.000 đ | **5.166.000 đ** | — | [[accounts/cards/msb-visa-online-mom\|MSB Visa Online - Mom]], [[accounts/cards/msb-mdigi-mom\|MSB mDigi - Mom]] | `LINKED_BANK_WAIT_DEBIT` |
| [[accounts/banks/sacombank\|🏦 Sacombank]] | `—` | 7.571.344 đ | **7.571.344 đ** | — | [[accounts/cards/sacombank-visa-platinum-cashback\|Sacombank Visa Platinum Cashback]] | `DIRECT_CARD_PAY` |
| [[accounts/banks/shinhan\|🏦 Shinhan]] | `0389191959` | 4.160.960 đ | **19.804.451 đ** | [[accounts/yield-pockets/shinhan-premier\|Shinhan Premier]] | [[accounts/cards/shinhan-supreme\|Shinhan Supreme]], [[accounts/cards/shinhan-cashback-365\|Shinhan Cashback 365]] | `LINKED_BANK_WAIT_DEBIT` |
| [[accounts/banks/shopcash-techcombank\|🏦 Shopcash Techcombank]] | `—` | 0 đ | **0 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/tpbank\|🏦 TPBank]] | `—` | 11.583.444 đ | **11.583.444 đ** | — | [[accounts/cards/tpbank-evo-visa\|TPBank EVO Visa]] | `DIRECT_CARD_PAY` |
| [[accounts/banks/techcombank\|🏦 Techcombank]] | `—` | 75.178.032 đ | **75.178.032 đ** | — | [[accounts/cards/techcombank-spark\|Techcombank Spark]], [[accounts/cards/techcombank-visa-eco\|Techcombank Visa Eco]] | `LINKED_BANK_WAIT_DEBIT` |
| [[accounts/banks/techcombank-mom\|🏦 Techcombank - Mom]] | `7555667799` | 30.523.183 đ | **30.523.183 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/techcombank-nam\|🏦 Techcombank - Nam]] | `8699869986` | 265.956 đ | **265.956 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/uob\|🏦 Uob]] | `—` | -4.416.354 đ | **-4.416.354 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/vib\|🏦 VIB]] | `322338` | 24.246.548 đ | **24.246.548 đ** | — | [[accounts/cards/vib-max\|Vib Max]], [[accounts/cards/vib-supercard\|VIB SuperCard]], [[accounts/cards/vib-family-link\|VIB Family Link]], [[accounts/cards/vib-financial-free\|VIB Financial Free]], [[accounts/cards/vib-lazcard\|VIB LazCard]] | `LINKED_BANK_WAIT_DEBIT / DIRECT_CARD_PAY` |
| [[accounts/banks/vib-mom\|🏦 VIB mom]] | `383874` | 49.654.603 đ | **49.654.603 đ** | — | [[accounts/cards/vib-super-card-mom\|VIB Super Card - Mom]], [[accounts/cards/vib-family-link-mom\|VIB Family Link - Mom]], [[accounts/cards/vib-cash-back-mom\|VIB Cash Back - Mom]] | `LINKED_BANK_WAIT_DEBIT` |
| [[accounts/banks/vpbank\|🏦 VPBank]] | `8668668899` | 127.418.291 đ | **605.431.558 đ** | [[accounts/yield-pockets/vpbank-premier\|Vpbank Premier]] | [[accounts/cards/vpbank-diamond-world\|VPBank Diamond World]], [[accounts/cards/vpbank-lady\|Vpbank Lady]], [[accounts/cards/vpbank-stepup\|VPBank StepUP]], [[accounts/cards/vpbank-shopee-platinum\|VPBank Shopee Platinum]], [[accounts/cards/vpbank-z-jcb\|VPBank Z JCB]], [[accounts/cards/vpbank-mom\|Vpbank - Mom]] | `LINKED_BANK_WAIT_DEBIT` |
| [[accounts/banks/vcb-digi\|🏦 Vcb Digi]] | `0441000804422` | 1.710.870 đ | **1.710.870 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/vcb-salad\|🏦 Vcb Salad]] | `9389191959` | 23.749.611 đ | **23.749.611 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/vietin\|🏦 Vietin]] | `—` | 67.034.515 đ | **67.034.515 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/volunteer-account\|🏦 Volunteer Account]] | `—` | 285.000 đ | **285.000 đ** | — | — | `STANDARD_BANK` |
| [[accounts/banks/vpbank-debit\|🏦 Vpbank Debit]] | `—` | -1.608.120 đ | **-1.608.120 đ** | — | — | `STANDARD_BANK` |

---

## 2. Quy Tắc Vàng Khi Chuyển Khoản & Chạy Batch (`/batch` & `/submit`)

### A. Quy tắc 1 — Hũ Sinh Lời Không Chuyển Trực Tiếp (`Yield Pocket ➔ Parent Bank ➔ Target`)
- Các tài khoản **Hũ Sinh Lời**:
  - [[accounts/yield-pockets/vpbank-premier|🌱 Vpbank Premier]] ➔ Gắn vào TK gốc [[accounts/banks/vpbank|🏦 VPBank (8668668899)]]
  - [[accounts/yield-pockets/msb-saving|🌱 MSB Saving]] ➔ Gắn vào TK gốc [[accounts/banks/msb|🏦 MSB (04201012971663)]]
  - [[accounts/yield-pockets/shinhan-premier|🌱 Shinhan Premier]] ➔ Gắn vào TK gốc [[accounts/banks/shinhan|🏦 Shinhan (0389191959)]]
- **Cơ chế tự động:** Bất kỳ lệnh `expense` / `lent` nào chỉ định nguồn tiền từ Hũ Sinh Lời đều được hàm `public.submit_agent_txn` tự động rút về TK gốc trước rồi mới chuyển đi từ TK gốc.

### B. Quy tắc 2 — Phân Biệt 2 Nhóm Thanh Toán Thẻ Qua Batch (`/batch`)
1. **Nhóm `LINKED_BANK_WAIT_DEBIT` (Chuyển về TK Bank Gốc chờ trích nợ tự động):**
   - Áp dụng cho: [[accounts/banks/vpbank|VPBank]], [[accounts/banks/shinhan|Shinhan]], [[accounts/banks/msb|MSB]], [[accounts/banks/msb-mom|MSB Mom]], [[accounts/banks/vib-mom|VIB mom]], [[accounts/banks/techcombank|Techcombank]].
   - Khi chạy Batch từ [[accounts/banks/mbb-bank|MBB Bank]] hoặc [[accounts/banks/vib|VIB]], tiền được chuyển vào **Số tài khoản thanh toán của Bank đó**, trạng thái giữ ở `pending_auto_debit` cho tới ngày trích nợ thẻ mới tất toán vào thẻ tín dụng.
2. **Nhóm `DIRECT_CARD_PAY` (Trả thẳng vào Số Thẻ / TK Thẻ):**
   - Áp dụng cho: [[accounts/banks/sacombank|Sacombank]] ([[accounts/cards/sacombank-visa-platinum-cashback|Sacombank Visa Platinum Cashback]]), [[accounts/banks/tpbank|TPBank]] ([[accounts/cards/tpbank-evo-visa|TPBank EVO Visa]]).
   - Khi chạy Batch, tiền nạp thẳng vào thẻ tín dụng và khôi phục hạn mức ngay lập tức.
