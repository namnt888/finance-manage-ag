# Discord Auto-Share Daemon (`#submit-txn`)

Daemon nhẹ **zero-dependency** (`scripts/discord_gateway_daemon.mjs`) dùng sẵn `WebSocket` và `fetch` của Node 22+/26 để lắng nghe kênh `#submit-txn`. Khi bạn chia sẻ ảnh biên lai/sao kê + caption trực tiếp vào `#submit-txn`, bot tự động OCR và đăng **Draft Card** (đầy đủ Select Menu, `✅ Xác nhận lưu`, `✏️ Sửa nhanh`, `❌ Hủy`) mà **không cần gõ `/txn`**.

## 1. Điều kiện tiên quyết

1. **Node.js 22+** (khuyên dùng Node 22/26).
2. **Discord Developer Portal → Bot → Privileged Gateway Intents:** bật **Message Content Intent** (bắt buộc cho `GATEWAY_INTENTS = 33281`, nếu tắt sẽ gặp lỗi close code `4014`).
3. File `.env.local` ở thư mục gốc repo có đủ 4 biến (không commit `.env.local`):
   - `DISCORD_BOT_TOKEN`
   - `DISCORD_CHANNEL_TXN_ID`
   - `BRIDGE_BASE_URL` (mặc định `https://finance-manage-ag-bridge.namnt05.workers.dev`)
   - `BRIDGE_API_TOKEN`

## 2. Kiểm tra cấu hình & chạy thủ công

```bash
# Kiểm tra config (không mở kết nối, không in token)
node scripts/discord_gateway_daemon.mjs --dry-run

# Chạy trực tiếp trên terminal
node scripts/discord_gateway_daemon.mjs
```

Khi kết nối thành công, terminal in:
```text
[discord-daemon] READY as <bot_tag> watching #<DISCORD_CHANNEL_TXN_ID>
```

## 3. Tự động chạy ngầm trên macOS (`launchd`)

Script [`scripts/install_discord_daemon_macos.sh`](../scripts/install_discord_daemon_macos.sh) sinh file `com.finance-manage-ag.discord-daemon.plist` trỏ đúng vào repo và binary `node` hiện tại:

```bash
# Xem trước nội dung plist (không ghi file)
bash scripts/install_discord_daemon_macos.sh --print

# Cài và khởi chạy LaunchAgent
bash scripts/install_discord_daemon_macos.sh --install

# Kiểm tra trạng thái & log
bash scripts/install_discord_daemon_macos.sh --status
tail -f ~/Library/Logs/finance-manage-ag-discord-daemon.out.log

# Gỡ dịch vụ
bash scripts/install_discord_daemon_macos.sh --uninstall
```

## 4. Quy tắc lọc & phản hồi

- Chỉ xử lý tin nhắn trong đúng `DISCORD_CHANNEL_TXN_ID`, không phải bot, không bắt đầu bằng `/`, và có ít nhất 1 ảnh đính kèm (`image/*` hoặc `.png`, `.jpg`, `.jpeg`, `.webp`).
- Phản hồi bằng reaction ngay trên tin nhắn gốc:
  - `⏳` đang gửi ảnh sang Cloudflare Worker `/api/discord/ingest-message`
  - `✅` đã tạo Draft Card thành công
  - `⚠️` lỗi gọi Bridge (xem log để kiểm tra HTTP status, tuyệt đối không in token)
