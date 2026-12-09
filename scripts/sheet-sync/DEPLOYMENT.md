# Batch Sheet / Apps Script Deployment

## Prune review v35 (hash-only token + GAS domain split)

MBB GAS v35 advertises `BATCH_PRUNE` for the MCP `prune_autopay_sheet_rows` preview/confirm flow. The Worker refuses this operation against an older GAS or a different template tab; normal `BATCH_SYNC` retains its existing v32 minimum. The deployment workflow verifies both version 35 and `BATCH_PRUNE`. It deploys MBB on a `main` push; VIB or other Apps Script projects require their own configured deployment and are not implied by the MBB success.

v35 also splits the GAS handlers by domain: `handleBatchSheetRequest` owns every Bulk Payment flow (`BATCH_SYNC` on `eMB_BulkPayment`, incl. prune preview/confirm), while `handleSheetRequest` below it owns Person Debt Sheet Sync (`FULL_SYNC`/`FULL_SYNC_YEAR`/CRUD/settings). The two flows share only low-level helpers (script lock, Flow Log). Worker-side mirrors this: `syncPersonSheet` vs `syncBatchSheet` in `src/infrastructure/gas.mjs`.

Preview is read-only and returns exact keyed Sheet rows. Confirmation requires the signed, unexpired review token, rechecks DB eligibility and the Sheet row snapshot, and refuses ambiguous legacy or unmanaged-content rows. A legacy row may be removed only when STK plus exact nội dung chuyển khoản identifies exactly one unkeyed row. A timeout after POST has an unknown outcome; independently inspect the Sheet before any retry.

Review token v2 is hash-only: the signed payload is `{ version, kind, scope, before_hash, filtered_rows_hash, spreadsheet_url_hash, nonce, exp }` — the full `before` rows are no longer embedded (that made v1 tokens long and easy to corrupt while passing through an LLM). On confirm, the Worker re-runs a read-only preview, recomputes the three SHA-256 hashes (canonical JSON via `stableStringify`) and only then POSTs the delete, passing `expected_before` + `expected_before_hash`; GAS re-verifies both under its script lock (`BATCH_SHEET_STALE_PREVIEW` on any mismatch). Legacy v1 tokens are rejected — request a fresh preview after upgrade.

The Worker prefers a dedicated `BATCH_PRUNE_REVIEW_SIGNING_KEY` Worker secret. It must remain unchanged across preview and confirm deployments. If the optional key is not configured, the Worker uses the stable `BRIDGE_API_TOKEN` fallback so a missing optional secret cannot block deployment or split preview/confirm signing across code versions. Do not add the dedicated secret unless it will be kept stable; rotating it invalidates outstanding prune previews.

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
4. Sau deploy, gọi GET URL và xác minh `version >= 32`.

Không cần Google Drive API chỉ để sửa row. `DELETE/UPDATE` ở Sheet được thực hiện bằng
`SpreadsheetApp.Range.setValues` và `Sheet.deleteRow`; quyền Editor của bound script là đủ.

## Nâng cấp v32

1. Copy `scripts/sheet-sync/Code.js` vào project `batch-sync-mbb` / project dùng cho batch Sheet.
2. Deploy web app version mới, giữ nguyên URL trong `deploy_configs(type='batch_sync')`.
3. Chạy migration `19_add_batch_sheet_row_keys.sql` / `apply_batch_sheet_row_keys.mjs`.
4. Deploy Worker. Worker kiểm tra GET `version`; nếu không xác minh được version `>= 32`, trả
   `GAS_BATCH_SYNC_VERSION_UNSUPPORTED` và **không POST ghi Sheet**.
5. Chạy `Finance OS — Batch Sheet Sync E2E` với `phase=roundtrip` để sync rồi xóa đúng scope test.

Dòng prefill của template (STT/index, BANKID/spacer, tên ngân hàng hưởng dạng mẫu như
`vpbank.xlsx` A2:A201 = 1..200) **không** tính là dữ liệu chuyển tiền. `handleBankTemplateBatchSync`
chỉ coi một dòng là dữ liệu khi có `bank_number` / `receiver_name` / `amount` / `note`, và xóa
`clearContent` các dòng prefill còn lại sau khi ghi. Nếu không, lần sync đầu tiên sẽ ghi vào dòng 202
thay vì `data_start_row`.

Template đồng bộ theo `cycle_id:card_account_id`; hàng legacy chỉ được ghép khi
`account_number` + `memo` xác định duy nhất một hàng chưa có khóa. Metadata lỗi,
khóa trùng hoặc legacy mơ hồ trả lỗi trước khi thay đổi Sheet; cần xử lý thủ công
sau khi kiểm tra, không tự xóa hàng xung đột. Filter một phần không xóa các hàng
ngoài tập kết quả; dòng zero/skipped không được thêm.
Các thao tác Sheet không có transaction rollback: nếu lỗi xảy ra khi đang ghi hoặc
timeout, trạng thái có thể một phần/không rõ; kiểm tra Sheet và chắc chắn request cũ
đã kết thúc trước khi chạy lại, không tự retry.

