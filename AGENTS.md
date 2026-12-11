# `finance-manage-ag` — Zero-Code / Agent-First Operating Rules

This repository is a **Zero-Code / Agent-First Personal Finance & Credit Card Cashback System**.
All application UI and middleware have been replaced by:
1. **Deterministic Database Engine (Tri-Backend Dynamic):** **Turso/libSQL (mặc định `DB_BACKEND=turso`)**, Cloudflare D1 fallback (`DB_BACKEND=d1`) hoặc legacy Postgres/Neon (`DB_BACKEND=postgres`), với cùng SQL views tương thích SQLite (`database/d1/01_schema.sql`) và schema Postgres (`database/schema/`, `database/functions/`).
2. **Obsidian Knowledge Base & Dashboards:** Markdown files (`accounts/`, `people/`, `config/`, `dashboards/`) compatible with macOS and iPadOS.
3. **Agent Tools:** Python CLIs `scripts/neon_cli.py` and `scripts/batch_xlsx.py`; local Turso mode invokes the bundled `@libsql/client` Node helper while Bridge mode needs only the HTTP token.

---

## 🚨 Core Invariants (DO NOT VIOLATE)

1. **Zero Mental Arithmetic (Deterministic Math Only):**
   - **NEVER** calculate `available_balance`, `net_debt`, or `remaining_cb_cap` mentally in the LLM prompt.
   - Always query Live DB views via `python3 scripts/neon_cli.py balances | debts | cashback | pending-batches` or Finance OS Bridge MCP tools.
2. **Protect Secrets:**
   - `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` live exclusively in `.env.local`, Cloudflare secrets and GitHub Actions secrets. Legacy `NEON_DATABASE_URL` is fallback-only.
   - **NEVER** print, log, or commit `.env.local`, Turso tokens or any database credential into Markdown files or git commits.
3. **Immutable Append-Only Ledger:**
   - Never overwrite historical balances directly in `accounts`. All balance changes flow through `public.transactions` (`status = 'posted'`).
   - Use `BATCH_CLEARING_ID = '88888888-9999-9999-9999-888888888888'` for 2-way batch clearing transfers.
4. **Universal Batch Excel Generation:**
   - Never build `.xlsx` files from scratch with unstyled tables.
   - Always use `python3 scripts/batch_xlsx.py` which clones `batches/templates/<bank>.xlsx` (`mbb.xlsx`, `vib.xlsx`, or any newly added template) preserving 100% of XML styles, dropdown validations, and bank lookup sheets.
5. **Anti-Loop & Fast-Path Execution (Áp dụng cho MỌI Skill):**
   - **1 lần `sync-sheet` / `(person, cycle)` / lượt:** GAS Web App thường mất 30–60s phản hồi. Chỉ gọi `sync-sheet` **tối đa 1 lần**; **TUYỆT ĐỐI KHÔNG** chạy lặp lại lần 2 hoặc tự `curl` probe vào URL GAS trừ khi user yêu cầu debug GAS.
   - **Không grep/đọc lại source code (`neon_cli.py`, `Code.js`, schema SQL)** khi skill đã ghi rõ quy tắc. Chỉ query 1 lệnh SQL/CLI kiểm tra DB, hoàn thành tác vụ thông thường trong **≤ 3–4 tool calls**.
   - **Giảm tải context agent:** tìm trong source repo và docs trước, giữ `.gitignore` khi search; không nạp bundle/generated/vendor trong `node_modules/` (ví dụ `wrangler-dist/cli.js`) vào context. Chỉ đọc đoạn giới hạn khi thật sự cần debug dependency sau khi đã kiểm tra docs/log/CLI help; chạy Wrangler để deploy không đồng nghĩa phải đọc source bundle. Đây là tối ưu context, không thay đổi tài nguyên runtime Worker.
   - **Bắt buộc UUID Receipt:** Mọi lệnh tạo/sửa/xoá giao dịch đều phải in ra UUID `id` thật từ Live DB (Turso).
   - **Local Agent Fast-Path (xem [LOCAL-AGENT.md](LOCAL-AGENT.md)):** Rule `confirm=false` preview trong `GEMINI.md` **CHỈ áp dụng cho Gemini Online MCP / Telegram**. Agent local có full quyền CLI (`scripts/neon_cli.py`), không cần kết nối MCP; khi user đưa rõ UUID + giá trị sửa cụ thể (ví dụ `<uuid> update amount = 378750`), chạy thẳng `python3 scripts/neon_cli.py update-txn --txn-id <uuid> --amount <val>` trong 1 lượt, không preview và không hỏi lại.
6. **Git Branching Workflow (BẮT BUỘC — KHÔNG Push Trực Tiếp Lên `main`):**
   - Mọi thay đổi code, Worker Bridge, SQL, Skill, hoặc **Obsidian Dashboard / UI (`dashboards/**`)** **BẮT BUỘC** phải tạo branch riêng từ `main` trước khi commit & push (ví dụ: `git checkout -b ui/obsidian-<slug>`, `feat/<slug>`, `fix/<slug>`, `docs/<slug>`).
   - **TUYỆT ĐỐI KHÔNG** commit/push trực tiếp đè lên nhánh `main` ở mỗi lần sửa. Push lên branch mới và báo tên branch (hoặc link PR) để user kiểm tra trước; chỉ merge vào `main` khi user xác nhận rõ ràng.
