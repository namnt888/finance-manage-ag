# ☁️ Hướng Dẫn Cài Đặt Cloudflare Worker & Kết Nối Repo Vào Mistral AI

> 🔗 **Đi tới nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank & Batch]] • [[PLAN|🗺️ Kế hoạch Dự án (PLAN.md)]]

---

## Phần 1: Cài Đặt & Deploy Cloudflare Worker (`bridges/cloudflare-worker`)

Cloudflare Worker đóng vai trò **Zero-VPS Online Bridge** miễn phí (100,000 requests/ngày), cung cấp:
1. **`GET /ui`**: Giao diện Web PWA cho iPad / iPhone (không cần sync `.env.local`).
2. **`GET /api/snapshot`**: API đọc các deterministic views từ Turso/libSQL (`DB_BACKEND=turso`).
3. **`POST /api/submit-txn`**: API ghi nhận giao dịch (tự động rút Hũ Sinh Lời `Vpbank Premier` ➔ `VPBank` và tự động đồng bộ Google Sheet).
4. **`GET /openapi.json`**: OpenAPI 3.1 Schema để import trực tiếp vào Mistral Agent / Custom GPT.
5. **`POST /webhook/telegram`** & **`POST /webhook/samsung`**: Nhận tin nhắn / ảnh chụp màn hình ngân hàng tự động.

**Samsung:** Worker cần secret riêng `SAMSUNG_DRAFT_SIGNING_KEY` (ngẫu nhiên, ít nhất 32 ký tự); không dùng `BRIDGE_API_TOKEN` để ký và không đưa khóa ký vào shortcut. Gửi thông báo để nhận preview. Sau khi người dùng duyệt, gửi `{"confirm":true,"confirmation_token":"<token từ preview>"}` trong 5 phút. Không ghi log token vì token có chứa dữ liệu giao dịch.

**8C đã deploy, E2E ảnh thật chờ 8D:** HTTP preview ảnh nhận `image_base64` hoặc `image_url` là data URI; URL ảnh từ xa bị từ chối với `IMAGE_BASE64_REQUIRED`, nên client cũ phải chuyển sang gửi bytes. Với `push_telegram: true`, dùng `image_base64`; ảnh giống hệt về bytes chia sẻ key chống trùng với Telegram, nhưng ảnh crop/nén lại không được bảo đảm. Preview/token đã cấp trước deploy vẫn có thể được xác nhận đến khi hết hạn 5 phút.

### Bước 1: Đăng nhập & Deploy lên Cloudflare (Chỉ 2 phút trên Mac)
Mở Terminal tại thư mục dự án và chạy:
```bash
cd /Users/rei/Github/finance-manage-ag/bridges/cloudflare-worker

# 1. Đăng nhập tài khoản Cloudflare miễn phí (sẽ mở trình duyệt xác nhận)
npx wrangler login

# 2. Deploy Worker lên Cloudflare
npx wrangler deploy
```
Sau khi chạy xong, Cloudflare sẽ cấp cho bạn 1 đường dẫn dạng:
`https://finance-manage-ag-bridge.<ten-subdomain-cua-ban>.workers.dev`

### Bước 2: Cài đặt biến môi trường bảo mật trên Cloudflare
Dữ liệu được mã hóa trên Cloudflare và không được commit vào Git:
```bash
# 1. Turso primary database URL/token
npx wrangler secret put TURSO_DATABASE_URL
npx wrangler secret put TURSO_AUTH_TOKEN

# 2. Mã PIN bảo vệ API/UI
npx wrangler secret put BRIDGE_API_TOKEN

# 3. Tuỳ chọn
npx wrangler secret put MISTRAL_API_KEY
npx wrangler secret put TELEGRAM_BOT_TOKEN
```

Turso backup chạy hàng ngày qua `.github/workflows/turso-backup.yml`. Cloudflare D1 và legacy Neon chỉ là fallback/recovery, không phải source of truth hiện tại.

---

## Phần 2: Chúng Ta Có Import Cả Repo Vào Mistral Được Không? (CÓ — 2 Cách Cực Mạnh)

Bạn **HOÀN TOÀN** có thể đưa toàn bộ tri thức của repo `https://github.com/namnt888/finance-manage-ag` vào **Mistral AI** (cả trên **Le Chat** lẫn **Mistral La Plateforme / AI Studio**).

