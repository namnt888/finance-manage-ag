# Sprint 6 Plan — Bridge Slimming (Làm Nhẹ Cloudflare Worker Bridge, Zero Regression)

- **Branch:** `plan/sprint-6-bridge-slimming` (mỗi Phase thực thi sẽ tách PR nhỏ từ `main` sau khi plan được duyệt)
- **Trạng thái:** `DRAFT — CHỜ REVIEW` *(chưa sửa code runtime)*
- **Baseline hiện tại:** `bridges/cloudflare-worker/src/` có **15.294 LOC** trải trên 11 thư mục (`ledger/`, `finance/`, `analytics/`, `autopay/`, `telegram/`, `http/`, `mcp/`, `infrastructure/`, `core/`, `samsung/`, `ui/`).

---

## 1. Mục tiêu & Ranh giới "Zero-Code / Agent-First"

| Tầng | Vai trò | Nguyên tắc |
|---|---|---|
| **Agent + `SKILL.md`** | Hiểu ngôn ngữ tự nhiên, tư vấn chọn thẻ, đối soát, tổng hợp báo cáo, điều phối workflow | Không hardcode nghiệp vụ mềm vào Worker |
| **Worker Bridge ("Két sắt luật cứng")** | Chỉ giữ **deterministic math, atomic multi-leg writes, guardrails, auth, cron & webhooks** | Nhẹ, dễ đọc, zero dead code, không lặp logic |

### 🔒 Danh sách Core Guardrails BẮT BUỘC GIỮ NGUYÊN (KHÔNG XOÁ)
1. **Idempotency Key (`finance_idempotency`):** Replay an toàn khi Gemini/CLI timeout & retry (`05_add_write_reliability.sql`).
2. **Duplicate Guard 10 phút (`src/ledger/duplicate_guard.mjs`):** Chặn ghi trùng `(account_id, type, amount, occurred_at, notes)` trong cửa sổ 10 phút hoặc trùng timestamp trong ngày (`DUPLICATE_TRANSACTION_SKIPPED`).
3. **Reconciliation Lock (`src/ledger/reconciliation_lock.mjs`):** Chặn sửa/xoá giao dịch đã chốt sao kê (`LOCKED_RECONCILED_TXN`) trừ khi có `override_lock=true`.
4. **Atomic Multi-Leg Ledger (`src/ledger/prepare.mjs`, `submit.mjs`, `update.mjs`, `delete.mjs`):** Rút Hũ sinh lời 2 chân, tính `final_price`, `persisted_cycle_tag`, background `ctx.waitUntil()` GAS sync.
5. **Indexed Reads (`src/finance/indexed_reads.mjs`, `src/ledger/summaries.mjs`):** Giữ mức tiêu thụ Turso Rows Read thấp.
6. **Toàn bộ flow đang vận hành:** Gemini `/mcp/read` & `/mcp/write`, CLI `/api/transactions`, Telegram `/autopay` `/balance` `/debts`, Samsung Webhook, Obsidian `🔄 Live DB`, Hourly Cron.

---

## 2. Phân tích điểm phình hiện tại (Top Modules)

| Khu vực | LOC / Size | Nguyên nhân phình | Hướng tinh gọn |
|---|---|---|---|
| `infrastructure/database/postgres.mjs` + nhánh dual-dialect | ~600–900 LOC rải khắp `src/` | Legacy Neon Postgres đã ngưng làm primary nhưng vẫn còn nhánh `if (isPostgres)` & cú pháp `::uuid`/`AT TIME ZONE` | **Phase 6A:** Gỡ khỏi Worker runtime (giữ D1 làm read-only emergency fallback) |
| `finance/reads.mjs` + `http_reads.mjs` | 821 + 245 LOC | Còn nhánh view-scan cũ song song `indexed_reads.mjs`; phải giữ ngoại lệ `<= 827 LOC` trong `architecture.test.mjs` | **Phase 6B:** Gỡ nhánh thừa, hợp nhất query indexed, đưa `reads.mjs` xuống `< 450 LOC` |
| `mcp/registry.mjs` + `http/routes/mcp.mjs` | 512 + 502 LOC | Duy trì song song legacy `/mcp` (47 tools) + `/mcp/read` + `/mcp/write` + `/mcp/simulate` và schema lặp boilerplate | **Phase 6C:** Data-driven tool schema & đánh giá lộ trình thu gọn legacy `/mcp` |
| `obsidian_sync.mjs` (495), `system_automation.mjs` (484), `autopay/` (92KB), `telegram/` (132KB) | ~3.500+ LOC | Nhiều automation sống chung 1 Worker | **Phase 6D (Optional):** Chỉ rà soát tách/gọn các phần không thuộc critical path nếu user duyệt |

---

## 3. Kế hoạch chia Phase (4 Phases — Không Làm Đứt Gãy Flow)

