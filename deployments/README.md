---
doc_type: deploy_registry
version: 1.0-draft
updated_at: 2026-12-09
status: template (chờ user cung cấp ID)
---

# Batch Sheet Sync — Deploy Registry (per bank)

Mỗi bank batch có **Apps Script project riêng**, deployment Web App riêng và spreadsheet riêng.
File này là bảng đăng ký để agent biết "bank X dùng deployment nào", **không phải nơi lưu secret**.

> ⚠️ Không commit ID thật vào repo. Repo này cố ý không chứa `appsscript.json` hay deployment ID.
> ID thật nằm ở: **repo variables/secrets** (`GAS_<BANK>_SCRIPT_ID`, `GAS_<BANK>_DEPLOYMENT_ID`),
> **Cloudflare secrets** (`BATCH_SHEET_GAS_URL` nếu chạy 1 bank) và **DB** `deploy_configs`.

## 1. Bảng đăng ký

| bank_type | Mục đích | Script project | Deployment ID | Spreadsheet / Sheet tab | GAS min version | Trạng thái | Ghi chú |
|---|---|---|---|---|---|---|---|
| `MBB` | `batch_sync` | `GAS_MBB_SCRIPT_ID` | `GAS_MBB_DEPLOYMENT_ID` | `eMB_BulkPayment` | 38 | live (verified 9/9) | MBB card autopay; dropdown map chuẩn theo tab `Tên NH Gợi ý` |
| `VIB` | `batch_sync` | `GAS_VIB_SCRIPT_ID` | `GAS_VIB_DEPLOYMENT_ID` | `Danh sách chuyển tiền` | 38 | live (verified 9/9) | Tab thật là `Danh sách chuyển tiền`, metadata cột `H..M`, tự chuẩn hóa legacy `G..L` |
| `VPB` | `batch_sync` | `GAS_VPB_SCRIPT_ID` | `GAS_VPB_DEPLOYMENT_ID` | `Batch` | 38 | live | Tab `Batch`, data từ row 2, giữ công thức `VLOOKUP` cột `F` (`BANKID`), prune dùng `deleteRow` dồn dòng lên |
| `OCB` | `batch_sync` | `GAS_OCB_SCRIPT_ID` | `GAS_OCB_DEPLOYMENT_ID` | *(chưa có)* | 35 | chưa có | onboard sau |

Cột "Script project"/"Deployment ID" ghi **tên biến**, không ghi giá trị. Giá trị thật chỉ điền
vào GitHub repo variables (Settings → Secrets and variables → Actions → Variables) và DB.

## 2. DB — chỗ lưu cấu hình runtime

Schema hiện tại (Turso/D1, `database/d1/01_schema.sql`):

```sql
deploy_configs(id, type, person_id, sheet_url, spreadsheet_url, config_json, updated_at)
```

D1 **không có** cột `script_id` / `deploy_id` (chỉ Postgres legacy có). Vì vậy với Turso/D1,
đăng ký per-bank nằm trong `config_json`:

```json
{
  "banks": ["MBB", "VPB"],
  "script_id": "<Apps Script project id>",
  "deployment_id": "<web app /exec deployment id>",
  "min_gas_version": 35,
  "features": ["BATCH_SYNC", "BATCH_PRUNE"],
  "spreadsheet_url": "https://docs.google.com/spreadsheets/d/<id>/edit",
  "sheet_tabs": { "MBB": "eMB_BulkPayment", "VPB": "<tab>" }
}
```

Quy ước đọc (đã có trong `bridges/cloudflare-worker/src/infrastructure/gas.mjs`): Worker chọn
`deploy_configs(type='batch_sync')` có `config_json.banks` chứa bank đang sync; nếu `banks` rỗng
thì row đó áp cho mọi bank. Vì vậy **thêm bank mới = thêm row mới**, không sửa row MBB.

Template SQL: [`batch_sync_configs.example.sql`](batch_sync_configs.example.sql) — copy, điền ID, chạy
sau khi duyệt.

## 3. GitHub Actions

`.github/workflows/deploy-gas-sheet.yml` hiện khai báo cứng `MBB` và `VIB`:

- `workflow_dispatch.inputs.target.options` — danh sách chọn target
- `env:` — `GAS_<BANK>_SCRIPT_ID` / `GAS_<BANK>_DEPLOYMENT_ID`
- bước "Resolve Apps Script deployment" — `if [[ ... TARGET == "MBB" ]]` / `"VIB"`

Thêm bank mới cần 3 chỗ trên (T3). Không cần sửa `Code.js` nếu bank dùng chung code template-driven.

## 4. Checklist khi user gửi ID cho 1 bank

1. Tạo repo variables: `GAS_<BANK>_SCRIPT_ID`, `GAS_<BANK>_DEPLOYMENT_ID`.
2. Thêm row `deploy_configs(type='batch_sync')` từ template SQL (đã duyệt trước khi chạy).
3. Thêm bank vào workflow như mục 3, push branch, chạy `workflow_dispatch` với target mới.
4. Gọi `sync-sheet` **đúng 1 lần** (GAS 30–60s), xác nhận `status=ok`, `version>=35`,
   `count` khớp số item pending.
5. Chỉ khi 1–4 xong mới đánh dấu `live` trong bảng mục 1.

## 5. Không làm

- Không hardcode URL/ID vào `.js`, `.py`, `.md` (kể cả file này).
- Không dùng chung 1 deployment cho 2 bank khác template: tab và `data_start_row` sẽ đá nhau.
- Không deploy đè deployment ID cũ của bank khác — luôn deploy đúng `TARGET`.
