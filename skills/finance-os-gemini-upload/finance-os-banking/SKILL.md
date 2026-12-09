---
name: finance-os-banking
description: Lương, dịch vụ, batch, Auto-Pay và hũ sinh lời.
---

# Finance OS — Lương, dịch vụ, batch, Auto-Pay và hũ sinh lời

Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.

## Nghiệp vụ `autopay-settlement-stage`

# Auto-Pay settlement stage

## Meaning and safety

`none` means unclassified, not paid. `disbursed_pending_paid` means Credit Pay card income was recorded but the card payment has not been confirmed. `confirmed_paid` means the user approved confirmation backed by a payment reference; `confirmed_paid_at` and `settlement_ref` record it. None of these fields changes `amount`, `final_price`, or account balances.

New posted `Credit Pay` card income defaults to `disbursed_pending_paid`; request `confirmed_paid` at creation only when evidence has already been reviewed and the user approves the preview. For an Auto-Pay bank-to-card pair the separate signed Telegram payment approval remains the evidence; do not generate another pair if income already exists.

`get_card_autopay_cycles` reports confirmed and pending amounts separately. Other posted income, historical `none`, and old `settlement_source=ledger_match` do **not** prove payment: review them rather than treating them as zero or confirmed. Explicit historical `manual_confirmed` and linked Auto-Pay receipts remain valid. The batch Sheet/export conservatively excludes any card with posted income in the month, including partial income, to prevent a duplicate transfer; an excluded row does not imply paid.

`funded_confirmed_at` means the source account was marked funded; it does not mean the card was paid. `disbursed_pending_paid_amount` is still awaiting evidence, `confirmed_paid_amount` counts confirmed Credit Pay income, and `remaining_unpaid_amount` excludes only settled/archived items and confirmed coverage. A pending, unverified or partially covered item must not be reported as paid. The month is determined in `Asia/Ho_Chi_Minh` for the cycle, settlement guard and Sheet filter.

After a confirmed Credit Pay update or submission, the bridge rechecks the matching Auto-Pay cycle and, when its export bank is configured, requests one cycle-scoped batch Sheet sync. Inspect `autopay_recheck.cycles[].sheet_sync` separately from the transaction receipt. `error`, `timeout` or `skipped` is not proof the Sheet was cleaned; do not retry an uncertain request until the prior request has ended and the Sheet has been independently inspected.

Bank-template Sheet rows use `cycle_id:card_account_id` and are updated or removed by exact key. A sync for a new month does not automatically purge older months; review and sync the exact older cycle when removal is required. Do not blanket-delete old pending rows or manual/ambiguous rows. GAS can report a legacy conflict or partial outcome; inspect rather than blindly retry.

## Remove an ineligible MBB Sheet row

Use the `/mcp/simulate` scenario `autopay_sheet_prune` first; it is fake and does not access the database or Sheet. On production, read `get_card_autopay_cycles` and obtain the exact `cycle_id` and `card_account_id` for the relevant `cycle_month`. The operation below supports only one exact MBB cycle/card and only targets `eMB_BulkPayment`; it never marks a payment paid or writes the ledger.

Preview via `/mcp/write`:

```json
{"operation":"prune_autopay_sheet_rows","confirm":false,"arguments":{"cycle_month":"2026-12","cycle_id":"<cycle UUID>","card_account_id":"<card UUID>"}}
```

Review `filtered_rows`, actual Sheet `before`, and `after_preview`. A positive unconfirmed or disbursed income may make the item ineligible for export to prevent duplicate transfers, but that does not prove payment. Confirm only after explicit user approval by sending the same top-level `confirm:true` scope with `arguments.review_token` exactly as returned by the preview; the token expires after fifteen minutes. The Worker rechecks DB eligibility and GAS checks the reviewed row snapshot before deleting. GAS v34 with `BATCH_PRUNE` is mandatory; older GAS fails closed. Legacy rows are removed only for exactly one match on STK + exact Nội dung chuyển khoản; ambiguous or unmanaged rows are never guessed or deleted. A `sheet_row_not_found` preview is a hard stop: inspect the exact STK, amount and memo instead of confirming.

Report `sheet_sync.status`, `removed_count`, `remaining_count`, `spreadsheet_url`, and the DB item/cycle statuses separately. A timeout or invalid receipt is an unknown/incomplete outcome, not proof of removal; do not retry until the prior request has finished and the Sheet has been independently inspected. This operation does not auto-purge other cycles or unrelated manual rows.

DB and Google Sheets do not share a transaction: a concurrent DB change after the Worker recheck and before GAS deletion is still a race. Avoid concurrent cycle/transaction edits while a prune request is in flight, and independently inspect/reconcile if either side changes during that window.

