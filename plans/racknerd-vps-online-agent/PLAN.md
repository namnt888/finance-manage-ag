# Kế hoạch RackNerd VPS: Online Agent, Web Chat, Finance DB & Vaultwarden

> **Trạng thái:** `PHASE 1 CODED — WAITING VPS PURCHASE`
> **VPS mục tiêu:** RackNerd 2 vCPU / 2.5 GB RAM / 30 GB SSD / 1 IPv4 / khoảng $27.98/năm
> **Nguyên tắc:** không migrate Turso ngày đầu; VPS là gateway + secondary host, sau đó mới cân nhắc cutover DB.
> **Phase 1 deliverables:** `deploy/racknerd/compose.yaml`, `Caddyfile`, preflight/smoke scripts và [SETUP.md](../../deploy/racknerd/SETUP.md).

---

## 1. Mục tiêu

- Chat online không phụ thuộc laptop.
- Giữ Telegram là kênh nhanh và 0-token cho `balance`, `autopay`, `debts`, `today`.
- Có Web Chat dạng ChatGPT qua Open WebUI.
- Đấu nhiều cloud LLM API qua LiteLLM, tự fallback khi provider hết quota.
- Cho agent đọc GitHub repo và gọi Finance MCP Bridge đúng tool/quy tắc.
- Chạy Vaultwarden, n8n, gateway và PostgreSQL trên cùng VPS khi đủ RAM.
- Không chạy model local trên VPS 2 vCPU.
- Không đặt bản backup duy nhất trên RackNerd.

---

## 2. Kiến trúc sau migrate

```text
Điện thoại / Web
     ├─ Telegram
     │   └─ Cloudflare Worker hiện tại
     │      ├─ Fast-Path: balance/autopay/debt/today (0 AI token)
     │      └─ AI fallback khi câu tự nhiên phức tạp
     │
     └─ Browser
         └─ Open WebUI trên RackNerd
             └─ LiteLLM Proxy trên RackNerd
                 ├─ Groq
                 ├─ Cerebras
                 ├─ OpenRouter
                 ├─ Gemini
                 └─ provider kế tiếp nếu còn quota

Telegram / Open WebUI / Gemini / ChatGPT MCP
                    ↓
Finance Manage Ag Bridge
https://finance-manage-ag-bridge.namnt05.workers.dev/mcp
                    ↓
Phase 1: Turso/libSQL
Phase 2: Turso primary + PostgreSQL replica/backup
Phase 3: PostgreSQL primary chỉ sau test parity + rollback
```

### Vai trò từng service

| Service | Vai trò | Có expose public? |
|---|---|---|
| Caddy/nginx | TLS, reverse proxy, auth boundary | Có, port 80/443 |
| Cloudflare Tunnel | Ẩn IP VPS, tránh mở port không cần thiết | Có |
| Open WebUI | Web chat online | Có qua Cloudflare Access |
| LiteLLM | Router cloud APIs + quota fallback | Chỉ internal, optional admin qua VPN |
| n8n | Automation/webhook | Có qua Cloudflare Access |
| Vaultwarden | Password manager | Có qua domain riêng |
| PostgreSQL | Replica/DB ứng dụng | Không public; Docker private network/Tailscale |
| Cloudflare Worker | Telegram/MCP production | Vẫn là ingress chính |
| Turso | Finance source of truth giai đoạn đầu | Managed external |

---

## 3. Budget RAM trên VPS 2.5 GB

| Thành phần | Giới hạn thực tế |
|---|---:|
| OS + Docker + SSH | 250–400 MB |
| Caddy/nginx + Tunnel | 50–120 MB |
| Vaultwarden | 50–100 MB |
| PostgreSQL | 300–600 MB |
| LiteLLM | 150–350 MB |
| n8n | 250–500 MB |
| Open WebUI | 300–600 MB |
| Dự phòng/caching | 400 MB |

2.5 GB không nên chạy Open WebUI + n8n + PostgreSQL ở profile nặng cùng lúc.

### Profile khuyến nghị

#### Profile A — ưu tiên Chat + Vault

- Vaultwarden
- Caddy
- Cloudflare Tunnel
- LiteLLM
- Open WebUI
- Turso giữ làm DB finance

Không chạy PostgreSQL/n8n production hoặc chạy n8n có schedule thấp.

#### Profile B — ưu tiên Automation + DB