### Cách 1: Tạo "Finance OS Agent" trên Mistral AI Studio + Gắn OpenAPI Tool (Khuyên dùng)
Cách này giúp Mistral vừa thuộc lòng quy tắc 26 thẻ & Cheat Sheet Bank, vừa **tự gọi API ghi giao dịch vào Live DB (Turso) + Sync Google Sheet**:
1. Truy cập **[Mistral Console — Agents](https://console.mistral.ai/build/agents)** và bấm **Create Agent**.
2. **Model:** Chọn `Mistral Large 2` (hoặc `Pixtral Large` để đọc được cả ảnh chụp màn hình chuyển khoản).
3. **System Prompt (Instructions):** Copy nội dung từ file [`AGENTS.md`](../AGENTS.md) và [`accounts/banks/_INDEX.md`](../accounts/banks/_INDEX.md) dán vào ô Instructions.
4. **Function Calling / Tools (Kết nối trực tiếp tới Cloudflare Worker):**
   - Mở `https://finance-manage-ag-bridge.<subdomain>.workers.dev/openapi.json` để lấy định nghĩa hàm `submitFinanceTransaction` và `getFinanceSnapshot`, hoặc khai báo Function `submitFinanceTransaction` với cấu trúc:
   ```json
   {
     "name": "submitFinanceTransaction",
     "description": "Ghi nhận giao dịch vào Live DB (Turso), tự động rút Hũ Sinh Lời (Vpbank Premier -> VPBank) và tự động đồng bộ Google Sheet của người nợ.",
     "parameters": {
       "type": "object",
       "required": ["amount", "type", "account_name"],
       "properties": {
         "amount": { "type": "number", "description": "Số tiền VND dương" },
         "type": { "type": "string", "enum": ["expense", "income", "transfer"] },
         "account_name": { "type": "string", "description": "Tên TK, Thẻ hoặc Hũ Sinh Lời (vd: Vpbank Premier, Shinhan Supreme)" },
         "person_name": { "type": "string", "description": "Tên người nợ (vd: Tuấn, Mom, Thái)" },
         "notes": { "type": "string", "description": "Ghi chú giao dịch" },
         "shop_source": { "type": "string", "description": "Nguồn shop hoặc ngân hàng" },
         "cashback_share_percent": { "type": "number", "default": 0 }
       }
     }
   }
   ```

### Cách 2: Import Repo / Knowledge Base vào Mistral Le Chat (Libraries)
Trên **[Mistral Le Chat](https://chat.mistral.ai/)**:
1. Vào mục **Libraries (Knowledge Base)** ➔ Tạo Library tên **`Finance-Manage-AG`**.
2. Upload các file Markdown cốt lõi trong repo (vì toàn bộ repo của chúng ta được thiết kế chuẩn Markdown thuần nên Mistral index cực kỳ chính xác):
   - [`accounts/banks/_INDEX.md`](../accounts/banks/_INDEX.md) (Master Cheat Sheet Bank, Hũ Sinh Lời & Batch Transfer)
   - [`accounts/cards/_INDEX.md`](../accounts/cards/_INDEX.md) và các file trong `accounts/cards/*.md` (Rule 26 thẻ tín dụng từ `rcgv.vn`)
   - [`batches/templates/_TEMPLATE_SCHEMAS.md`](../batches/templates/_TEMPLATE_SCHEMAS.md) (Cấu trúc xuất file Excel Batch MBB & VIB)
3. Gắn Library **`Finance-Manage-AG`** vào Agent trên Le Chat ➔ Từ đó bạn hỏi bất kỳ câu nào trên điện thoại/iPad (*" Đang cần quẹt 15tr bảo hiểm hoặc siêu thị thì dùng thẻ nào tối ưu?"*), Mistral sẽ tra cứu chính xác từng MCC và hạn mức từ repo của bạn!

---

## 💬 Telegram Bot Webhook (`/webhook/telegram`)

Trước khi bật webhook, đặt `TELEGRAM_WEBHOOK_SECRET` độc lập với bot token và đăng ký
`setWebhook` với `secret_token` trùng khớp. Đặt `TELEGRAM_CHAT_ID` hoặc danh sách ID chat
được phép trong `TELEGRAM_ALLOWED_CHAT_IDS` (phân cách bởi dấu phẩy). Thiếu/sai secret
hoặc chat không được phép: Worker trả `403` trước khi đọc DB hay trả lời qua Telegram.
Chỉ cho phép chat riêng/tin cậy: quyền xác nhận áp dụng cho **cả chat**, không phải từng thành viên.

Nút ghi/sửa/xoá chỉ dùng một lần, trong 5 phút. Khi thay nháp hoặc chọn lại tài khoản,
dùng nút mới nhất. Có thể reply trực tiếp tin nhắn preview bằng `ok`; gửi `ok` riêng
không ghi sổ. Nút cũ từ trước lần nâng cấp cần tạo preview lại.

Tin nhắc lương, dịch vụ và Auto-Pay 17:00 không tự ghi giao dịch. Bấm nút nhắc
(hoặc nhập số lương khác) để mở bản xem trước mới, rồi đối chiếu số tiền và tài
khoản trước khi xác nhận. Nếu sao kê Auto-Pay thay đổi, mở lại bản xem trước;
các vế ghi sổ và việc đánh dấu kỳ đã trả phải thành công cùng nhau.

1. **Multi-Provider AI Fallback (18s timeout/provider):** Hỗ trợ `AI_PROVIDERS_JSON`, `GITHUB_TOKEN`, `OPENROUTER_API_KEY` (mặc định `openrouter/free` + model dự phòng), `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `GEMINI_API_KEY`.
2. **Instant Feedback & Background Execution:** Gửi ngay `"⏳ Chờ chút nhé, đang xử lý..."` rồi chạy AI/DB qua `ctx.waitUntil(...)` và `editMessageText` kết quả vào đúng tin nhắn đó.
3. **Session Memory & Inline Confirm Buttons:** Lưu 6–8 lượt chat gần nhất + `pending_action` vào bảng `public.telegram_sessions` trên Live DB (Turso) (gõ `/reset` hoặc `/clear` để làm mới). Khi xoá giao dịch (`xóa txn <uuid>`), bot chạy fast-path <1s trả về bản backup + nút **`✅ Xác nhận xoá`** / **`❌ Huỷ`** (hoặc xác nhận bằng text `"có"`/`"ok"`).
4. **MCP Tools (`/mcp`):** Danh mục đầy đủ trong `skills/SKILL.md`, gồm transaction read/write, guarded account/rule/people/deploy-config admin tools, audit log và `sync_person_sheet`.
