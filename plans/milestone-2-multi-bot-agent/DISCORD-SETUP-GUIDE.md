# Hướng Dẫn Setup Discord Private Server & Bot (Từ Số 0 — ~5 Phút)

> Dành cho người lần đầu dùng Discord. Làm xong 5 bước dưới đây là **Agent / Swarm có thể tự động code, deploy và test E2E 100%** (tạo giao dịch test, đo tốc độ OCR, kiểm tra UI Embeds/Buttons, rồi tự dọn sạch dữ liệu test) — bạn chỉ việc mở Discord lên xài.

---

## Bước 1: Tạo Private Server & 4 Kênh Chat (1 phút)

1. Mở [Discord Web](https://discord.com/app) (hoặc tải app macOS / iOS tại [discord.com/download](https://discord.com/download)) và đăng nhập.
2. Ở thanh bên trái, bấm dấu **`+`** (*Add a Server*) → chọn **Create My Own** → **For me and my friends** → đặt tên ví dụ: **`Finance OS`** → bấm **Create**.
3. Trong server vừa tạo, bấm dấu **`+`** bên cạnh **TEXT CHANNELS** để tạo đủ **4 kênh Text** sau:
   - `autopay-alerts` *(chỉ nhận nhắc hạn thẻ, conflict, nút bấm Paid/Confirm — không chat tay)*
   - `local-tasks` *(nhận thông báo khi Hermes / OpenCode / Antigravity / CI chạy xong task)*
   - `submit-txn` *(gửi ảnh bill / chụp màn hình bank / nhắn nhanh giao dịch)*
   - `finance-agent` *(chat hỏi đáp, đối soát, báo cáo có Memory dài hạn — thay thế Gemini)*

---

## Bước 2: Tạo Discord App & Bot Token (2 phút)

1. Mở [Discord Developer Portal — Applications](https://discord.com/developers/applications).
2. Bấm **New Application** (góc trên phải) → đặt tên **`Finance OS Bot`** → tích đồng ý điều khoản → **Create**.
3. Tại tab **General Information** (mở sẵn):
   - Copy **APPLICATION ID** → lưu tạm là `DISCORD_APPLICATION_ID`.
   - Copy **PUBLIC KEY** → lưu tạm là `DISCORD_PUBLIC_KEY`.
   - *(Ô **Interactions Endpoint URL** tạm để trống — sau khi deploy Cloudflare Worker xong mình sẽ gửi link `https://finance-manage-ag-bridge.namnt05.workers.dev/discord/interactions` để bạn dán vào đây.)*
4. Chọn tab **Bot** (menu bên trái):
   - Bấm **Reset Token** → **Yes, do it!** → copy token hiện ra (chỉ hiện 1 lần) → lưu là `DISCORD_BOT_TOKEN`.
   - Kéo xuống mục **Privileged Gateway Intents**, bật công tắc **MESSAGE CONTENT INTENT** → bấm **Save Changes**.

---

## Bước 3: Mời Bot vào Server `Finance OS` (30 giây)

1. Trong [Discord Developer Portal](https://discord.com/developers/applications), chọn tab **OAuth2** → **URL Generator** (menu bên trái).
2. Mục **SCOPES**, tích chọn 2 ô:
   - `bot`
   - `applications.commands`
3. Mục **BOT PERMISSIONS**, tích chọn:
   - `View Channels`
   - `Send Messages`
   - `Send Messages in Threads`
   - `Embed Links`
   - `Attach Files`
   - `Read Message History`
   - `Add Reactions`
4. Copy link **Generated URL** ở cuối trang → mở tab mới dán vào → chọn server **`Finance OS`** → bấm **Authorize**.
5. Quay lại Discord thấy **Finance OS Bot** xuất hiện trong danh sách thành viên là xong!

---

## Bước 4: Lấy Server ID, Channel IDs & Webhook `#local-tasks` (1 phút)

### 4.1. Bật Developer Mode (để copy ID)
- Trong Discord, bấm biểu tượng **⚙️ User Settings** (góc dưới trái) → chọn **Advanced** → bật **Developer Mode** → đóng Settings.

### 4.2. Copy các ID
- **Server ID (`DISCORD_GUILD_ID`):** Chuột phải vào icon server **`Finance OS`** (cột ngoài cùng bên trái) → **Copy Server ID**.
- **4 Channel IDs:** Chuột phải lần lượt vào từng kênh → **Copy Channel ID**:
  - `#autopay-alerts` → `DISCORD_CHANNEL_ALERTS_ID`
  - `#local-tasks` → `DISCORD_CHANNEL_TASKS_ID`
  - `#submit-txn` → `DISCORD_CHANNEL_TXN_ID`
  - `#finance-agent` → `DISCORD_CHANNEL_AGENT_ID`

### 4.3. Tạo Webhook cho `#local-tasks` *(tùy chọn nhưng cực tiện cho Hermes/CI)*
- Bấm biểu tượng **⚙️ Edit Channel** của kênh `#local-tasks` → **Integrations** → **Webhooks** → **New Webhook** → đặt tên `Local Agent Notifier` → bấm **Copy Webhook URL** → lưu là `DISCORD_TASKS_WEBHOOK_URL`.

---

## Bước 5: Bàn giao cấu hình an toàn (KHÔNG dán Token vào Chat/Git!)

- **Tuyệt đối KHÔNG dán `DISCORD_BOT_TOKEN` hay `DISCORD_TASKS_WEBHOOK_URL` vào khung chat hoặc commit lên Git.**
- Bạn chỉ cần tự thêm các dòng sau vào file `.env.local` trên máy (đã nằm trong `.gitignore`):

```env
DISCORD_APPLICATION_ID=...
DISCORD_PUBLIC_KEY=...
DISCORD_BOT_TOKEN=...
DISCORD_GUILD_ID=...
DISCORD_CHANNEL_ALERTS_ID=...
DISCORD_CHANNEL_TASKS_ID=...
DISCORD_CHANNEL_TXN_ID=...
DISCORD_CHANNEL_AGENT_ID=...
DISCORD_TASKS_WEBHOOK_URL=...
```

- Sau đó bạn chỉ cần nhắn trong chat: **"Đã điền xong Discord vào `.env.local`, bắt đầu `/swarm` Milestone 2"** — Agent sẽ tự đẩy secrets lên Cloudflare Worker (qua `wrangler secret`), đăng ký Slash Commands, deploy Worker, và tự chạy full bộ test trên server Discord của bạn (tạo txn test → test buttons → test ảnh OCR → đo latency → dọn sạch txn test)!

---

## Phụ lục: Tạo thêm 2 Telegram Bot riêng cho Phase 2B *(làm sau khi xong Discord)*

1. Mở Telegram, tìm [@BotFather](https://t.me/BotFather) → gõ `/newbot`:
   - Bot 1 *(hiện có)*: giữ làm **Submit Txn + OCR** (`TELEGRAM_BOT_TOKEN`).
   - Bot 2 *(tạo mới)*: đặt tên `Finance Alerts` → lưu token vào `TELEGRAM_ALERTS_BOT_TOKEN` (chỉ nhận deadline/conflict/paid buttons).
   - Bot 3 *(tạo mới)*: đặt tên `Finance Local Tasks` → lưu token vào `TELEGRAM_TASKS_BOT_TOKEN` (chỉ nhận thông báo Hermes/OpenCode/CI xong việc).
2. Nhắn `/start` cho cả 2 bot mới để mở quyền gửi DM (cùng `TELEGRAM_CHAT_ID` của bạn).