- Vaultwarden
- Caddy
- Cloudflare Tunnel
- LiteLLM
- n8n
- PostgreSQL
- Telegram làm UI chat chính

Không chạy Open WebUI 24/7; bật khi cần bằng Compose profile.

#### Profile C — sau khi có thêm RAM

- Chạy đồng thời Open WebUI + n8n + PostgreSQL.
- Đây là lý do cân nhắc VPS 4 GB nếu muốn full stack luôn bật.

---

## 4. Chọn OS và baseline

- Dùng **Debian 12** hoặc Ubuntu LTS ổn định; tránh mix nhiều repo third-party.
- Bật unattended security updates.
- Cài Docker Engine + Compose plugin, UFW, Fail2ban.
- Chỉ mở `80/443`; ưu tiên Cloudflare Tunnel để đóng inbound SSH nếu dùng Tailscale.
- Tạo user non-root; tắt password SSH; key-only login.
- Tạo swap 1–2 GB.
- Cài logrotate và giới hạn Docker log 10MB x 3.
- Không expose PostgreSQL port `5432`, n8n admin, LiteLLM admin hoặc Docker socket.

---

## 5. Triển khai theo phase

### Phase 0 — Chốt provider và không rủi ro tài sản

- [ ] Xác nhận checkout RackNerd **$27.98/năm** và renewal lifetime-recurring.
- [ ] Chọn location; ưu tiên gần người dùng hơn Buffalo nếu chất lượng mạng phù hợp.
- [ ] Mua hạn tối thiểu/chu kỳ cho phép; chụp invoice, ToS và coupon.
- [ ] Test VPS 48 giờ: CPU steal, disk I/O, network, reboot, backup panel.
- [ ] Không migrate Vaultwarden hoặc finance DB trong phase này.

### Phase 1 — VPS gateway nền tảng

- [ ] Hardening OS và SSH.
- [ ] Cài Docker, Caddy/nginx, Cloudflare Tunnel.
- [ ] Tạo domain riêng cho:
  - `chat.<domain>` — Open WebUI
  - `llm.<domain>` — LiteLLM chỉ khi cần remote-compatible API
  - `vault.<domain>` — Vaultwarden
  - `n8n.<domain>` — n8n
- [ ] Cloudflare Access/OIDC hoặc Authelia cho các UI admin.
- [ ] Healthcheck ngoài VPS cho uptime.
- [ ] Backup cấu hình Compose/env đã mã hóa ra off-site.

### Phase 2 — Web Chat + Multi-Provider Router

- [ ] Deploy LiteLLM với model list cố định.
- [ ] Dùng secret env:
  - Groq
  - OpenRouter
  - Gemini
  - Cerebras/NVIDIA/Mistral nếu còn key
- [ ] Router order và fallback:
  1. model/provider nhanh nhất còn quota
  2. provider miễn phí thứ hai
  3. Gemini
  4. optional paid tiny-budget model
- [ ] Set request timeout, max tokens, RPM/day budget và structured errors.
- [ ] Cấm log prompt/transaction/account/token.
- [ ] Deploy Open WebUI kết nối LiteLLM.
- [ ] Tắt signup public; chỉ user được cho phép.
- [ ] Smoke: chat thường + gọi read-only MCP + số dư VIB/TPBank/Sacombank.

### Phase 3 — Kết nối Finance Agent/MCP

Open WebUI gọi LiteLLM, LLM gọi Finance MCP:

```text
Open WebUI
   → LiteLLM
   → Finance OS system prompt
   → MCP /mcp tại Cloudflare Worker
   → Finance tools read/write guard
   → Turso
```

- [ ] Trong Open WebUI thêm MCP Remote Server URL.
- [ ] Cấu hình OAuth refresh hoặc static header qua secret-injection proxy.
- [ ] Không nhúng `BRIDGE_API_TOKEN` trong prompt hoặc client.
- [ ] Cho phép read tools mặc định.
- [ ] Write tools luôn preview `confirm=false`; user phải xác nhận trước `confirm=true`.
- [ ] Agent chỉ sử dụng tên account/category/person từ `get_finance_context`.
- [ ] Số dư/công nợ/cashback chỉ lấy từ Live DB tool; không mental arithmetic.
- [ ] Mỗi write phải trả UUID thật + số dư cập nhật.

### Phase 4 — Telegram production

- Telegram tiếp tục webhook vào Cloudflare Worker.
- Cloudflare Worker giữ:
  - `/balance`
  - `/debts`
  - `/today`
  - `/autopay`
  - confirmation buttons
