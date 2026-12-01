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

## 2. VIB (`batches/templates/vib.xlsx`)

```yaml
bank_type: VIB
template_file: batches/templates/vib.xlsx
target_sheet_xml: xl/worksheets/sheet1.xml
sheet_name: Chuyển tiền nhanh 247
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
2. `BATCH_SYNC` ghi đúng tab cố định của template (`eMB_BulkPayment` hoặc `Chuyển tiền nhanh 247`) từ `data_start_row`; không tạo tab, header hay format mới.
3. File upload ngân hàng được `batch_xlsx.py` clone từ template gốc; Sheet không phải nguồn file.
4. Worker dispatch giữ `profile_version` và fingerprint `(item_id, amount)`. Job fail nếu data/profile đổi hoặc beneficiary bank mapping thiếu.
5. Khi GAS URL/spreadsheet được cung cấp, chỉ cập nhật `BATCH_SHEET_GAS_URL` hoặc `deploy_configs(type='batch_sync')`; không hardcode trong code.
