# Kế Hoạch: RackNerd VPS cho Chat Online, Vaultwarden, DB & Agent Gateway

> **Trạng thái:** `PLANNING / WAITING VPS`  
> **VPS mục tiêu:** RackNerd Black Friday 2026 — 2 vCPU, 2.5 GB RAM, 30 GB SSD, 6 TB transfer, 1 IPv4, $27.98/năm  
> **Nguyên tắc:** VPS là lớp gateway/backup tự quản; Turso + Cloudflare Bridge vẫn là source of truth trong phase đầu.

---

## 1. Mục Tiêu

1. Có web chat online kiểu ChatGPT dù không mang laptop.
2. Giữ Telegram là kênh tài chính nhanh nhất và 0-token cho balance/autopay/debt.
3. Cho nhiều Cloud LLM API fallback khi quota/rate limit.
4. Cho agent gọi đúng Finance MCP, không gửi trực tiếp secret vào model.
5. Có thể migrate Vaultwarden an toàn sang VPS mới sau soak test.
6. Chỉ migrate Finance DB khỏi Turso khi PostgreSQL shadow-copy và restore drill đã đạt.
7. Không chạy model LLM local trên VPS 2.5 GB.

---

## 2. Kiến Trúc Đích

```text
Điện thoại / Laptop / iPad
        │
        ├── Telegram ───────────> Cloudflare Worker Finance OS
        │                           ├─> Finance MCP
        │                           └─> Turso Live DB
        │
        └── Browser Chat
              │
              ▼
   Cloudflare Tunnel / Caddy
              │
              ▼
      Open WebUI trên VPS
              │
              ▼
         LiteLLM Gateway
        ┌──────┼───────────────┐
        ▼      ▼               ▼
     Groq   Gemini        OpenRouter/Cerebras
                       fallback APIs
              │
              ▼
      Finance Agent Tools
              │
              ▼
 Cloudflare Finance MCP ─────> Turso
```

### Vai trò từng thành phần

| Thành phần | Chạy ở đâu | Vai trò |
|---|---|---|
| Telegram Finance Bot | Cloudflare Worker | Balance, autopay, debt, receipt; hoạt động 0-token |
| Open WebUI | VPS | Chat web online lâu dài |
| LiteLLM | VPS | Một endpoint API, gom provider, fallback khi 429/503 |
| Finance MCP | Cloudflare Worker | Tool registry, OAuth, validation, idempotency |
| Turso/libSQL | Managed cloud | Source of truth tài chính giai đoạn đầu |
| Vaultwarden | VPS cũ hoặc mới | Quản lý mật khẩu; migrate sau khi VPS mới ổn |
| PostgreSQL | VPS mới, optional | Shadow-copy/cutover DB nếu đạt kiểm chứng |
| n8n | VPS, optional sau | Workflow/job tích hợp; không thay Open WebUI làm chat UI |

---

## 3. Ngân Sách RAM

Mục tiêu sử dụng khi ổn định:

| Service | Budget RAM |
|---|---:|
| OS + SSH + Docker | 250–400 MB |
| Caddy | 30–60 MB |
| Vaultwarden | 40–100 MB |
| LiteLLM gateway | 100–250 MB |
| Open WebUI | 400–700 MB |
| n8n | 250–450 MB, optional |
| PostgreSQL | 200–400 MB |
| Swap | 1–2 GB disk |

### Quy tắc triển khai

- Không chạy n8n, Open WebUI và PostgreSQL cùng lúc nếu chưa đo memory.
- Phase đầu chỉ chạy **Open WebUI + LiteLLM + Caddy**.
- Vaultwarden migrate sau ít nhất 7–14 ngày soak test.
- PostgreSQL chỉ chạy khi shadow migration bắt đầu.
- Không chạy Ollama/model local trên VPS 2.5 GB.

---

## 4. Phase 0 — Xác Nhận Trước Khi Mua

### Trong trang checkout

- [ ] Tổng năm đúng **$27.98/year**.
- [ ] Renewal lifetime/recurring rõ trên invoice.
- [ ] Không phát sinh IPv4 fee, setup fee hoặc managed-services fee.
- [ ] Location ổn định và ping Việt Nam chấp nhận được.
- [ ] Có thể re-install OS, console, snapshot, reverse DNS.
- [ ] Refund/cancellation đã được đọc.
- [ ] Không tin nhầm “30 GB RAID-10” nếu trang không ghi rõ RAID.

### Sau khi nhận VPS

