# Milestone 3 Plan — Discord Finance OS: 7-Channel Architecture, `#butler-spending`, Zero-Review VPBank Auto-Interest & Discord Power Features

> **Trạng thái:** Draft Plan (chờ duyệt trước khi triển khai)  
> **Ngày tạo:** 2026-12-12  
> **Tiền đề:** Kế thừa Milestone 2 (`bridges/cloudflare-worker/src/discord/*`, `09_agent_memory.sql`, Fast Vision OCR `< 4s`, `08_add_transaction_idempotency.sql`).  
> **Mục tiêu cốt lõi:** Biến Discord Private Server thành **Finance OS Command Center** thực thụ — chống loãng tuyệt đối với 7 kênh chuyên biệt, quản gia chi tiêu `#butler-spending` có biểu đồ PNG & ngân sách trên Turso, tự động hóa 100% lãi VPBank hàng ngày từ Samsung (có rào chắn an toàn + nút Undo 24h), và khai thác các tính năng độc quyền của Discord (Forum, Auto-Charts, Threads, Scheduled Events).

---

## 1. Kiến trúc 7 Kênh Discord Chuyên Biệt (Chống Loãng Tuyệt Đối)

Thay vì dồn chung cảnh báo thẻ, xuất batch, nhắc lương/dịch vụ và chat AI vào 1–2 kênh, Milestone 3 tách rõ **6 Text Channels + 1 Forum Channel** theo đúng tần suất sử dụng và mức độ ưu tiên thông báo.

```mermaid
flowchart LR
  subgraph Triggers["Nguồn sự kiện (Triggers)"]
    TR1["Cron Auto-Pay\n(T-3 / T-1 / T-0)"]
    TR2["User / Cron Batch\n(MBB / VIB / VPB)"]
    TR3["Cron Salary & Services\n(T-1 / T-0) + Samsung BĐSD Lãi"]
    TR4["User Text / Ảnh Bill\n(Mobile / Desktop)"]
    TR5["User Chat / Report\n/budget /advisor /ask"]
    TR6["Local Agents & CI\n(Hermes / OpenCode / Swarm)"]
    TR7["Sao kê cuối kỳ\n(CSV / PDF / Ảnh)"]
  end

  subgraph Worker["Cloudflare Worker — Discord Channel Router & Deterministic Engine"]
    W1["Autopay Engine\n(autopay/*.mjs)"]
    W2["Batch & Sheet Engine\n(batch_xlsx / GAS)"]
    W3["Recurring & Auto-Interest\n(/webhook/samsung/auto-interest)"]
    W4["Fast Vision & Draft\n(Groq Vision < 4s)"]
    W5["Butler Engine\n(Turso Budgets + QuickChart + agent_memories)"]
    W6["Task Notifier\n(POST /api/notify/local-task)"]
    W7["Reconcile Forum Sync\n(seal_account_reconciliation)"]
  end

  subgraph Discord["Discord Private Server — Finance OS (7 Kênh)"]
    C1["🔔 #autopay-alerts\n(Bật chuông — Paid / Conflict)"]
    C2["📦 #batch-transfer\n(Mentions — Sheet & File Batch)"]
    C3["🔔 #auto-recurring\n(Bật chuông — Salary/Services + Lãi VPB)"]
    C4["⚡ #submit-txn\n(Mentions — Text & Ảnh Bill)"]
    C5["🧠 #butler-spending\n(Mentions — Charts, Budgets, Advisor)"]
    C6["🔇 #local-tasks\n(Tắt chuông — Agent/CI Logs)"]
    C7["🗂️ #reconcile-statements\n(Forum — 1 Post / Kỳ sao kê)"]
  end

  TR1 --> W1 --> C1
  TR2 --> W2 --> C2
  TR3 --> W3 --> C3
  TR4 --> W4 --> C4
  TR5 --> W5 --> C5
  TR6 --> W6 --> C6
  TR7 --> W7 --> C7
```

### Bảng phân vai 7 kênh & Biến môi trường

