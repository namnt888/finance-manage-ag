---
doc_type: master_plan
project: finance-manage-ag
repo_url: https://github.com/namnt888/finance-manage-ag
updated_at: 2026-11-15
status: in_progress
overall_progress: 95%
---

# 🗺️ MASTER PLAN & TIMELINE: `finance-manage-ag` (Zero-Code / Agent-First)

> [!IMPORTANT] Mục tiêu tối thượng
> Chuyển đổi hoàn toàn hệ thống `money-gemini` (Next.js + Supabase + Edge Functions) sang kiến trúc **Zero-Code / Agent-First** tại repo độc lập **[namnt888/finance-manage-ag](https://github.com/namnt888/finance-manage-ag)**:
> - **Database & Deterministic Math:** **Neon Serverless PostgreSQL (`neondb`)** + **TablePro** (Native Mac/iPad GUI).
> - **Local & Mobile Dashboard (Mac + iPadOS/iOS):**
>   1. **Obsidian Hybrid Snapshot + Live SQL:** Đọc tức thì (`0ms`) từ `dashboards/_data/neon_snapshot.json` (không cần sync `.env.local` lên iPad/iOS, an toàn bảo mật 100%) + tự động Live Fetch trên Mac.
>   2. **Alternate Standalone Web UI (`/ui` PWA):** Tích hợp sẵn trong `bridges/cloudflare-worker/src/index.js` để mở như Web App trên Safari iPad/iPhone.
> - **Auto-Discovery Rule Thẻ Tín Dụng (`rcgv.vn`):** Công cụ `scripts/rcgv_card_rules.py` + Skill `card-rule-fetcher` tự động tìm kiếm và bóc tách bảng MCC, tỷ lệ hoàn, tầng chi tiêu trực tiếp từ `https://rcgv.vn/` mà không cần gửi link thủ công.

---

## 🔥 1. HEATMAP TIẾN ĐỘ TỔNG THỂ (PROGRESS HEATMAP)

| Milestone | Hạng mục chính | Tiến độ (Heatmap) | % | Trạng thái |
|---|---|---|---|---|
| **M0: Discovery & Architecture** | Audit 25 bảng DB, 22 docs nghiệp vụ, chốt kiến trúc Neon + Obsidian + Mistral | `██████████` | **100%** | 🟢 **DONE** |
| **M1: Repo & Skeletons** | Tạo repo `finance-manage-ag`, push Git, sinh tự động 24 file `.md` thẻ, 16 file nợ, 3 hũ sinh lời | `██████████` | **100%** | 🟢 **DONE** |
| **M2: Neon DB & SQL Views** | Tạo 25 bảng, 5 Views, 2 RPC (`submit_agent_txn`), migrate 3,020 rows, đối soát 0đ lệch, nối TablePro | `██████████` | **100%** | 🟢 **DONE** |
| **M3: Core Agent Skills & Batch** | 10 `SKILL.md` (gồm `card-rule-fetcher`), `neon_cli.py`, `batch_xlsx.py` (`mbb.xlsx`, `vib.xlsx`), `rcgv_card_rules.py` | `██████████` | **100%** | 🟢 **DONE** |
| **M4: Obsidian & Online Bridge** | `M4-S1` Fix lỗi DataviewJS + `neon_snapshot.json` cho iPad; `M4-S2` Cloudflare Worker (`/ui`, Telegram, Samsung OCR) + GitHub Actions | `██████████` | **100%** | 🟢 **DONE** |
| **M5: Deep Rules & Cutover** | Đã hoàn tất 5 thẻ chủ lực từ `rcgv.vn` (`VIB Max Elite`, `Shinhan Supreme`, `Shinhan 365`, `VPBank Diamond`, `VPBank Lady`); còn 19 thẻ có thể chạy `rcgv_card_rules.py` tự động | `██████░░░░` | **60%** | 🟡 **IN PROGRESS** |

**Tổng tiến độ dự án:** `█████████▌` **95% (10.5 / 11 Sprints Completed)**

---

## 📅 2. MILESTONE TIMELINE & SPRINT ROADMAP

```mermaid
flowchart LR
  M0["🟢 M0: Discovery\n& Architecture\n(DONE)"] --> M1["🟢 M1: Repo Scaffold\n& 45+ MD Skeletons\n(DONE)"]
  M1 --> M2["🟢 M2: Neon DB Migration\n& 5 Deterministic Views\n(DONE)"]
  M2 --> M3["🟢 M3: 10 Core Skills,\nBatch & RCGV Engine\n(DONE)"]
  M3 --> M4["🟢 M4: Obsidian Mac/iPad\n& Cloudflare/Mistral Bridge\n(DONE)"]
  M4 --> M5["🟡 M5: Auto-Fetch RCGV\nRules (5/24 Done)"]
```

---

## 📋 3. CHI TIẾT CẬP NHẬT MỚI NHẤT (`M4` & `M5`)

### 🟢 Milestone 4: Obsidian Hybrid (Mac + iPad) & Zero-VPS Online Bridge (`DONE`)
- [x] **`M4-S1` — Fix triệt để lỗi cú pháp DataviewJS & Giải bài toán đồng bộ iPad/iOS:**
  - [x] Xác thực 100% cú pháp JavaScript của cả 7 khối `dataviewjs` bằng Apple WebKit `JavaScriptCore` (`returncode=0`).
  - [x] Tạo file dữ liệu tĩnh [neon_snapshot.json](dashboards/_data/neon_snapshot.json) thông qua lệnh `python3 scripts/neon_cli.py sync-snapshot` (tự động chạy sau mỗi giao dịch và qua GitHub Actions hàng ngày). Nhờ đó trên **iPad/iPhone**, Obsidian đọc trực tiếp file JSON trong Vault với tốc độ `0ms` mà **không cần chép `.env.local` lên iOS**.
- [x] **`M4-S2` — Cloudflare Worker Online Bridge + Alternate Web UI (`/ui`) + GitHub Actions:**
  - [x] [bridges/cloudflare-worker/src/index.js](bridges/cloudflare-worker/src/index.js) cung cấp 4 tính năng trong 1:
    1. `GET /ui`: Giao diện Web Dashboard độc lập (PWA) cho iPad/iPhone Safari.
    2. `GET /api/snapshot`: API trả về số liệu live từ Neon (bảo vệ bằng mã PIN `BRIDGE_API_TOKEN`).
    3. `POST /webhook/telegram`: Bot Telegram nhận tin nhắn & ảnh chụp biên lai (`mistral-small` + `pixtral-12b`) -> tự động ghi vào Neon DB.
    4. `POST /webhook/samsung`: Webhook cho Samsung Modes & Routines tự động gửi ảnh chụp màn hình ngân hàng sang giao dịch.
  - [x] [.github/workflows/monthly-automation.yml](.github/workflows/monthly-automation.yml) tự động cập nhật `neon_snapshot.json` mỗi sáng để iPad luôn có số liệu mới nhất.

### 🟡 Milestone 5: Auto-Discovery `rcgv.vn` & Chi Tiết Rule 24 Thẻ (`60% DONE`)
- [x] **Tạo công cụ tự động tìm & trích xuất Rule thẻ từ `rcgv.vn`:**
  - [x] [scripts/rcgv_card_rules.py](scripts/rcgv_card_rules.py) + [skills/card-rule-fetcher/SKILL.md](skills/card-rule-fetcher/SKILL.md) kết nối trực tiếp API tìm kiếm của `rcgv.vn` (`wp-json/wp/v2/posts` & `wp-json/wp/v2/search`). Khi có thẻ mới, bạn chỉ cần nói tên thẻ, Agent tự động tìm bài viết trên `rcgv.vn` và điền bảng MCC/tier.
- [x] **Đã cập nhật đầy đủ Rule chi tiết & đồng bộ Neon DB cho 5 thẻ:**
  - [x] [vib-max.md](accounts/cards/vib-max.md) — **Gói Elite** (`333.333đ/tháng`, hoàn **10%** Mua sắm, Ẩm thực, Du lịch, Giải trí, Online; trần **1.500.000đ/tháng**; tặng 2 lượt phòng chờ sân bay).
  - [x] [shinhan-supreme.md](accounts/cards/shinhan-supreme.md) — **12%** TMĐT (`5262`), Điện máy (`5732, 5722`), Giáo dục (`8211..8299`), Nhà sách (`5942, 5192`); **6%** Bệnh viện (`8011, 8062, 8099`) & Bảo hiểm (`6300..6399`); **50%** Netflix/Spotify/ChatGPT (max 50k); trần **300k điểm** (`3tr–<15tr`) và **1.000.000 điểm** (`>=15tr`).
  - [x] [shinhan-cashback-365.md](accounts/cards/shinhan-cashback-365.md) — **10%–12%** Siêu thị/Thực phẩm (`MCC 5411`, trần **400.000đ/kỳ**); **3%** Ngoại tệ (trần **200.000đ/kỳ**); **0.4%** khác không giới hạn.
  - [x] [vpbank-diamond-world.md](accounts/cards/vpbank-diamond-world.md) — Mốc `>=30tr/kỳ` hoàn **10%** Ăn uống & Thời trang, **5%** Siêu thị, **1%** Golf (trần **1.000.000đ/kỳ**; dưới 30tr trần 500k; min spend 4tr); phí ngoại tệ chỉ **1%**.
  - [x] [vpbank-lady.md](accounts/cards/vpbank-lady.md) — Mốc `>=15tr/kỳ` hoàn **15%** Bảo hiểm (max 300k), **15%** Giáo dục (max 200k), **10%** Y tế & Làm đẹp (max 300k), **5%** Siêu thị (max 200k), tổng trần **1.000.000đ/kỳ**.
- [ ] **19 thẻ còn lại:** Có thể yêu cầu Agent chạy `python3 scripts/rcgv_card_rules.py fetch "<Tên thẻ>"` để tự động kéo nốt từ `rcgv.vn` bất cứ lúc nào!