- [ ] Ghi lại IPv4, location, activation date, invoice và renewal date.
- [ ] Cài Debian 12 hoặc Ubuntu LTS ổn định.
- [ ] Disable password SSH, chỉ key.
- [ ] Firewall chỉ mở SSH, HTTP, HTTPS.
- [ ] Cài `fail2ban`, unattended security updates, 1–2 GB swap.
- [ ] Đồng bộ timezone `Asia/Ho_Chi_Minh`.

---

## 5. Phase 1 — Reverse Proxy & Thin Gateway

### Deploy

1. Caddy hoặc nginx làm endpoint duy nhất.
2. Cloudflare Tunnel để ẩn IPv4 origin và giảm inbound attack surface.
3. LiteLLM gom các API key:
   - Groq
   - Gemini
   - OpenRouter
   - Cerebras/NVIDIA tùy key sẵn có
4. Cấu hình health endpoint và provider fallback.
5. Chặn log request body, token, account number.
6. Rate limit endpoint chat và giới hạn model.

### Security

- Secret chỉ nằm trong VPS env/secret file.
- Không commit key vào repo.
- Cloudflare Access hoặc Authentik/Authelia cho web UI.
- Route admin chỉ qua Tailscale/WireGuard.
- PostgreSQL không public.
- API gateway dùng token riêng, không dùng `TURSO_AUTH_TOKEN`.

### Exit Criteria

- [ ] Browser truy cập được qua HTTPS.
- [ ] LiteLLM fallback được khi một provider trả 429/503.
- [ ] VPS idle memory < 55–60%.
- [ ] Không có credential trong log.
- [ ] Reboot VPS không làm mất config.

---

## 6. Phase 2 — Open WebUI + Finance Agent

### Cấu hình

- Open WebUI dùng LiteLLM làm OpenAI-compatible API.
- Thêm Finance MCP endpoint:
  - `https://finance-manage-ag-bridge.namnt05.workers.dev/mcp`
  - Ưu tiên static `X-Bridge-Token` hoặc OAuth refresh token.
- Chỉ expose tool allowlist cần thiết.
- Write tools luôn preview `confirm=false`; UI/agent phải xin confirm trước `confirm=true`.
- Tool read cơ bản chạy trước LLM nếu intent rõ:
  - balance
  - debts
  - recent transactions
  - autopay cycles

### Luồng chat

```text
User hỏi số dư
  -> Open WebUI nhận text
  -> Agent gọi Finance MCP
  -> Turso trả Live DB
  -> Agent chỉ format kết quả
```

```text
User yêu cầu ghi giao dịch
  -> Agent gọi get_finance_context
  -> Tạo preview
  -> UI hiện Confirm
  -> User duyệt
  -> Tool ghi DB và trả UUID thật
  -> UI hiện updated balance
```

```text
Provider bị 429/503
  -> LiteLLM chuyển provider tiếp theo
  -> Không chuyển sang hallucinated response
  -> Nếu tất cả cloud provider lỗi: giữ output xác định từ MCP nếu có
```

### Exit Criteria

- [ ] Hỏi VIB không trả VIB Mom.
- [ ] Hỏi TPBank + Sacombank chỉ trả hai bank.
- [ ] Tất cả balance từ MCP, không tự tính.
- [ ] Confirm write không tự chạy.
- [ ] Output có UUID thật sau write.
- [ ] Model không nhận raw DB secret.

---

## 7. Phase 3 — Telegram & n8n

### Telegram

Giữ Cloudflare Worker hiện có:

- `/balance`, `/debts`, `/today`, `/autopay`: deterministic 0-token.
- Natural language/ảnh: Provider Router hoặc VPS LiteLLM endpoint.
- Lỗi provider: không dump danh sách provider lỗi dài; hỏi lại hoặc dùng deterministic fallback.

### n8n — Optional

Chỉ thêm khi cần workflow không có trong Worker:

- nightly backup/health notification
- reconciler queue
- image/PDF ingestion
- Telegram approval webhook
- retry/idempotency orchestration

Không dùng n8n làm chat UI thay Open WebUI.

---

## 8. Phase 4 — Migrate Vaultwarden

### Chuẩn bị

1. Backup VPS cũ: data directory, DB và admin config.
2. Restore thử sang VPS mới với hostname tạm.
3. Chạy VPS mới song song.
4. Test login, TOTP, attachment, passkey, WebSocket và import/export.
5. Thiết lập encrypted off-site backup.

### Cutover

