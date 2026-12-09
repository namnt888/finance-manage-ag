---
name: reconcile-statement
description: Reconcile bank or credit card monthly statements (PDF/CSV/image/text) against Live DB transactions for a specific persisted_cycle_tag.
triggers:
  - /reconcile
  - đối soát sao kê
  - kiểm tra sao kê
---

# Skill: Statement Reconciliation (`reconcile-statement`)

## 0. Fast Path — Chống suy nghĩ lan man (BẮT BUỘC)
- Câu hỏi dạng **"số dư X hiện tại?"** → **đúng 1 lệnh** `python3 scripts/neon_cli.py balances` (hoặc 1 call MCP `get_finance_snapshot`), lọc account liên quan, trả lời ngắn. **KHÔNG** parse CSV, **KHÔNG** pull lịch sử, **KHÔNG** gọi CLI + MCP + SQL cùng lúc.
- Cross-check chỉ khi: (a) user nói số liệu lệch/sai, (b) chuẩn bị ghi/xoá DB, (c) đang đối soát chính thức cần chứng minh. Đọc-only bình thường ≤ 2 tool calls.
- 6 lệnh kiểm tra chéo cho một câu "số dư" là **lỗi quy trình**, không phải cẩn thận.
- Không mở đầu bằng kế hoạch dài: chạy lệnh, rồi báo 3–4 dòng (số dư own/available + nguồn).

## 0b. Rebuild một kỳ từ sao kê — luật kỹ thuật
- Xoá theo nhóm: leg của transfer có `[txn:<root>]` phải xoá kèm root trong **cùng** call (`txn_ids: [...]`); xoá lẻ bị `DELETE_REJECTED`.
- Nếu đối tác của cặp nằm ở account khác (VIB/Sacombank/Vcb Digi), **đừng xoá** — giữ nguyên cặp đó và **loại trừ** đúng dòng sao kê tương ứng (khớp `date + amount + chiều`) khỏi danh sách insert.
- Insert chuyển nội bộ phải dùng `type: "transfer"` + `target_account_name` (Bridge tự tạo 2 leg có link). Insert 2 leg riêng lẻ bị chặn với lỗi "…expense separately".
- `submit-batch`: chỉ dùng **một** trong hai (`--json` **hoặc** `--file`); truyền cả hai → `VALIDATION_ERROR`.
- Kết thúc rebuild: `set_account_opening_balance` (`opening_date`, `target_balance`, `confirm: true`) để khoá số dư đầu kỳ về số thực, rồi `sync-snapshot`.

## 0c. Seal + audit "txn ảo" sau rebuild
- `seal_account_reconciliation` bắt buộc: `account_name`, `as_of_at`, `reconciled_by`, `verified_available_balance` (available của cả cụm, gồm hũ), tuỳ chọn `verified_own_balance`. Preview trả `difference` — chỉ confirm khi cả 3 = 0. Seal khoá **toàn bộ** txn của cụm (VPBank + hũ) đến `as_of_at`, nên sau đó sửa phải `override_lock`.
- Xuất danh sách đã reconcile: `SELECT ... WHERE recon_checkpoint_id='<checkpoint>'` (có `reconciled_at`, `recon_status='locked'`), ghi ra `reconcile/active/reconciled-<date>-<account>.csv` (đã ignore).
- Bộ kiểm tra "txn ảo" tối thiểu 4 test:
  1. **Multiset compare** sao kê vs DB theo `(ngày local, amount, chiều)` — thừa/thiếu phải bằng 0 (trừ dòng Balance Adjustment).
  2. **Duplicate**: `GROUP BY account, type, amount, substr(occurred_at,1,16) HAVING COUNT(*)>1`.
  3. **Orphan leg**: leg có `from_account_id` mà không có leg đối ứng — nhưng so với **cửa sổ ±3 ngày và ±3% số tiền** (sao kê/DB lệch ngày do đi qua nửa đêm), nếu so exact sẽ báo sai.
  4. `amount<=0`, `status<>'posted'`, và đếm cặp `Internal Transfer` khớp số dòng chuyển hũ trong sao kê.
- Backup trước khi xoá: `reconcile/backups/*.json` **không được track git** (`git rm --cached` nếu lỡ commit) vì chứa số tiền + nội dung giao dịch.

