# Finance Bridge Release Checklist

1. Làm việc trên branch riêng từ `main`; tuyệt đối không commit/push trực tiếp lên `main`.
2. Chạy `node --test --test-force-exit tests/*.test.mjs` trong `bridges/cloudflare-worker`.
3. Contract registry phải giữ đủ **45 tools**, không trùng tên, không thiếu `get_card_autopay_cycles` hoặc `upsert_card_autopay_batch`.
4. Thử chuỗi MCP local: `initialize` → `tools/list` → `ping` → `get_finance_database_status` → `get_finance_health`.
5. Với thay đổi worker/autopay/write: kiểm tra `confirm=false` không phát sinh DML/DDL và `confirm=true` trả UUID/audit cần thiết.
6. Deploy Worker và chạy `pnpm smoke:mcp` với `BRIDGE_API_TOKEN`; không log token vào terminal/output.
7. Xác minh `active_database=turso`, `is_fallback_active=false`, `connection_status=connected`, version mới và 45 tools.
8. Nếu client giữ schema cũ: refresh/remove-add connector để tải lại `tools/list`; không retry write nếu không có cùng `idempotency_key`.
9. GAS chỉ được fail-fast qua timeout 5 giây, không được block `initialize`, `tools/list`, `ping` hoặc health.
10. Push branch để review; chỉ merge vào `main` sau khi user xác nhận.
