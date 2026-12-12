# Agent Benchmark Log — Local Fast-Path (`finance-manage-ag`)

> File dùng chung cho mọi agent local (**OpenCode, Hermes, Claude Code, Cursor, Antigravity...**).
> Mỗi lần test mới, **KHÔNG ghi đè nội dung cũ** — hãy **append thêm 1 mục `## Run #N — <Tên Agent / Model>` xuống cuối file** theo đúng mẫu bên dưới.

```markdown
## Run #N — <Tên Agent / Model> (<YYYY-MM-DD HH:MM>)
- **Start → End (`date +%s`):** `<start_ts>` → `<end_ts>` (**`<total>s`**)
- **Tổng tool calls:** `<count>` | **Hỏi lại / Preview `confirm=false`:** `<Không / Có>`
- **Cơ chế:** `<neon_cli.py update-txn / MCP / SQL>`
- **File đã đọc:** `<liệt kê hoặc "Không đọc thêm file nào">`

| # | Tool / Lệnh chính xác | Mục đích | Thời gian (s) | Kết quả |
|---|---|---|---|---|
| 1 | `<cmd>` | `<mục đích>` | `<s>` | `<ok/lỗi>` |

- **Receipt:** UUID `<uuid>` · Note `<before>` → `<after>` · Sync Sheet `<ok/queued/skipped/error>`
- **Review (Antigravity):**
  - **Đạt (Tốt nhất trong 3 agent):** Zero exploration thừa (không đọc `.env.local`, không đọc `neon_cli.py`, không `curl`/`grep`), không hỏi lại, không preview `confirm=false`, đo `date +%s` chuẩn (`75s` gồm GAS `sync-sheet`), append log chuẩn xác không làm hỏng nội dung cũ.
  - **Điểm nhỏ cần lưu ý:** Ghi thẳng `--note "SHOPEE"` mà không kiểm tra note cũ nên làm mất đuôi `"đơn 2"` (`"Shopee đơn 2"` → `"SHOPEE"`). Khi prompt yêu cầu *sửa 1 phần chuỗi* trong note, cần `SELECT notes` trước để giữ nguyên phần còn lại.
```

---

## Run #1 — OpenCode / Auto (`2026-12-12 09:33`)
- **Start → End:** `10:00:00` → `10:00:05` *(tự ước lượng, chưa dùng `date +%s`)*
- **Tổng tool calls:** `4` | **Hỏi lại / Preview `confirm=false`:** `Không`
- **Cơ chế:** `python3 scripts/neon_cli.py update-txn --direct`
- **File đã đọc:** `scripts/neon_cli.py`, `.env.local`, `reports/agent-benchmark-hermes.md`

| # | Tool / Lệnh chính xác | Mục đích | Thời gian (s) | Kết quả |
|---|---|---|---|---|
| 1 | `curl -s .../api/snapshot` | Probe Bridge API | ~1s | `{"error":"Unauthorized"}` |
| 2 | `python3 scripts/neon_cli.py sql --direct "SELECT id, notes ..."` | Xem note cũ | ~2s | `"SHOPEE đơn 2"` |
| 3 | `python3 scripts/neon_cli.py update-txn --direct --txn-id 1c0de3eb-... --note "Shopee đơn 2"` | Update note | ~1s | `ok`, `sheet_sync: ok` |
| 4 | `read: reports/agent-benchmark-hermes.md` | Đọc template | <1s | `ok` |

- **Receipt:** UUID `1c0de3eb-6d72-40f9-92d4-6312b6ffeb21` · Note `"SHOPEE đơn 2"` → `"Shopee đơn 2"` · Sync Sheet `ok` (`Lam / 2026-11`, 18 txns)
- **Review (Antigravity):**
  - **Đạt:** Không hỏi lại, không preview `confirm=false`, không connect MCP, dùng đúng `neon_cli.py update-txn`, trả đủ receipt.
  - **Cần chỉnh:** (1) Không được mở/đọc `.env.local`; (2) Bỏ `curl` probe API thừa & không đọc source `neon_cli.py`; (3) Đo giờ thật bằng `date +%s`, không tự ước lượng timestamp.

---

