# Milestone 2 Plan — Multi-Bot Routing, Fast Vision OCR, Discord & Gemini-Free Local-Grade Agent

> **Trạng thái:** Draft Plan (chờ duyệt trước khi triển khai)
> **Ngày tạo:** 2026-12-12
> **Phạm vi:** Tách luồng Telegram Bot chống loãng chat · Tối ưu tốc độ OCR ảnh · Mở rộng sang Discord · Kiến trúc Agent thay thế Gemini (free/low-cost, có Memory + Reasoning y chang local) · Điều phối test bằng `/swarm`.

---

## 1. Chẩn đoán hiện trạng (từ Live Codebase)

### 1.1. Telegram Bot đang dồn chung 1 chat duy nhất
- Trong `bridges/cloudflare-worker/src/telegram/client.mjs`, `router.mjs`, và `system_automation.mjs`, **100% luồng** (Auto-Pay deadline cron, Salary/Services cron, Conflict/Paid buttons, Submit txn text + ảnh, Samsung Image Push, Balance fast-path, Settings notify) đều gọi chung 1 `TELEGRAM_BOT_TOKEN` và gửi vào cùng 1 `TELEGRAM_CHAT_ID`.
- **Hậu quả:** Chỉ cần nhắn vài lệnh submit txn hoặc hỏi số dư là các card bấm nút quan trọng (deadline trả thẻ, conflict, xác nhận paid) bị trôi mất.

### 1.2. Luồng ảnh Submit Txn (Vision OCR) hiện tại & nguyên nhân chậm
- **Đã có Vision Router trực tiếp trên Worker** (`bridges/cloudflare-worker/src/vision/router.mjs`) — **chưa đi qua n8n**.
- Thứ tự provider hiện tại: `Cloudflare Workers AI (rank 0)` → `Gemini (rank 1)` → `OpenRouter (rank 2)` → `Mistral (rank 3)` → `GitHub (rank 4)`.
- **Vì sao response chậm (10–20s):**
  1. `perProviderTimeoutMs = 10000`, `totalBudgetMs = 20000`: Cloudflare Workers AI Llama Vision thường chậm hoặc trả `invalid_json`/`license_required`, buộc Worker phải chờ lỗi rồi mới fallback sang Gemini/OpenRouter.
  2. Chưa có **Groq Vision** (`llama-4-scout-17b-16e-instruct` free tier — tốc độ parse JSON chỉ **~1–2s**) ở đầu chuỗi và chưa bật `hedgeAfterMs: 2500` mặc định.
  3. Sau bước parse ảnh, `runner.mjs` còn tải ảnh Telegram + enrich STK/account/person + gọi vòng chat hoàn chỉnh trước khi trả draft.
- **Có nên dùng n8n để parse ảnh không?** **Không nên.** Thêm n8n sẽ tăng thêm 1 hop mạng + cold-start/queue latency; gọi thẳng **Groq Vision (free) + hedged fallback 2.5s** ngay trong Cloudflare Worker sẽ nhanh hơn và ít điểm lỗi hơn (mục tiêu **2–4 giây** trả draft card).

---

## 2. Kiến trúc Tách 3 Luồng Chat (Telegram + Discord)

```mermaid
flowchart LR
  subgraph Triggers["Nguồn sự kiện"]
    T1["Cron Auto-Pay / Salary / Conflict"]
    T2["Local Agent Done\n(Hermes / OpenCode / CI)"]
    T3["User gửi Text / Ảnh Bill\n(Mobile / Samsung Shortcut)"]
  end

  subgraph Router["Cloudflare Worker — Notification & Channel Router"]
    R1["Channel 1: Alerts & Buttons\n(Read-only + Inline Confirm)"]
    R2["Channel 2: Local Task Feed\n(Webhook POST /api/notify/task)"]
    R3["Channel 3: Txn & Fast Vision\n(Groq Vision 1-2s -> Draft Card)"]
  end

  subgraph Telegram["Telegram (3 Bot hoặc 1 Forum Group 3 Topics)"]
    TG1["Bot/Topic #1: Alerts & Buttons"]
    TG2["Bot/Topic #2: Local Task Done"]
    TG3["Bot/Topic #3: Submit Txn + OCR"]
  end

  subgraph Discord["Discord Private Server (Khuyên dùng song song)"]
    DC1["#autopay-alerts (Buttons)"]
    DC2["#local-tasks (Webhook)"]
    DC3["#submit-txn (Ảnh + Text)"]
    DC4["#finance-agent (Chat + Memory)"]
  end

  T1 --> R1 --> TG1 & DC1
  T2 --> R2 --> TG2 & DC2
  T3 --> R3 --> TG3 & DC3
```