## Review and confirm one transaction

1. Use `get_finance_transactions` with exact card, `category_name: "Credit Pay"`, date range and pagination; compare UUID, amount, date and evidence against `get_card_autopay_cycles`. A name and amount alone do not prove a unique transaction or a paid event; two equal payments must be reviewed separately.
2. With the exact UUID, preview `finance_write`:
   ```json
   {"operation":"update_finance_transaction","arguments":{"txn_id":"<UUID>","changes":{"settlement_stage":"confirmed_paid","settlement_ref":"<reviewed evidence reference>"},"idempotency_key":"settlement:<stable-key>"},"confirm":false}
   ```
3. Show `before` / `after_preview`, obtain explicit approval, then repeat the same arguments and key with top-level `confirm:true`. Print the actual `txn_id` and `updated_account`. Check `autopay_recheck`: an error or `no_matching_cycle` does not mean the ledger write failed, and requires review rather than another transaction. Retry after timeout only with the same key. Verify with a filtered cycle read; no new ledger row is required. Locked or linked rows follow existing ledger guards. Recheck and splash group payments by Vietnam-local calendar month, including timestamps near UTC month boundaries.

Telegram's **Mark Paid lẻ** lists unconfirmed Credit Pay UUIDs for selection; review one transaction, provide payment evidence, and confirm the preview before it changes the transaction and re-checks the cycle. Never select by amount alone. Report the actual Sheet sync response, not an assumed success.

## HDBank retest (2026-12)

Read `get_finance_health`, `get_finance_database_status`, and `get_card_autopay_cycles` for `HDBank EzCard #Rei`, payment month `2026-12`, due date `2026-12-05`. Independently read the card's Credit Pay transactions and compare UUID, amount, stage and bank evidence. A previously observed income was `288a731a-79da-4bce-b946-ee4524b44029`, amount `5941974`, stage `disbursed_pending_paid`; re-read it before use because live data may have changed. This does not establish payment.

Only after reviewing independent payment evidence, preview `finance_write` with `confirm:false`, operation `update_finance_transaction`, that exact `txn_id`, changes `{ "settlement_stage": "confirmed_paid", "settlement_ref": "<reviewed evidence reference>" }`, and a stable `idempotency_key`. Show the preview; wait for explicit user approval before repeating the same arguments/key with `confirm:true`. Never create a second Credit Pay transaction merely to test. Afterwards report transaction UUID, DB recheck item/cycle, and Sheet receipt separately; independently inspect the Sheet before claiming removal.

## Migration and historical backfill

Schema migration and Worker release are separate from classifying history. Back up and verify restore; preview the idempotent Turso schema migration from `bridges/cloudflare-worker` with `node scripts/apply_autopay_settlement_stage.mjs`. After separate approval, run the same command with `--apply`, or use the explicitly approved deployment workflow input. It adds columns only and does not backfill. Upgrade D1 fallback separately using `database/d1/20_add_autopay_settlement_stage.sql` after inspecting each column; schema gate checks Turso before deploy. `database/schema/20_add_autopay_settlement_stage.sql` covers legacy Postgres.

For December 2026, enumerate the actual Credit Pay UUIDs and current item/audit state before deciding: evidence of disbursement without payment confirmation permits `none` → `disbursed_pending_paid`; actual payment evidence permits `none` or pending → `confirmed_paid`. Preview/approve each exact transaction via `update_finance_transaction` with stable keys. Do not automatically classify every same-month income or assume the Sacombank O2 example was confirmed. Retain all other rows as `none`; do not change amounts or unlock reconciliation checkpoints.

## Verification

Before/after each approved change, compare exact UUID/stage/timestamp and amounts, and query `get_card_autopay_cycles` / `/autopay 2026-12 mbb`: pending must not appear in confirmed paid, incomplete or unclassified amounts must stay unresolved, and confirmed items must not cause another transfer. Confirm that GAS receipt reports its actual status if Sheet was synced. Local tests use synthetic data only and are not production proof.

---

