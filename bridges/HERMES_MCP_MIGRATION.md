# Hermes MCP Migration — giảm tải AI trên Worker

> Trạng thái: **tài liệu kế hoạch** (branch `fix/autopay-prune-token-and-gas-split`).
> Branch này KHÔNG xoá code Telegram. Tài liệu mô tả cách để Hermes Agent (chạy
> ngoài Worker) nối thẳng vào MCP endpoint hiện có, rồi sau này mới gỡ dần lớp
> AI trong Worker khi Hermes chạy ổn định.

## 1. Kiến trúc đích

Worker giữ vai trò **Deterministic Execution Layer**: DB (Turso), ledger
append-only, GAS sync (Person + Bulk Payment), cron nhắc hạn Auto-Pay, preview/
confirm có ký token. Mọi quyết định ngôn ngữ tự nhiên (hiểu câu lệnh, chọn tool,
đọc ảnh) chuyển ra Hermes Agent bên ngoài — Hermes gọi Worker qua MCP như một
client bình thường, không còn vòng qua LLM-sau-LLM trong Worker.

```
Telegram user ──► Hermes Agent (ngoài Worker, MCP client)
                      │  HTTPS + OAuth/Bearer
                      ▼
              Worker /mcp/os  ── finance_read (đọc)
                              ── finance_write (ghi, preview/confirm)
                      │
                      ├─► Turso (ledger, balances, debts)
                      ├─► GAS Person Sheet Sync (FULL_SYNC)
                      └─► GAS eMB_BulkPayment (BATCH_SYNC / prune v35)
Worker cron ──► Telegram nhắc hạn (giữ nguyên, không qua agent)
```

## 2. Cách cấu hình Hermes kết nối `/mcp/os`

Endpoint production: `https://finance-manage-ag-bridge.namnt05.workers.dev/mcp/os`
(định nghĩa ở `bridges/cloudflare-worker/src/http/routes/mcp.mjs` — profile
`os` gộp cả hai tool `finance_read` và `finance_write`).

1. **Auth**: Hermes dùng chung cơ chế Worker đã hỗ trợ:
   - Bearer token tĩnh: header `Authorization: Bearer <BRIDGE_API_TOKEN>` cho
     MCP client tin cậy; hoặc
   - OAuth 2.1 discovery: `/.well-known/oauth-protected-resource/mcp/os` →
     authorization server của Worker (`src/http/routes/oauth.mjs`). Client
     nhận `401` kèm `WWW-Authenticate` sẽ tự discover.
2. **Tools Hermes được gọi**:
   - `finance_read` — operations read-only (`balances`, `debts`, `cashback`,
     `pending-batches`, ...). Hermes dùng để tự suy luận, KHÔNG tính số học
     trong prompt (mọi `available_balance`/`net_debt`/`remaining_cb_cap` phải
     lấy từ DB views qua tool).
   - `finance_write` — operations ghi (`submit_txn`, `submit_batch`,
     `repay_debt`, `rollover_debt`, `prune_autopay_sheet_rows`, ...). Mọi
     operation nhạy cảm đi flow **preview → confirm**: Hermes gọi
     `confirm=false` trước, hiển thị kết quả cho user, rồi mới gọi lại
     `confirm=true` kèm `review_token` của lượt preview đó.
3. **Review token (prune v2)**: token hash-only, ngắn và cố định kích thước
   (~720 ký tự), Hermes chỉ việc truyền nguyên văn. Token hết hạn sau 5 phút;
   hết hạn thì Hermes chạy lại preview. Tuyệt đối không tự chế/đoán token.
4. **Ảnh giao dịch**: Hermes tự đọc ảnh (vision của chính Hermes), sau đó gọi
   `finance_write` để tạo draft, rồi cho user duyệt trước khi confirm. STK chỉ
   được đối chiếu phía Worker với Live DB — Hermes không tự khẳng định STK.
