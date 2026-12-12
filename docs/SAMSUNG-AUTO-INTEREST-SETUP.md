# Hướng dẫn cài đặt Samsung Auto-Post Lãi VPBank eKash

Tài liệu này hướng dẫn cấu hình tự động bắt thông báo **trả lãi sinh lời hằng ngày của VPBank eKash** trên điện thoại Samsung và gửi thẳng về Finance OS Bridge để ghi sổ tự động (`Zero-Review Auto-Post`).

## Endpoint & Bảo mật

| Thông số | Giá trị |
|---|---|
| **Method & URL** | `POST https://finance-manage-ag-bridge.namnt05.workers.dev/webhook/samsung/auto-interest` |
| **Header 1** | `Content-Type: application/json` |
| **Header 2** | `X-Bridge-Token: <BRIDGE_API_TOKEN>` *(lấy từ Cloudflare secret / `.env.local`, không chia sẻ)* |
| **Body JSON** | `{"text": "<nội dung thông báo VPBank>"}` |

### Cơ chế an toàn (Guardrails)

- **Allowlist chặt:** Chỉ tự động ghi khi thông báo khớp đồng thời `eKash HD` hoặc `WHCVPB` **và** `Tra lai` / `Trả lãi` **và** số tiền cộng dương (`+... đ` / `+... VND`).
- **Giới hạn số tiền:** Chỉ auto-post khi `0 < amount < 5.000.000 ₫`. Mọi khoản `>= 5.000.000 ₫` hoặc tin nhắn lạ sẽ trả về `{"status": "fallback_review"}` và **không ghi DB**.
- **Chống ghi trùng (Idempotency):** Dùng khóa cố định `vpb_interest_<YYYY-MM-DD>`. Nếu điện thoại bắn webhook 2 lần trong cùng ngày, hệ thống chỉ ghi 1 giao dịch duy nhất.
- **Hoàn tác 1 chạm:** Sau khi ghi thành công vào tài khoản `VPBank` (danh mục `Other Income`), bot gửi embed màu xanh vào kênh Discord `#auto-recurring` kèm nút **`↩️ Hoàn tác (Undo)`**.

---

## Cách 1: MacroDroid (Khuyên dùng — lấy trọn nội dung thông báo)

MacroDroid đọc trực tiếp biến `[not_text]` từ notification của app **VPBank NEO** mà không cần thao tác tay.

1. Cài **MacroDroid** từ Google Play và cấp quyền **Notification Access** (*Truy cập thông báo*).
2. Tạo Macro mới tên `VPBank Auto Interest`:
   - **Trigger (Kích hoạt):** `Device Events` → `Notification` → `Notification Received`
     - Chọn ứng dụng: **VPBank NEO**
     - Text content → `Contains`: `Tra lai` *(hoặc để trống `Any` vì Worker đã có allowlist)*
   - **Action (Hành động):** `Web Interactions` → `HTTP Request`
     - **Request Method:** `POST`
     - **URL:** `https://finance-manage-ag-bridge.namnt05.workers.dev/webhook/samsung/auto-interest`
     - **Headers:**
       - `Content-Type` = `application/json`
       - `X-Bridge-Token` = `<BRIDGE_API_TOKEN>`
     - **Content Body (JSON):**
       ```json
       {
         "title": "[not_title]",
         "text": "[not_text]"
       }
       ```
     - Bật **Block next actions until complete** (timeout `15s`).
3. Lưu Macro và kiểm tra lại bằng nút **Test Actions** với chuỗi mẫu:
   `Tài khoản 8668668899 +29 271 đ eKash HD WHCVPB079096027558KW60A Tra lai ngay 11.12.2026 da tru thue TNCN`

---

## Cách 2: Samsung Modes & Routines + HTTP Shortcuts

> Lưu ý: Samsung Modes & Routines mặc định không truyền thẳng nội dung notification sang HTTP request, nên cần kết hợp ứng dụng **HTTP Shortcuts** (miễn phí, mã nguồn mở trên Google Play).

### Bước 1: Tạo Shortcut trên HTTP Shortcuts

1. Mở **HTTP Shortcuts** → dấu `+` → `Regular HTTP Shortcut`:
   - **Name:** `VPBank Auto Interest`
   - **Method:** `POST`
   - **URL:** `https://finance-manage-ag-bridge.namnt05.workers.dev/webhook/samsung/auto-interest`
2. Mục **Request Headers**, thêm:
   - `Content-Type`: `application/json`
   - `X-Bridge-Token`: `<BRIDGE_API_TOKEN>`
3. Mục **Request Body**:
   - Body Type: `Custom Text` (`application/json`)
   - Tạo biến `{notif_text}` (kiểu *Clipboard* hoặc *Share Text*):
     ```json
     {
       "text": "{notif_text}"
     }
     ```
4. Mục **Response Handling**: chọn `Show Toast` hoặc `Ignore` để chạy gọn nền.

### Bước 2: Gắn vào Samsung Modes & Routines

1. Mở **Cài đặt** → **Chế độ và Lịch trình (Modes and Routines)** → tab **Lịch trình (Routines)** → `+`.
2. **Nếu (If):** `Thông báo đã nhận (Notification received)`
   - Ứng dụng: **VPBank NEO**
   - Từ khóa: `Tra lai` (hoặc `eKash HD`)
3. **Thì (Then):**
   - Chọn **Ứng dụng (Apps)** → **Mở ứng dụng hoặc thực hiện thao tác ứng dụng** → chọn shortcut **VPBank Auto Interest** từ **HTTP Shortcuts** *(nếu muốn tự động hoàn toàn không cần copy tay, dùng Cách 1 với MacroDroid)*.

---

## Kiểm thử nhanh bằng `curl`

```bash
curl -sS -X POST "https://finance-manage-ag-bridge.namnt05.workers.dev/webhook/samsung/auto-interest" \
  -H "Content-Type: application/json" \
  -H "X-Bridge-Token: $BRIDGE_API_TOKEN" \
  -d '{
    "text": "Tài khoản 8668668899 +29 271 đ eKash HD WHCVPB079096027558KW60A Tra lai ngay 11.12.2026 da tru thue TNCN"
  }'
```

Kết quả mong đợi:
- HTTP `200`, `"status": "posted"`, `"idempotency_key": "vpb_interest_2026-12-11"`, `"discord_notified": true`.
- Kênh Discord `#auto-recurring` nhận embed xanh dương/lá kèm nút **`↩️ Hoàn tác (Undo)`**.