## 0d. Rebuild làm mất chủ nợ (person/cycle) — cách khôi phục
- Rebuild insert lại txn **không kèm `person_id` / `debt_cycle_tag`** → row thành vô chủ, sheet công nợ (lọc theo person) mất dòng dù DB vẫn đủ tiền. Dấu hiệu: `SELECT COUNT(*) FROM transactions WHERE occurred_at>='<start>' AND account_id=<acct> AND person_id IS NULL`.
- Nguồn khôi phục duy nhất là `transaction_audit_log`: `SELECT before_json FROM transaction_audit_log WHERE created_at>='<ngày rebuild>' AND operation='delete'` → lọc `before_json` có `person_id`.
- Ghép row cũ ↔ row thay thế bằng `type + amount + ngày ±1`; khi có nhiều ứng viên (vd 2 dòng cùng số tiền trong 1 ngày) **ưu tiên note sao kê chứa tên người** ("Tuan ck nam") chứ không lấy dòng đầu.
- Gán lại bằng MCP `update_finance_transaction` với `updates[]` (tối đa 50/lần; mỗi item `{txn_id, changes:{person_name, debt_cycle_tag, category_name, is_sync_sheet}, override_lock:true}`) — `neon_cli.py update-txn` **không có** `--person`. Preview trước (`confirm` bỏ trống) rồi mới confirm.
- Update này có queue sync sheet cho từng cycle bị đổi (`sheet_syncs[].status = queued`) nhưng **background sync không đảm bảo chạy xong** — vẫn phải xác minh bằng `python3 scripts/neon_cli.py sync-sheet --person <tên> --cycle <kỳ>` (chạy 1 lần/cycle) và đọc `gas_response.count` (số dòng GAS ghi vào tab) so với số row DB thoả `status='posted' AND is_sync_sheet=1 AND COALESCE(debt_cycle_tag,persisted_cycle_tag)='<kỳ>'`.
- Tab sheet **không** hiện row `is_sync_sheet=0` (đơn huỷ chờ hoàn, cặp chuyển nội bộ ẩn) — chênh lệch count là bình thường, phải liệt kê row ẩn trước khi báo lỗi.
- MCP `sync_person_sheet` bị deadline 8.5s nên thường trả `MCP_TOOL_TIMEOUT` dù GAS vẫn chạy; dùng CLI cho việc này.
- Sau khi xong, kiểm tra `neon_cli.py debts` theo person: `net_debt` từng cycle phải về ~0 (hoặc đúng số còn nợ), `txn_count` tăng tương ứng số dòng đã gán.

## 1. Reconciliation Steps
1. **Query Recorded Transactions for Card & Cycle:**
   - Prefer MCP: `get_finance_transactions(account_name, cycle_tag, from_date?, to_date?, limit=20)` with `limit <= 50`.
   - Do not scan Google Drive or request unrestricted SQL for a normal reconciliation.
   - Keep one bank/card group per chat and attach only that group's statements.
   - CLI fallback:
   ```bash
   python3 scripts/neon_cli.py sql "SELECT id, occurred_at, amount, final_price, notes, shop_source, person_name FROM public.v_transactions_enriched WHERE LOWER(account_name) = LOWER($1) AND persisted_cycle_tag = $2 AND status = 'posted' ORDER BY occurred_at ASC" --params '["Shinhan Supreme", "2026-11"]'
   ```
2. **Compare Against Statement Lines:**
   - Match by `(Date ± 2 days, Exact Amount)`.
   - Flag **Missing in DB** (unrecorded transactions or auto FX/annual fees).
   - Flag **Amount Drift** (FX fee difference or tip).
   - Flag **Duplicate in DB**.
   - Bank ↔ Yield: đối chiếu hai leg `Internal Transfer` theo nguồn/đích, số tiền và thời gian; khoản chi ngoài legacy là giao dịch riêng, không xóa để ép nhóm còn hai dòng. Nhóm mơ hồ phải review thủ công.
3. **Propose Fixes:** Present a clean markdown diff table and ask for user confirmation before inserting missing rows via `scripts/neon_cli.py submit-txn`.

## 4. Reconciliation Checkpoint & Lock

1. After statement and Live DB are fully matched, call `seal_account_reconciliation` with `confirm=false`.
2. The verified available/debt values must exactly match `get_finance_snapshot`; do not seal a mismatched balance.
3. On approval, call again with `confirm=true` and the same account/scope. The tool creates a checkpoint and marks posted transactions through `as_of_at` as `locked` (or `reconciled` when `lock_existing_txns=false`).
4. Future-period research uses `get_finance_transactions(after_checkpoint=true)` so old locked history is not reread.
5. Update/delete of a locked transaction returns `LOCKED_RECONCILED_TXN`; use `override_lock=true` only with explicit user review. Override clears that transaction's lock metadata.