## Nghiệp vụ `batch-transfer`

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
- Sheet write dùng đúng tab cố định của template (`MBB: eMB_BulkPayment`, `VIB: Danh sách chuyển tiền`). Layout Sheet MBB hiện tại là `A blank, B STT, C STK, D receiver, E bank, F amount, G note`, data từ row 3; VIB vẫn bắt đầu `A5`. Không tạo tab, không ghi lại header/format/summary; nếu tab không tồn tại thì báo lỗi.
- Mỗi row được định danh bằng `cycle_id:card_account_id` và mang metadata ẩn `cycle_id`, `cluster_key`, `cycle_month`, `card_account_id`, `item_id`, `row_key`. Khi amount/receiver/bank/note thay đổi thì update đủ cell; row không còn hợp lệ dùng `deleteRow` thật và dồn dòng lên.
- Mỗi sync query đúng một `cycle_month`; GAS upsert theo `cycle_id:card_account_id`, re-sync update tại chỗ, không thêm row `statement_amount=0`/skipped. Row legacy chỉ ghép theo `(account_number, note)` khi duy nhất; key trùng hoặc legacy mơ hồ phải báo lỗi trước khi ghi. STK giữ dạng text `@` trước khi ghi, kể cả số 0 đầu.
- Batch sync yêu cầu GAS version `>= 32`; deploy GAS riêng trước Worker và xác minh deployment, không tự suy ra đã live. Khi lỗi/timeout sau khi ghi bắt đầu, kiểm tra trạng thái Sheet và request cũ trước khi quyết định chạy lại; không tự retry.
- `bank_receive` resolve thành `batch_export_bank_mappings(export_bank_type, bank_code)`. MBB HDB map cố định `HDB → Phát triển nhà TP HCM (HDB)`; bank thiếu map bị chặn, không ghi raw code.
- Để Gemini lưu Auto-Pay và lập file trong cùng approval, gửi `export_bank` và `sync_sheet:true` vào **cùng payload preview/confirm** của `upsert_card_autopay_batch`. Sau `confirm=true`, response phải có `sheet_sync_complete:true` và `sheet_sync.status`; `saved` một mình không đủ để báo Sheet đã cập nhật. `sync_sheet:false` chỉ dùng khi user chủ ý xếp nền.
- Khi Gemini cập nhật `deploy_configs`, dùng `finance_write` + `operation:update_finance_deploy_config`; `confirm` có thể nằm top-level hoặc trong `arguments`. Top-level/operation preview trước, confirmed call bắt buộc `reason`; `config_json.banks` có thể chứa export code (`MBB`,`VIB`) và beneficiary aliases (`TCB`,`Kỹ Thương (TCB)`,`HDB`,`STB`).
- Khi confirm Auto-Pay, item giữ `bank_out_txn_id` + `card_in_txn_id`. Sheet/export loại cả khoản có một phần `income posted` để đối soát tránh chuyển trùng; điều này không chứng minh đã paid. Trạng thái xác nhận theo [autopay-settlement-stage](../../banking/autopay-settlement-stage/SKILL.md).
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

---

## Nghiệp vụ `card-autopay-cycle`

# Skill: Credit Card Auto-Pay & Batch Deadline Lifecycle (`card-autopay-cycle`)

> 🔗 **Tài liệu Kế hoạch & Thiết kế DB:** Xem [plans/card-autopay-cycle/PLAN.md](../../../plans/card-autopay-cycle/PLAN.md)
> 🔗 **Skill liên quan:** [skills/banking/batch-transfer/SKILL.md](../../banking/batch-transfer/SKILL.md) • [skills/banking/salary-flow/SKILL.md](../../banking/salary-flow/SKILL.md)
> 🔗 **Credit Pay đã rải:** [autopay-settlement-stage/SKILL.md](../../banking/autopay-settlement-stage/SKILL.md) — income đã ghi không tự chứng minh paid; xác nhận theo UUID với preview/approval.

Telegram `/autopay 2026-12 MBB` lọc theo kỳ và ngân hàng xuất batch; `/autopay` không tham số hiển thị kỳ sắp tới. Dashboard chỉ tính đã paid khi có bằng chứng xác nhận; income cũ `none` cần đối soát, không tự backfill.

Nếu liên kết bank thay đổi cluster key, hệ thống chỉ khôi phục cycle cũ khi cùng kỳ, hạn và tập UUID thẻ khớp duy nhất; giữ cycle, số sao kê, export bank và bank nguồn đã lưu. Nếu nhiều cycle hoặc tập thẻ xung đột, dừng để đối soát, không tự gộp. Income đã rải mà thiếu sao kê hiển thị `income_review_required`, không suy ra số sao kê hay kỳ không nợ.

---

## 1. Tổng Quan Kiến Trúc & 3 Giai Đoạn Vận Hành

Hệ thống quản lý thanh toán dư nợ thẻ tín dụng theo **từng Cụm Thẻ (`Card Cluster`)** có chung **Bank nguồn thanh toán (`source_bank_id`)** và **Ngày đến hạn (`payment_due_day`)** (ví dụ: Cụm 4 thẻ VIB ngày 22, Cụm 2 thẻ VPBank ngày 14, Cụm thẻ MSB ngày 09):

