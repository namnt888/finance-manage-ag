---
doc_type: master_plan
project: finance-manage-ag
repo_url: https://github.com/namnt888/finance-manage-ag
updated_at: 2026-11-19
status: completed
overall_progress: 100%
---

# 🗺️ MASTER PLAN & TIMELINE: `finance-manage-ag` (Zero-Code / Agent-First)

> [!NOTE] Post-M6 Production Update — 2026-11-19
> Roadmap M0–M6 bên dưới là lịch sử hoàn thành. Sau khi D1 chạm giới hạn free-tier, production database đã chuyển sang **Turso/libSQL**. D1 là fallback khẩn cấp; legacy Neon/Postgres chỉ dùng recovery. Backup hàng ngày và Turso keepalive được quản lý qua GitHub Actions/Cloudflare Cron.

> [!IMPORTANT] Mục tiêu tối thượng — ĐÃ HOÀN TẤT 100%
> Chuyển đổi hoàn toàn hệ thống `money-gemini` (Next.js + Supabase + Edge Functions) sang kiến trúc **Zero-Code / Agent-First** tại repo độc lập **[namnt888/finance-manage-ag](https://github.com/namnt888/finance-manage-ag)**:
> - **Database & Deterministic Math (historical M0–M6):** **Neon Serverless PostgreSQL (`neondb`)** + **TablePro**. This historical choice is superseded by the 2026-11-19 Turso update above.
> - **All-in-One Interactive Obsidian Dashboard (Mac + iPadOS/iOS):**
>   1. **Gom 4 Phân Khu Vào 1 Màn Hình Duy Nhất ([00-Command-Center.md](dashboards/00-Command-Center.md)):** Có thanh chuyển Tab (`🤝 Công Nợ`, `💳 24 Thẻ & Cashback`, `🧾 Sổ Giao Dịch`, `🏦 Batch & Tài Sản`), **Dropdown Filters (`<select>`)**, ô tìm kiếm tức thì và chế độ **Gộp theo Người (`<details>` accordion)** siêu gọn gàng.
>   2. **Instant Vault Snapshot (`0ms`, Offline-Ready trên iPad/iOS):** Đọc từ [neon_snapshot.json](dashboards/_data/neon_snapshot.json) (không cần sync `.env.local` lên iPad/iOS, an toàn bảo mật 100%).
>   3. **Alternate Standalone Web UI (`/ui` PWA):** Tích hợp sẵn trong [bridges/cloudflare-worker/src/index.js](bridges/cloudflare-worker/src/index.js).
> - **Auto-Discovery Rule 100% Thẻ Tín Dụng (`rcgv.vn`):** Công cụ [rcgv_card_rules.py](scripts/rcgv_card_rules.py) + Skill [card-rule-fetcher](skills/cards/card-rule-fetcher/SKILL.md) đã tự động bóc tách và điền hoàn chỉnh toàn bộ **26/26 file thẻ tín dụng** trong `accounts/cards/*.md`!

---

## 🔥 1. HEATMAP TIẾN ĐỘ TỔNG THỂ (PROGRESS HEATMAP)

| Milestone | Hạng mục chính | Tiến độ (Heatmap) | % | Trạng thái |
|---|---|---|---|---|
| **M0: Discovery & Architecture** | Audit 25 bảng DB, 22 docs nghiệp vụ, chốt kiến trúc Neon + Obsidian + Mistral | `██████████` | **100%** | 🟢 **DONE** |
| **M1: Repo & Skeletons** | Tạo repo `finance-manage-ag`, push Git, sinh tự động 26 file `.md` thẻ, 16 file nợ, 3 hũ sinh lời | `██████████` | **100%** | 🟢 **DONE** |
| **M2: Neon DB & SQL Views** | Tạo 25 bảng, 5 Views, 2 RPC (`submit_agent_txn`), migrate 3,020 rows, đối soát 0đ lệch, nối TablePro | `██████████` | **100%** | 🟢 **DONE** |
| **M3: Core Agent Skills & Batch** | 10 `SKILL.md` (gồm `card-rule-fetcher`), `neon_cli.py`, `batch_xlsx.py` (`mbb.xlsx`, `vib.xlsx`), `rcgv_card_rules.py` | `██████████` | **100%** | 🟢 **DONE** |
| **M4: Obsidian & Online Bridge** | `M4-S1` All-in-One Dashboard có Dropdown Filter + Gộp theo Người; `M4-S2` Cloudflare Worker + GitHub Actions | `██████████` | **100%** | 🟢 **DONE** |
| **M5: Deep Rules & Cutover** | Hoàn tất 100% (**26/26 file thẻ**) với dữ liệu chuẩn RCGV 2026 (`verified_rcgv_2026`) & đồng bộ `cashback_type_configs` | `██████████` | **100%** | 🟢 **DONE** |
| **M6: Entity UI v2 & Tele Bot** | `entity_txns.js` (VI/EN, filter cột, pagination, SVG charts, linked balance cards, Repay prompt), People Matrix Sheet grouping, `Services` backlinks, Telegram Multi-AI + Inline Confirm | `██████████` | **100%** | 🟢 **DONE** |

**Tổng tiến độ dự án:** `██████████` **100% (12 / 12 Sprints Completed)**

---

## 📅 2. MILESTONE TIMELINE & SPRINT ROADMAP

```mermaid
flowchart LR
  M0["🟢 M0: Discovery\n& Architecture\n(100% DONE)"] --> M1["🟢 M1: Repo Scaffold\n& 45+ MD Skeletons\n(100% DONE)"]
  M1 --> M2["🟢 M2: Neon DB Migration\n& 5 Deterministic Views\n(100% DONE)"]
  M2 --> M3["🟢 M3: 10 Core Skills,\nBatch & RCGV Engine\n(100% DONE)"]
  M3 --> M4["🟢 M4: All-in-One Obsidian UI\n& Cloudflare/Mistral Bridge\n(100% DONE)"]
  M4 --> M5["🟢 M5: All 26 Card Rules\nSynced from RCGV.vn\n(100% DONE)"]
```

---

## 👉 3. HƯỚNG DẪN VẬN HÀNH HÀNG NGÀY & CÁC BƯỚC TÙY CHỌN TIẾP THEO (DAY-2 OPERATIONS)

Toàn bộ kiến trúc cốt lõi của `finance-manage-ag` đã hoàn tất **100%**. Dưới đây là cách bạn sử dụng hàng ngày và các cấu hình mở rộng tùy chọn khi cần:

### A. Sử dụng ngay hàng ngày (Zero Setup thêm)
1. **Xem toàn bộ Dashboard tại 1 nơi duy nhất trên Obsidian:**
   - Mở [dashboards/00-Command-Center.md](dashboards/00-Command-Center.md) -> Chuyển giữa 4 Tab (`🤝 Công Nợ`, `💳 24 Thẻ & Cashback`, `🧾 Sổ Giao Dịch`, `🏦 Batch & Tài Sản`), chọn Dropdown `Kỳ nợ`, `Người nợ`, hoặc bấm vào từng người để xổ chi tiết các kỳ nợ.
2. **Ghi giao dịch / Tư vấn thẻ / Xuất Batch / Báo cáo tháng bằng Chat với Agent:**
   - **Ghi giao dịch:** *"Submit txn cho Tuấn: Cọc fpt 30tr thẻ Shinhan Supreme"*
   - **Tư vấn quẹt thẻ:** *"Mai đóng bảo hiểm 15tr hoặc đi siêu thị 4tr dùng thẻ gì?"*
   - **Xuất file Excel Batch chuẩn ngân hàng:** *"/batch xuất file VIB hoặc MBB tháng này"*
   - **Thêm thẻ mới bất kỳ trong tương lai:** *"Tìm rule thẻ <Tên thẻ> trên rcgv và thêm vào hệ thống"*

### B. Cấu hình Online tùy chọn (Chỉ làm khi bạn muốn bật Bot Telegram / Samsung Auto / GitHub Cron)
1. **Bật GitHub Actions tự động đồng bộ Snapshot cho iPad mỗi sáng:**
   - Vào GitHub repo `namnt888/finance-manage-ag` -> *Settings* -> *Secrets and variables* -> *Actions* -> Tạo Repository Secret tên `NEON_DATABASE_URL` chứa chuỗi kết nối trong `.env.local`.
2. **Deploy Cloudflare Worker (Nếu muốn dùng Telegram Bot / Samsung Screenshot OCR / Web UI `/ui`):**
   ```bash
   cd /Users/rei/Github/finance-manage-ag/bridges/cloudflare-worker
   npx wrangler login
   npx wrangler secret put NEON_DATABASE_URL
   npx wrangler secret put MISTRAL_API_KEY
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put BRIDGE_API_TOKEN
   npx wrangler deploy
   ```