- Cloud-only LLM dùng khi:
  - câu tự nhiên phức tạp
  - ảnh bill/OCR
  - yêu cầu phân tích không có fast-path
- Nếu tất cả provider lỗi:
  - không bịa dữ liệu
  - không dump 9 lỗi provider
  - báo service bận, cung cấp `/balance`, `/autopay`, `/help`

### Phase 5 — n8n

Chỉ bật khi Open WebUI không cần chạy 24/7:

- [ ] Health + MCP smoke định kỳ.
- [ ] Báo khi bridge version/fingerprint đổi.
- [ ] Báo 429/quota provider.
- [ ] Backup Vaultwarden/PostgreSQL.
- [ ] Restore-test hàng tháng.
- [ ] GitHub PR/check notification.
- [ ] Chạy `sync-snapshot`/backup theo lịch, tối đa đúng 1 lần workflow.
- [ ] Không lưu secret trong n8n execution logs.

### Phase 6 — Migrate Vaultwarden

- [ ] Backup Vaultwarden hiện tại trước khi cắt.
- [ ] Restore vào RackNerd staging.
- [ ] Test login, 2FA, WebAuthn, WebSocket, mobile.
- [ ] Chạy song song ít nhất 72 giờ.
- [ ] Đổi DNS/proxy sang VPS mới.
- [ ] Giữ VPS cũ 7–14 ngày.
- [ ] Backup mã hóa hằng ngày ra object storage khác provider.

### Phase 7 — PostgreSQL replica, chưa cutover

- [ ] Export Turso schema và dữ liệu.
- [ ] Cài PostgreSQL private-only.
- [ ] Tạo schema tương thích ứng dụng.
- [ ] Import snapshot.
- [ ] Replicate/copy delta định kỳ.
- [ ] Soát transaction count, UUID parity, sums, balances, debt/cashback views.
- [ ] Chạy app với `DB_BACKEND=postgres` staging.
- [ ] Test rollback về Turso.

Chỉ chuyển production nếu đạt tất cả:

- count/checksum bằng Turso
- transaction UUID parity
- balance/debt/cashback totals parity
- backup restore thành công
- cutover rehearsal thành công

### Phase 8 — Optional DB cutover

- [ ] Tạm dừng writes.
- [ ] Chụp Turso final delta.
- [ ] Import delta vào PostgreSQL.
- [ ] Đổi `DB_BACKEND`.
- [ ] Smoke MCP/Telegram/Open WebUI.
- [ ] Theo dõi 24 giờ.
- [ ] Nếu lỗi: stop writes và quay lại Turso.
- [ ] Giữ Turso backup ít nhất 30 ngày sau cutover.

---

## 6. Agent local và agent online đọc repo thế nào

### Agent local

Agent trên laptop đọc repo clone trực tiếp:

```text
Local VS Code / Hermes
   → /repo/finance-manage-ag
   → AGENTS.md / HANDOVER-MEMORY.md / skills/_INDEX.md
   → code + Turso/MCP
```

### Agent online qua Open WebUI

Agent online không cần tải tự động toàn repo mỗi câu:

```text
Open WebUI
   → System prompt nạp rules tối thiểu từ repo
   → MCP tools để lấy DB context
   → GitHub read connector/API để đọc file khi được hỏi
```

Giữ prompt ngắn:

- branch/source-of-truth rules
- Turso primary
- confirm-before-write
- category bắt buộc
- UUID receipt bắt buộc
- không tính nhẩm
- zero secret logging

File chi tiết vẫn đọc qua GitHub/MCP khi cần.

### Gemini/ChatGPT MCP

```text
Gemini/ChatGPT
   → OAuth authorize lần đầu
   → access token 30 ngày
   → refresh token 180 ngày
   → Finance Worker /mcp
   → tools/list + 45 tools
   → Turso
```

Nếu client báo UNKNOWN_TOOL hoặc schema cũ: refresh connector, không retry write.

---

## 7. Backup & disaster recovery

### Backup tối thiểu

- Vaultwarden data directory mã hóa hằng ngày.
- PostgreSQL `pg_dump --format=custom` hằng ngày.
- n8n/Open WebUI config và database.
- `.env`/secrets qua password manager, không backup plaintext trong repo.
- Docker Compose + Caddy config trong Git; không chứa secret.
- 1 bản local encrypted + 1 bản object storage khác provider.

### RPO/RTO mục tiêu

