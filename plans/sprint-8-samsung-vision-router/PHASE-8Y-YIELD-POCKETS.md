# Phase 8Y — Yield Pocket Accounts + Historical Migration (P0 before 8C)

- **Ưu tiên:** P0, chạy trước Phase 8C. Yield ảnh hưởng trực tiếp sổ cái/family balance; cần ổn định trước khi thêm balance reconciliation qua ảnh.
- **Branch prefix:** `feat/phase-8y-yield-accounts` hoặc chia thành `feat/phase-8y-model`, `feat/phase-8y-migrate`, `docs/phase-8y-yield-dashboard`.
- **Không merge trực tiếp `main`.** Mỗi bước code/migration/docs mở branch + PR, test, deploy/verify build ID theo rule repo.
- **Production guard:** không chạy migration thật trong cùng lượt dry-run; không ghi Turso production trước khi user xem backup manifest và reconciliation report.

## Production Release 2026-12-01 — Approved Scope Complete

- [#64](https://github.com/namnt888/finance-manage-ag/pull/64) đã merge; Bridge deploy/smoke pass, live `x-finance-build-id = 162e32792fb296ea4e488a821f0b4f780c72d0f2`, Turso primary không fallback, **47 tools**, fingerprint **`fnv1a-729ebfd6`**. Dùng computed role giữ schema/enum hiện hữu, không có DDL production cần apply thêm.
- Sau approval riêng của user, đã tạo full backup mới, khôi phục độc lập local và xác minh **23 bảng, 3 trigger**, schema/counts/integrity/FK và own/family balances. Reports, backup và UUID receipts giữ private ngoài git.
- Đã apply **29 nhóm normalization trung tính số dư + 1 correction chỉ rút hũ ngày 21/11**: **30 cặp canonical, 61 transaction row update, không insert/delete transaction row**. Root dư được hủy mềm, giữ UUID/audit; cặp cũ giữ UUID. Balance correction phải khớp projection đã duyệt, không được ngụy trang thành migration metadata trung tính.
- Rerun read-only: **0 pending**, một correction đã hoàn tất; kiểm tra trong transaction apply báo **0 malformed**. Mọi row ngoài thay đổi đã duyệt, gồm sealed và **3 sự kiện lịch sử deferred**, được giữ nguyên. Ba sự kiện này **chưa đối soát**, không phải đã resolved; không chạy lại apply hoặc tự sửa chúng.
- Local Worker **420 pass** (loại một test fallback do cổng 8792 đã bị chiếm), Python **20 pass**; PR/main CI, architecture, contract và [production Bridge smoke](https://github.com/namnt888/finance-manage-ag/actions/runs/46633281614) pass.
- [#65](https://github.com/namnt888/finance-manage-ag/pull/65) phát hành viewer private; [deployment/auth/content smoke](https://github.com/namnt888/finance-manage-ag/actions/runs/46635124056) pass. Thiếu auth: HTML/snapshot 401; có auth: Gemini master, Yield overview và ba trang account 200. Public Pages vẫn bị privacy gate, không bật xuất bản công khai.
- Đăng nhập [viewer](https://finance-manage-ag.namnt05.workers.dev/) trước, rồi mở [overview](https://finance-manage-ag.namnt05.workers.dev/#dashboards/04-Yield-Pockets), [VPBank](https://finance-manage-ag.namnt05.workers.dev/#accounts/yield-pockets/vpbank-premier), [MSB](https://finance-manage-ag.namnt05.workers.dev/#accounts/yield-pockets/msb-saving), [Shinhan](https://finance-manage-ag.namnt05.workers.dev/#accounts/yield-pockets/shinhan-premier).
- Tiếp theo: [Phase 8C](PLAN.md#phase-8c--balance-snapshot-read-only--image-draft-idempotency-after-8y), read-only snapshot reconciliation + image idempotency; không làm lại 8Y hoặc coi mọi lịch sử đã reconcile. MBB/VIB template/engine đã có, không rebuild.

## Starting File Map

- **Likely schema/views:** `database/d1/12_add_yield_account_model.sql`; `database/d1/01_schema.sql` chỉ cập nhật khi cần parity cho fresh install; các view account/balance tương ứng trong `database/d1/` và legacy schema nếu vẫn nằm trong support scope.
- **Likely migration tool:** `scripts/migrate_yield_transfers.py` (CLI dry-run/apply) + focused test file; dùng parser/query helpers của repo, không đọc secret vào output.
- **Likely ledger files:** `bridges/cloudflare-worker/src/ledger/prepare.mjs`, `mutation_guard.mjs`, `duplicate_guard.mjs`, `delete.mjs`, `summaries.mjs`.
- **Likely read/admin files:** `finance/indexed_reads.mjs`, `finance/http_reads.mjs`, `finance/reads.mjs`, `finance/admin.mjs`, `finance_create.mjs`, analytics/account summary/reconciliation modules.
- **Likely UI/skills:** `dashboards/` Yield overview, `accounts/yield-pockets/*.md`, các skill được liệt kê bên dưới, `skills/_INDEX.md` và `skills/SKILL.md`.
- Agent phải xác minh danh sách bằng code search đầu task và báo mọi deviation; đây là map khởi đầu, không phải permission để sửa file ngoài scope mà không giải thích.

## Why This Is Before Phase 8C

`balance_snapshot` ở 8C sẽ so sánh số dư ảnh với Live DB. Nếu lịch sử chuyển giữa bank mẹ và yield pocket còn extra/đảo chiều, 8C chỉ khuếch đại một số dư sai. Vì vậy phải hoàn tất model + migration + dashboard/skill Yield trước.

## Current State To Respect

- Nhóm legacy phát sinh từ chi tiêu ngoài gồm **cặp rút hũ và một khoản chi thật riêng**; không được xóa khoản chi để ép cả nhóm còn hai dòng. Chuẩn hóa cặp chuyển khoản thành đúng hai leg, giữ UUID và khoản chi ngoài; nhóm không đủ chứng cứ phải blocked.
- `accounts.parent_id` đã biểu diễn quan hệ hũ con; hiện code thường suy ra yield pocket từ account có `parent_id` và `type IN ('bank','savings')`.
- Các account markdown yield hiện nằm trong `accounts/yield-pockets/` và mang frontmatter `type: yield_pocket` nhưng đây là UI/vault notation, chưa phải DB enum chuẩn.
- Trước Phase 8Y, `ledger/prepare.mjs` tự tạo helper legs `:yield-out` + `:yield-in` khi submit `expense` vào account con. Worker production hiện từ chối expense trực tiếp vào hũ `bank/savings`: cần preview transfer về bank trước, rồi preview chi ngoài riêng trên tài khoản thực trả. Preview ký theo workflow cũ cũng bị từ chối; không tự xóa lịch sử legacy.
- Normal `type=transfer` request hiện lưu đúng hai transaction rows: outgoing `account_id=source, from_account_id=target, type=expense` và incoming `account_id=target, from_account_id=source, type=income`, cùng `Internal Transfer`; cặp được nhận diện qua `idempotency_key`/`:paired` và reciprocal relation. Không đổi stored row types vì balance views dùng `income`/`expense`.
- `mutation_guard.mjs`, `delete.mjs`, `duplicate_guard.mjs`, `reviewed-mutations.test.mjs` đã có guard legacy markers `:yield-out`, `:yield-in`, `:paired`, notes `[txn:...]` và locked transaction policy. Migration phải giữ hoặc nâng cấp guard, không bỏ qua.
- `get_finance_snapshot`, indexed reads, account summaries và dashboard đã aggregate family/pocket qua `parent_id`; không được làm `available_balance` tăng/giảm gấp đôi.
- Reconciliation checkpoints/`sealed` là guard bắt buộc. Row đã khóa không được update/delete trước review + `override_lock=true` rõ ràng theo luồng hiện hữu.

### Implementation / safeguards and review history

Các mốc read-only/local dưới đây là lịch sử trước approval; trạng thái production hiện hành nằm ở mục release phía trên.

- `scripts/migrate_yield_transfers.py` chỉ nhận file SQLite local; xử lý nhóm có marker UUID cùng cặp key `:yield-out`/`:yield-in` khớp root, nhóm hoàn toàn không có key với hai notes có marker khớp chính xác, hoặc nhóm không marker với memo/amount/topology khớp duy nhất và khoản chi thật cùng timestamp hoặc sau đúng 1 giây. Root đã nằm trong nhóm có marker không bị đếm thêm thành một nhóm riêng.
- Cặp standalone hai chiều phải có notes nguồn/đích khớp chính xác các mẫu Việt/Anh được hỗ trợ, cùng amount/timestamp/category/status và không có đối thủ ghép cặp. Chỉ dùng tên account hoặc alias `agent_aliases` đã lưu, so khớp không phân biệt hoa/thường; alias trỏ nhiều account bị chặn, không suy đoán. Khoản chi khác cùng timestamp/amount không tự gây mơ hồ nếu không cạnh tranh với cặp có đầy đủ bằng chứng; khoản chi ấy được giữ nguyên. Transfer thiếu chứng cứ, marker sai, nhiều đối thủ và giao dịch locked vẫn blocked.
- `--dry-run --database <fixture.sqlite> --output <new-report.json> --backup-dir <private-dir>` không sửa DB. Local apply cần `--apply --confirm-local --reviewed-report <new-report.json>` cùng các tham số database/output/backup-dir, sau khi xem report. Script tạo backup SQLite và kiểm tra checksum/snapshot trước khi đổi metadata liên kết; không xóa khoản chi.
- Preview từ libSQL: `node --env-file=.env.local bridges/cloudflare-worker/scripts/migrate_yield_turso.mjs --dry-run --output <new-report.json> --backup-dir <private-0700-dir>` dùng `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` từ môi trường và đọc nhất quán trong một read transaction. Snapshot chứa bảng accounts, categories, transactions, reconciliation checkpoints, transaction audit, account aliases nếu có và balance view; **không phải full restore backup** và phải giữ private. Report chứa checksum, source fingerprint và UUID, không chứa URL/token. Schema identity là SHA-256 của toàn bộ schema do `sqlite_master` trả về (gồm index/trigger), không dùng `PRAGMA schema_version` vì Turso thật từ chối câu này.
- Adapter có `--apply --confirm-production --reviewed-report <preview.json> --output <new-report.json> --backup-dir <private-0700-dir>`; chỉ được dùng sau review backup/reconciliation và approval production riêng. Script khóa write transaction, tạo backup bảng liên quan và so khớp snapshot, code/commit, schema, nhóm và balances với preview; blocked/stale bị từ chối. Kiểm tra từng row và projected own/family balances trước commit; lỗi sau khi bắt đầu update phải reconcile outcome trước retry. Production apply đã hoàn tất đúng report/resolution được duyệt, không chạy lại.
- **Read-only production 2026-12-01:** xác minh build `9c1428088c5143bf463dfc0f5aac3ae36fb61a38`, primary Turso, không fallback. Đã sửa lỗi tương thích `PRAGMA schema_version` (`SQL_PARSE_ERROR`) bằng schema fingerprint. Bộ lọc cũ báo 0 nhóm đủ điều kiện/81 candidate blocked; đây không phải 81 lỗi Yield.
- **Kiểm kê trước approval từ full backup khôi phục local:** **29 nhóm đủ chứng cứ** (28 standalone + 1 cặp giữ khoản chi riêng), **4 nhóm blocked**; **27 dòng ngoài phạm vi Yield**, gồm toàn bộ 10 dòng sealed trước đó. Khi đó còn một root `Internal Transfer` chưa chứng minh là chi thật, một cặp notes không đủ xác minh và hai income chưa tìm thấy leg đối ứng. CLI vẫn từ chối apply nếu còn blocked; chỉ reviewed resolution mới tách correction/deferred, không tự bỏ qua hoặc đoán.
- **Review đã chốt:** user xác nhận sự kiện 21/11 chỉ là rút hũ, không có chi ngoài; ba sự kiện cũ ở ngoài phạm vi chỉnh sửa lần này và giữ nguyên chưa đối soát. Hủy root dư làm đổi family balance, nên đã có preview/approval **data correction riêng** trước apply; không bỏ balance guard để chạy như migration trung tính. Production receipt tách khỏi mô phỏng local.
- **Reviewed resolution support:** thêm `--resolution-file <private.json>` cho cả preview và apply libSQL. File có đúng hai trường: `defer_group_ids` (nhóm được duyệt giữ nguyên, không coi là resolved) và `withdrawal_only` (mỗi entry gồm `root_id`, `debit_id`, `credit_id`, `cancelled_at` có timezone). Chỉ root `Internal Transfer` có đúng blocker `unverified_external_expense`, topology/UUID duy nhất, không locked/person/transfer link mới được correction. Root được **hủy mềm** (`status=cancelled`, giữ UUID và audit), không xóa hoặc tạo income bù; cặp cũ giữ UUID, được liên kết canonical và bỏ notes marker helper cũ. CLI Python chỉ phân tích resolution; apply qua adapter libSQL có review guard.
- Resolution được bind bằng SHA-256 vào preview cùng commit/schema/snapshot. Adapter so sánh **toàn bộ transaction rows** với đúng thay đổi đã duyệt, gồm các dòng deferred/sealed phải giữ nguyên; số dư sau ghi phải bằng projection do SQLite tính trên snapshot, không phải bỏ invariant. Projection cho correction được tách khỏi migration metadata trung tính số dư. Test bao gồm replay không mutation, sealed/genuine expense rejection, resolution/balance tampering và rollback cả root/cặp khi postcondition sai.
- **Full restore backup:** `bridges/cloudflare-worker/scripts/export_turso_backup.mjs` đọc trong một transaction, giữ bigint/BLOB, sequence, index/view/trigger và bỏ generated columns khỏi INSERT. Xuất SQL + `.manifest.json` mode 0600, không overwrite; manifest chỉ ghi `exported_restore_not_yet_verified`. Backup Turso đã khôi phục riêng local: **23 bảng, 3 trigger**, integrity/FK/schema/row counts và own/family balances đều khớp. SQL/manifest/report chứa dữ liệu tài chính nên giữ private, không commit. Backup cũ không thay thế preview mới cùng commit/schema khi chuẩn bị xin approval apply.
- **Mô phỏng trên bản sao full backup riêng:** 29 nhóm / 58 row chỉ đổi `from_account_id` và `idempotency_key`; toàn bộ transaction còn lại và bảng accounts giữ nguyên, own/family balances bằng trước, 0 nhóm đã chuẩn hóa sai topology. Rerun còn 0 pending và 4 blocked giữ nguyên. Đây là mô phỏng chọn nhóm trên local clone, **không phải CLI apply toàn bộ hay production apply**, không thay thế approval.
- **Phạm vi kiểm chứng:** fixture/dev integration, reviewed production apply và postcheck đã hoàn tất; không tuyên bố parity mọi kiểu legacy hoặc Telegram/share E2E 8D. Worker dùng role tính từ `parent_id` + `type` để giữ tương thích, không đổi enum hay yêu cầu schema migration. Mọi correction mới ngoài phạm vi đã duyệt phải có backup/preview/approval riêng.
- Dashboard dùng snapshot giới hạn các giao dịch gần nhất toàn hệ thống (Worker 800, CLI 1200); tổng nạp/rút chỉ là phần có trong snapshot và chỉ gồm leg có thông tin tài khoản đối tác, chưa kiểm chứng leg đối ứng. Lãi chỉ cộng income có `subtype=interest`; income khác được hiển thị riêng vì có thể chứa lãi cũ chưa phân loại. Không coi đây là báo cáo lãi đầy đủ hoặc kết quả đối soát.
- Ba trang `accounts/yield-pockets/` dùng overview lọc UUID cùng transaction view hiện hữu; không dựa vào `dv.current()` để chạy được trên Online adapter. `skills/SKILL.md` là điểm vào Gemini duy nhất cần `@`; router dùng `name` để chọn từ 17 skill upload sẵn vào Knowledge của cùng Gem, gồm `yield-interest`. Link repo không tự nạp file; repo update không tự cập nhật Knowledge. Viewer private đã deploy/smoke pass như mục release; Gemini Knowledge retrieval thực tế vẫn phụ thuộc các file user đã upload, chưa phải E2E đã kiểm chứng.

## Batch Template Status (Already Exists; Do Not Rebuild)

- **MBB:** `batches/templates/mbb.xlsx`, schema đã ghi trong `batches/templates/_TEMPLATE_SCHEMAS.md`.
- **VIB:** `batches/templates/vib.xlsx`, schema đã ghi trong cùng registry.
- Generator/inspector hiện tại: `scripts/batch_xlsx.py`; clone XML gốc, preserve styles, dropdown, lookup sheets và sample cleanup.
- Yield task **không** tạo batch template mới và không viết lại `.xlsx` engine. Chỉ khi user cung cấp template ngân hàng mới thì inspect `batches/templates/<bank>.xlsx`, lưu export config và cập nhật registry.

## Expected Deliverables

### Database / model

- Một decision rõ ràng cho yield identity, ưu tiên additive: `account_type='yield'` hoặc field/role tương đương, nhưng bắt buộc giữ backward compatibility cho account `bank/savings` có `parent_id`.
- Additive schema/migration cho `accounts` và views/read models nếu cần. Không dùng destructive rename/drop trước khi có backfill + compatibility read.
- Một semantic chuẩn duy nhất cho transfer endpoint:
  - pair outgoing: source account row.
  - pair incoming: target account row.
  - reciprocal `from_account_id` rõ nguồn/đích theo convention hiện có, hoặc additive `target_account_id` nếu agent chứng minh được contract benefit.
  - đúng 2 rows, cùng amount/timestamp/correlation key/category, một `idempotency_key` root + `:paired`.
- `Bank -> Yield` và `Yield -> Bank` đều đi qua luồng transfer chuẩn; không còn automatic expense helper + transaction gốc.

### Historical migration script

- Script riêng, ví dụ `bridges/cloudflare-worker/scripts/migrate_yield_transfers.mjs` hoặc `scripts/migrate_yield_transfers.py`, dùng adapter/parameterization của repo.
- Bắt buộc CLI: `--dry-run`, `--apply`, `--output <path>`, `--backup-dir <path>`; production apply yêu cầu cờ xác nhận rõ ràng và backend `turso`.
- Dry-run in các nhóm affected theo UUID/time/account/amount/idempotency key, classification, planned deletes/updates/inserts, balance deltas theo từng account và family tổng.
- Backup liên quan trước apply vào artifact local/sql/json không commit secret; manifest gồm commit/build/schema version, row counts và checksum.
- Idempotent: rerun không tạo duplicate; dùng persistent migration marker/table hoặc deterministic key. Rerun dry-run sau apply phải trả zero pending, trừ blockers được liệt kê rõ.
- Legacy groups mơ hồ không tự sửa. Xuất `blocked` + require explicit reviewed IDs; không vượt `sealed`/override lock.

### UI / Obsidian / skills

- `dashboards/` thêm hoặc cập nhật Yield overview: own balance từng yield, parent bank, tỷ trọng, nạp/rút/lãi theo kỳ, reconciliation delta, transfer history source/destination.
- Cập nhật `accounts/yield-pockets/` nếu frontmatter/type convention đổi; không hardcode số dư/lãi.
- Rà soát tối thiểu: `skills/banking/yield-interest/SKILL.md`, `skills/transactions/submit-txn/SKILL.md`, `skills/reports/reconcile-statement/SKILL.md`, `skills/reports/research-analytics/SKILL.md`, `skills/wealth/wealth-gold/SKILL.md`, `skills/SKILL.md`, `skills/_INDEX.md`.
- Rule mới trong skills: Bank ↔ Yield là một transfer chuẩn 2 leg; không ghi `income` thủ công để bù; luôn `confirm=false` trước và không retry write sau MCP timeout >10s.

## Test & Evidence Requirements

1. Local D1/dev DB integration:
   - Bank -> Yield = đúng 2 rows, family total invariant giữ nguyên.
   - Yield -> Bank = đúng 2 rows, family total invariant giữ nguyên.
   - Same request retry = idempotent replay, không row thứ 3/4.
   - Legacy 3-leg root + helper được detect; dry-run canonicalizes về đúng 2 leg.
   - Reverse-direction and same timestamp/amount ambiguity được giữ ở blocked, không guess.
   - Sealed row blocks migration unless explicit override workflow.
2. Read compatibility: snapshot/accounts/transactions/reconciliation trả đúng account/parent/target semantics; analytics totals không double count.
3. Write compatibility: `submit_finance_transaction`, batch submit, update/delete linked legs, duplicate guard giữ behavior.
4. Migration evidence:
   - before/after per-account and family balances.
   - row-level UUID manifest.
   - backup path/checksum.
   - post-apply invariant query count = 0 for malformed active groups.
5. Architecture tests và MCP registry contract giữ 47 tools/fingerprint hiện hành.

## Stop Conditions

- Stop before production write nếu thiếu backup, dry-run report, user approval, hoặc balance invariant không chứng minh bằng query.
- Stop nếu affected group chạm sealed transaction mà không có explicit reviewed IDs/override.
- Stop nếu migration plan làm family total thay đổi mà không có external income/expense đã giải thích.
- Stop và báo connector stuck nếu MCP không phản hồi trong 10s; không retry write bằng key mới.

## Agent Prompt (copy/paste)

```text
Bạn đang làm việc trên repo `finance-manage-ag` (stack Turso/SQLite, Cloudflare Workers/Pages MCP bridge, Obsidian/Markdown vault dashboard và các module skills theo domain: transactions, banking, debt, cards, reports, wealth).

Hãy thiết kế và triển khai feature **Yield Pocket Accounts (Tài khoản Yield độc lập)** + **Migration lịch sử chuyển Bank ↔ Yield** + **Dashboard Markdown & cập nhật Skills**, tuân thủ nguyên tắc an toàn dữ liệu. Đây là Phase 8Y ưu tiên P0 và phải hoàn thành trước Phase 8C balance snapshot; không sửa logic Vision/OCR trừ khi cần expose yield account semantics cho draft.

Đọc trước: HANDOVER-MEMORY.md mục 11, plans/sprint-8-samsung-vision-router/PLAN.md và file task này. Kiểm tra các file hiện có trước khi thiết kế, đặc biệt `src/ledger/prepare.mjs`, `mutation_guard.mjs`, `duplicate_guard.mjs`, `delete.mjs`, `finance/http_reads.mjs`, `finance/indexed_reads.mjs`, `analytics/*`, `finance_create.mjs`, schema/views, test reviewed-mutations/atomic receipts, accounts/yield-pockets và dashboard views.

### 1. Schema & Account Model (Turso / DB)
- Thêm hỗ trợ tài khoản yield độc lập (ưu tiên `account_type='yield'` hoặc field/role tương đương phù hợp schema, nhưng giữ tương thích row legacy `bank/savings + parent_id`).
- Khi chuyển tiền giữa Bank chính và Yield (`Bank -> Yield` hoặc `Yield -> Bank`): tạo đúng **1 cặp 2 leg** transfer/Internal Transfer với source (`account_id`) và destination (`from_account_id` theo convention hiện hành, hoặc target field additive nếu có chứng cứ kỹ thuật), không sinh leg helper/expense gốc dư và không làm sai family total.
- Giữ tương thích read/write: `get_finance_snapshot`, `get_finance_transactions`, `get_finance_accounts`, `submit_finance_transaction`, batch submit, `seal_account_reconciliation`, update/delete linked group.

### 2. Migration Script (Dry-run trước, Backup & Idempotent)
- Viết migration xử lý các chuyển `VPBank ↔ Vpbank Premier` và yield pocket khác (Shinhan/MSB khi dữ liệu có).
- Bắt buộc `--dry-run`, `--apply`, `--output`, `--backup-dir`; production apply cần approval riêng.
- Dry-run in affected UUIDs, leg cũ/mới, planned action, before/after từng account và parent family, blockers sealed/ambiguous.
- Backup dữ liệu liên quan trước apply, idempotent rerun, persistent/deterministic migration marker, không commit secret/backup Live DB.
- Chuẩn hóa nhóm legacy `:yield-out`, `:yield-in`, notes marker và reciprocal 3-leg theo đúng 2 leg; group mơ hồ giữ blocked, không guess.
- Tôn trọng locked/sealed rows; chỉ override qua flow được review rõ ràng.

### 3. Dashboard Markdown
- Cập nhật/tạo Yield dashboard: số dư từng hũ, bank mẹ, tỷ trọng, lịch sử nạp/rút/lãi, chênh lệch đối soát và source/destination.
- Dữ liệu động từ Live DB/snapshot; tương thích DataviewJS, Templater, Obsidian Online; không hardcode số dư/rule.

### 4. Skills & Agent Docs
- Rà soát/update tối thiểu `banking/yield-interest`, `transactions/submit-txn`, `reports/reconcile-statement`, `reports/research-analytics`, `wealth/wealth-gold`, master skill/index.
- Agent phải tạo/filter yield và Bank ↔ Yield theo source/destination; không dùng `income` bù thủ công; luôn preview `confirm=false`; nếu MCP timeout >10s thì dừng, không retry write bằng key mới.

### 5. Batch Template Boundary
- `batches/templates/mbb.xlsx`, `vib.xlsx`, `_TEMPLATE_SCHEMAS.md` và `scripts/batch_xlsx.py` đã tồn tại và hoạt động. Không dựng lại batch engine trong phase này. Chỉ onboard template ngân hàng mới khi user cung cấp file và yêu cầu riêng.

### Quy trình làm việc bắt buộc
1. Tạo branch riêng từ main; liệt kê các file dự kiến sửa/tạo và thiết kế schema + quy tắc 2 leg trước khi code.
2. Viết/đổi code tối thiểu theo local patterns; test local D1/dev trước.
3. Chạy `--dry-run` trên DB dev/local, báo before/after + malformed groups + backup plan. Không apply Turso production trong phase code.
4. Sau approval riêng mới được apply production; verify UUID/checksum/family balance, rồi cập nhật HANDOVER.
5. PR từng bước; CI + architecture + dry-run pass; merge, deploy và xác minh `x-finance-build-id`.

### Yêu cầu đầu ra
1. Liệt kê file sửa/tạo và tóm tắt schema + quy tắc đúng 2 leg.
2. Báo kết quả dry-run/local DB trước khi đề xuất apply production.
3. Liệt kê file skill và dashboard `.md` đã cập nhật.
4. Báo rõ files batch template có sẵn và xác nhận không rebuild chúng.
```