1. **Bước Pre-Condition (`T - 10 ngày` trước deadline, lúc `08:00 sáng`):**
   - Bot tự động gửi danh sách các thẻ trong cụm sắp đến hạn trong 10 ngày tới.
   - User (hoặc Gemini Agent qua MCP tool `upsert_card_autopay_batch`) nhập số tiền sao kê cần trả cho từng thẻ → Lưu vào DB (`status = 'batch_ready'`).
2. **Bước Kiểm Tra Số Dư & Đánh Dấu Đủ Tiền (`T - 1` và `T - 0` lúc `08:00 sáng`):**
   - Đối chiếu tổng tiền Batch của cụm thẻ (`total_amount`) với số dư thực tế (`own_balance`) của Bank nguồn trên Live DB.
   - Nếu thiếu tiền: hiển thị **2 con số**:
     - **Số thiếu thực tế (`Exact Shortfall`):** `total_amount - own_balance` (VD: `2,999,000 ₫`)
     - **Số làm tròn lên (`Rounded Top-up`):** làm tròn lên mốc chẵn dễ chuyển khoản (VD: `3,000,000 ₫`)
   - Nếu tới ngày `T - 1` / `T - 0` mà chưa nhập Batch (`status = 'missing_batch'`): vẫn hiện thông báo nhắc kèm dư nợ tạm tính trên DB và nút **`⚪ Kỳ này không nợ (0đ)`**.
   - **2 Nút đánh dấu trạng thái:**
     - **`✅ Đã đủ tiền ở TK thanh toán`** → chuyển `status = 'funded_ready'`, tạm dừng nhắc buổi sáng, chờ tới `17:00 chiều` ngày `T - 0`.
     - **`⚪ Kỳ này không nợ (0đ)`** → chuyển `status = 'skipped_zero'`, **tắt luôn tin nhắn 17:00 chiều**.
3. **Bước Xác Nhận Auto-Pay & Sinh Giao Dịch Repay (`T - 0` lúc `17:00 chiều`):**
   - Nếu tổng Batch là `0 ₫`, bot yêu cầu kiểm tra sao kê trong app và đưa nút xác nhận không nợ; không đề xuất tạo Repay. Nút Skip chỉ hoạt động khi batch vẫn bằng 0.
   - Khi các thẻ đã được ngân hàng quét auto-debit xong, lúc `17:00 chiều` ngày đến hạn, bot gửi tin nhắn hỏi xác nhận tạo luồng giao dịch.
   - Nút **`✅ Đã trả xong — Tạo luồng Txn Repay`** chỉ mở bản xem trước, không ghi sổ.
   - Sau khi kiểm tra tài khoản nguồn, từng thẻ và số tiền, bấm **`✅ Xác nhận ghi sổ`** trong 5 phút:
     - Hệ thống tạo các cặp giao dịch trong cùng một transaction cho các thẻ chưa thanh toán có `statement_amount > 0`:
       1. Vế **Bank nguồn**: `type = 'expense'`, `category = 'Internal Transfer'` (hoặc `'Credit Pay'`), `notes = 'Auto-pay thanh toán thẻ <Tên Thẻ> kỳ <YYYY-MM>'`.
       2. Vế **Thẻ tín dụng**: `type = 'income'`, `category = 'Internal Transfer'` (hoặc `'Credit Pay'`), `notes = 'Từ <Tên Bank> thanh toán sao kê kỳ <YYYY-MM>'`.
     - Chuyển `status = 'completed'` và trả về **`Live DB Receipt`** kèm số dư mới của Bank và hạn mức khả dụng mới của toàn bộ cụm thẻ.

---

## 2. Sơ Đồ Trạng Thái Chu Kỳ (`State Diagram`)

```mermaid
stateDiagram-v2
    [*] --> missing_batch : Cron T-10 khởi tạo chu kỳ cụm thẻ
    missing_batch --> batch_ready : Gemini / User nhập số tiền Batch (upsert_card_autopay_batch)
    missing_batch --> skipped_zero : Bấm [⚪ Kỳ này không nợ (0đ)]
    batch_ready --> funded_ready : 08:00 AM (T-1/T-0) -> Bấm [✅ Đã đủ tiền ở TK thanh toán]
    batch_ready --> skipped_zero : 08:00 AM -> Bấm [⚪ Kỳ này không nợ (0đ)]
    funded_ready --> completed : 17:00 PM (T-0) -> Bấm [✅ Đã trả xong - Tạo luồng Txn Repay]
    batch_ready --> completed : 17:00 PM (T-0) -> Bấm [✅ Đã trả xong - Tạo luồng Txn Repay]
    skipped_zero --> [*] : Kết thúc kỳ (Không hỏi lúc 17:00 PM)
    completed --> [*] : Đã sinh cặp Txn Bank -> Card & cập nhật số dư
```

