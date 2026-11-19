---
doc_type: completed_action_plan
project: finance-manage-ag
created_at: 2026-11-18
updated_at: 2026-11-19
status: completed
---

# 📋 Completed Action Plan: Sheet Sync, MCP Optimization & Turso Migration

Tài liệu này được giữ như decision record. Tất cả action items đã hoàn tất; không dùng các kết luận cũ "giữ D1 primary" làm trạng thái hiện tại.

## Hoàn tất

- Fix Sheet Sync trên SQLite-compatible backend và migrate 5 `people_sync` deploy configs.
- Thêm `get_finance_transactions` và tinh gọn `get_finance_snapshot` (~96% payload reduction cho truy vấn một thẻ).
- Thêm guarded admin MCP cho account, cashback rule, people, deploy config và audit log.
- D1 đạt giới hạn row-read free tier nên production chuyển sang **Turso/libSQL**.
- Export D1 1.080 transactions sang Turso và xác nhận parity 100%.
- `DB_BACKEND=turso`; D1 fallback, legacy Neon/Postgres recovery-only.
- Thêm Cloudflare keepalive mỗi 3 ngày và daily GitHub Actions backup retention 14 ngày.
- Worker deployed, Sheet Sync test `ok`, balance không đổi, no fake transactions.

## Current Follow-up

- Tiếp tục dùng MCP Bridge guardrails; không thêm unrestricted SQL write MCP.
- Monitor Turso reads/writes, keepalive và daily backup artifact.
- Nếu rollback D1, dừng writes, soát delta/parity trước khi migrate trở lại Turso.
