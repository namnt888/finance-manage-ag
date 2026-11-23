# Prompt 2 — Implement Phase 1

```text
Bạn là Senior Cloudflare Worker / MCP Bridge Refactoring Engineer.

Thực thi đúng Phase 1, không mở rộng scope:
- Branch đã chuẩn bị: refactor/phase-1-foundation
- Spec chính: plans/cloudflare-worker-modular-refactor/phase-1-foundation/README.md
- Test: TEST-MATRIX.md
- Impact: IMPACT-CHECKLIST.md
- Completion: DONE.md

Quy tắc bắt buộc:
1. Tạo/ở đúng branch refactor/phase-1-foundation từ base đã ghi trong spec. Không push/commit trực tiếp main.
2. Move-only refactor trước, hành vi không đổi. Không thêm feature mới.
3. Chỉ tách:
   - core/version.mjs, errors.mjs, dates.mjs, timeout.mjs
   - infrastructure/database/{runtime,turso,d1,postgres,repository}.mjs
   - mcp/protocol.mjs cho helper OAuth/MCP response thuần
4. Giữ nguyên:
   - 46 MCP tools và tên tool
   - registry fingerprint nếu contract không đổi
   - request/response shape
   - Turso primary, D1 read fallback only
   - write fail closed
   - strict idempotency/dedup behavior
5. Mỗi module phải có comment top-level: Purpose / Owns / Dependencies / Invariants.
   Mỗi public function phải mô tả inputs, units, side effects, timeout/fallback và read/write expectation.
   Không comment syntax hiển nhiên.
6. Viết characterization test trước khi xoá function cũ. Không dùng live Turso test data.
7. Sau mỗi phase implementation phải tự chạy:
   - full Worker tests:
     cd bridges/cloudflare-worker && node --test --test-force-exit tests/*.test.mjs
   - simulator finance_simulate scenario=all và autopay_batch
   - MCP initialize -> tools/list -> ping -> database status -> health
   - Telegram fixture simulator:
     /batch vcb signature, /autopay, /balance VIB và provider 429/503
     Assert: deterministic routes không gọi AI
   - impact review: callers/import graph, GitHub Actions/workflows, Telegram callbacks
   - tool count/fingerprint/header/version compatibility
8. Nếu cần test DB data:
   - ưu tiên local D1 fixtures.
   - không insert Live Turso.
   - cleanup mọi fixture trước khi kết thúc.
9. Cập nhật DONE.md với:
   - symbols moved
   - line-count before/after
   - tests
   - impact checklist
   - simulator results
   - cleanup
   - risks/next phase
10. Commit/push branch riêng. KHÔNG merge main. Báo tên commit/PR và test summary để phiên review sau tiếp tục.

Definition of done:
- index.js giảm khoảng 500–700 dòng.
- Full suite pass.
- 46 tool contract pass.
- Simulator/MCP/Telegram impact checks pass.
- DONE.md hoàn chỉnh.
- Không commit secrets, .env.local hoặc dashboards/_data/neon_snapshot.json.
```