## Tự deploy qua GitHub Actions

Workflow [`.github/workflows/deploy-gas-sheet.yml`](../../.github/workflows/deploy-gas-sheet.yml)
tự push `Code.js` và redeploy đúng Deployment ID cũ khi `main` thay đổi Apps Script. Cần cấu hình:

| GitHub setting | Loại | Nội dung |
|---|---|---|
| `CLASP_CREDENTIALS_JSON` | Secret | toàn bộ JSON file `~/.clasprc.json` sau `npx @google/clasp@3.4.1 login --creds client_secret...json` |
| `GAS_MBB_SCRIPT_ID` | Variable/Secret | Script ID của project Apps Script MBB |
| `GAS_MBB_DEPLOYMENT_ID` | Variable/Secret | Deployment ID trong URL `/macros/s/<id>/exec` |
| `GAS_VIB_SCRIPT_ID` | Variable/Secret | Script ID VIB (chỉ cần khi deploy VIB) |
| `GAS_VIB_DEPLOYMENT_ID` | Variable/Secret | Deployment ID VIB (chỉ cần khi deploy VIB) |

Script ID lấy trong Apps Script: Project Settings → Script ID. Deployment ID lấy trong Manage
deployments hoặc từ URL Web App hiện tại. Không dùng `sheet_url` để suy ra Script ID.

Workflow chỉ cập nhật deployment đã tồn tại (`--deploymentId`), nên URL trong Turso
`deploy_configs.sheet_url` không đổi. Sau deploy nó GET Web App và fail nếu version không phải `32`
hoặc thiếu feature `BATCH_SYNC`.

### Lấy credential một lần

Trước tiên tạo OAuth client riêng:

1. Google Cloud Console → chọn/tạo project cho Apps Script.
2. Bật **Google Apps Script API**.
3. OAuth consent screen → cấu hình app; nếu đang Testing thì thêm đúng email Google vào Test users.
4. Credentials → Create credentials → OAuth client ID → **Desktop app**.
5. Download JSON, đặt tên cục bộ `client_secret.json` (file này đã được gitignore).

Trong Codespace:

```bash
npx @google/clasp@3.4.1 login --no-localhost --creds client_secret.json
```

Trình duyệt sẽ mở URL OAuth. Sau khi consent, browser redirect sang
`http://localhost:8888/...` và có thể báo không kết nối được — đây là bình thường trên Codespace.
Copy **toàn bộ URL trên thanh địa chỉ của browser** và paste lại terminal khi clasp hỏi. Clasp chỉ
cần parse `code` và `state`; không cần trang localhost mở thành công.

Nếu link Google vẫn báo `Error 400: invalid_request`, kiểm tra:

- đang dùng `--creds client_secret.json`, không dùng OAuth client mặc định;
- JSON có key `installed` và client type là Desktop app;
- OAuth consent screen đã thêm email đang login;
- Google Apps Script API đã bật;
- không dùng Web application client (Web client sẽ yêu cầu redirect URI khác).

Sau login:

```bash
cat ~/.clasprc.json
```

`clasp 3.x` lưu token hiện đại trong `tokens.default`; workflow chấp nhận cả format này lẫn format
legacy. Đặt **toàn bộ nội dung JSON** vào:

1. GitHub repo → Settings → Secrets and variables → Actions.
2. New repository secret.
3. Name: `CLASP_CREDENTIALS_JSON`.
4. Secret: paste nguyên JSON trong `~/.clasprc.json`.

Online GitHub Codespace/Workspace vẫn cần một lần đăng nhập trình duyệt vì GitHub không cấp Apps Script
OAuth token cho repository. Có thể xóa cả OAuth client JSON và token sau khi đã lưu secret:

```bash
rm client_secret.json
rm ~/.clasprc.json
```

Không commit file này và không paste giá trị vào Issue/PR/chat. Khi OAuth token hết hạn, chạy lại
`clasp login --no-localhost --creds client_secret.json` và cập nhật đúng secret. Repo đã ignore `.clasprc.json`, `.clasp.json`, `creds.json`
và `client_secret*.json`; `.clasp.json` trong Actions được tạo ở temporary runner, không commit.

## Gemini re-sync sau khi roundtrip purge

```text
Đồng bộ lại batch MBB kỳ 2026-12 vào Google Sheet eMB_BulkPayment.
Gọi get_card_autopay_cycles, sau đó gọi upsert_card_autopay_batch cho từng cluster_key
với items/statement_amount hiện tại, export_bank="MBB", sync_sheet=true.
Preview trước; confirm sau khi tôi duyệt. Trả đủ cycle_id, cluster_key, count,
updated/appended/removed/shifted, total_amount, sheet_sync_complete.
Không xóa/recreate toàn bảng; phải update-in-place theo cycle_id:card_account_id.
```
