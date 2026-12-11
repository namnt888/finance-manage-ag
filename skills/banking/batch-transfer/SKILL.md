---
name: batch-transfer
description: Universal Batch Transfer workflow (/batch) for MBB, VIB, and any new bank .xlsx template. Supports Direct Card Pay vs Linked Bank Waiting Clear (BATCH_CLEARING_ID).
triggers:
  - /batch
  - batch transfer
  - tạo file batch
  - xuất excel batch
---

# Skill: Universal Batch Transfer (`batch-transfer`)

## 1. Core Architecture & 2-Way Clearing Rules
- **Source Templates:** `batches/templates/mbb.xlsx`, `batches/templates/vib.xlsx`, or any new `<bank>.xlsx` registered in `batches/templates/_TEMPLATE_SCHEMAS.md`.
- **Two Transfer Modes (`v_batch_pending_clear`):**
  1. **`DIRECT_CARD_PAY` (`cleared_account_id IS NULL`):** Money transfers directly into the credit card account (`target_account_id`) and immediately restores card `available_balance`.
  2. **`LINKED_BANK_WAIT_DEBIT` (`cleared_account_id IS NOT NULL`):** Money transfers into the card's linked bank account (e.g. MSB / Shinhan / Techcombank) and waits for the bank's auto-debit date to clear the credit card balance.
- **Invariant `BATCH_CLEARING_ID`:** `88888888-9999-9999-9999-888888888888`.

## 2. Workflows

### Export Profile Contract (local + Gemini + Telegram)
- Mỗi `bank_type` chỉ có **một profile active** trong `batch_export_profiles`: template path, SHA-256, version, sheet/dòng bắt đầu, thứ tự cột và note template.
- Agent local chịu trách nhiệm thêm template vào `batches/templates/`, chạy `inspect`, cập nhật migration/profile và `validate-profiles`. Gemini/Telegram chỉ gọi service; không đọc workbook hay tự map cột.
- Worker resolve `target_account_id`/owner rồi preview đủ 6 trường. `DIRECT_CARD_PAY` dùng thông tin thẻ nhận; `LINKED_BANK_WAIT_DEBIT` dùng account liên kết từ lịch sử batch. Không bao giờ dùng source bank làm người/STK thụ hưởng.
- Chỉ item `amount > 0`, chưa paid mới được xuất. Profile checksum hoặc fingerprint item thay đổi giữa dispatch và export thì job fail-closed, không gửi file.
- Google Sheet `BATCH_SYNC` với bank cụ thể dùng đúng headers/thứ tự profile; file upload ngân hàng vẫn luôn được clone 100% từ `.xlsx` template bởi `batch_xlsx.py`.
- Sheet write dùng đúng tab cố định của template (`MBB: eMB_BulkPayment`, `VIB: Danh sách chuyển tiền`, `VPB: Batch`). Layout Sheet MBB là `A blank, B STT, C STK, D receiver, E bank, F amount, G note`, data từ row 3; VIB bắt đầu `A5` (metadata `H..M`); VPB bắt đầu `A2` (giữ nguyên công thức `VLOOKUP` ở cột `F` `BANKID` khi sync/placeholder). Cả 3 bank đều dùng `deleteRow` thật để dồn dòng lên khi prune (GAS v38). Không tạo tab, không ghi lại header/format/summary; nếu tab không tồn tại thì báo lỗi.
- Mỗi row được định danh bằng `cycle_id:card_account_id` và mang metadata ẩn `cycle_id`, `cluster_key`, `cycle_month`, `card_account_id`, `item_id`, `row_key`. Khi amount/receiver/bank/note thay đổi thì update đủ cell; row không còn hợp lệ dùng `deleteRow` thật và dồn dòng lên.
- Mỗi sync query đúng một `cycle_month`; GAS upsert theo `cycle_id:card_account_id`, re-sync update tại chỗ, không thêm row `statement_amount=0`/skipped. Row legacy chỉ ghép theo `(account_number, note)` khi duy nhất; key trùng hoặc legacy mơ hồ phải báo lỗi trước khi ghi. STK giữ dạng text `@` trước khi ghi, kể cả số 0 đầu.
- Batch sync yêu cầu GAS version `>= 32`; deploy GAS riêng trước Worker và xác minh deployment, không tự suy ra đã live. Khi lỗi/timeout sau khi ghi bắt đầu, kiểm tra trạng thái Sheet và request cũ trước khi quyết định chạy lại; không tự retry.
- `bank_receive` resolve thành `batch_export_bank_mappings(export_bank_type, bank_code)`. MBB HDB map cố định `HDB → Phát triển nhà TP HCM (HDB)`; bank thiếu map bị chặn, không ghi raw code.
- Để Gemini lưu Auto-Pay và lập file trong cùng approval, gửi `export_bank` và `sync_sheet:true` vào **cùng payload preview/confirm** của `upsert_card_autopay_batch`. Sau `confirm=true`, response phải có `sheet_sync_complete:true` và `sheet_sync.status`; `saved` một mình không đủ để báo Sheet đã cập nhật. `sync_sheet:false` chỉ dùng khi user chủ ý xếp nền.
- Khi Gemini cập nhật `deploy_configs`, dùng `finance_write` + `operation:update_finance_deploy_config`; `confirm` có thể nằm top-level hoặc trong `arguments`. Top-level/operation preview trước, confirmed call bắt buộc `reason`; `config_json.banks` có thể chứa export code (`MBB`,`VIB`) và beneficiary aliases (`TCB`,`Kỹ Thương (TCB)`,`HDB`,`STB`).
- Khi confirm Auto-Pay, item giữ `bank_out_txn_id` + `card_in_txn_id`. Sheet/export loại cả khoản có một phần `income posted` để đối soát tránh chuyển trùng; điều này không chứng minh đã paid. Trạng thái xác nhận theo [autopay-settlement-stage](../autopay-settlement-stage/SKILL.md).
- Nếu `account_name` mơ hồ (ví dụ HDBank có `#Rei` và `#mom`), hỏi đúng owner. Nếu đích thiếu `receiver_name`, `account_number`/`bank_number` hoặc `bank_receive`, trả `BATCH_DESTINATION_INCOMPLETE` kèm field thiếu; không mặc định tên/STK/bank. Prompt mẫu Gemini: `Preview batch MBB cho HDBank EzCard #Rei kỳ 2026-05, amount 400000, export_bank MBB`; sau preview mới được confirm.
- Telegram chấp nhận cả dấu gạch ASCII/Unicode trong kỳ (`2026-05`, `2026‑05`). `/syncbatch YYYY-MM MBB [tên thẻ/cụm]` đi fast-path 0-token; auto-sync sau confirm luôn scope đúng `cycle_id` + `cluster_key`, không quét card pending của cycle khác trong cùng tháng.
- `/batch YYYY-MM MBB` hoặc `/batch YYYY-MM VIB` trả dashboard tháng; `MBB/VIB` là template export, không phải tên cluster nên bị loại khỏi filter. Có thể thêm tên sau cùng, ví dụ `/batch 2026-12 MBB Sacombank O2`.
- `export_bank` được lưu trên `card_autopay_cycles`. Dashboard `/batch YYYY-MM MBB` chỉ tính cycle đã gắn MBB, nên `84tr`/18 cụm toàn hệ thống không được trộn với Sheet MBB.
- `Mark Paid` và `Remove` là thao tác metadata append-only: không tạo/sửa ledger transaction. Mark Paid ghi `manual_paid`, note/reference, settled amount/time + audit; Remove ghi `archived` + audit, sau đó gửi cùng idempotency key lên GAS để gỡ đúng row.
- Cron không tự đánh dấu paid chỉ dựa trên income. Lịch sử `ledger_match` cần bằng chứng; xác nhận từng Credit Pay bằng UUID và preview/approval theo skill settlement.

