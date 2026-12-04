# Batch Sheet / Apps Script Deployment

## Hiện trạng transport

- Worker không gọi Google Sheets REST API và không dùng Drive OAuth client.
- Worker gọi Apps Script Web App bằng HTTPS `POST` tới `deploy_configs(type='batch_sync').sheet_url`.
- Apps Script chạy bound vào spreadsheet và dùng `SpreadsheetApp.getActiveSpreadsheet()`.
- `spreadsheet_url` chỉ là metadata/link trả về trong MCP response, không phải endpoint ghi.

## Quyền cần kiểm tra trong Apps Script

Deployment hiện phải chạy **Execute as: Me (owner/deploy account)** và tài khoản đó phải có quyền
**Editor** trên spreadsheet MBB/VIB. `Who has access` phải cho Worker truy cập URL; khuyến nghị dùng
URL deployment duy nhất được giữ trong DB, không hardcode.

Repo không chứa `appsscript.json`, deployment ID, hoặc OAuth scopes runtime, nên không thể tự suy luận
`Execute as / Who has access` từ source. Kiểm tra trong Apps Script:

1. Deploy → Manage deployments → Web app.
2. Execute as = tài khoản owner có quyền Editor trên Sheet.
3. Who has access = cách gọi từ Cloudflare Worker được phép (thường là `Anyone`).
4. Sau deploy, gọi GET URL và xác minh `version >= 31`.

Không cần Google Drive API chỉ để sửa row. `DELETE/UPDATE` ở Sheet được thực hiện bằng
`SpreadsheetApp.Range.setValues` và `Sheet.deleteRow`; quyền Editor của bound script là đủ.

## Nâng cấp v31

1. Copy `scripts/sheet-sync/Code.js` vào project `batch-sync-mbb` / project dùng cho batch Sheet.
2. Deploy web app version mới, giữ nguyên URL trong `deploy_configs(type='batch_sync')`.
3. Chạy migration `19_add_batch_sheet_row_keys.sql` / `apply_batch_sheet_row_keys.mjs`.
4. Deploy Worker. Worker kiểm tra GET `version`; nếu deployed GAS `< 31`, trả
   `GAS_BATCH_SYNC_VERSION_UNSUPPORTED` và **không POST ghi Sheet**.
5. Chạy `Finance OS — Batch Sheet Sync E2E` với `phase=roundtrip` để sync rồi xóa đúng scope test.

## Gemini re-sync sau khi roundtrip purge

```text
Đồng bộ lại batch MBB kỳ 2026-12 vào Google Sheet eMB_BulkPayment.
Gọi get_card_autopay_cycles, sau đó gọi upsert_card_autopay_batch cho từng cluster_key
với items/statement_amount hiện tại, export_bank="MBB", sync_sheet=true.
Preview trước; confirm sau khi tôi duyệt. Trả đủ cycle_id, cluster_key, count,
updated/appended/removed/shifted, total_amount, sheet_sync_complete.
Không xóa/recreate toàn bảng; phải update-in-place theo cycle_id:card_account_id.
```
