# Sprint 8 Plan — Vision Router + Samsung Noti/Ảnh → Telegram Preview 2 Chiều

- **Branch:** `plan/sprint-8-samsung-vision-router` *(Draft — chờ review trước khi code 8A)*
- **Trạng thái Sprint 7:** Code 7A/7B/7C đã live trên `main`. Phần GitHub PAT (`FINANCE_GITHUB_TOKEN` thiếu `Actions: Read and write` → `/exportbatch` HTTP 403) và gắn `BATCH_SHEET_GAS_URL` **tạm pending** phía user, không chặn Sprint 8.
- **Mục tiêu:** Gửi ảnh chụp số dư / thông báo ngân hàng (Telegram hoặc Samsung Routine) → Bridge bóc tách bằng AI đa provider → Telegram hiện **thẻ preview `confirm=false`** với nút `✅ Ghi DB` / `✏️ Sửa` / `❌ Huỷ` → chỉ ghi Turso khi bạn bấm xác nhận.

## 0. Hiện trạng (vấn đề cần sửa)

| Vấn đề | Vị trí | Hậu quả |
|---|---|---|
| Samsung parser hard-code Mistral (`pixtral-12b-2409` / `mistral-small-latest`) | `src/samsung/parser.mjs` | Thiếu/hết quota `MISTRAL_API_KEY` là webhook fail, không fallback |
| `discoverGeminiModels` loại bỏ `2.5-flash` / `2.0-flash` | `src/telegram/agent/provider_catalog.mjs` | Có `GEMINI_API_KEY` vẫn có thể không còn model vision → Telegram báo lỗi khi gửi ảnh |
| Provider list không phân biệt text-only và vision | `provider_catalog.mjs` | Ảnh có thể bị gửi tới DeepSeek/Groq (text-only) → lỗi |
| Samsung webhook chỉ trả JSON về HTTP caller | `src/http/routes/samsung_webhook.mjs` | Routine trên điện thoại không có UI để duyệt; không có preview 2 chiều trên Telegram |
| Prompt parser liệt kê tên account cứng | `parser.mjs` | Tên thẻ mới không map được, dễ sai `account_name` |
| Ảnh **số dư** (không phải giao dịch) chưa có luồng riêng | — | Không đối soát được "số dư app bank" với Live DB |

## 1. Kiến trúc mới

```mermaid
flowchart TD
  subgraph Inputs["📥 Nguồn vào"]
    TGI["Telegram: ảnh / text"]
    SAM["Samsung Routine / MacroDroid\n(noti text hoặc ảnh crop)"]
  end

  subgraph Bridge["☁️ Cloudflare Worker Bridge"]
    WH["/webhook/telegram\n/webhook/samsung"]
    ROUTER["vision/router.mjs\nchọn provider theo capability"]
    CTX["Turso accounts context\n(tên + alias, KHÔNG số thẻ)"]
    CLASS["Phân loại: transaction | balance_snapshot"]
    DRAFT["Draft ký HMAC (confirm=false)\n+ pending_action telegram_sessions"]
    LEDGER["LEDGER.submitBound\n(idempotency + duplicate guard + lock)"]
    TRACE["/trace đối soát số dư\n(read-only)"]
  end

  subgraph Providers["🤖 Provider (fallback theo thứ tự)"]
    P1["Gemini Flash (text+vision)"]
    P2["OpenRouter free vision"]
    P3["Mistral Pixtral (vision)"]
    P4["DeepSeek / Groq (text-only)"]
  end

  TGI --> WH
  SAM --> WH
  WH --> ROUTER
  CTX --> ROUTER
  ROUTER --> P1 & P2 & P3 & P4
  ROUTER --> CLASS
  CLASS -->|transaction| DRAFT
  CLASS -->|balance_snapshot| TRACE
  DRAFT -->|"Telegram card: ✅ Ghi DB / ✏️ Sửa / ❌ Huỷ"| TGI
  TGI -->|"✅ callback"| LEDGER
  LEDGER -->|"UUID + số dư mới"| TGI
```

```mermaid
sequenceDiagram
  autonumber
  participant Phone as Samsung Routine
  participant Bridge as Worker Bridge
  participant AI as Vision Router
  participant TG as Telegram Bot
  participant DB as Turso

  Phone->>Bridge: POST /webhook/samsung {notification_text | image_base64, push_telegram:true}
  Bridge->>DB: Đọc danh sách accounts (tên/alias)
  Bridge->>AI: Parse (text → text model, ảnh → vision model, fallback)
  AI-->>Bridge: JSON draft + kind
  Bridge->>Bridge: Validate + prepareBoundSubmit (KHÔNG ghi)
  Bridge->>TG: Thẻ preview + nút ✅/✏️/❌ (approval ký 5 phút)
  Bridge-->>Phone: 202 {status: "preview_sent"}
  TG->>Bridge: callback ✅ Ghi DB
  Bridge->>DB: submitBound (idempotency_key = samsung:<hash>)
  Bridge->>TG: ✅ UUID thật + updated_account
```

## 2. Chia Phase