### Phase 6A — Dọn sạch Legacy Postgres / Neon khỏi Worker Runtime
- **Phạm vi:**
  - Gỡ `src/infrastructure/database/postgres.mjs` và nhánh `hasPostgres` / `DB_BACKEND=postgres` trong `config.mjs`, `dispatch.mjs`, `repository.mjs`, `ledger/service.mjs`, `analytics/cashback.mjs`, `http_reads.mjs`.
  - Chuẩn hoá toàn bộ SQL trong Worker về **1 dialect duy nhất (SQLite / Turso / D1)** — bỏ bước regex dịch Postgres→SQLite thừa thãi gây khó debug.
  - Giữ nguyên `src/infrastructure/database/d1.mjs` (read-only emergency fallback khi Turso down) và thư mục `database/schema/` làm archive lịch sử.
- **Ước tính giảm:** ~600–900 LOC + đơn giản hoá lớp DB adapter.
- **Verify:** Full `pnpm --dir bridges/cloudflare-worker test`, `wrangler deploy --dry-run`, production `mcp_smoke.mjs`.

### Phase 6B — Tinh gọn `finance/reads.mjs` & Tối ưu Snapshot / Rows Read
- **Phạm vi:**
  - Dọn bỏ các nhánh query view-scan cũ trong `src/finance/reads.mjs` đã được `indexed_reads.mjs` thay thế.
  - Đưa `finance/reads.mjs` từ `821 LOC` xuống `< 450 LOC`, xoá ngoại lệ `<= 827` trong `tests/architecture.test.mjs`.
  - Rà soát `http_reads.mjs` (`/api/full-snapshot`) xem có query nào quét thừa để cắt giảm thêm Turso Rows Read hàng ngày.
- **Ước tính giảm:** ~400–600 LOC.
- **Verify:** `turso-rows-read-perf.test.mjs` + full Worker test suite + E2E Pha 0–1 trên Obsidian `🔄 Live DB`.

### Phase 6C — Thu gọn MCP Schema Boilerplate & Lộ trình Legacy `/mcp`
- **Phạm vi:**
  - Tái cấu trúc `src/mcp/registry.mjs` theo dạng declarative schema compact (giảm lặp định nghĩa tham số chung như `account_name`, `cycle_tag`, `confirm`, `idempotency_key`).
  - Kiểm kê thực tế các client còn dùng legacy `/mcp` 47-tool:
    - Nếu chỉ còn Gemini (`/mcp/read`, `/mcp/write`) và CLI (`/api/transactions`, `/mcp/write`) → lên kế hoạch deprecate legacy `/mcp` (hoặc giữ 1 lớp wrapper mỏng).
    - **Không** xoá legacy `/mcp` trước khi user xác nhận ChatGPT/Claude đã chuyển hết sang facade.
- **Ước tính giảm:** ~300–500 LOC.
- **Verify:** `phase1-contract.test.mjs`, `mcp_smoke.mjs`, Gemini E2E Read/Write.

### Phase 6D — Rà soát Automation & ranh giới Worker vs Agent (Optional)
- **Phạm vi (chỉ triển khai từng mục sau khi user chốt):**
  - Kiểm tra `src/ui/`, `prompt_parser`, `obsidian_sync.mjs` xem phần nào có thể đơn giản hoá hoặc để Agent + `SKILL.md` xử lý trực tiếp thay vì giữ logic trong Worker.
  - Giữ nguyên 100% Telegram `/autopay`, `/balance`, `/debts`, Samsung Webhook và Hourly Cron (vì Agent chat không thể chạy cron 24/7 hay nhận webhook).

---

## 4. Tiêu chí Nghiệm thu & Rollback

1. **Zero Regression:**
   - 100% unit/integration tests trong `bridges/cloudflare-worker/tests/` pass.
   - `skills/testing/e2e-db-read-write.md` (Pha 0 → Pha 6) PASS hoàn toàn trên Live Turso.
   - Gemini Web (`/mcp/read` + `/mcp/write`), Obsidian (`🔄 Live DB`), Telegram Bot, và Local CLI (`neon_cli.py`) hoạt động bình thường.
2. **Rollback an toàn:**
   - Mỗi Phase là 1 PR độc lập, không đụng schema DB hay xoá bảng/trigger nào → rollback tức thì bằng `npx wrangler rollback` hoặc revert PR.

---

## 5. Điểm cần User duyệt trước khi code Phase 6A

1. **Legacy Postgres trong Worker:** Xác nhận đồng ý gỡ hẳn nhánh `postgres.mjs` trong Worker (chỉ giữ Turso primary + D1 read-only fallback)?
2. **Legacy `/mcp` 47-tool (Phase 6C):** Hiện tại ChatGPT hoặc Claude Desktop của bạn còn gắn endpoint `/mcp` cũ không, hay tất cả đã chuyển sang `/mcp/read` + `/mcp/write`?
3. **Thứ tự ưu tiên:** Bạn muốn chạy **Phase 6A → 6B** trước, hay làm song song với **Sprint Batch Excel**?
