# Sprint 8 Plan — Vision Router + Samsung Noti/Ảnh → Telegram Preview 2 Chiều

- **Production 2026-12-01:** Bridge merge [#67](https://github.com/namnt888/finance-manage-ag/pull/67), build `221f9fa729ac9a81ca0a1affd21b64ba81ea82c1`; [deploy + MCP smoke](https://github.com/namnt888/finance-manage-ag/actions/runs/46660311862) xác minh build, backend `turso`, không fallback, 47 tools/fingerprint `fnv1a-729ebfd6`.
- **Đã hoàn tất 8A/8B:** Vision Router + Workers AI two-step OCR/JSON + Gemini hedge, Telegram draft intelligence, bank-agnostic transfer/slip parsing và Live DB STK matching. Mọi thay đổi chỉ tạo draft cho đến `✅ Ghi DB`.
- **8Y P0 đã hoàn tất phạm vi được duyệt:** [release evidence](PHASE-8Y-YIELD-POCKETS.md#production-release-2026-12-01--approved-scope-complete), 30 cặp canonical, backup/restore/postcheck pass; ba sự kiện cũ deferred giữ nguyên/chưa đối soát. Viewer private đã deploy qua [#65](https://github.com/namnt888/finance-manage-ag/pull/65).
- **Tiếp theo:** Phase 8D HTTP Shortcuts/E2E sau 8C đã deploy. Không bắt đầu lại 8A/8B/8Y hay apply lại migration; không coi ngoại lệ lịch sử là đã reconcile.
- **Resume source:** [HANDOVER-MEMORY mục 12](../../HANDOVER-MEMORY.md#12-handover-2026-12-01--8c-deployed-8d-underway).
- **Trạng thái Sprint 7:** Code 7A/7B/7C đã live. GitHub PAT/BATCH GAS URL vẫn là cấu hình bên ngoài, không chặn Sprint 8.

## 0. Hiện trạng

| Hạng mục | Trạng thái | Ghi chú |
|---|---|---|
| Vision multi-provider | ✅ Live | Cloudflare binding `AI` → Gemini hedge/fallback → OpenRouter → Mistral; text-only không nhận ảnh |
| Two-step OCR/JSON | ✅ Live | Vision OCR dùng bare prompt; text model sinh JSON; retired model/license/output-shape đã có fallback/test |
| Bank-agnostic parser | ✅ Live | Đọc theo nhãn `Debit/Credit Account`, nguồn/nhận, amount/balance, không hardcode layout ngân hàng |
| Telegram image draft | ✅ Live | Photo/document, `429/5xx` download retry, bold card, category/person/account/direction/subtype pickers |
| Transfer STK match | ✅ Live | OCR STK → Live DB `account_number`/`bank_number`; unique match auto-suggest, ambiguity dùng picker + Copy command |
| Approval/write safety | ✅ Live | HMAC 5 phút, submit chỉ sau `✅`; copy/picker không mutate hoặc ghi DB |
| Yield account model + legacy transfer migration | ✅ Live / approved scope | 30 cặp, root dư hủy mềm theo approval; backup/restore, postcheck 0 pending và apply check 0 malformed; ba ngoại lệ cũ giữ nguyên |
| Balance snapshot reconciliation | ✅ 8C code live | Read-only, own/family + evidence; ảnh thật chưa E2E trên production |
| HTTP Shortcuts + full E2E | ⏳ Phase 8D | Chạy sau 8C: image idempotency, share target, approval expiry và production E2E |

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
    CTX["Turso accounts context\n(tên + alias cho AI; STK DB chỉ ở Worker)"]
    CLASS["Phân loại: transaction | balance_snapshot"]
    DRAFT["Draft ký HMAC (confirm=false)\n+ pending_action telegram_sessions"]
    LEDGER["LEDGER.submitBound\n(idempotency + duplicate guard + lock)"]
    TRACE["/trace đối soát số dư\n(read-only)"]
  end

  subgraph Providers["🤖 Provider (fallback theo thứ tự)"]
    P1["Cloudflare Workers AI (binding AI, vision)"]
    P2["Gemini Flash (hedge/fallback vision)"]
    P3["OpenRouter free vision"]
    P4["Mistral Pixtral (vision)"]
    P5["DeepSeek / Groq (text-only)"]
  end

  TGI --> WH
  SAM --> WH
  WH --> ROUTER
  CTX --> ROUTER
  ROUTER --> P1 & P2 & P3 & P4 & P5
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

### Phase 8A — Vision Router đa provider (✅ live)
- [x] `src/vision/router.mjs`: capability filter, Cloudflare first, Gemini hedge sau 7s, tối đa 15s/provider và tổng 22s.
- [x] Ảnh chỉ đi provider vision; DeepSeek/Groq text-only không nhận ảnh.
- [x] Workers AI `[ai] binding = "AI"` + Meta Llama Vision; license `agree` đã xác nhận.
- [x] Two-step OCR/JSON; text model rotation xử lý `5028/5007`, JSON từ `response`/`choices`.
- [x] Telegram photo/document, download retry và provider errors sanitize; `/api/ai-models?capability=vision` hoạt động.

### Phase 8B — Parser + Telegram Draft Intelligence (✅ live)
- [x] `samsung/parser.mjs` đọc bill/noti/transfer đa bank theo nhãn; không hardcode layout.
- [x] Prompt AI chỉ nhận account active `id/name/type` + alias/category; STK DB không đưa vào prompt. OCR STK được Worker đối chiếu với Live DB `account_number`/`bank_number`.
- [x] `kind`, `confidence`, `matched_account_id`, `balance_before/after`, source/target STK.
- [x] Draft card bold/Markdown-safe; category lịch sử/AI, account theo balance/recent, person + lent/repayment, direction correction.
- [x] STK unique → auto `Internal Transfer`; ambiguous → picker nguồn/nhận + full list + `Copy command`. Picker/copy không ghi DB.
- [x] HMAC approval 5 phút vẫn là điểm guard duy nhất trước write.

### Phase 8Y — Yield Pocket model + migration (✅ approved production scope)
- [x] Thực thi [PHASE-8Y-YIELD-POCKETS.md](PHASE-8Y-YIELD-POCKETS.md): computed role tương thích schema cũ, đúng 2 leg, dashboard và Gemini master/router + 17 skill.
- [x] Production apply sau lượt code/dry-run, full backup/restore và approval riêng; 29 nhóm balance-neutral + một correction chỉ rút hũ, sealed/deferred không đổi.
- [x] Kiểm chứng own/family balances bằng DB projection và live MCP, postcheck 0 pending và apply check 0 malformed; viewer auth/content smoke pass. Đây không phải seal checkpoint hay chứng nhận đối soát ba ngoại lệ cũ. Batch MBB/VIB đã có, không rebuild.

### Phase 8C — Balance snapshot read-only + image draft idempotency (after 8Y)
- **Ảnh giao dịch đã xong 8B:** giữ preview, picker và HMAC approval. Thêm stable `idempotency_key = img:<sha256(canonical normalized image)>`; cùng ảnh/share lại không ghi đôi.
- [x] `sha256` dùng ảnh đã fetch ở Telegram; không lưu ảnh/base64 vào session/log. Representation được chuẩn hóa là bytes sau giải mã base64, không phụ thuộc MIME/padding; chỉ nhận diện bytes giống hệt, không nhận diện ảnh crop/nén lại.
- **Ảnh số dư (`balance_snapshot`)** → **chỉ đối soát, không bao giờ ghi ledger**:
  - Chọn đúng account, phân biệt số dư riêng hũ/bank với family available; ngoại lệ lịch sử chưa đối soát phải được giữ là unresolved, không tự mở/đóng checkpoint hoặc tạo adjustment.
  - Bridge tính `diff = số dư app − Live DB` (deterministic, không để LLM tính).
  - `diff = 0` → `✅ Khớp số dư Vcb Digi: 546.827 ₫`.
  - `diff ≠ 0` → `⚠️ Lệch X ₫` + **gợi ý** (read-only): giao dịch gần nhất sau checkpoint đối soát, giao dịch `pending`/chưa post, các khoản cùng số tiền `|diff|` trong 7 ngày, cashback/phí/lãi chưa ghi. Kèm nút `📝 Nháp giao dịch bù` → mở preview `confirm=false` bình thường (vẫn phải `✅` mới ghi).
- `/webhook/samsung` (HTTP) vẫn giữ luồng `confirm=true + confirmation_token` cho client cũ; thêm tuỳ chọn `push_telegram: true` để đẩy preview về Telegram.
- **8C đã merge/deploy:** Telegram đối soát chỉ đọc, evidence giới hạn và nháp cần approval; không tự gán chênh lệch family cho một tài khoản. `push_telegram` và idempotency xuyên HTTP/Telegram hỗ trợ cùng bytes. HTTP preview từ chối URL ảnh từ xa với `IMAGE_BASE64_REQUIRED`; client cần gửi `image_base64` hoặc data URI. Không bảo đảm chống trùng ảnh đã crop/nén lại. Production E2E ảnh thật là 8D và chưa được xác minh.

### Phase 8D — Capture → Crop → Share + E2E (⏳ after 8C)
- [x] Batch export profile: Turso lưu bank/template checksum/version/column schema; local/Gemini/Telegram dùng cùng profile, template gốc MBB/VIB không rebuild.
- [x] Bank-specific Sheet preview dùng đúng thứ tự 6 cột profile; export job fail nếu amount/item fingerprint hoặc template profile version đổi.
- [ ] Apply migration `12_add_batch_export_profiles` production và cấu hình GAS deploy ID/URL sau khi user cung cấp; chưa deploy Apps Script v27.
- [ ] Luồng chính Telegram: share ảnh → preview → `✅` một lần, share lại cùng ảnh → duplicate replay.
- [ ] HTTP Shortcuts/MacroDroid share target → `POST /webhook/samsung` (`image_base64` + `push_telegram:true`) → Telegram draft/đối soát.
- [ ] Test real production: 1 bill transaction, 1 internal transfer, 1 balance snapshot khớp, 1 lệch.
- [ ] Test approval expired, stale callback, same-image retry, provider timeout/retired/license, ambiguous STK và copy command.
- [ ] Verify architecture budgets, `tool_count = 47`, fingerprint giữ nguyên, `x-finance-build-id` = merge SHA.
- [ ] Cập nhật `skills/transactions/samsung-image-to-txn/SKILL.md`, HANDOVER và release checklist sau khi E2E pass.

## 3. Bất biến (không được phá)
- Không ghi DB khi chưa có `✅` hoặc `confirm=true` + token ký.
- Không tự tính số dư trong LLM; số dư/chênh lệch lấy từ Bridge.
- Ảnh số dư không bao giờ tự sinh giao dịch hay Balance Adjustment.
- Không log ảnh, số thẻ, STK, API key.
- MCP registry giữ 47 tools, fingerprint `fnv1a-729ebfd6` (không thêm tool MCP mới trong Sprint 8).
- `http/routes/*` không chứa SQL; mỗi module 1 public export + header Purpose/Owns/Dependencies/Invariants.

## 4. Quyết định đã chốt
1. ✅ 2026-11-28: chọn **A. Cloudflare Workers AI** làm provider chính cho ảnh vì dùng chung nền tảng Worker, không quản lý PAT/API key; thứ tự vision `Cloudflare Workers AI → Gemini → OpenRouter free → Mistral`; text-only vẫn `DeepSeek → Groq`. Model Meta phải được user submit prompt `agree` một lần sau khi chấp nhận License/AUP.
2. ✅ Không auto-trigger từ noti: bạn **tự capture + crop + share ảnh** vào Telegram Bot (hoặc share target HTTP Shortcuts). Luôn preview, không tự ghi.
3. ✅ Ảnh số dư **chỉ đối soát**: khớp → báo OK; lệch → gợi ý nguyên nhân + nút nháp giao dịch bù (preview `confirm=false`).

## Draft Intelligence (Telegram card)

- Thẻ nháp dùng chữ đậm; giá trị có `_ * \` [` được làm sạch/escape.
- Category tự gợi ý từ lịch sử merchant (400 dòng mới nhất), nếu không có thì AI gợi ý; nút `🏷 Category` để chọn lại.
- Tài khoản: tự chọn khi số dư Live DB khớp `balance_after`; nếu không, hiện các TK dùng gần đây (⭐ = khớp số dư) và nút `🔄 Đổi TK` (toàn bộ danh sách, `⬅️ Quay lại`).
- Người: `👤 Gắn người` (chi hộ / `🤝 cho mượn`; thu → thu nợ + Repayment). `↔️ Đổi thành thu/chi` đảo chiều; chiều suy ra từ số dư trước/sau, sau đó mới tới model/từ khoá, nếu chưa chắc hiện `⚠️ Chưa chắc`.
- Mọi chỉnh sửa chỉ đổi bản nháp; chỉ `✅ Ghi DB` mới ghi ledger.