| # | Kênh Discord | Loại | Env Var trên Worker | Thông báo (Push) | Chức năng & Tương tác chính |
|---|---|---|---|---|---|
| 1 | `#autopay-alerts` | Text | `DISCORD_CHANNEL_ALERTS_ID` | **🔔 All Messages** | Chỉ nhắc hạn thanh toán cụm thẻ tín dụng (`T-3`, `T-1`, `T-0`), cảnh báo min-spend/cap. Nút bấm: `✅ Paid`, `⚠️ Conflict`, `✏️ Sửa Batch`. |
| 2 | `#batch-transfer` | Text | `DISCORD_CHANNEL_BATCH_ID` | Mentions only | Tách riêng cho nghiệp vụ chuyển khoản lô MBB / VIB / VPB: chạy `/batch`, sinh/sync Google Sheet Batch, trả card kèm nút/link mở thẳng Sheet & trạng thái từng dòng. |
| 3 | `#auto-recurring` | Text | `DISCORD_CHANNEL_RECURRING_ID` | **🔔 All Messages** | Nhắc **trước 1 ngày (T-1)** & **trong ngày (T-0)** cho **Salary `Vcb Salad`** và **Services (`Vcb Digi`: YouTube / Google One / iCloud)** kèm nút `✅ Tạo ngay` / `⏭️ Bỏ qua`. Nhận card xanh xác nhận **Auto-Post Lãi VPBank** kèm nút `↩️ Hoàn tác (Undo)`. |
| 4 | `#submit-txn` | Text | `DISCORD_CHANNEL_TXN_ID` | Mentions only | Nhập giao dịch siêu tốc qua text (`ăn trưa 45k vcb`) hoặc thả ảnh bill/VietQR/multi-txn → Draft Card `< 4s` có nút `✅ Lưu` / `✏️ Sửa` / `❌ Hủy`. |
| 5 | `#butler-spending` | Text | `DISCORD_CHANNEL_BUTLER_ID` *(fallback `DISCORD_CHANNEL_AGENT_ID`)* | Mentions only | Quản gia chi tiêu cá nhân: báo cáo tháng kèm **QuickChart PNG**, theo dõi **Budgets** (`80%`/`100%`), `/advisor` & `/ask` đọc `agent_memories`, hỗ trợ submit txn ngay trong kênh. |
| 6 | `#local-tasks` | Text | `DISCORD_CHANNEL_TASKS_ID` + `DISCORD_TASKS_WEBHOOK_URL` | **🔇 Muted 100%** | Nhận log hoàn thành task từ Hermes, OpenCode, Antigravity `/swarm`, GitHub Actions qua `POST /api/notify/local-task` (không làm phiền điện thoại). |
| 7 | `#reconcile-statements` | **Forum** | `DISCORD_CHANNEL_RECONCILE_FORUM_ID` | Mentions only | Mỗi kỳ sao kê thẻ/bank là 1 Forum Post riêng biệt có tag `⏳ Đang đối soát`, `⚠️ Chênh lệch`, `✅ Đã chốt`. |

> **Tương thích ngược (Backward Compatibility):** Nếu `DISCORD_CHANNEL_BATCH_ID` hoặc `DISCORD_CHANNEL_RECURRING_ID` chưa được cấu hình trên Worker, Channel Router tự động fallback về `DISCORD_CHANNEL_ALERTS_ID`; `DISCORD_CHANNEL_BUTLER_ID` fallback về `DISCORD_CHANNEL_AGENT_ID` để không gián đoạn hệ thống đang chạy.

---

## 2. Kênh `#butler-spending` — Quản Gia Chi Tiêu Cá Nhân

Định vị `#butler-spending` như một **ứng dụng quản lý thu chi chuyên sâu** (tương đương Money Lover / YNAB) nhưng chạy 100% trên Discord + Turso Deterministic Math + Long-Term Memory.