### Phương án tách trên Telegram (chọn 1 trong 2)
| Phương án | Ưu điểm | Nhược điểm | Khuyến nghị |
|---|---|---|---|
| **A. 3 Telegram Bots riêng** (`ALERTS_BOT`, `TASK_BOT`, `TXN_BOT`) | Tách hoàn toàn 3 khung chat DM độc lập, icon/tên riêng, thông báo âm thanh riêng từng loại | Cần tạo 2 bot mới qua `@BotFather` + thêm 2 secret token vào Worker | **Tốt nhất nếu giữ thuần Telegram** |
| **B. 1 Supergroup bật Forum Topics** (`#Alerts`, `#Local-Tasks`, `#Submit-Txn`) | Chỉ cần 1 `TELEGRAM_BOT_TOKEN`, chỉ thêm `message_thread_id` vào `sendTgText()` | Giao diện Group/Topic trên mobile hơi nhiều bước hơn DM | Nhanh nhất để code (~20 dòng) |

### Chi tiết 3 luồng tách biệt
1. **Luồng 1 — Alerts & Action Buttons (chống loãng chat):**
   - Chỉ nhận: nhắc hạn Auto-Pay (`T-3`, `T-1`, `T-0`), tạo txn conflict, xác nhận Paid, cảnh báo min-spend/cap.
   - Tương tác: **Chỉ bấm Inline Button** (`✅ Paid`, `✏️ Sửa Batch`, `🗑️ Bỏ qua`). Nếu user gõ chữ nhầm vào đây, bot trả lời ngắn 1 dòng nhắc chuyển sang Bot/Channel Submit Txn.
2. **Luồng 2 — Local Task Done Notifier (cho Hermes / OpenCode / Claude / CI):**
   - Thêm endpoint nhẹ `POST /api/notify/local-task` (xác thực `X-Bridge-Token`) trên Cloudflare Worker.
   - Tạo script helper `scripts/notify_task_done.py` (hoặc hook sau khi Hermes/OpenCode xong việc) bắn 1 card gọn: `[Agent] Task title · Thời gian · Commit/UUID · Status` vào **Telegram Bot #2** và/hoặc **Discord `#local-tasks` Webhook** (Discord Webhook chỉ cần 1 URL, không tốn bot token!).
3. **Luồng 3 — Submit Txn & Fast Vision OCR:**
   - Chuyên nhận text nhanh (`ăn trưa 45k vcb`) và ảnh chụp bill/VietQR/Samsung Screenshot.
   - **Tối ưu tốc độ OCR (< 3–4s):**
     - Đưa **Groq Vision (`meta-llama/llama-4-scout-17b-16e-instruct`)** lên `rank 0` (free tier, latency ~1–2s).
     - Bật **hedged start (`hedgeAfterMs: 2500`)** sang `Gemini Flash` / `OpenRouter Vision` nếu rank 0 chưa trả sau 2.5s.
     - Gửi ngay tin nhắn `"⏳ Đang đọc ảnh..."` (Telegram `sendChatAction: typing` + edit tại chỗ thành Draft Card) để giảm cảm giác chờ.
     - Bỏ vòng LLM chat thứ 2 cho ảnh đơn giản: Vision JSON → Worker deterministic matcher (tìm STK/account/category/person trực tiếp từ Turso cache) → xuất thẳng Draft Card có nút `✅ Lưu` / `✏️ Sửa` / `❌ Hủy`.

---

## 3. Mở rộng ngoài Telegram — Đánh giá Discord & Service Free

| Nền tảng | Chi phí | Hỗ trợ đa kênh / chống loãng | Buttons / Slash Cmd / Ảnh | Phù hợp cho Finance OS |
|---|---|---|---|---|
| **Discord** *(1 Private Server cá nhân)* | **Free 100%** | Xuất sắc (`#autopay-alerts`, `#local-tasks`, `#submit-txn`, `#agent-chat` + Threads) | Đầy đủ (Interactions API, Buttons, Embeds, Attachments, Webhooks) | **⭐⭐⭐⭐⭐ Khuyên dùng #1** (thay thế hoặc chạy song song Telegram) |
| **Telegram** *(3 Bots / Forum Topics)* | **Free 100%** | Tốt (nếu tách 3 bot hoặc dùng Topics) | Rất tốt (Inline Keyboard, Copy UUID button, nhanh trên iOS/Android) | **⭐⭐⭐⭐⭐** (giữ làm kênh mobile siêu nhanh) |
| **Slack (Free Plan)** | Free *(ẩn lịch sử > 90 ngày)* | Tốt | Đầy đủ | **⭐⭐⭐** *(bị giới hạn lịch sử 90 ngày)* |
| **Mattermost / Matrix (Element)** | Free nếu tự host | Tốt | Phức tạp khi setup mobile push + buttons | **⭐⭐** *(tốn công vận hành)* |

