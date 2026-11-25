# Finance Bridge Release & Rollback

## Trước release

1. Làm việc trên branch riêng. Push hoặc merge vào `main` kích hoạt workflow deploy; chỉ merge khi user đã **cho phép deploy production**. PR chỉ chạy test.
2. Trong `bridges/cloudflare-worker`, chạy `pnpm test` và `pnpm exec wrangler deploy --dry-run`. Xác nhận `index.js` dưới 300 dòng, registry có **46 tools**, fingerprint `fnv1a-6655eb31`.
3. Chạy `DB_BACKEND=turso node scripts/schema_gate.mjs` với `TURSO_DATABASE_URL` và `TURSO_AUTH_TOKEN` đã được cấp qua môi trường an toàn. Gate chỉ đọc metadata trên **Turso primary**, không dùng D1 fallback; thiếu object/cột/index/trigger, lỗi kết nối hoặc timeout đều chặn deploy. Workflow dùng cùng GitHub secrets cho gate và binding của Worker version được deploy; secrets truyền qua pipe, không ghi vào repo hoặc log.
4. Gate kiểm tra cấu trúc cần thiết, **không chứng minh toàn bộ lịch sử migration hoặc tính đúng của dữ liệu**. Migration/backfill phải có plan, backup và phê duyệt riêng trước deploy; không chạy tự động để vượt gate.
5. Đối chiếu compatibility: các re-export ở `analytics/index.mjs` (thay `fullpower.mjs` từ Phase 5C) và `mcp/protocol.mjs` được Finance Bridge giữ cho caller cũ; mục tiêu Phase 5, chỉ loại bỏ sau một release và kiểm tra lại caller.
6. Smoke local phải đặt `MCP_ENDPOINT=http://127.0.0.1:<port>/mcp` và `BRIDGE_API_TOKEN` qua môi trường; chạy `pnpm smoke:mcp`. Script mặc định trỏ production nếu không đặt `MCP_ENDPOINT`. Ngoài loopback, bắt buộc đặt `EXPECTED_BUILD_ID` bằng commit SHA đã deploy; workflow tự đặt từ `github.sha`.
7. Smoke kiểm tra `initialize → tools/list → ping → database status → health → simulator (all, autopay_batch) → Auto-Pay confirm=false → read facade`. Phải thấy đúng build ID trong header chẩn đoán, version/schema/migration nhất quán, Turso connected, không fallback, 46 tools và fingerprint khớp; handshake mỗi bước không quá 1.500 ms. Không bỏ qua bước khi thiếu dữ liệu preview.
   - Chỉ lỗi `x-finance-build-id` tạm lệch sau deploy mới được retry trong `MCP_ROLLOUT_WINDOW_MS` (mặc định 20.000 ms, trần 60.000 ms), và chỉ với response read-only thành công. Lỗi HTTP, JSON-RPC/tool, JSON không hợp lệ hoặc `upsert_card_autopay_batch` (kể cả `confirm=false`) phải fail ngay, không retry.
   - `/mcp/read` dùng cùng policy với `/mcp`; thời gian chờ edge propagation không được cộng vào duration của request thành công cuối cùng.
8. Chỉ thử `confirm=true` trên D1/in-memory fixture. Live Turso chỉ đọc và preview `confirm=false`; không in hoặc commit `.env.local`, token, provider body hay snapshot cá nhân.
9. Trước deploy Telegram, chạy `wrangler secret list` và xác nhận tối thiểu `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, cùng `TELEGRAM_CHAT_ID` hoặc `TELEGRAM_ALLOWED_CHAT_IDS` đều tồn tại. Smoke yêu cầu `get_finance_health.integrations.telegram.status="configured"` và `release_ready=true`; thiếu binding phải chặn release.
10. Sau deploy, gọi `GET /api/telegram-webhook` với `X-Bridge-Token` để kiểm tra URL/error/pending count mà không lộ secret. Khi rotate hoặc setup lại, gọi `POST` cùng endpoint: Worker tự đăng ký `setWebhook` bằng binding server-side và `drop_pending_updates=true` để không phát lại command cũ sau outage.
11. Sau approval và deploy, chạy lại cùng smoke trên production, xác nhận build SHA, `bridge_version`, `schema_version`, backend, registry và Telegram readiness. Nếu connector cache schema cũ, refresh/remove-add; không retry write với key mới.

**Release schema hiện đã sẵn sàng:** `account_relationships` đã được áp migration/backfill và schema gate kiểm tra đầy đủ object/cột/index/view. Phase 5A đã sửa hai P1 scheduled transfer trên main (`settings read/parse fail-closed` và một logical transfer atomic). Nếu đã gửi ảnh Telegram qua AI trước đây, token bot có thể đã lộ cho provider; user cần xem xét rotate token và cập nhật binding/webhook an toàn.

## Khi lỗi và rollback

- Dừng rollout và báo user nếu schema gate thất bại, health báo fallback/mất primary, registry/version sai, smoke/preview thất bại hoặc lỗi/độ trễ tăng bất thường. Không gửi write để chẩn đoán.
- Sau khi user phê duyệt rollback, trong `bridges/cloudflare-worker` xác định **Worker version ID** trước đó:

  ```bash
  pnpm exec wrangler deployments list
  pnpm exec wrangler rollback <previous-worker-version-id> -y
  ```

- Xác nhận version vừa rollback tương thích schema hiện tại, kiểm tra lại Worker version ID đang nhận traffic, rồi chạy chuỗi smoke read-only với build SHA của version đó. Worker cũ chưa có header build ID sẽ bị smoke mới từ chối; phải xác minh version ID qua Cloudflare và dùng quy trình kiểm tra read-only tương thích riêng đã được duyệt, không tuyên bố smoke mới đã pass. Giữ log sự kiện có `bridge_version`, `schema_version`, `migration_version`, fingerprint, route/operation/phase, mã lỗi và thời gian; log không chứa request, secret hoặc provider body.
- Rollback chỉ đổi **Worker code**, không đảo migration, xoá transaction hoặc khôi phục DB. Nếu kết quả write/GAS không chắc chắn, kiểm tra receipt/idempotency key và Live DB trước mọi thao tác tiếp theo; không retry GAS tự động.
