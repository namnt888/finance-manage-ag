# Hướng dẫn setup RackNerd — Phase 1

Tài liệu này triển khai **chỉ phần nền**: Caddy + Cloudflare Tunnel + health endpoint.
Chưa chuyển Vaultwarden, chưa chạy Open WebUI/LiteLLM/n8n, chưa migrate Turso/PostgreSQL.

## 1. Thông tin cần sau khi mua VPS

Bạn chỉ cần gửi phần sau trong chat:

- IPv4 của VPS
- Hệ điều hành đã chọn
- Domain/subdomain dự kiến, ví dụ `gateway.tenban.com`
- Có đang dùng Cloudflare quản lý DNS/domain không
- Có cho phép Tailscale để SSH không
- Provider/location đã chọn

**Không gửi trong chat:**

- mật khẩu root
- private SSH key
- Cloudflare Tunnel token
- API token
- mã 2FA
- secret của Vaultwarden/Turso

Các secret sẽ được nhập trực tiếp trên VPS qua terminal/`scp` an toàn.

## 2. Tạo Cloudflare Tunnel

1. Mở Cloudflare Zero Trust → `Networks` → `Tunnels`.
2. Tạo tunnel dạng `Cloudflared`.
3. Copy token; chỉ dán vào file `deploy/racknerd/.env` trên VPS.
4. Tạo Public Hostname:
   - hostname: `gateway.tenban.com`
   - service type: `HTTP`
   - URL: `caddy:8080`
5. Không bật path route khác trong Phase 1.

`caddy` là Docker DNS name, không phải địa chỉ public.

## 3. Chuẩn bị OS

Khuyến nghị Debian 12 hoặc Ubuntu LTS ổn định.

```bash
sudo apt update
sudo apt upgrade -y
sudo apt install -y curl git ca-certificates gnupg lsb-release ufw fail2ban jq
```

Tạo user deploy và copy SSH public key:

```bash
sudo adduser deploy
sudo usermod -aG sudo deploy
sudo mkdir -p /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh
sudo chown -R deploy:deploy /home/deploy/.ssh
```

Sau đó copy public key vào `/home/deploy/.ssh/authorized_keys`, test đăng nhập trước khi tắt password login:

```bash
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

## 4. Cài Docker Engine + Compose

Làm theo hướng dẫn Docker chính thức theo distro đang dùng, sau đó kiểm tra:

```bash
docker --version
docker compose version
sudo usermod -aG docker deploy
newgrp docker
```

Không dùng root để chạy Compose lâu dài.

## 5. Firewall

Nếu Cloudflare Tunnel dẫn inbound traffic, chỉ mở SSH. Caddy chỉ bind loopback `127.0.0.1`.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw enable
sudo ufw status verbose
```

Nếu SSH qua Tailscale thì chỉ cho SSH qua interface riêng và đóng public SSH theo chính sách của bạn.

## 6. Swap và giới hạn resource

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Compose Phase 1 đã giới hạn:

- Caddy: 160 MB, 0.25 CPU
- Cloudflared: 160 MB, 0.25 CPU

Các phase sau phải giữ memory limit riêng cho từng service.

## 7. Đưa code lên VPS

Khuyến nghị clone bằng deploy key read-only:

```bash
mkdir -p ~/finance-manage-ag
cd ~/finance-manage-ag
git clone --branch feat/vps-phase1-foundation <REPOSITORY_SSH_URL> .
cd deploy/racknerd
```

Sau khi branch được merge, dùng `main` thay cho branch phase.

## 8. Tạo secret local

```bash
cd ~/finance-manage-ag/deploy/racknerd
cp .env.example .env
chmod 600 .env
nano .env
```

Điền ít nhất:

- `CLOUDFLARE_TUNNEL_TOKEN`
- `PUBLIC_GATEWAY_HOSTNAME`

Không commit `.env`:

```bash
git check-ignore .env
```

Lệnh phải thành công.

## 9. Preflight

```bash
./scripts/preflight.sh
```

Chỉ tiếp tục khi lỗi = `0`. Warning RAM/swap phải được xử lý trước Phase 2.

## 10. Khởi động Phase 1

```bash
docker compose --env-file .env --profile foundation pull
docker compose --env-file .env --profile foundation up -d
./scripts/smoke.sh
```

Kết quả mong đợi:

- `caddy` chạy và healthy.
- `cloudflared` chạy.
- `curl http://127.0.0.1:8080/healthz` trả `ok`.
- `https://gateway.tenban.com/healthz` qua Cloudflare trả `ok`.

## 11. Kiểm tra Tunnel

```bash
docker compose --env-file .env --profile foundation logs --tail=100 cloudflared
docker compose --env-file .env --profile foundation ps
```

Không đưa log tunnel/token lên Git hoặc chat public.

## 12. Rollback Phase 1

```bash
cd ~/finance-manage-ag/deploy/racknerd
docker compose --env-file .env --profile foundation down
```

Rollback chỉ dừng gateway. Không ảnh hưởng Turso, Vaultwarden, Finance Bridge hoặc database hiện tại.

## 13. Tiêu chí hoàn tất Phase 1

- [ ] SSH key-only.
- [ ] UFW chỉ mở SSH.
- [ ] Docker hoạt động dưới user non-root.
- [ ] Swap 1–2 GB.
- [ ] `.env` chmod 600 và không nằm trong Git.
- [ ] Caddy healthy.
- [ ] Cloudflare Tunnel connected.
- [ ] Health public ổn định 15 phút.
- [ ] Không có secret trong log/output/commit.

## 14. Thông tin cần gửi agent sau Phase 1

Chỉ gửi:

- trạng thái `PASS/FAIL`
- hostname public
- output rút gọn của `smoke.sh`
- `docker compose ps`
- số RAM/swap/disk còn

Nếu cần debug, gửi log đã redact token/secret. Phase 2 sẽ thêm LiteLLM + Open WebUI trên branch riêng.
