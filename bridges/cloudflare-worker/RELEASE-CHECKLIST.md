# Finance Bridge Release & Rollback

## Trước release

1. Làm việc trên branch riêng. Push hoặc merge vào `main` kích hoạt workflow deploy; chỉ merge khi user đã **cho phép deploy production**. PR chỉ chạy test.
2. Trong `bridges/cloudflare-worker`, chạy `pnpm test` và `pnpm exec wrangler deploy --dry-run`. Xác nhận `index.js` dưới 300 dòng, registry có **46 tools**, fingerprint `fnv1a-6655eb31`.
3. Chạy `DB_BACKEND=turso node scripts/schema_gate.mjs` với `TURSO_DATABASE_URL` và `TURSO_AUTH_TOKEN` đã được cấp qua môi trường an toàn. Gate chỉ đọc metadata trên **Turso primary**, không dùng D1 fallback; thiếu object/cột/index/trigger, lỗi kết nối hoặc timeout đều chặn deploy.
4. Gate kiểm tra cấu trúc cần thiết, **không chứng minh toàn bộ lịch sử migration hoặc tính đúng của dữ liệu**. Migration/backfill phải có plan, backup và phê duyệt riêng trước deploy; không chạy tự động để vượt gate.
5. Đối chiếu compatibility: các re-export ở `fullpower.mjs` và `mcp/protocol.mjs` được Finance Bridge giữ cho caller cũ; mục tiêu Phase 5, chỉ loại bỏ sau một release và kiểm tra lại caller.
6. Smoke local phải đặt `MCP_ENDPOINT=http://127.0.0.1:<port>/mcp` và `BRIDGE_API_TOKEN` qua môi trường; chạy `pnpm smoke:mcp`. Script mặc định trỏ production nếu không đặt `MCP_ENDPOINT`.
7. Smoke kiểm tra `initialize → tools/list → ping → database status → health → simulator (all, autopay_batch) → Auto-Pay confirm=false → read facade`. Phải thấy Turso connected, không fallback, 46 tools và fingerprint khớp; handshake mỗi bước không quá 1.500 ms. Không bỏ qua bước khi thiếu dữ liệu preview.
8. Chỉ thử `confirm=true` trên D1/in-memory fixture. Live Turso chỉ đọc và preview `confirm=false`; không in hoặc commit `.env.local`, token, provider body hay snapshot cá nhân.
9. Sau approval và deploy, chạy lại cùng smoke trên production, xác nhận `bridge_version`, `schema_version`, backend và registry. Nếu connector cache schema cũ, refresh/remove-add; không retry write với key mới.

## Khi lỗi và rollback

- Dừng rollout và báo user nếu schema gate thất bại, health báo fallback/mất primary, registry/version sai, smoke/preview thất bại hoặc lỗi/độ trễ tăng bất thường. Không gửi write để chẩn đoán.
- Sau khi user phê duyệt rollback, trong `bridges/cloudflare-worker` xác định **Worker version ID** trước đó:

  ```bash
  pnpm exec wrangler deployments list
  pnpm exec wrangler rollback <previous-worker-version-id> -y
  ```

- Xác nhận version vừa rollback tương thích schema hiện tại, rồi chạy lại chuỗi smoke read-only ở trên. Giữ log sự kiện có `bridge_version`, `schema_version`, `migration_version`, fingerprint, route/operation/phase, mã lỗi và thời gian; log không chứa request, secret hoặc provider body.
- Rollback chỉ đổi **Worker code**, không đảo migration, xoá transaction hoặc khôi phục DB. Nếu kết quả write/GAS không chắc chắn, kiểm tra receipt/idempotency key và Live DB trước mọi thao tác tiếp theo; không retry GAS tự động.