### 2.1. Báo cáo chi tiêu tháng kèm Biểu đồ hình ảnh tự động (QuickChart.io — 0 đồng)
- **Cơ chế:** Worker truy vấn số liệu tổng hợp từ Turso (`get_finance_monthly_summary`, `get_finance_category_summary`, `v_monthly_budget_status`), build JSON cấu hình Chart.js tối ưu cho nền tối Discord (`#2B2D31`), sau đó gắn URL ảnh PNG từ **QuickChart.io** vào `embed.image.url` (dùng GET `https://quickchart.io/chart?w=720&h=400&bkg=%232B2D31&c=...` hoặc `POST https://quickchart.io/chart/create` khi payload dài > 1.800 ký tự).
- **3 mẫu biểu đồ chuẩn:**
  1. **Doughnut Chart (Cơ cấu chi tiêu tháng):** Top 6 danh mục chi lớn nhất + nhóm `Khác`, hiển thị % và tổng chi tiêu ở tâm vòng tròn.
  2. **Grouped Bar Chart (So sánh 6 tháng gần nhất):** Thu nhập vs Chi tiêu hoặc Thực chi vs Ngân sách tổng từng tháng.
  3. **Horizontal Progress Bar Chart (Tiến độ Budgets):** Thanh ngang từng danh mục có vạch mốc `80%` (vàng) và `100%` (đỏ).
- **Quy tắc bảo mật dữ liệu Chart:** Chỉ truyền **tên danh mục chung + số tổng đã làm tròn** (vd: `Ăn uống: 4.2`, `Di chuyển: 1.5`) sang QuickChart. **Tuyệt đối không** truyền số tài khoản, tên cá nhân, ghi chú giao dịch hay số dư tài khoản nhạy cảm.

### 2.2. Hệ thống Ngân sách (`category_budgets`) trên Turso & Cảnh báo 80% / 100%
- **Migration mới:** `database/d1/22_add_category_budgets.sql`
  - Bảng `category_budgets`:

| Cột | Kiểu | Mô tả |
|---|---|---|
| `id` | `TEXT PRIMARY KEY` | UUID ngân sách |
| `category_id` | `TEXT NOT NULL UNIQUE` | FK → `categories(id)` |
| `monthly_limit` | `INTEGER NOT NULL` | Hạn mức chi tiêu tháng (VND, `> 0`) |
| `warn_threshold_pct` | `INTEGER DEFAULT 80` | Ngưỡng cảnh báo vàng (%) |
| `alert_threshold_pct` | `INTEGER DEFAULT 100` | Ngưỡng vượt ngân sách đỏ (%) |
| `is_active` | `INTEGER DEFAULT 1` | Bật/tắt theo dõi |
| `updated_at` | `TEXT NOT NULL` | ISO timestamp |

  - View deterministic `v_monthly_budget_status`: Tự động JOIN `category_budgets` với `transactions` (`status = 'posted'`, `type = 'expense'`, lọc theo tháng VN hiện tại `YYYY-MM`) để trả về `spent_amount`, `remaining_budget`, `usage_pct`, và `budget_state` (`ok` | `warning_80` | `exceeded_100`). **Zero mental arithmetic.**
- **Luồng cảnh báo chủ động:**
  - Ngay sau khi bất kỳ giao dịch `expense` nào được lưu (từ `#submit-txn`, `#butler-spending`, Telegram hay MCP), Worker kiểm tra `v_monthly_budget_status` của danh mục đó:
    - Vượt mốc **80%** lần đầu trong tháng → bắn Embed vàng vào `#butler-spending`: *"⚠️ Danh mục Ăn uống đã dùng 82% ngân sách tháng (4.100.000 ₫ / 5.000.000 ₫ — còn 900.000 ₫)."*
    - Vượt mốc **100%** → bắn Embed đỏ kèm gợi ý cắt giảm hoặc điều chỉnh ngân sách.
  - Để chống lặp cảnh báo trên cùng 1 mốc trong tháng, lưu khóa nhẹ `budget_alert:<category_id>:<YYYY-MM>:<80|100>` trong bảng trạng thái (hoặc `system_settings` / `budget_alert_logs`).

### 2.3. Tư vấn thông minh với `agent_memories` (`/advisor` & `/ask`) + Submit Txn tại chỗ
- **`/advisor <tình huống / số tiền>`:** Worker truy vấn song song:
  1. Live cashback & hạn mức còn lại từ Turso (`cashback` view + `accounts`).
  2. Quy tắc & sở thích cá nhân từ bảng `agent_memories` (`scope IN ('card_preference', 'alias', 'spending_rule')`).
  3. Trả lời 1 Embed gọn: **Thẻ #1 nên quẹt** (tỷ lệ hoàn, cap còn lại, lý do theo thói quen user) + **Thẻ dự phòng #2**.
