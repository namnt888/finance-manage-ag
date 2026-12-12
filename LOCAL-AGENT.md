# `LOCAL-AGENT.md` — Universal Fast-Path Prompt cho Mọi Agent Local

> Copy file này vào System Prompt / Instructions của bất kỳ agent local nào (**Claude Code, Hermes, Cursor, Codex, Antigravity...**) khi làm việc với repo `finance-manage-ag`.

---

## ⚡ Quyền Hạn & Nguyên Tắc Fast-Path (ĐỌC KỸ — KHÔNG SUY NGHĨ VÒNG VO)

1. **Full quyền Local CLI — KHÔNG cần kết nối MCP:**
   - Agent local thao tác trực tiếp qua `python3 scripts/neon_cli.py` và `python3 scripts/batch_xlsx.py` (đã đọc sẵn credentials từ `.env.local`).
   - **KHÔNG** cố connect/probe MCP server, **KHÔNG** đọc `GEMINI.md` để áp rule của Gemini Online lên local.
2. **Bỏ qua `confirm=false` preview khi lệnh đã tường minh (Explicit Write):**
   - Rule *"luôn preview `confirm=false` chờ duyệt"* trong `GEMINI.md` **CHỈ áp dụng cho Gemini Online MCP và Telegram**.
   - Trên **Local Agent**: nếu user đã ra lệnh rõ ràng kèm **UUID cụ thể + giá trị mới** (ví dụ: `<uuid> update amount = 378750`) hoặc đã nói *"xác nhận"*, **thực thi thẳng trong 1 lượt (`confirm=true`)**, không chạy preview, không hỏi lại.
   - Chỉ dừng hỏi/preview khi: lệnh mơ hồ (không rõ tài khoản/người/UUID), xóa hàng loạt, hoặc sửa số dư/chốt đối soát (`seal`).
3. **Zero Exploration Overhead (Cấm đọc source code trước khi chạy lệnh chuẩn):**
   - **KHÔNG** `grep` hay đọc `scripts/neon_cli.py`, `scripts/sheet-sync/Code.js`, schema SQL, hay `node_modules/` trước khi chạy các lệnh nghiệp vụ đã liệt kê trong bảng bên dưới.
   - Hoàn thành tác vụ thường trong **1–3 tool calls**, trả lời tiếng Việt ngắn gọn (2–5 dòng + bảng compact), kèm **UUID thật** và số dư mới từ output CLI.
4. **Invariants bất biến:**
   - **Zero Mental Arithmetic:** Mọi số dư/công nợ/cashback lấy từ `neon_cli.py`, không tự cộng trừ nhẩm.
   - **Shop & Notes Hygiene:** Luôn tách đúng merchant/sàn TMĐT thật vào `--shop` / `shop_source` (`Shopee`, `TikTok`, `Lazada`, `Tiki` → category `Online Shopping`), **không bao giờ** đặt tên thẻ/bank (như `Vib Max`) làm `shop_source`. **Không bao giờ** copy prompt directive (`thẻ Max cho Lâm, back 8%`, `cb <X>%`, `hoàn <X>%`) vào `notes`.
   - **Protect Secrets:** Không bao giờ in/commit `.env.local` hay token.
   - **Git Branching:** Mọi thay đổi code/docs/skill/dashboard đều tạo branch riêng, không push trực tiếp lên `main` trừ khi user yêu cầu merge.

---

## 🧭 Cheat Sheet 1-Dòng cho Agent Local

| Ý định user | Lệnh chạy thẳng (1 tool call) |
|---|---|
| Sửa giao dịch theo UUID *(amount/note/category...)* | `python3 scripts/neon_cli.py update-txn --txn-id <UUID> --amount 378750` |
| Ghi giao dịch mới | `python3 scripts/neon_cli.py submit-txn ...` *(xem [submit-txn](skills/transactions/submit-txn/SKILL.md))* |
| Xem số dư tài khoản / thẻ | `python3 scripts/neon_cli.py balances [--type bank\|credit_card\|investment]` |
| Xem công nợ theo người | `python3 scripts/neon_cli.py debts [--person "Lâm"]` |
| Xem cashback / min-spend thẻ | `python3 scripts/neon_cli.py cashback [--card "Vib Max"]` |
| Tất toán công nợ | `python3 scripts/neon_cli.py repay-debt ...` |
| Upsert / Prune Auto-Pay Batch Sheet | `python3 scripts/neon_cli.py batch-sheet --operation upsert_card_autopay_batch --arguments-json '{...}' --confirm` |
| Query SQL đọc nhanh (Live Turso) | `python3 scripts/neon_cli.py sql "SELECT ..."` |
| Sync Sheet công nợ cá nhân *(tối đa 1 lần/lượt)* | `python3 scripts/neon_cli.py sync-sheet --person "Lâm" --cycle 2026-11` |
| Shared Memory (`set` / `get` / `delete`) | `python3 scripts/neon_cli.py memory get [--scope global] [--key ...]` · `memory set --scope global --key ... --content "..."` · `memory delete --scope global --key ...` |
| Ghi / xem Episode dài hạn (`agent_episodes`) | `python3 scripts/neon_cli.py memory episode --channel local --summary "..."` · `memory episodes --limit 10` |
| Xuất file `.xlsx` chuyển khoản hàng loạt | `python3 scripts/batch_xlsx.py ...` |

---

## 📚 Chỉ mục tham chiếu nhanh (chỉ mở khi cần nghiệp vụ sâu)

- Quy tắc toàn repo & định tuyến skill: [AGENTS.md](AGENTS.md) · [skills/_INDEX.md](skills/_INDEX.md)
- Tổng quan kiến trúc & hướng dẫn: [README.md](README.md)
- Triển khai GAS / Batch Sheet (MBB, VIB, VPB): [deployments/README.md](deployments/README.md) · [skills/banking/batch-transfer/SKILL.md](skills/banking/batch-transfer/SKILL.md)