### A. Generate Batch Excel from User Prompt (`/batch`)
When the user provides a list of cards/amounts or asks to export a batch for `MBB` or `VIB`:
1. **Option 1 — From JSON items (Quick Fill):**
   Create a JSON array of items or pass directly to `scripts/batch_xlsx.py`:
   ```bash
   python3 scripts/batch_xlsx.py generate \
     --bank VIB \
     --items-json '[{"receiver_name":"NGUYEN THANH NAM","bank_number":"0389191959","bank_code":"SHBVN","amount":15000000,"note":"Shinhan Supreme Nov2026"}]' \
     --output batches/exports/VIB_Batch_Nov2026.xlsx
   ```
2. **Option 2 — From Live DB (Turso) Batch (`--batch-id` or `--latest-batch`):**
   ```bash
   python3 scripts/batch_xlsx.py generate --bank MBB --latest-batch
   ```

3. **Validate profile/template parity before deploy:**
   ```bash
   python3 scripts/batch_xlsx.py validate-profiles
   ```

### B. Onboard a Brand-New Bank Excel Template (Any Structure)
If the user drops a new `.xlsx` file (e.g., `batches/templates/tcb.xlsx` or `vcb.xlsx`) with a completely different layout:
1. Run the zero-dependency inspector:
   ```bash
   python3 scripts/batch_xlsx.py inspect batches/templates/<new_bank>.xlsx
   ```
2. Review the auto-detected `header_row`, `start_row`, `existing_sample_rows`, and `columns` (`index`, `bank_number`, `receiver_name`, `mapped_bank_name`, `amount`, `note`).
3. Append the schema documentation to `batches/templates/_TEMPLATE_SCHEMAS.md`, create a new `batch_export_profiles` migration row, and update `bank_mappings` on Live DB (Turso) if the new template has a custom bank dropdown sheet.

## 4. Gemini re-sync prompt sau khi xóa row test

```text
Đồng bộ lại batch MBB kỳ 2026-12 vào Google Sheet `eMB_BulkPayment`.
Gọi `get_card_autopay_cycles` để xác định các batch/cycle đúng, sau đó với từng `cluster_key`
gọi `upsert_card_autopay_batch` giữ nguyên `statement_amount`/items hiện tại, `export_bank="MBB"`,
`sync_sheet=true`, preview trước và chỉ confirm sau khi tôi duyệt.
Phải trả `sheet_sync_complete=true`, `cycle_id`, `cluster_key`, `updated`, `appended`,
`removed`, `shifted`, `count`, `total_amount`; không gửi payload chỉ có amount và không xóa/recreate row toàn bảng.
```