- **`/ask <câu hỏi>`:** Mở tự động 1 **Discord Thread** ngay dưới tin nhắn trong `#butler-spending`, nạp `agent_memories` + tóm tắt phiên gần nhất từ `agent_episodes`, chạy Agentic Tool Loop (Groq/OpenRouter) gọi deterministic finance reads → giữ nguyên kênh chính sạch sẽ.
- **Submit Txn trực tiếp trong `#butler-spending`:** User có thể dùng `/txn` hoặc nhắn text/gửi ảnh bill ngay trong `#butler-spending` (dùng chung pipeline Draft Card của `#submit-txn`). Sau khi bấm `✅ Lưu`, Embed kết quả đính kèm thêm 1 dòng **Budget Bar** của danh mục vừa chi (vd: `Ăn uống: ▓▓▓▓▓▓▓░░░ 74% — còn 1.300.000 ₫`).

### 2.4. Bộ Slash Commands trong `#butler-spending`

| Lệnh | Tham số chính | Hành vi |
|---|---|---|
| `/report` | `[month]` `[type: summary\|categories\|trend]` | Xuất báo cáo tháng + ảnh PNG QuickChart (Doughnut / Bar) |
| `/budget` | `status` \| `set <category> <amount>` \| `off <category>` | Xem thanh tiến độ ngân sách (+ chart) hoặc cài/tắt hạn mức |
| `/advisor` | `<context>` `[amount]` | Gợi ý thẻ quẹt tối ưu từ live cashback + `agent_memories` |
| `/ask` | `<question>` | Tự tạo Thread tư vấn sâu có Memory + deterministic tools |
| `/txn` | `<text>` hoặc đính kèm ảnh | Tạo Draft Card + hiện tiến độ Budget sau khi lưu |

---

## 3. Tự Động Hóa 100% BĐSD Lãi VPBank Hàng Ngày Từ Samsung (Zero-Review Auto-Post)

Tiền lãi sinh lời hàng ngày từ VPBank (eKash / Super Profit) có cấu trúc thông báo cực kỳ ổn định, lặp lại mỗi ngày và giá trị nhỏ. Thay vì phải chụp ảnh màn hình rồi bấm duyệt Draft Card 365 lần/năm, Milestone 3 áp dụng cơ chế **Zero-Review Auto-Post có rào chắn an toàn và nút Hoàn tác 24h**.

### 3.1. Luồng xử lý End-to-End

```mermaid
sequenceDiagram
  autonumber
  participant VPB as App VPBank NEO (Samsung)
  participant SAM as Samsung Modes & Routines / MacroDroid
  participant WRK as Cloudflare Worker<br/>POST /webhook/samsung/auto-interest
  participant DB as Turso DB (Live Ledger)
  participant DC as Discord #auto-recurring

  VPB->>SAM: Push Notification BĐSD Lãi<br/>("eKash HD... Tra lai... da tru thue TNCN...")
  SAM->>SAM: Khớp filter app VPBank + regex<br/>eKash HD.*Tra lai.*da tru thue TNCN
  SAM->>WRK: HTTP POST JSON + Header X-Bridge-Token<br/>{title, body, received_at}
  WRK->>WRK: 1. Verify X-Bridge-Token<br/>2. Re-validate Regex & parse amount + VN date<br/>3. Check amount > 0 && amount < 5.000.000 ₫
  alt Hợp lệ (< 5.000.000 ₫)
    WRK->>DB: INSERT transactions (type='income',<br/>account='VPBank', category='Other Income',<br/>idempotency_key='vpb_interest_YYYY-MM-DD')
    alt Trùng idempotency_key trong ngày
      DB-->>WRK: Existing UUID (duplicate_skipped)
      WRK-->>SAM: 200 OK (skipped, không spam Discord)
    else Ghi mới thành công
      DB-->>WRK: UUID receipt + updated VPBank balance
      WRK->>DC: Gửi Embed Xanh Lá (Số tiền, Số dư mới, UUID)<br/>+ Nút [↩️ Hoàn tác (Undo)] (hiệu lực 24h)
      WRK-->>SAM: 201 Created (UUID)
    end
  else Bất thường (>= 5.000.000 ₫ hoặc lỗi parse)
    WRK->>DC: Đẩy Draft Card Cảnh Báo (Cam) sang #submit-txn<br/>để user duyệt tay (KHÔNG auto-post)
    WRK-->>SAM: 202 Accepted (routed_to_draft)
  end
```