### Phase 8A — Vision Router đa provider (sửa Telegram đọc ảnh)
- Tạo `src/vision/router.mjs` (1 export `createVisionRouter`): danh sách provider có cờ `{ text: true, vision: true|false }`, timeout 10s/provider, tổng budget 20s, fallback theo thứ tự `Gemini → OpenRouter free vision → Mistral Pixtral`; text-only dùng thêm `DeepSeek → Groq`.
- Sửa `discoverGeminiModels`: cho phép `2.5-flash`/`2.0-flash` làm fallback vision; ưu tiên model mới nhất còn `generateContent`.
- Ảnh không bao giờ gửi tới provider text-only; log chỉ ghi `provider/model/latency`, **không** ghi ảnh hay key.
- Telegram photo path (`telegram/router.mjs`) dùng router mới; lỗi trả 1 dòng rõ ràng ("Không provider vision nào khả dụng: kiểm tra GEMINI_API_KEY/OPENROUTER_API_KEY") thay vì lỗi chung.
- Endpoint chẩn đoán `GET /api/ai-models?capability=vision` (cần bridge token) liệt kê provider vision khả dụng.

### Phase 8B — Samsung parser dùng Router + context Turso
- `samsung/parser.mjs` gọi Vision Router thay vì Mistral cứng.
- Prompt nhận danh sách `accounts` active (tên + alias đã học qua `save_learned_alias`), **không** gửi số thẻ/STK.
- Output thêm `kind: "transaction" | "balance_snapshot"`, `confidence`, `matched_account_id`.
- `confidence < 0.7` hoặc account không khớp → draft yêu cầu chọn account (tái dùng picker `awaitingAccountChoice`).

### Phase 8C — Preview 2 chiều trên Telegram + Đối soát số dư
- **Ảnh giao dịch** → thẻ preview `confirm=false`: `💳 Vcb Digi • −45.000 ₫ • Ăn uống • 14:32` + nút `✅ Ghi DB` / `✏️ Sửa` / `❌ Huỷ` (approval HMAC, hết hạn 5 phút).
- `✅` → `LEDGER.submitBound` với `idempotency_key = img:<sha256(ảnh)>`; Duplicate Guard 10 phút giữ nguyên → share cùng ảnh 2 lần không ghi đôi.
- **Ảnh số dư (`balance_snapshot`)** → **chỉ đối soát, không bao giờ ghi ledger**:
  - Bridge tính `diff = số dư app − Live DB` (deterministic, không để LLM tính).
  - `diff = 0` → `✅ Khớp số dư Vcb Digi: 546.827 ₫`.
  - `diff ≠ 0` → `⚠️ Lệch X ₫` + **gợi ý** (read-only): giao dịch gần nhất sau checkpoint đối soát, giao dịch `pending`/chưa post, các khoản cùng số tiền `|diff|` trong 7 ngày, cashback/phí/lãi chưa ghi. Kèm nút `📝 Nháp giao dịch bù` → mở preview `confirm=false` bình thường (vẫn phải `✅` mới ghi).
- `/webhook/samsung` (HTTP) vẫn giữ luồng `confirm=true + confirmation_token` cho client cũ; thêm tuỳ chọn `push_telegram: true` để đẩy preview về Telegram.

### Phase 8D — Luồng điện thoại: Capture → Crop → Share + E2E
- **Luồng chính (không cần cài gì thêm):** noti bank tới → bạn chụp màn hình → crop vùng số tiền/số dư → **Share → Telegram → chat với Bot**. Bot nhận ảnh ở `/webhook/telegram` (đi qua Vision Router 8A) → trả preview / đối soát.
- **Tuỳ chọn 1-chạm:** app *HTTP Shortcuts* (hoặc MacroDroid) đăng ký làm share target cho ảnh → `POST /webhook/samsung` với `image_base64` + `push_telegram: true` → kết quả vẫn hiện trên Telegram. *(Samsung Modes & Routines không tự gửi HTTP được nên cần app trung gian.)*
- Viết lại `skills/transactions/samsung-image-to-txn.md` theo 2 luồng trên.
- Test: router fallback, provider chỉ đọc chữ không nhận ảnh, share cùng ảnh 2 lần, approval hết hạn, `balance_snapshot` không ghi DB (khớp / lệch + gợi ý), architecture budget giữ nguyên, `tool_count = 47`, fingerprint không đổi.

## 3. Bất biến (không được phá)
- Không ghi DB khi chưa có `✅` hoặc `confirm=true` + token ký.
- Không tự tính số dư trong LLM; số dư/chênh lệch lấy từ Bridge.
- Ảnh số dư không bao giờ tự sinh giao dịch hay Balance Adjustment.
- Không log ảnh, số thẻ, STK, API key.
- MCP registry giữ 47 tools, fingerprint `fnv1a-729ebfd6` (không thêm tool MCP mới trong Sprint 8).
- `http/routes/*` không chứa SQL; mỗi module 1 public export + header Purpose/Owns/Dependencies/Invariants.

## 4. Quyết định đã chốt (2026-11-27)
1. ✅ Thứ tự provider vision: **Gemini → OpenRouter free → Mistral** (text-only: DeepSeek → Groq).
2. ✅ Không auto-trigger từ noti: bạn **tự capture + crop + share ảnh** vào Telegram Bot (hoặc share target HTTP Shortcuts). Luôn preview, không tự ghi.
3. ✅ Ảnh số dư **chỉ đối soát**: khớp → báo OK; lệch → gợi ý nguyên nhân + nút nháp giao dịch bù (preview `confirm=false`).