1. Bật maintenance/read-only trên bản cũ nếu có.
2. Chụp final delta backup.
3. Restore vào VPS mới.
4. Đổi DNS/CDN.
5. Test từ iPhone/iPad/desktop.
6. Giữ VPS cũ 7 ngày trước khi tắt.

### Rollback

- DNS quay lại VPS cũ.
- Không ghi dữ liệu mới hai chiều nếu chưa xử lý conflict.
- Không xóa backup cũ.

---

## 9. Phase 5 — PostgreSQL Shadow Copy

### Không cutover trực tiếp

1. Export Turso schema/data và audit migration.
2. Dựng PostgreSQL trên VPS mới, bind private network.
3. Viết shadow importer idempotent.
4. So sánh:
   - transaction count
   - UUID set
   - amount/final-price checksum
   - account balances
   - debt/cashback views
5. Chạy report/reconciliation từ cả Turso và PostgreSQL.
6. Chỉ sau khi parity đạt mới cân nhắc cutover.

### Cutover guards

- Dừng write trong một cửa thời gian rõ.
- Backup Turso cuối cùng.
- Chốt PostgreSQL checksum.
- Worker đổi `DB_BACKEND` theo deployment config.
- Có rollback script quay về Turso read/write.
- Không bỏ D1/Turso backup ngay.

### Lý do không nên cutover sớm

- VPS là single point of failure.
- RackNerd backup không guaranteed.
- PostgreSQL cần patch, backup, monitoring, restore.
- Turso đã là backend ổn và ít vận hành hơn.

---

## 10. Phase 6 — Backup & Monitoring

### Backup bắt buộc

- Vaultwarden: hàng ngày.
- PostgreSQL: `pg_dump` hàng ngày nếu được enable.
- Caddy/Open WebUI/LiteLLM config: hàng ngày.
- Encrypted copy ra ngoài VPS: R2/B2/S3.
- Retention tối thiểu: 7 daily + 4 weekly.

### Monitoring

- UptimeRobot/Healthchecks miễn phí cho:
  - HTTPS chat
  - LiteLLM health
  - Vaultwarden health
  - PostgreSQL local health
- Cảnh báo disk > 75%.
- Cảnh báo RAM > 85%.
- Cảnh báo backup age > 25 giờ.

---

## 11. Test Matrix

| Scenario | Expected |
|---|---|
| Reboot VPS | Chat/gateway tự khởi động |
| Groq 429 | Fallback sang provider kế tiếp |
| Gemini 503 | Fallback, không hiện chuỗi lỗi thô |
| MCP OAuth hết access token | Refresh token tự renew |
| Bridge deploy version mới | Client refresh tool registry |
| VIB balance natural language | Không trả VIB Mom |
| TPBank + Sacombank | Chỉ trả 2 bank |
| Write preview | `confirm=false`, không DML |
| Approved write | UUID thật + updated balance |
| VPN/Tunnel down | Public endpoint không leak DB |
| VPS disk failure | Restore từ off-site backup |

---

## 12. Deal Đáng Xem Thêm

Chỉ xem thêm nếu checkout/invoice xác nhận renewal:

1. **RackNerd Black Friday / Specials** — ưu tiên vì legal entity, recurring deal và Docker/root rõ.
   - https://www.racknerd.com/BlackFriday/
   - https://www.racknerd.com/specials/
2. **Oracle Always Free** — box phụ/backup gateway, có reclaim/capacity risk.
   - https://www.oracle.com/cloud/free/
3. **LowEndTalk Offers** — dùng để săn, nhưng phải xác minh provider/renewal.
   - https://lowendtalk.com/discussions/tagged/offers
4. **LowEndBox** — tổng hợp deal; không tin mức giá nếu chưa kiểm tra trang checkout.
   - https://lowendbox.com/

Không chọn shared hosting cho Vaultwarden, PostgreSQL, Docker, WebSocket hoặc Ollama.

---

## 13. Quyết Định Đề Xuất

1. Mua RackNerd 2.5GB nếu renewal **$27.98/năm**.
2. Phase đầu chạy:
   - Caddy
   - LiteLLM
   - Open WebUI
   - Cloudflare Tunnel
3. Giữ Turso là primary.
4. Migrate Vaultwarden trước; PostgreSQL chỉ shadow sau.
5. Thêm n8n sau khi RAM/traffic ổn hoặc không chạy Open WebUI đồng thời.
6. Không migrate toàn bộ trong một ngày; mọi cutover phải có rollback và off-site backup.