### 3.2. Đặc tả kỹ thuật Endpoint `POST /webhook/samsung/auto-interest`

| Thành phần | Thiết kế chi tiết |
|---|---|
| **Client Samsung** | **Khuyến nghị: MacroDroid** (free/nhẹ, hỗ trợ native `Notification Received` → `HTTP Request POST` có custom header `X-Bridge-Token` + JSON body) hoặc **Samsung Modes & Routines** kết hợp **HTTP Shortcuts** (nếu muốn giữ trigger native của One UI). Lọc gói `com.vnpay.vpbankonline` + regex `eKash HD.*Tra lai.*da tru thue TNCN`. |
| **Xác thực** | Header `X-Bridge-Token` bắt buộc khớp `env.BRIDGE_AUTH_TOKEN` (so sánh constant-time). Request thiếu hoặc sai token trả `401 Unauthorized`. |
| **Server-side Parser** | Không tin tưởng số tiền client gửi; Worker tự chuẩn hóa dấu tiếng Việt (`normalize("NFD")`) và chạy regex chặt trên `body` gốc để trích `amount_vnd` (số nguyên dương) và `vn_date` (`YYYY-MM-DD` theo `Asia/Ho_Chi_Minh`). |
| **Idempotency 100%** | Khóa cố định: `vpb_interest_YYYY-MM-DD` (lưu vào cột `idempotency_key` đã có từ `08_add_transaction_idempotency.sql`). Nếu Samsung bắn lại notification hoặc mất mạng retry, DB đảm bảo **tối đa 1 giao dịch/ngày**. |
| **Sanity Cap Guardrail** | Hằng số `AUTO_INTEREST_MAX_VND = 5_000_000`. Mọi payload có `amount <= 0` hoặc `amount >= 5.000.000 ₫` bị **chặn auto-post ngay lập tức**, tự động hạ cấp thành Draft Card màu cam gửi vào `#submit-txn` để user kiểm tra thủ công. |
| **Ledger Mapping** | `type = 'income'`, `account_id = <VPBank Yield/Main Account ID>`, `category = 'Other Income'`, `status = 'posted'`, `notes = 'Lãi VPBank eKash ngày DD/MM/YYYY (Auto-post)'`, trả về **UUID thật** + số dư mới từ DB view. |
| **Discord Card & Undo 24h** | Gửi Embed màu xanh lá vào `#auto-recurring` hiển thị: `+XX.XXX ₫`, ngày nhận, số dư VPBank sau cộng, `UUID`, và nút `↩️ Hoàn tác (Undo)` (`custom_id: auto_undo:<uuid>:<expires_epoch>`). Bấm trong 24h (khi giao dịch chưa bị `seal_account_reconciliation` khóa) → Worker rollback giao dịch, cập nhật Embed sang màu xám `"Đã hoàn tác"` kèm số dư khôi phục. Quá 24h → trả ephemeral báo hết hạn Undo nhanh. |

### 3.3. Đánh giá Ưu / Nhược điểm & Rào chắn An toàn (Safety Guardrails)

| Khía cạnh | Phân tích |
|---|---|
| **Ưu điểm** | • **Zero friction:** Loại bỏ hoàn toàn thao tác chụp ảnh / duyệt tay cho 365 giao dịch lãi/năm.<br>• **Sổ cái chính xác từng ngày:** Số dư VPBank trên Turso luôn khớp thực tế 100% mà không cần chờ cuối tháng cộng dồn.<br>• **Minh bạch & kiểm soát được:** Mọi lệnh auto-post đều có receipt màu xanh trong `#auto-recurring` + 1 bấm Undo trong 24h. |
| **Nhược điểm / Rủi ro** | • Phụ thuộc vào điện thoại Samsung có mạng & không bị tối ưu pin (Doze Mode) giết tiến trình MacroDroid.<br>• Nếu VPBank đổi format text thông báo, regex sẽ không khớp (dẫn tới bỏ sót ngày đó cho tới khi cập nhật regex).<br>• Nguy cơ lạm dụng nếu mở rộng auto-post quá tay sang các loại giao dịch khác. |
| **Rào chắn An toàn Bắt buộc (Golden Rules)** | 1. **Allowlist mẫu BĐSD cố định:** Chỉ áp dụng Zero-Review Auto-Post cho thu nhập lãi định kỳ đã duyệt (khởi đầu: `VPBank eKash`; tương lai chỉ thêm nếu có regex riêng + cap riêng).<br>2. **Cấm auto-post chi tiêu/chuyển khoản:** 100% giao dịch `expense`, `transfer`, quẹt thẻ, thanh toán hóa đơn **bắt buộc** đi qua Draft Card & xác nhận của user (giữ nguyên invariant Sprint 8).<br>3. **Fail-safe sang Draft:** Bất kỳ bất thường nào (số tiền `>= 5.000.000 ₫`, không khớp tài khoản, parser nghi ngờ) đều rơi về Draft Card thay vì ghi sai.<br>4. **Tôn trọng Reconciliation Lock:** Nút Undo 24h không bao giờ được ghi đè giao dịch đã khóa sau checkpoint đối soát. |

