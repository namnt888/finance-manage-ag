---
doc_type: batch_template_schemas
version: 1.0
updated_at: 2026-11-15
---

# Universal Batch Excel Template Registry (`_TEMPLATE_SCHEMAS.md`)

File này định nghĩa cấu trúc (Schema Mapping) cho toàn bộ các file Excel mẫu trong `batches/templates/*.xlsx`.
Khi có thêm **bất kỳ ngân hàng mới nào với cấu trúc file hoàn toàn khác** (khác dòng tiêu đề, khác thứ tự cột, khác sheet danh mục ngân hàng, có sẵn các dòng mẫu cần xóa...), Agent chỉ cần chạy:

```bash
python3 scripts/batch_xlsx.py inspect batches/templates/<new_bank>.xlsx
```

Công cụ `batch_xlsx.py` sẽ tự động:
1. Giải nén cấu trúc XML gốc của file `.xlsx` (`xl/workbook.xml`, `xl/worksheets/sheet*.xml`, `xl/sharedStrings.xml`).
2. Phát hiện dòng Header, tọa độ cột (`A, B, C...`), dòng bắt đầu điền dữ liệu (`start_row`), các dòng sample giả lập cần xóa, và sheet chứa danh sách mã ngân hàng (Dropdown Validation).
3. Khi xuất file (`generate`), `batch_xlsx.py` **clone nguyên bản 100% file `.xlsx` mẫu** (giữ nguyên toàn bộ Font, Border, Cell Style `s="..."`, Merged Cells, Data Validation Dropdown, `customXml`, và Sheet danh mục ngân hàng), chỉ thay thế các dòng dữ liệu trong `sheet1.xml` và cập nhật `sharedStrings.xml`.

---

## 1. MBB (`batches/templates/mbb.xlsx`)

```yaml
bank_type: MBB
template_file: batches/templates/mbb.xlsx
target_sheet_xml: xl/worksheets/sheet1.xml
sheet_name: eMB_BulkPayment
header_row: 2
start_row: 3
clear_existing_data_rows: true
bank_lookup_field: mbb_name
bank_lookup_sheet: xl/worksheets/sheet2.xml
bank_lookup_col: A
columns:
  A:
    field: index
    type: number
    style_id: "3"
    header: "STT (Ord. No.) (1)"
  B:
    field: bank_number
    type: string
    style_id: "3"
    header: "Số tài khoản (Account No.) (2)"
  C:
    field: receiver_name
    type: string
    style_id: "3"
    header: "Tên người thụ hưởng (Beneficiary) (3)"
  D:
    field: mapped_bank_name
    type: string
    style_id: "3"
    header: "Ngân hàng thụ hưởng/Chi nhánh (Beneficiary Bank) (4)"
  E:
    field: amount
    type: number
    style_id: "4"
    header: "Số tiền (Amount) (5)"
  F:
    field: note
    type: string
    style_id: "3"
    header: "Nội dung chuyển khoản (Payment Detail) (6)"
```

---

### MBB Google Sheet projection layout

Google Sheet dùng cho bank batch là projection, có layout độc lập với `.xlsx` upload:

```yaml
sheet_name: eMB_BulkPayment
data_start_row: 3
visible_columns:
  A: spacer
  B: index
  C: bank_number
  D: receiver_name
  E: mapped_bank_name
  F: amount
  G: note
hidden_metadata_columns:
  I: cycle_id
  J: cluster_key
  K: cycle_month
  L: card_account_id
  M: item_id
  N: row_key
```

Cột H giữ làm khe trống giữa bảng ngân hàng và metadata. `BATCH_SYNC` update-in-place theo
`row_key = cycle_id:card_account_id`; legacy row không có metadata được nhận diện một lần bằng
`account_number + memo` rồi gắn metadata mới. Xóa dùng `sheet.deleteRow(...)`, chạy theo thứ tự
giảm dần để dồn dòng bên dưới lên.

## 2. VIB (`batches/templates/vib.xlsx`)

```yaml
bank_type: VIB
template_file: batches/templates/vib.xlsx
target_sheet_xml: xl/worksheets/sheet1.xml
sheet_name: Danh sách chuyển tiền  # tab thật trong Google Sheet; tên trong template .xlsx có thể khác
header_row: 4
start_row: 5
clear_existing_data_rows: true # Xóa 10 dòng sample Nguyễn Văn A..J (dòng 5..14) trong file gốc
bank_lookup_field: vib_name
bank_lookup_sheet: xl/worksheets/sheet2.xml
bank_lookup_col: C
columns:
  A:
    field: index
    type: number
    style_id: "30"
    header: "STT"
  B:
    field: receiver_name
    type: string
    style_id: "32"
    header: "Tên người nhận"
  C:
    field: bank_number
    type: string
    style_id: "31"
    header: "Số tài khoản nhận"
  D:
    field: amount
    type: number
    style_id: "33"
    header: "Số tiền chuyển"
  E:
    field: note
    type: string
    style_id: "36"
    header: "Nội dung giao dịch"
  F:
    field: mapped_bank_name
    type: string
    style_id: "37"
    header: "Tên ngân hàng nhận"
```