**Kết luận kênh chat:** Dùng **Discord Private Server** làm "Command Center" đa kênh (đặc biệt `#local-tasks` qua Webhook miễn phí 100% và `#finance-agent` dùng Thread cho từng chủ đề đối soát/báo cáo) song song với **Telegram** (giữ tốc độ gửi ảnh/bấm nút nhanh trên điện thoại).

---

## 4. Phương án Agent thay thế Gemini (Free/Low-cost, có Memory + Reasoning y chang Local)

Mục tiêu: Nếu sau này **Gemini Online / MCP** không còn hoặc bị giới hạn, user vẫn có **1 agent mạnh y chang local**, chạy được cả trên máy tính lẫn từ điện thoại (qua Discord/Telegram), **không phụ thuộc 1 hãng model duy nhất**.

### Kiến trúc 3 tầng độc lập (Zero Vendor Lock-in)

```mermaid
flowchart TD
  U["User (Mac Local / iPhone Discord & Telegram)"] --> G["Agent Runtime\n(Local: Hermes / OpenCode | Remote: Self-hosted Daemon hoặc Worker Loop)"]
  G --> M["Shared Long-Term Memory (Turso DB)\n- agent_memories (rules, aliases, preferences)\n- agent_episodes (tóm tắt phiên & quyết định)"]
  G --> B["Multi-Provider LLM Router (Free / Cheap)\n1. Groq (Llama 4 / Qwen / DeepSeek)\n2. Cerebras / OpenRouter Free\n3. Mistral / GitHub Models\n4. Local Ollama (fallback offline)"]
  G --> T["Deterministic Finance Tools\n(scripts/neon_cli.py + Bridge REST/MCP)"]
```

1. **Tầng Memory bền vững (không mất khi đổi model hay đổi app):**
   - Tạo 2 bảng nhẹ trên **Turso DB** (source of truth duy nhất):
     - `agent_memories(id, scope, key, content, confidence, updated_at)`: lưu toàn bộ sở thích, alias (`sh → Shinhan`), quy tắc phân loại, cấu trúc thẻ ưu tiên — thay thế hoàn toàn `Gemini Saved Info`.
     - `agent_episodes(id, channel, summary, entities_json, created_at)`: lưu tóm tắt ngắn sau mỗi phiên quan trọng để agent nhớ ngữ cảnh dài hạn (vd: *"đang đối soát sao kê VIB tháng 12"*).
   - Mọi agent (**Hermes, OpenCode, Claude, Discord Bot, Telegram Bot**) đều đọc/ghi chung 2 bảng này qua 1 lệnh `neon_cli.py memory get/set` hoặc Bridge API.
2. **Tầng Reasoning & Multi-Provider Free Tier:**
   - **Ưu tiên tốc độ (Chat & Vision):** `Groq` (Llama 4 Scout / Qwen 3 / DeepSeek R1 Distill — free tier rất rộng, tốc độ 300–800 tok/s).
   - **Ưu tiên suy luận sâu (Planning / Audit):** `OpenRouter Free` (`deepseek/deepseek-r1:free`, `qwen/qwen3-235b:free`), `GitHub Models`, `Mistral Free`, `Cerebras`.
   - **Fallback 100% offline trên Mac:** `Ollama` (`qwen2.5:14b` / `deepseek-r1:14b`).
3. **Tầng Runtime "Remote y chang Local":**
   - **Ngắn hạn (0 đồng, không cần server):** Cloudflare Worker đã có sẵn Agentic Tool Loop (`src/telegram/agent/runner.mjs`) — chỉ cần nâng cấp thêm **Turso Memory injection** + **Groq/OpenRouter reasoning models** + **Discord Interactions endpoint** (`/discord/interactions`).
   - **Dài hạn (trải nghiệm 100% như ngồi máy Mac):** Chạy **Hermes Agent** (hoặc **OpenCode headless**) như 1 daemon nền trên Mac / VPS miễn phí (Oracle Cloud Always Free / Fly.io), nối trực tiếp vào **Discord `#finance-agent`** → nhắn từ điện thoại trên Discord là điều khiển thẳng Hermes local chạy `neon_cli.py`, git, obsidian, batch excel y chang ngồi trước máy!

---

## 5. Lộ trình triển khai Milestone 2 (Đã chốt: Discord + Fast OCR trước → Telegram 3 DM Bots → E2E Auto-Test)