---

## 4. Tận Dụng Các Tính Năng Độc Quyền Của Discord Cho Finance OS

Discord sở hữu nhiều primitive mạnh hơn hẳn Telegram/Slack Free mà **hoàn toàn miễn phí 100%**, không giới hạn lịch sử 90 ngày:

| Tính năng độc quyền | Ứng dụng cụ thể cho Finance OS | Lợi ích thực tế |
|---|---|---|
| **1. Forum Channels (`#reconcile-statements`)** | Mỗi kỳ sao kê thẻ/bank là **1 Forum Post** riêng (vd: `[2026-12] VIB Super Card`, `[2026-12] VCB Visa Signature`). Đính kèm ảnh/CSV sao kê, thảo luận chênh lệch ngay trong post. Gắn **Forum Tags**: `⏳ Đang đối soát`, `⚠️ Có chênh lệch`, `✅ Đã chốt (Sealed)`. Khi chạy `seal_account_reconciliation`, Worker tự chuyển tag sang `✅ Đã chốt` và archive post. | Tìm lại lịch sử đối soát bất kỳ kỳ sao kê nào trong 2 giây; không bị trôi vào lịch sử chat chung. |
| **2. Auto-Charts PNG trong Embed (QuickChart.io)** | Nhúng thẳng biểu đồ PNG (Doughnut, Bar, Progress) vào `embed.image.url` trong `#butler-spending` với bảng màu đồng bộ Dark Mode Discord. | Trải nghiệm trực quan như app mobile native với **0 đồng chi phí** và **0 dòng code frontend**. |
| **3. Auto-Threads cho tư vấn & đối soát sâu** | Khi user gọi `/ask` hoặc bấm nút `🔍 Phân tích sâu` trên Embed báo cáo, Bot tự tạo **Thread riêng** gắn vào tin nhắn đó, giữ ngữ cảnh nhiều lượt và tự tóm tắt vào `agent_episodes` khi kết thúc. | Kênh `#butler-spending` luôn gọn gàng như một bảng tin tổng quan, không bị tràn hội thoại dài. |
| **4. Discord Scheduled Events** | Cron đầu tháng trên Worker gọi Discord Guild Scheduled Events API tự động tạo lịch sự kiện trong tab **Events** của Server: ngày chốt sao kê từng cụm thẻ, hạn thanh toán Auto-Pay, ngày lương `Vcb Salad`. | Xem lịch tài chính toàn tháng ngay trong app Discord; tận dụng hệ thống nhắc hẹn native của Discord (trước 1h / khi bắt đầu). |
| **5. Phân tầng thông báo (Notification Hierarchy) theo kênh** | Cấu hình 1 lần trên Server/Client:<br>• **🔔 All Messages:** `#autopay-alerts`, `#auto-recurring`<br>• **@ Mentions Only:** `#submit-txn`, `#butler-spending`, `#batch-transfer`, `#reconcile-statements`<br>• **🔇 Mute 100%:** `#local-tasks` | **Zero Notification Fatigue:** Điện thoại chỉ rung khi thực sự có hạn thẻ, nhắc lương/dịch vụ hoặc tiền lãi về. |

---

## 5. Nhắc Việc Định Kỳ Chủ Động Trong `#auto-recurring` (Salary & Services)