| Hệ thống | RPO | RTO |
|---|---:|---:|
| Vaultwarden | 24h | 2h |
| Finance Turso | managed + daily backup | 1h |
| PostgreSQL replica | 24h trong phase đầu | 2–4h |
| n8n/Open WebUI | có thể rebuild | 4h |

---

## 8. Security checklist

- Cloudflare Access/OAuth trước mọi UI public.
- Không expose LiteLLM key, Turso token, `BRIDGE_API_TOKEN`.
- Tạo API key riêng cho từng client; thu hồi độc lập.
- Định kỳ rotate keys.
- Rate limit theo IP/user/model.
- `read` tool mặc định; write guard phía server, không chỉ prompt.
- Backup không gửi sang dịch vụ LLM.
- Không log raw payload chứa notes/account details.
- UFW + Tailscale/WireGuard + SSH key.
- Vaultwarden admin panel disable hoặc chỉ VPN.
- PostgreSQL chỉ Docker network/private subnet.

---

## 9. Smoke test sau triển khai

1. `initialize → tools/list → ping → get_finance_database_status → get_finance_health`.
2. Xác nhận 45 tools và Turso/Turso-or-Postgres theo phase.
3. Hỏi `Số dư thẻ VIB của tôi, không phải Mom`.
4. Hỏi `Số dư tài khoản TPBank và Sacombank`.
5. Gọi `get_card_autopay_cycles` cluster VIB.
6. Preview `upsert_card_autopay_batch` `confirm=false`.
7. Hỏi câu tự nhiên qua Open WebUI.
8. Tắt một cloud provider để kiểm tra fallback.
9. Tắt PostgreSQL staging và xác nhận không ảnh hưởng Turso production.
10. Restore thử Vaultwarden và PostgreSQL từ backup ngoài VPS.

---

## 10. Deal VPS: cách quyết định

### RackNerd hiện là lựa chọn ưu tiên

- 2 vCPU / 2.5 GB / 30 GB SSD / 6 TB: khoảng `$27.98/năm`.
- Ưu tiên vì hơn VPSHostingService về terms/ownership và Docker support.
- Trước khi mua: xác nhận trong cart renewal cùng giá và lưu invoice.

### Deal khác chỉ cân nhắc nếu có

1. **RackNerd 4 GB** nếu chênh giá nhỏ; giúp chạy Open WebUI + n8n + PostgreSQL cùng lúc.
2. **Oracle Always Free ARM** làm backup node/gateway phụ, không dùng làm primary.
3. **LowEndTalk Offers** để theo dõi promo mới:
   - https://lowendtalk.com/discussions/tagged/offers
4. **LowEndBox** để đối chiếu deal:
   - https://lowendbox.com/
5. **RackNerd official promos**:
   - https://www.racknerd.com/BlackFriday/
   - https://www.racknerd.com/specials/

Không chọn deal chỉ vì CPU/RAM cao nếu provider có report mất VM/data, không rõ legal entity hoặc renewal. Shared hosting không phù hợp cho Vaultwarden/PostgreSQL/Docker.

---

## 11. Quyết định rollout

### Khuyến nghị thực hiện

1. Mua RackNerd 2.5 GB làm secondary/disposable host.
2. Giữ Finance DB trên Turso.
3. Giữ Vaultwarden hiện tại trong phase đầu.
4. Chạy LiteLLM + Open WebUI.
5. Dùng Telegram như kênh production và Open WebUI như kênh online backup.
6. Bổ sung n8n khi thực sự cần workflow visual.
7. PostgreSQL và Vaultwarden migrate chỉ sau backup/restore proof.

### Không làm ngay

- Không chạy local LLM/Ollama trên 2 vCPU.
- Không migrate Turso thành self-host PostgreSQL primary ngay.
- Không gộp tất cả secret vào một `.env` dễ truy cập.
- Không tắt VPS Vaultwarden cũ ngay.
- Không dùng shared hosting để chạy daemon/DB/agent.

---

## 12. Deliverables cho phiên triển khai sau

- `deploy/docker-compose.yml`
- `deploy/Caddyfile`
- `deploy/litellm-config.yaml`
- `deploy/n8n` profile riêng
- `deploy/open-webui` profile riêng
- `deploy/postgres` staging profile
- backup/restore scripts
- `.env.example` không chứa secret
- smoke test script
- runbook rollback Turso/PostgreSQL
- runbook Vaultwarden restore