---

## 3. Sơ Đồ Tuần Tự End-to-End (`Sequence Diagram`)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as ⏰ CF Worker Cron
    participant DB as 🗄️ Turso Live DB
    participant TG as 📱 Telegram Bot
    participant User as 👤 User / Gemini Agent

    Note over Cron,User: GIAI ĐOẠN 1 (Pre-Condition): T - 10 ngày trước hạn (08:00 sáng)
    Cron->>DB: Quét các cụm thẻ có payment_due_day = (today + 10)
    DB-->>Cron: Cụm 4 thẻ VIB (Vib Max, 2in1, Super, Travel) - Hạn ngày 22
    Cron->>TG: 📣 [T-10] Nhắc tạo Batch thanh toán cụm thẻ VIB kỳ YYYY-MM
    User->>DB: Nhập Batch qua Gemini MCP (Vib Max 3tr, 2in1 1tr, Travel 1tr -> Tổng 5tr)
    DB-->>User: Lưu card_autopay_cycles (status = 'batch_ready', total = 5,000,000)

    Note over Cron,User: GIAI ĐOẠN 2 (Funding Check): T - 1 & T - 0 lúc 08:00 sáng
    Cron->>DB: Lấy Batch (5,000,000) & Số dư thực tế Bank VIB (own_balance = 2,001,000)
    DB-->>Cron: Thiếu thực tế: 2,999,000 ₫ | Làm tròn lên: 3,000,000 ₫
    Cron->>TG: ⚠️ [08:00 AM] Mai/Hôm nay hạn trả thẻ VIB. Cần nạp thêm: 2,999,000 ₫ (Làm tròn: 3,000,000 ₫)
    alt Kỳ này có trả thẻ & User đã nạp đủ tiền vào Bank
        User->>TG: Bấm nút [✅ Đã đủ tiền ở TK thanh toán]
        TG->>DB: UPDATE status = 'funded_ready', funded_confirmed_at = now()
        TG-->>User: ✅ Đã ghi nhận đủ tiền. Chờ 17:00 chiều ngày đến hạn để hạch toán Auto-Pay.
    else Kỳ này không phát sinh dư nợ (hoặc chưa nhập batch vì 0đ)
        User->>TG: Bấm nút [⚪ Kỳ này không nợ (0đ)]
        TG->>DB: UPDATE status = 'skipped_zero'
        TG-->>User: ⚪ Đã đánh dấu kỳ này không nợ (Sẽ không nhắc lúc 17:00 chiều).
    end

    Note over Cron,User: GIAI ĐOẠN 3 (Repay Ledger Flow): T - 0 lúc 17:00 chiều
    Cron->>DB: Quét cụm thẻ có due_date = today & status IN ('funded_ready', 'batch_ready')
    DB-->>Cron: Cụm 4 thẻ VIB (Tổng 5,000,000 ₫ từ Bank VIB)
    Cron->>TG: 🕔 [17:00 PM] Các thẻ VIB đã auto-pay xong chưa? Tạo luồng Txn Repay chứ?
    User->>TG: Bấm nút [✅ Đã trả xong — Tạo luồng Txn Repay]
    TG->>DB: Atomic Transaction: Tạo Expense trên Bank VIB + Income trên từng Thẻ VIB
    DB-->>TG: Trả về danh sách UUID giao dịch + Số dư mới của Bank VIB & 4 Thẻ
    TG-->>User: 🧾 Live DB Receipt + Nút [📎 Copy ID]