Tách hoàn toàn luồng nhắc định kỳ khỏi `#autopay-alerts` để dễ kiểm soát:

| Nghiệp vụ | Lịch nhắc (VN Time) | Nội dung Card trong `#auto-recurring` | Nút tương tác (Buttons) |
|---|---|---|---|
| **Salary `Vcb Salad`** | **T-1** (1 ngày trước ngày lương) & **T-0** (sáng ngày lương) | Thông tin kỳ lương, số tiền dự kiến & luồng trích trả `VCB Visa Signature` (theo `skills/banking/salary-flow/SKILL.md`). | `✅ Tạo ngay (Salary Flow)` · `✏️ Sửa số tiền` · `⏭️ Bỏ qua kỳ này` |
| **Services (`Vcb Digi`)** | **T-1** & **T-0** theo chu kỳ từng gói | Danh sách gói đến hạn (`YouTube Premium`, `Google One`, `iCloud`) + tổng tiền cần chuẩn bị trên `Vcb Digi` (theo `skills/banking/services-cron/SKILL.md`). | `✅ Chạy Services Cron` · `⏭️ Bỏ qua kỳ này` |
| **Lãi VPBank hàng ngày** | Real-time khi nhận BĐSD từ Samsung | Embed xanh lá xác nhận đã auto-post + số dư VPBank mới + UUID. | `↩️ Hoàn tác (Undo 24h)` |

- **Idempotency cho nút bấm:** Mỗi nút mang `custom_id` chứa khóa kỳ (`recurring_run:salary:YYYY-MM`, `recurring_skip:services:YYYY-MM`). Sau khi bấm `✅ Tạo ngay` hoặc `⏭️ Bỏ qua`, Worker disable các nút trên card và cập nhật trạng thái để chống bấm đúp.

---

## 6. Lộ Trình Triển Khai Milestone 3 (Phase 3A → 3D)

| Phase | Mục tiêu | Deliverables chính (Code / DB / Docs) | Tiêu chí Nghiệm thu (Acceptance & E2E) |
|---|---|---|---|
| **3A — 7-Channel Router + `#batch-transfer` + `#auto-recurring`** | Tách hoàn toàn 7 kênh Discord; tách riêng luồng Batch và nhắc Salary/Services | • Cập nhật `core/config.mjs` & `discord/client.mjs` hỗ trợ đủ 7 channel IDs (có fallback).<br>• Tách route `#batch-transfer` (lệnh `/batch` + link Sheet).<br>• Tách cron nhắc T-1/T-0 cho Salary `Vcb Salad` & Services (`Vcb Digi`) vào `#auto-recurring` kèm nút `✅ Tạo ngay` / `⏭️ Bỏ qua`. | Unit test routing đủ 7 kênh + test fallback; smoke test gửi card & bấm nút trên `#batch-transfer` và `#auto-recurring`. |
| **3B — Zero-Review Auto-Post Lãi VPBank (Samsung)** | Tự động 100% BĐSD lãi VPBank có rào chắn an toàn & Undo 24h | • Route `POST /webhook/samsung/auto-interest` trong `http/routes/` + parser `samsung/auto_interest.mjs`.<br>• Idempotency `vpb_interest_YYYY-MM-DD`, guardrail `< 5.000.000 ₫`, fail-safe sang Draft Card.<br>• Handler nút `auto_undo:<uuid>:<exp>` trong `discord/interactions.mjs`.<br>• Hướng dẫn setup điện thoại `docs/SAMSUNG-AUTO-INTEREST-SETUP.md`. | Unit test regex/cap/duplicate/undo; E2E bắn payload giả lập → verify UUID trên Turso → verify Embed xanh `#auto-recurring` → bấm Undo 24h → verify xóa sạch dữ liệu test. |
| **3C — `#butler-spending`: Budgets + QuickChart PNG + Memory Advisor** | Biến `#butler-spending` thành quản gia chi tiêu có biểu đồ & ngân sách | • Migration `database/d1/22_add_category_budgets.sql` (`category_budgets` + `v_monthly_budget_status`).<br>• Module `discord/charts.mjs` (QuickChart.io dark-theme Doughnut/Bar/Progress PNG).<br>• Slash commands `/report`, `/budget`, `/advisor`, `/ask` (đọc `agent_memories` + Auto-Thread).<br>• Hook cảnh báo 80%/100% sau khi lưu giao dịch `expense`. | Unit test `v_monthly_budget_status` & URL QuickChart (không rò rỉ PII); E2E test `/report` hiển thị ảnh PNG thật, test vượt ngưỡng 80%/100% và dọn sạch dữ liệu test. |
| **3D — Discord Power Features & Full E2E Polish** | Khai thác Forum Reconcile + Scheduled Events + tối ưu vận hành | • Module `discord/forum_reconcile.mjs`: tạo/cập nhật Forum Post trong `#reconcile-statements` + đồng bộ tag `⏳`/`⚠️`/`✅` với `seal_account_reconciliation`.<br>• Module `discord/events.mjs`: cron đồng bộ Guild Scheduled Events hàng tháng.<br>• Cập nhật `plans/milestone-2-multi-bot-agent/DISCORD-SETUP-GUIDE.md` (hoặc tạo bản M3) hướng dẫn tạo 3 kênh mới + phân quyền thông báo. | E2E tạo Forum Post sao kê test → chuyển tag `✅ Đã chốt` → dọn post test; verify Scheduled Event hiển thị đúng ngày VN; `node --test` pass 100%. |