| Thứ tự | Phase | Mục tiêu | Deliverables chính | Tự động kiểm thử (100% Agent làm) |
|---|---|---|---|---|
| **1** | **2B — Fast Vision OCR (< 4s)** | Cắt thời gian đọc ảnh từ 15s xuống 2–4s | Thêm `Groq Vision` rank 0 vào `vision/router.mjs`, bật `hedgeAfterMs: 2500`, deterministic Turso matcher (không qua n8n) | Benchmark 5 ảnh bill thật, đo latency p50/p95 |
| **2** | **2C — Discord Full Setup (Ưu tiên #1)** | Tự động dựng toàn bộ Server + Bot + Webhooks | Script `scripts/setup_discord_server.py` tự tạo 5 kênh (`#autopay-alerts`, `#local-tasks`, `#submit-txn`, `#finance-agent`, `#test-sandbox`) + Webhooks; Worker route `/discord/interactions` (Ed25519 verify) + Slash commands + Embeds + Buttons | Auto-test trên `#test-sandbox`: bắn text/ảnh tạo txn, đo response time, kiểm tra UI Embed & Buttons, tự dọn txn test |
| **3** | **2A — Telegram 3 DM Bots riêng** | Tách 3 khung chat DM độc lập | Hỗ trợ 3 token (`TELEGRAM_ALERTS_BOT_TOKEN`, `TELEGRAM_TASKS_BOT_TOKEN`, `TELEGRAM_TXN_BOT_TOKEN`) + `POST /api/notify/local-task` + `scripts/notify_task_done.py` | Unit test routing + bắn test 3 bot DM |
| **4** | **2D — Shared Turso Memory & Gemini-Free Agent** | Không phụ thuộc Gemini, có memory + reasoning y chang local | Migration `agent_memories` + `agent_episodes`, `neon_cli.py memory`, nối Groq/OpenRouter reasoning + tùy chọn Hermes ↔ Discord daemon | Test chuyển đổi model (Groq ↔ OpenRouter) vẫn nhớ alias & ngữ cảnh |

### Kế hoạch dùng `/swarm` (`@[plugin:swarm]`)
Khi user cấp xong Discord Guild ID + Bot credentials và kích hoạt `/swarm`, Coordinator chia 5 worker chạy song song:
1. **`vision-fast`** *(share)*: Tích hợp Groq Vision rank 0, `hedgeAfterMs: 2500`, deterministic draft builder + latency benchmark.
2. **`discord-bridge`** *(share)*: Script auto-provision 5 kênh/Webhooks + Worker `/discord/interactions` + UI Embeds/Buttons dùng chung `approvals.mjs`.
3. **`telegram-split`** *(share)*: Refactor `client.mjs` + `router.mjs` hỗ trợ 3 DM Bot riêng + `POST /api/notify/local-task` + `scripts/notify_task_done.py`.
4. **`memory-layer`** *(share)*: Schema SQL Turso `agent_memories`/`agent_episodes`, `neon_cli.py memory`, cập nhật `LOCAL-AGENT.md`.
5. **`verifier-e2e`** *(inherit)*: Chạy `node --test`, chạy E2E trên kênh Discord `#test-sandbox` (tạo txn text + ảnh, đo response time ms, kiểm tra UI card/buttons, tự xóa txn test khỏi Turso) và xuất báo cáo bàn giao để user vào xài ngay.

---

## 6. Quyết định đã chốt & Bước duy nhất User cần làm (3 phút)

- **Telegram:** Tách **3 DM Bot riêng** (`Alerts/Buttons`, `Local Task Done`, `Submit Txn + OCR`) — agent code & deploy xong sẽ gửi guide tạo 2 bot phụ ở `@BotFather` trong 1 phút.
- **Discord (làm trước):** User chỉ cần làm đúng **3 bước khởi tạo quyền** (vì Discord không cho bot tự đăng ký tài khoản/server):
  1. Tạo **1 Discord Server trống** (đặt tên `Finance OS`) và copy **Server ID (Guild ID)** *(bật Developer Mode trong Discord Settings → chuột phải tên Server → Copy Server ID)*.
  2. Vào [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** (`Finance OS`) → lấy **Application ID**, **Public Key**, và tạo **Bot Token** *(bật **Message Content Intent** trong mục Bot)*.
  3. Mời Bot vào Server qua OAuth2 URL Generator (tick `bot` + `applications.commands`, quyền: `Manage Channels`, `Manage Webhooks`, `Send Messages`, `Embed Links`, `Attach Files`, `Read Message History`).
  4. Lưu `DISCORD_GUILD_ID`, `DISCORD_APP_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_BOT_TOKEN` vào `.env.local` (và nhắn mình biết đã lưu xong).
- **100% phần còn lại do Agent & `/swarm` tự làm:** Tự tạo đủ 5 kênh + Webhooks, code & deploy Worker, chạy E2E test trên `#test-sandbox` (tạo txn, đo response time, kiểm tra UI Embed/Buttons, dọn sạch data test), rồi gửi 1 trang hướng dẫn để bạn nhảy vào xài ngay!
