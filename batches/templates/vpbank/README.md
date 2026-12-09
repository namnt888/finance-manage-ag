---
doc_type: bank_intake
bank_type: VPB
bank_label: Vpbank
updated_at: 2026-12-09
status: intake (chưa có template)
---

# VPBank — intake template batch

File template gốc đặt **phẳng** cạnh các bank khác, giống `mbb.xlsx` / `vib.xlsx`:

```
batches/templates/vpbank.xlsx      <-- file bạn tải từ VPBank
batches/templates/vpbank/README.md <-- checklist này
```

**Chưa có file** — chờ user gửi. Không tạo file rỗng: `batch_xlsx.py` sẽ clone nguyên bản,
file rỗng sẽ sinh batch không style.

Khi file có mặt:

```bash
python3 scripts/batch_xlsx.py inspect batches/templates/vpbank.xlsx
```

Kết quả `inspect` được dán vào `_TEMPLATE_SCHEMAS.md` mục `## 2b. VPB`.

## Checklist bắt buộc trước khi generate

| # | Hạng mục | Giá trị (điền sau khi inspect) |
|---|---|---|
| 1 | Tên file template | `batches/templates/vpbank/____.xlsx` |
| 2 | Tên sheet dữ liệu (tab) | `____` |
| 3 | `header_row` | `____` |
| 4 | `start_row` (dòng đầu tiên được ghi) | `____` |
| 5 | Số dòng sample cần xoá | `____` |
| 6 | Sheet danh mục ngân hàng + cột lookup | `____` |
| 7 | Cột `amount` (và style id) | `____` |
| 8 | Cột `bank_number`, `receiver_name`, `note` | `____` |
| 9 | Có dòng tổng kết / footer không? | `____` |
| 10 | Có merged cell trong vùng data? | `____` |
| 11 | Giới hạn ký tự memo của VPBank | `____` |
| 12 | `data_start_row` phía Google Sheet | `____` |
| 13 | Cột metadata ẩn (row_key...) — bắt đầu từ cột nào | `____` |

## Khác biệt dự kiến so với VIB

VIB: header row 4, data từ row 5, cột `A STT | B Tên người nhận | C Số Tài khoản | D Số tiền | E Nội dung | F Ngân hàng nhận`.

VPBank thường:

- Có tiêu đề nhiều dòng, header thường sâu hơn (row 5–7) → **không hardcode**, chỉ tin `inspect`.
- Có thể tách "Chi nhánh" khỏi "Ngân hàng thụ hưởng" → nếu required, thêm field `branch`.
- Có thể không có cột ngân hàng (dropdown chọn bank ở ô riêng) → `mapped_bank_name` phải bỏ khỏi `columns`, ghi value vào ô chỉ định.
- Có thể có cột `Diễn giải` riêng biệt với `Nội dung` → phải xác định cột nào là memo chính (memo dùng cho `bankBatchKey`).

## Sau khi có dữ liệu

1. Thêm `"VPB"` vào `BUILTIN_SCHEMAS` trong `scripts/batch_xlsx.py` (T1).
2. Migration `batch_export_profiles` + `batch_export_bank_mappings` cho `VPB` (T3).
3. Thêm `GAS_VPB_SCRIPT_ID` / `GAS_VPB_DEPLOYMENT_ID` vào repo variables và
   `env:` của `.github/workflows/deploy-gas-sheet.yml` (hiện chỉ map MBB/VIB).
4. Đăng ký deploy vào [`deployments/README.md`](../../../deployments/README.md).
5. Cập nhật `skills/banking/batch-transfer/SKILL.md`.

## Không làm

- Không commit `.env.local`, token, deployment ID thật.
- Không sửa `mbb.xlsx` / `vib.xlsx` khi onboard VPBank.
- Không tạo tab/header mới trên Google Sheet: chỉ ghi vào tab có sẵn của template.