---

## 7. Kế Hoạch Chia `/swarm` Workers Khi Triển Khai

Sau khi user duyệt Plan và tạo thêm 3 kênh mới trên Discord Server (`#batch-transfer`, `#auto-recurring`, `#reconcile-statements` Forum; đổi tên/dùng `#butler-spending`), Coordinator chạy `/swarm` với **5 workers độc lập theo ranh giới file** (tránh xung đột merge):

| Worker Name | Workspace | Phạm vi sở hữu (Exclusive Files) | Nhiệm vụ chính |
|---|---|---|---|
| `m3-channel-router` | `share` | `src/core/config.mjs`, `src/discord/client.mjs`, `src/system_automation.mjs`, `tests/discord-channel-router.test.mjs` | Thêm 7 channel env vars (có fallback), tách `#batch-transfer` & `#auto-recurring`, triển khai cron nhắc T-1/T-0 Salary & Services + handler nút `✅ Tạo ngay` / `⏭️ Bỏ qua`. |
| `m3-auto-interest` | `share` | `src/samsung/auto_interest.mjs`, `src/http/routes/samsung_auto_interest.mjs`, `docs/SAMSUNG-AUTO-INTEREST-SETUP.md`, `tests/samsung-auto-interest.test.mjs` | Xây dựng endpoint `POST /webhook/samsung/auto-interest`, server-side regex, idempotency `vpb_interest_YYYY-MM-DD`, guardrail `< 5.000.000 ₫`, fail-safe Draft, và logic Undo 24h. |
| `m3-butler-budgets` | `share` | `database/d1/22_add_category_budgets.sql`, `src/discord/charts.mjs`, `src/discord/butler.mjs`, `tests/butler-budgets-charts.test.mjs` | Tạo schema `category_budgets` + view `v_monthly_budget_status`, QuickChart.io PNG builder, `/report`, `/budget`, `/advisor`, `/ask` (Auto-Thread + `agent_memories`), cảnh báo 80%/100%. |
| `m3-discord-power` | `share` | `src/discord/forum_reconcile.mjs`, `src/discord/events.mjs`, `tests/discord-power-features.test.mjs` | Triển khai Forum `#reconcile-statements` (auto-post + tag sync khi seal reconciliation) và đồng bộ Guild Scheduled Events hàng tháng. |
| `m3-verifier-e2e` | `inherit` | *(Read-only / Test runner & Integration check)* | Tích hợp & kiểm tra đấu nối vào `src/index.js` và `src/discord/interactions.mjs`, chạy toàn bộ `node --test`, apply migration Turso (sau approval), deploy Worker, chạy E2E trên Discord Server thật và dọn sạch 100% dữ liệu test. |

> **Lưu ý tích hợp:** 2 file dùng chung là `src/index.js` (đăng ký route) và `src/discord/interactions.mjs` (đăng ký slash command & button dispatcher) sẽ do Coordinator hoặc `m3-verifier-e2e` ghép nối tập trung sau khi 4 feature workers hoàn tất module độc lập, đảm bảo zero merge conflict.