7. **Phase 5D recovery:** Đọc [HANDOVER-MEMORY.md mục 10](HANDOVER-MEMORY.md#10-handover-2026-11-26--phase-5d-chưa-hoàn-tất) và [DONE.md](plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/DONE.md). Telegram và Sheet chưa được xác minh end-to-end; Volunteer/cap có dữ liệu chưa đủ. Không coi `null` là `0`, không ghi đè snapshot local ngoài scope và luôn kiểm tra deployment thực tế.
8. **Sprint 8 handoff:** Đọc [HANDOVER-MEMORY.md mục 11](HANDOVER-MEMORY.md#11-handover-2026-12-01--sprint-8-vision-router--telegram-draft-intelligence) và [Sprint 8 PLAN](plans/sprint-8-samsung-vision-router/PLAN.md) trước khi sửa OCR/Telegram. Phase 8A/8B đã live; không hardcode provider/bank layout; ảnh transaction chỉ tạo draft và STK chỉ được đối chiếu trong Worker với Live DB. **8Y đã hoàn tất phạm vi production được duyệt**, không apply lại; ba sự kiện lịch sử deferred giữ nguyên/chưa đối soát. Tiếp theo là 8C (`balance_snapshot` read-only + image idempotency), rồi 8D (HTTP Shortcuts/E2E); trạng thái 8Y: [PHASE-8Y-YIELD-POCKETS.md](plans/sprint-8-samsung-vision-router/PHASE-8Y-YIELD-POCKETS.md).

---

## 🧭 Skill Routing Table (xem danh mục đầy đủ tại [skills/_INDEX.md](skills/_INDEX.md))

Mỗi skill dùng `skills/<domain>/<skill-name>/SKILL.md`: tên nghiệp vụ là tên folder, file luôn là `SKILL.md` để upload Gemini. [File tổng](skills/SKILL.md) vẫn được giữ; không tạo lại các file `<skill-name>.md` cũ.

| User Intent / Slash Command | Skill File to Read | CLI Tool |
|---|---|---|
| `/submit`, ghi giao dịch, chi tiêu, thu nợ | [skills/transactions/submit-txn/SKILL.md](skills/transactions/submit-txn/SKILL.md) | `python3 scripts/neon_cli.py submit-txn` |
| Sửa giao dịch theo UUID (`update amount/note/category`) | [LOCAL-AGENT.md](LOCAL-AGENT.md) | `python3 scripts/neon_cli.py update-txn --txn-id <UUID> --amount <N>` |
| `/salary`, nhận lương `Vcb Salad`, trả `VCB Visa Signature` | [skills/banking/salary-flow/SKILL.md](skills/banking/salary-flow/SKILL.md) | `python3 scripts/neon_cli.py submit-batch` |
| `/services-cron`, `Vcb Digi`, Google One / YouTube / iCloud | [skills/banking/services-cron/SKILL.md](skills/banking/services-cron/SKILL.md) | `python3 scripts/neon_cli.py run-services-cron` |
| `/batch`, xuất file batch MBB/VIB, thêm mẫu batch mới | [skills/banking/batch-transfer/SKILL.md](skills/banking/batch-transfer/SKILL.md) | `python3 scripts/batch_xlsx.py` |
| `/autopay`, nhắc hạn & tự động hạch toán cụm thẻ tín dụng | [skills/banking/card-autopay-cycle/SKILL.md](skills/banking/card-autopay-cycle/SKILL.md) | Telegram `/autopay` · MCP `get_card_autopay_cycles` |
| `/interest`, số dư sinh lời VPBank/MSB/Shinhan | [skills/banking/yield-interest/SKILL.md](skills/banking/yield-interest/SKILL.md) | `python3 scripts/neon_cli.py balances` |
| `/repay`, tất toán công nợ theo người & kỳ | [skills/debt/repay-debt/SKILL.md](skills/debt/repay-debt/SKILL.md) | `python3 scripts/neon_cli.py repay-debt` |
| `/rollover`, đáo nợ / chuyển kỳ nợ cá nhân | [skills/debt/debt-rollover/SKILL.md](skills/debt/debt-rollover/SKILL.md) | `python3 scripts/neon_cli.py rollover-debt` |
| `/refund`, hoàn tiền / chờ hoàn | [skills/transactions/refund-flow/SKILL.md](skills/transactions/refund-flow/SKILL.md) | `python3 scripts/neon_cli.py submit-txn` |
| `/advisor`, đi ăn/mua sắm quẹt thẻ gì | [skills/cards/card-advisor/SKILL.md](skills/cards/card-advisor/SKILL.md) | `python3 scripts/neon_cli.py cashback` |
| `/card-rule`, thêm thẻ mới / tự tìm rule thẻ trên `rcgv.vn` | [skills/cards/card-rule-fetcher/SKILL.md](skills/cards/card-rule-fetcher/SKILL.md) | `python3 scripts/rcgv_card_rules.py search / fetch` |
| `/reconcile`, đối soát sao kê thẻ/bank | [skills/reports/reconcile-statement/SKILL.md](skills/reports/reconcile-statement/SKILL.md) | `python3 scripts/neon_cli.py sql` |
| `/image-txn`, đọc ảnh chụp màn hình bank/VietQR | [skills/transactions/samsung-image-to-txn/SKILL.md](skills/transactions/samsung-image-to-txn/SKILL.md) | `python3 scripts/neon_cli.py submit-txn` |
| `/wealth`, `/gold`, vàng SJC/9999, chứng chỉ quỹ | [skills/wealth/wealth-gold/SKILL.md](skills/wealth/wealth-gold/SKILL.md) | `python3 scripts/neon_cli.py balances --type investment` |
| `/report`, báo cáo tài chính & cashback hàng tháng | [skills/reports/monthly-report/SKILL.md](skills/reports/monthly-report/SKILL.md) | `python3 scripts/neon_cli.py` |
| `/e2e-test`, test kết nối Turso & full quyền read/write nhiều Pha | [skills/testing/e2e-db-read-write/SKILL.md](skills/testing/e2e-db-read-write/SKILL.md) | `python3 scripts/neon_cli.py` · MCP `finance_read`/`finance_write` |