5. **Timeout**: Worker tự giới hạn MCP tool timeout (`mcpToolTimeoutMs`,
   mặc định 8500ms, clamp 25000..15000 theo config). GAS POST có thể chậm
   30–60s ở luồng background (`async_sheet_sync` qua `waitUntil`), nhưng
   prune confirm là đồng bộ — Hermes không retry trực tiếp khi timeout:
   trước mọi retry phải kiểm tra lại trạng thái Sheet/DB (tránh double-delete).

## 3. Module AI nặng trong Worker — ứng viên tắt/gỡ sau khi Hermes ổn định

Chỉ gỡ **sau** khi Hermes đã chạy ổn định một thời gian và có bằng chứng
regression không tệ hơn. Thứ tự gỡ an toàn (từ ít rủi ro nhất):

| Module | Vai trò hiện tại | Điều kiện gỡ |
|---|---|---|
| `src/telegram/agent/provider_catalog.mjs` | Catalog nhà cung cấp AI (đọc `AI_PROVIDERS_JSON`) | Hermes tự quản lý model/provider |
| `src/telegram/agent/provider_client.mjs` | Gọi API LLM từ Worker | Không còn caller nào ngoài runner |
| `src/telegram/agent/tool_selection.mjs` | Chọn tool cho LLM trong Worker | Hermes tự chọn tool qua MCP |
| `src/telegram/agent/runner.mjs` | Vòng lặp agent Telegram (LLM → tool → LLM) | Hermes thay trực tiếp tại webhook; giữ fast-paths |
| `src/telegram/draft_enrichment.mjs` | Làm giàu draft ảnh bằng live reads | Hermes đọc ảnh + enrich bằng `finance_read` trước khi tạo draft |
| `src/vision/router.mjs` + `src/samsung/parser.mjs` | OCR/parse ảnh chứng từ trong Worker | Chỉ gỡ sau khi Hermes vision parse được cùng tập ảnh test và đối chiếu STK vẫn qua Worker |

**Giữ nguyên vĩnh viễn trong Worker** (deterministic layer):
`src/infrastructure/gas.mjs` (2 domain sync), `src/mcp/batch_prune.mjs` và các
handler ghi khác, cron Auto-Pay (`src/telegram/router.mjs` phần nhắc hạn +
`src/telegram/fast_paths/autopay.mjs`), `src/telegram/session`/`callbacks`
phần approve bằng nút (khi còn dùng Telegram như kênh duyệt).

## 4. Lộ trình đề xuất

1. **Song song**: Hermes nối `/mcp/os` cho các luồng đọc + ghi đơn giản
   (số dư, submit giao dịch). Telegram bot cũ giữ nguyên làm fallback.
2. **Chuyển kênh duyệt**: Hermes hiển thị preview/confirm trong chat của nó;
   nút approve Telegram chuyển thành confirm qua Hermes.
3. **Tắt dần**: theo bảng mục 3, mỗi module gỡ trong một PR riêng kèm test
   (`node --test` xanh) và một kỳ quan sát. Không gỡ `runner.mjs`/
   `draft_enrichment.mjs` trong cùng PR với thay đổi MCP/gas.
4. **Cron cuối cùng**: khi agent trong Worker đã gỡ hết, Worker chỉ còn
   deterministic execution + cron nhắc hạn gửi Telegram trực tiếp.

## 5. Ghi chú an toàn

- Không bao giờ để LLM (kể cả Hermes) tự tính số dư/công nợ/cap cashback —
  chỉ qua `finance_read`.
- Mọi flow ghi-money phải qua preview → confirm; token là HMAC ký bằng
  secret riêng phía Worker (`BATCH_PRUNE_REVIEW_SIGNING_KEY` với prune),
  Hermes chỉ truyền lại nguyên văn.
- GAS tối thiểu: batch sync v32, prune quảng bá `BATCH_PRUNE` từ v35
  (Worker fail-closed `GAS_BATCH_SYNC_VERSION_UNSUPPORTED` nếu GAS cũ hơn).
- Secret chỉ nằm trong env/secret store của Worker và config phía Hermes;
  không commit vào repo, không ghi vào Markdown.