---

## 2b. VPB (`batches/templates/vpbank.xlsx`)

```yaml
bank_type: VPB
template_file: batches/templates/vpbank.xlsx
target_sheet_xml: xl/worksheets/sheet1.xml
sheet_name: Batch
header_row: 1
start_row: 2
clear_existing_data_rows: true # 200 dòng mẫu số sẵn từ sheet gốc, được xóa khi export
bank_name_field: vpb_name
bank_lookup_sheet: xl/worksheets/sheet2.xml
bank_lookup_col: D
columns:
  A:
    field: index
    type: number
    style_id: "2"
    header: "#"
  B:
    field: bank_number
    type: string
    style_id: "3"
    header: "Số Tài Khoản"
  C:
    field: receiver_name
    type: string
    style_id: "4"
    header: "Tên Tài Khoản"
  D:
    field: amount
    type: number
    style_id: "5"
    header: "Số Tiền"
  E:
    field: mapped_bank_name
    type: string
    style_id: "4"
    header: "Ngân Hàng Hưởng"
  F:
    field: bank_id
    type: number
    style_id: "2"
    header: "BANKID"
  G:
    field: note
    type: string
    style_id: "4"
    header: "Nội Dung"
```

Checklist intake + khác biệt dự kiến so với VIB: [`vpbank/README.md`](vpbank/README.md).
Format `note` dùng chung cho mọi bank: [`_NOTE_FORMAT.md`](_NOTE_FORMAT.md).

Sau khi template có: migration `batch_export_profiles` / `batch_export_sheet_profiles` /
`batch_export_bank_mappings` cho `VPB`, đăng ký deploy tại [`deployments/README.md`](../../deployments/README.md).

---

## 3. Quy trình thêm Template Ngân Hàng Mới (Zero-Code Onboarding)

Giả sử sau này bạn thêm `batches/templates/tcb.xlsx` hoặc `vcb.xlsx` có cấu trúc hoàn toàn khác (ví dụ: dữ liệu bắt đầu từ dòng 10, cột Số tiền ở cột C, cột Ngân hàng ở cột G, hoặc có 3 dòng tổng kết ở cuối bảng):

1. **Bỏ file vào thư mục:** `batches/templates/<bank_code>.xlsx`
2. **Gõ lệnh cho Agent:** `"Inspect template mới tcb.xlsx và thêm vào batch"`
3. **Agent thực thi:**
   - Chạy `python3 scripts/batch_xlsx.py inspect batches/templates/tcb.xlsx`
   - Đọc kết quả tự động nhận diện Header Row, Start Row, Style ID của từng cột và danh sách tên ngân hàng trong sheet phụ.
   - Lưu profile version/checksum/config cột vào `batch_export_profiles` bằng migration; không lưu binary `.xlsx` trong DB. Thêm block YAML vào `_TEMPLATE_SCHEMAS.md`.
   - Tạo/cập nhật mapping tên ngân hàng theo chính tên dropdown của template. Chạy `python3 scripts/batch_xlsx.py validate-profiles` trước deploy.
   - Từ thời điểm đó, lệnh `/batch TCB` hoạt động tự động 100% như MBB và VIB!

## 4. Parity giữa Sheet, Local và Bank Upload

1. Repo giữ template gốc `.xlsx`; profile Turso lưu SHA-256 và schema cột.
2. `BATCH_SYNC` ghi đúng tab cố định của template (`eMB_BulkPayment` hoặc `Chuyển tiền nhanh 247`) từ `data_start_row`; không tạo tab, header hay format mới. Layout Google Sheet có thể tách khỏi profile `.xlsx` qua `batch_export_sheet_profiles.columns_json`.
3. File upload ngân hàng được `batch_xlsx.py` clone từ template gốc; Sheet không phải nguồn file.
4. Worker dispatch giữ `profile_version` và fingerprint `(item_id, amount)`. Payload Sheet luôn mang `cycle_id`, `cluster_key`, `cycle_month`, `card_account_id`, `item_id`, `row_key`; row hiện hữu được cập nhật đủ visible cells thay vì delete/recreate.
5. Khi GAS URL/spreadsheet được cung cấp, chỉ cập nhật `BATCH_SHEET_GAS_URL` hoặc `deploy_configs(type='batch_sync')`; không hardcode trong code. Mỗi bank một row + một deployment riêng: xem [`deployments/README.md`](../../deployments/README.md).