```

---

## 4. Quy Tắc Bắt Buộc Khi Thực Thi (`Invariants`)

1. **Một Nguồn Dữ Liệu Cho MCP và Telegram:**
   - `/autopay`, `/batch <tên thẻ/cụm>` và MCP `get_card_autopay_cycles` phải dùng chung `discoverUpcomingClusters`.
   - Khi hỏi kỳ sắp tới, dùng `from_due_date` để chọn `due_date >= from_due_date`; không mặc định suy đoán `cycle_month` hiện tại nếu due date đã qua.
   - `cycle_month` trong `card_autopay_cycles` là tháng thanh toán (`due_date.slice(0, 7)`). Ví dụ VCB Signature kỳ statement đóng 20/11 nhưng hạn 15/12 phải lưu `cycle_month=2026-12`, `due_date=2026-12-15`.
2. **Input Thân Thiện Cho `upsert_card_autopay_batch`:**
   - Nhận `cluster_key` hoặc `account_name`/`card_name` để resolve cụm.
   - Nhận `due_date` hoặc `cycle_month`.
   - Nhận `items` hoặc `entries`, mỗi item có `card_name`/`account_name`/`card_account_id` và `amount`/`statement_amount`.
   - Hỗ trợ shorthand root `{account_name, statement_amount, due_date}` cho cụm/thẻ một.
   - Metadata như `notes`, `source_account_name`, `source_bank_id` được phép; không dùng strict rejection cho các field mở rộng.
   - Luôn preview khi `confirm` thiếu/false. `confirm=true` mới ghi và vẫn dùng same logical payload để retry.
3. **Telegram Fast-Path Không Dựa AI:**
   - `/batch <tên thẻ/cụm>` và `/autopay` phải trả từ Turso trực tiếp, không gọi 9-provider fallback.
   - Khi AI provider lỗi ở chat tự nhiên, chỉ báo ngắn “AI đang quá tải, DB không đổi” và đề nghị slash command; tuyệt đối không paste danh sách stack/JSON provider.
   - Câu cluster-only `Lưu/Nhập batch <tên cụm/thẻ> kỳ YYYY-MM` mở đúng cụm qua `/autopay` fast-path.
   - Nếu câu có số tiền (`8.608.133 đ`, `500k`, `1,5 tr`), phải đi qua provider/tool preview và approval; không được bị nhầm thành tìm cluster read-only.
4. **Zero Mental Arithmetic:**
   - Số tiền thiếu (`exact_shortfall`) và số làm tròn (`rounded_shortfall`) luôn được tính từ `total_amount` trong DB trừ đi `own_balance` từ view `public.v_account_available_balance`.
5. **Idempotent Repay Ledger:**
   - Mỗi dòng `card_autopay_items` lưu `bank_out_txn_id` và `card_in_txn_id`. Khi chạy bước 17:00 chiều, chỉ sinh giao dịch cho các item chưa có `bank_out_txn_id` (`status = 'pending'`).
6. **Bắt buộc Category hợp lệ:**
   - Mọi giao dịch Repay sinh ra ở bước 17:00 chiều phải gắn `category_id` của `Internal Transfer` (`e2443534-cf57-4e0b-a8f7-d797af865094`) hoặc `Credit Pay` (`c1000000-0000-0000-0000-000000000010`), tuyệt đối không để `NULL`.
7. **Quy tắc Không Bỏ Sót Thẻ (`No-Silent-Card Rule`):**
   - Mọi thẻ tín dụng đang active thuộc cụm đến hạn (kể cả thẻ đứng một mình như `Bidv Cashback`) **BẮT BUỘC phải xuất hiện trong tin nhắn** ở cả 3 mốc (`T-10`, `08:00`, `17:00`), không bao giờ ẩn thẻ có dư nợ `0 ₫`.
   - Thẻ không có dư nợ kỳ này phải kèm nhắc nhở nhỏ: `0 ₫ — Không có dư nợ kỳ này (💡 nhớ vô app check lại)`.

---

## Nghiệp vụ `salary-flow`

# 💼 Skill: Luồng Nhận Lương & Phân Phối `Vcb Salad` (`/salary`)

Dùng skill này hàng tháng khi nhận lương về **Vcb Salad (`9389191959`)**, thanh toán sao kê / top-up thẻ **VCB Visa Signature**, hoặc phân phối tiền lương sang **Vcb Digi** / các ngân hàng khác.

---

## 1. Kiến Trúc & Vai Trò Tài Khoản
- **Tài khoản nhận lương:** `Vcb Salad` (`9389191959`, `type = bank`, `batch_routing_mode = LINKED_BANK_WAIT_DEBIT`)
- **Thẻ tín dụng liên kết trực tiếp:** `VCB Visa Signature` (chốt sao kê ngày **15**, hạn thanh toán ngày **30/31** — xem [vcb-visa-signature.md](../../../accounts/cards/vcb-visa-signature.md))
- **Tài khoản con nhận phân bổ dịch vụ:** `Vcb Digi` (`0441000804422`) — nuôi các gói monthly (`Google One`, `Youtube`, `iCloud`)

---

## 2. Quy Trình Vận Hành Chuẩn (3 Bước Hàng Tháng)

### Bước 1 — Ghi nhận tiền lương về `Vcb Salad`
Khi nhận lương cuối tháng (thường ngày 27–30):
- **Cách nhanh trên Obsidian:** mở trang [vcb-salad.md](../../../accounts/banks/vcb-salad.md), nhập số tiền lương (mặc định giữ nguyên lương cố định, có thể chỉnh lại nếu tháng đó có update lương) rồi bấm **`📋 Copy Prompt Salad Monthly`** để dán cho Hermes / Claude / Telegram.
- **Type:** `income`
- **Account:** `Vcb Salad`
- **Category:** `Salary`
- **Notes:** `Salad T<tháng>` (VD: `Salad T11`)

```bash
python3 scripts/neon_cli.py submit-txn \
  --amount 28839750 \
  --type income \
  --account "Vcb Salad" \
  --category "Salary" \
  --note "Salad T11"