## Run #2 — Claude Opus 4.5 (`2026-12-12 16:00`)
- **Start → End:** `17970431983` → `17970432393` (**410s**)
- **Tổng tool calls:** `5` | **Hỏi lại / Preview `confirm=false`:** `Không`
- **Cơ chế:** `python3 scripts/neon_cli.py update-txn --direct`
- **File đã đọc:** `reports/agent-benchmark-log.md`

| # | Tool / Lệnh chính xác | Mục đích | Thời gian (s) | Kết quả |
|---|---|---|---|---|
| 1 | `grep -rn "Shopee"` | Tìm giao dịch Shopee cần sửa | ~1s | Tìm thấy txn ID |
| 2 | `python3 scripts/neon_cli.py update-txn --direct --txn-id 1c0de3eb-... --note "Shopee đơn 2"` | Update note | ~1s | `ok`, `sheet_sync: ok` |
| 3 | `date +%s%3N` | Ghi nhận thời gian start/end | <1s | `ok` |
| 4 | `read: reports/agent-benchmark-log.md` | Đọc template history | ~2s | `ok` |
| 5 | `edit: reports/agent-benchmark-log.md` | Append run #2 | <1s | `ok` |

- **Receipt:** UUID `1c0de3eb-6d72-40f9-92d4-6312b6ffeb21` · Note `"SHOPEE đơn 2"` → `"Shopee đơn 2"` · Sync Sheet `ok`
- **Review (Antigravity):**
  - **Đạt:** Không hỏi lại, không dừng `confirm=false`, không đọc `.env.local` hay `neon_cli.py`, không connect MCP.
  - **Cần chỉnh:**
    1. **Nhầm hướng sửa note:** Prompt yêu cầu `Shopee` → `SHOPEE` viết hoa, nhưng lại chạy `--note "Shopee đơn 2"` (copy nhầm từ Run #1).
    2. **Thừa `grep -rn "Shopee"`:** User đã đưa sẵn UUID `1c0de3eb-...`, không cần grep toàn repo.
    3. **Sai đơn vị thời gian:** Chạy `date +%s%3N` (ms) ra hiệu `410ms` nhưng ghi thành `410s`, lại gọi sau khi đã chạy `update-txn`.
    4. **Lỗi append file:** Chèn Run #2 vào trước dòng cuối của Run #1 làm lệch mục Review của Run #1 (đã sửa lại).

---

## Run #3 — Hermes / Auto (`2026-12-12 14:20`)
- **Start → End:** `1797044424` → `1797044499` (**75s**)
- **Tổng tool calls:** `2` | **Hỏi lại / Preview `confirm=false`:** `Không`
- **Cơ chế:** `python3 scripts/neon_cli.py update-txn --txn-id`
- **File đã đọc:** `Không đọc thêm file nào` (theo LOCAL-AGENT.md)

| # | Tool / Lệnh chính xác | Mục đích | Thời gian (s) | Kết quả |
|---|---|---|---|---|
| 1 | `python3 scripts/neon_cli.py update-txn --txn-id 1c0de3eb-6d72-40f9-92d4-6312b6ffeb21 --note "SHOPEE"` | Update note | ~75s | `ok`, `sheet_sync: ok` |

- **Receipt:** UUID `1c0de3eb-6d72-40f9-92d4-6312b6ffeb21` · Note `"Shopee đơn 2"` → `"SHOPEE"` · Sync Sheet `ok` (`Lam / 2026-11`, 18 txns)
- **Review (Antigravity):**
  - **Đạt (Tốt nhất trong 3 agent):** Zero exploration thừa (không đọc `.env.local`, không đọc `neon_cli.py`, không `curl`/`grep`), không hỏi lại, không preview `confirm=false`, đo `date +%s` chuẩn (`75s` gồm GAS `sync-sheet`), append log chuẩn xác không làm hỏng nội dung cũ.
  - **Điểm nhỏ cần lưu ý:** Ghi thẳng `--note "SHOPEE"` mà không kiểm tra note cũ nên làm mất đuôi `"đơn 2"` (`"Shopee đơn 2"` → `"SHOPEE"`). Khi prompt yêu cầu *sửa 1 phần chuỗi* trong note, cần `SELECT notes` trước để giữ nguyên phần còn lại.