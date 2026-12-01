# `finance-manage-ag` — Claude / Agent Operating Instructions

Đọc và tuân thủ toàn bộ quy tắc tại [AGENTS.md](AGENTS.md) và danh mục skill mới tại [skills/_INDEX.md](skills/_INDEX.md).

## Sprint 8 Resume State (2026-12-01)
- Vision/OCR 8A/8B đã live; Bridge production hiện build `162e32792fb296ea4e488a821f0b4f780c72d0f2` qua #64, Turso primary không fallback, 47 tools/fingerprint `fnv1a-729ebfd6`: bank-agnostic parser, Cloudflare → Gemini hedged fallback, Telegram draft card, category/account/person picker, số dư/STK matching.
- Phiếu chuyển nội bộ khớp unique STK → `Internal Transfer`; ambiguity hiện picker nguồn/nhận + `📋 Copy lệnh`. Copy/draft không ghi DB.
- **8Y đã hoàn tất phạm vi production được duyệt:** 30 cặp canonical, gồm 29 nhóm balance-neutral và một correction chỉ rút hũ đã preview/approve; full backup/restore và postcheck pass. Ba sự kiện cũ deferred giữ nguyên/chưa đối soát. Dashboard private và master + 17 skill đã phát hành; không apply lại migration. Bằng chứng: [PHASE-8Y-YIELD-POCKETS.md](plans/sprint-8-samsung-vision-router/PHASE-8Y-YIELD-POCKETS.md).
- **Tiếp theo 8C:** `balance_snapshot` read-only theo đúng own/family balance + image idempotency; rồi 8D HTTP Shortcuts/E2E. Không coi ba ngoại lệ là đã reconcile hay tự tạo adjustment. Nguồn chi tiết: [HANDOVER-MEMORY mục 11](HANDOVER-MEMORY.md#11-handover-2026-12-01--sprint-8-vision-router--telegram-draft-intelligence) + [Sprint 8 PLAN](plans/sprint-8-samsung-vision-router/PLAN.md).

## ⚠️ Thay Đổi Cấu Trúc `skills/` (Bắt Buộc Biết)
- Mỗi skill nghiệp vụ nằm trong folder mang tên skill: `skills/<domain>/<skill-name>/SKILL.md`.
- Tên file luôn là **`SKILL.md`** (đúng hoa/thường) để upload Gemini; tên chức năng nằm ở folder và frontmatter `name`. Không tạo bản sao `.md` theo tên skill ở ngoài folder.
  - `skills/transactions/`: `submit-txn/SKILL.md`, `samsung-image-to-txn/SKILL.md`, `refund-flow/SKILL.md`
  - `skills/banking/`: `salary-flow/SKILL.md` *(Vcb Salad)*, `services-cron/SKILL.md` *(Vcb Digi & monthly services)*, `batch-transfer/SKILL.md`, `card-autopay-cycle/SKILL.md` *(Auto-Pay 3 giai đoạn & `/autopay`)*, `yield-interest/SKILL.md`
  - `skills/debt/`: `repay-debt/SKILL.md`, `debt-rollover/SKILL.md`
  - `skills/cards/`: `card-advisor/SKILL.md`, `card-rule-fetcher/SKILL.md`
  - `skills/reports/`: `monthly-report/SKILL.md`, `reconcile-statement/SKILL.md`, `research-analytics/SKILL.md`
  - `skills/wealth/`: `wealth-gold/SKILL.md`
  - `skills/testing/`: `e2e-db-read-write/SKILL.md` *(bộ test E2E nhiều Pha kiểm tra kết nối dùng chung Turso & full quyền read/write)*
- File tổng [skills/SKILL.md](skills/SKILL.md) là router duy nhất cần `@` mỗi chat Gemini; upload sẵn master + 17 skill vào Knowledge của cùng Gem. Router tìm skill bằng trường `name` duy nhất, không dựa vào tên `SKILL.md` trùng nhau hay yêu cầu `@` toàn bộ.
- [skills/_INDEX.md](skills/_INDEX.md) liệt kê đủ 17 skill. Link không tự nạp tài liệu; khi cập nhật phải thay đúng file Knowledge, bỏ bản cũ và giữ `name`. Nếu một skill không truy cập được, chỉ yêu cầu bổ sung skill đó.

## 🔒 Quy Tắc Chống Bịa, Chống Lặp & Fast-Path
1. Khi reconnect MCP, gọi `get_finance_health`/`ping` để xác nhận backend/tool list (**47 tools** trên legacy connector tại lần kiểm tra gần nhất; xác minh deployment thực tế) và `get_finance_database_status` để biết DB thực tế phục vụ. Với Gemini ưu tiên `/mcp/read` (`finance_read`) và `/mcp/write` (`finance_write`), mỗi connector chỉ 1 action. Research/analytics/audit: xem [skills/reports/research-analytics/SKILL.md](skills/reports/research-analytics/SKILL.md); retry write sau timeout phải dùng lại cùng `idempotency_key`. Trước khi submit giao dịch, gọi **1 lần** `get_finance_context` (MCP) hoặc `python3 scripts/neon_cli.py context` (CLI) để lấy đủ `accounts`, `people`, `categories`, `shops`.
2. Sau khi ghi dữ liệu (`submit_finance_transaction` / `submit_finance_transactions_batch` / `submit-txn` / `submit-batch`), **BẮT BUỘC** in ra UUID `id` thật từ Live DB (Turso) và số dư cập nhật từ DB. Không tự tính nhẩm số dư hay xác nhận khi chưa có `id`.
3. **Chống chạy lặp gây chậm & Tri-Backend (`Turso | D1 | legacy Postgres`):**
   - Chỉ gọi `sync-sheet` **tối đa 1 lần** cho mỗi `(person, cycle)` trong 1 lượt (GAS thường mất 30–60s; **KHÔNG** chạy lại lần 2 hoặc `curl` probe URL GAS).
   - Không đọc lại `neon_cli.py` / `Code.js` / SQL schema nếu skill đã nêu rõ cơ chế. Ưu tiên xử lý gọn trong **≤ 3–4 tool calls**.
   - DB chính hiện chạy **Turso/libSQL (`DB_BACKEND=turso`)**, giữ Cloudflare D1 fallback (`DB_BACKEND=d1`) và legacy Postgres/Neon (`DB_BACKEND=postgres`); backup Turso chạy hàng ngày qua GitHub Actions.
4. **Quy tắc hiển thị (Output Format):**
   - Chỉ trả đúng tài khoản/người được hỏi (không liệt kê lan man các thẻ cùng bank nếu không được yêu cầu).
   - Luôn trình bày số dư, cashback và công nợ bằng **Markdown Table** gọn gàng (tách riêng bảng **Bank/Hũ** chỉ có `Số dư riêng | Tổng khả dụng (+Hũ)` và bảng **Thẻ tín dụng** có `Khả dụng | Dư nợ | Hạn mức | CB Còn`).
5. Với `Vcb Salad` (`9389191959`) xem [skills/banking/salary-flow/SKILL.md](skills/banking/salary-flow/SKILL.md); với `Vcb Digi` (`0441000804422`) & dịch vụ monthly xem [skills/banking/services-cron/SKILL.md](skills/banking/services-cron/SKILL.md); với chu trình Auto-Pay cụm thẻ xem [skills/banking/card-autopay-cycle/SKILL.md](skills/banking/card-autopay-cycle/SKILL.md).
6. **Git Branching Rule (BẮT BUỘC):** Khi code/chỉnh sửa Obsidian UI (`dashboards/**`), Worker Bridge, scripts hoặc docs/skills, **BẮT BUỘC** tạo branch riêng từ `main` (`ui/...`, `feat/...`, `fix/...`, `docs/...`), commit & push lên branch đó để user review — **KHÔNG** commit/push trực tiếp đè lên `main` trừ khi user yêu cầu merge rõ ràng.