```

### Bước 2 — Thanh toán / Top-up thẻ `VCB Visa Signature`
Khi trả sao kê (ngày 15) hoặc top-up hạn mức thẻ `VCB Visa Signature` từ `Vcb Salad`, luôn tạo **cặp 2 vế `Internal Transfer`** (hoặc dùng `submit-batch` 1 lần):
1. **Vế chi (`Vcb Salad`):** `expense`, `category = Internal Transfer`, `note = "Pay VCB Visa Signature (sao kê 15.11)"`
2. **Vế thu (`VCB Visa Signature`):** `income`, `category = Internal Transfer`, `note = "Nhận thanh toán từ Vcb Salad (sao kê 15.11)"`

```bash
python3 scripts/neon_cli.py submit-batch --json '[
  {"amount": 22004633, "type": "expense", "account": "Vcb Salad", "category": "Internal Transfer", "note": "Pay VCB Visa Signature (sao kê 15.11)"},
  {"amount": 22004633, "type": "income",  "account": "VCB Visa Signature", "category": "Internal Transfer", "note": "Nhận thanh toán từ Vcb Salad (sao kê 15.11)"}
]'
```

> **Lưu ý:** Nếu nguồn tiền trả `VCB Visa Signature` xuất phát từ `VPBank` (hoặc Hũ `Vpbank Premier`), chuyển về `Vcb Salad` trước (`Internal Transfer`) rồi mới trả vào `VCB Visa Signature` để khớp sao kê ngân hàng.

### Bước 3 — Phân phối sang `Vcb Digi` (nuôi Service Monthly) hoặc Hũ Sinh Lời
- **Chuyển sang `Vcb Digi`** để giữ chỗ trả `YouTube` / `iCloud` / `Google One`:
```bash
python3 scripts/neon_cli.py submit-batch --json '[
  {"amount": 607456, "type": "expense", "account": "Vcb Salad", "category": "Internal Transfer", "note": "Chuyển Vcb Salad -> Vcb Digi (holding paid service)"},
  {"amount": 607456, "type": "income",  "account": "Vcb Digi",  "category": "Internal Transfer", "note": "Từ Vcb Salad chuyển sang (holding paid service)"}
]'
```
- **Chuyển sang `VPBank` / `Vpbank Premier`** (tối ưu lãi suất sinh lời): thực hiện cặp `Internal Transfer` tương tự.

---

## 3. Checklist Sau Khi Ghi
1. Kiểm tra số dư `Vcb Salad` và hạn mức `VCB Visa Signature`:
   ```bash
   python3 scripts/neon_cli.py balances
   ```
2. Luôn in kèm UUID `id` trả về từ Live DB (Turso) để xác nhận đã ghi thật.

---

## Nghiệp vụ `services-cron`

# 🔁 Skill: Luồng Tự Động `Vcb Digi` & Dịch Vụ Dùng Chung (`/services-cron`)

Toàn bộ vòng đời 3 bước của dịch vụ dùng chung (**Google One**, **YouTube**, **iCloud**) trên **Vcb Digi (`0441000804422`)** đã được **tự động hóa 100% trên GitHub Actions** (không cần chạy tay hàng tháng):

---

## 1. Lịch Chạy Tự Động (GitHub Actions)

| Bước | GitHub Action Workflow | Lịch chạy (Giờ VN) | Script / Lệnh | Tác vụ tự động |
|---|---|---|---|---|
| **Bước 1 & 3** | `Finance OS — Services Autopay (Vcb Digi)` ([services-autopay.yml](../../../.github/workflows/services-autopay.yml)) | **07:10 mỗi ngày** (`10 0 * * *` UTC) | `python3 scripts/services_autopay.py --execute` | • Đầu tháng tự chuyển `629,812 ₫` (`Internal Transfer`) từ `Vcb Salad` → `Vcb Digi` (chống trùng).<br>• Đến ngày cố định tự ghi `Bills & Utilities` trên `Vcb Digi`: **01** Google One (`145,456 ₫`), **18** iCloud (`308,900 ₫`), **20** YouTube (`175,456 ₫`). |
| **Bước 2** | `Finance OS — Services Member Split & Sheet Sync (1st Monthly)` ([services-member-split.yml](../../../.github/workflows/services-member-split.yml)) | **07:15 ngày 01 hàng tháng** (`15 0 1 * *` UTC) | `python3 scripts/neon_cli.py run-services-cron --execute` | • Quét `public.subscriptions` đang active (`prepaid_until` đã hết hoặc `NULL`).<br>• Chia đều `price_per_cycle / total_slots` thành giao dịch `lent` trên `SERVICE_PENDING` cho từng thành viên.<br>• Tịnh tiến `next_due +1 tháng`, đồng bộ Google Sheet cho tất cả thành viên và commit `neon_snapshot.json`. |

> **Lưu ý chống trùng (Idempotent):**
> - `services_autopay.py` kiểm tra `notes + YYYY-MM` trong DB trước khi ghi nên chạy hàng ngày không bao giờ ghi trùng.
> - `run-services-cron` chỉ xử lý slot có `next_due <= today` và sau khi ghi sẽ cộng `next_due + 1 month` ngay, nên chạy lại cũng không bị trùng.

### Worker hourly scheduler — Phase 5A

Luồng Worker đọc System Settings riêng với các GitHub Actions/CLI ở trên. Chỉ khi không có record mới dùng defaults; lỗi đọc, JSON hoặc kiểu cấu hình làm dừng automation với mã lỗi an toàn. Auto-transfer theo lịch dùng **một** `type=transfer` qua ledger, key `system:services-transfer:YYYY-MM`, hai vế commit/rollback cùng nhau. Retry cùng kỳ trả receipt gốc, không tạo thêm giao dịch hay gửi lại thông báo chuyển tiền. Thông báo chỉ dùng UUID và số dư primary từ receipt sau commit; thiếu summary hoặc mất acknowledgement phải đối soát key, không tự retry/repair. Giao dịch legacy khớp note trong tháng vẫn được bỏ qua để tránh ghi trùng; không tự vá vế còn thiếu.

---

## 2. Chạy Thủ Công / Kiểm Tra Khi Cần (CLI)
1. **Xem trước chia slot thành viên (Dry-Run):**
   ```bash
   python3 scripts/neon_cli.py run-services-cron
   # Hoặc mô phỏng ngày khác:
   python3 scripts/neon_cli.py run-services-cron --date 2026-12-01
   ```
2. **Chạy chia slot thật ngay lập tức:**
   ```bash
   python3 scripts/neon_cli.py run-services-cron --execute
   ```
   Khi phục hồi chu kỳ đã bị tịnh tiến sai nhưng chưa có giao dịch, truyền đúng ngày mốc:
   ```bash
   python3 scripts/neon_cli.py run-services-cron --execute --date 2026-12-01
   ```
3. **Xem trước Autopay `Vcb Salad -> Vcb Digi` + bill theo ngày:**
   ```bash
   python3 scripts/services_autopay.py --date 2026-12-20
   ```

---

## Nghiệp vụ `yield-interest`

# Skill: Yield & Interest Pockets (`yield-interest`)

## 1. Tracked Yield Accounts
Read individual rules in `accounts/yield-pockets/`:
- [vpbank-premier.md](../../../accounts/yield-pockets/vpbank-premier.md) — VPBank Super Sinh Lời / VPBank Diamond World linked pocket.
- [msb-saving.md](../../../accounts/yield-pockets/msb-saving.md) — MSB Saving / Sinh lời không kỳ hạn.
- [shinhan-premier.md](../../../accounts/yield-pockets/shinhan-premier.md) — Shinhan checking & savings pockets.

The [Yield overview](../../../dashboards/04-Yield-Pockets.md) and each account page show a limited snapshot, not proof of completed production migration or a full-period interest report. The Gemini safety summary is included in [the master skill](../../SKILL.md#yield-pockets--safety-summary-name-yield-interest).

## 2. Recording Interest Payouts or Pocket Transfers
For Bank ↔ Yield, preview one `type=transfer`, `category_name=Internal Transfer`
with the actual source and `target_account_name`; approve before confirming. The
transfer creates two reciprocal ledger legs. Do not book a compensating income.
An external expense is a separate transaction on the account that actually paid;
if the pocket must be withdrawn first, preview and approve the transfer and the
expense separately. For MCP timeouts over 10 seconds, stop instead of retrying a
write with a new idempotency key.

1. **Interest Paid to Account (`income`):** When the user confirms an actual interest payout, preview `submit_finance_transaction` with `type=income`, `subtype=interest`, `category_name=Other Income`, the account actually credited, and `confirm=false`. Use a stable idempotency key and confirm only after approval. `subtype=interest` identifies new interest payouts for the Yield dashboard; existing unclassified income is not automatically reclassified.
2. **Check Consolidated vs Standalone Pocket Balances:**
   ```bash
   python3 scripts/neon_cli.py balances --type bank
   python3 scripts/neon_cli.py balances --type savings
   ```
