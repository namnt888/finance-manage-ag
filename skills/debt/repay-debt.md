---
name: repay-debt
description: Tất toán công nợ của một người theo kỳ (YYYY-MM) vào tài khoản ngân hàng liên kết mặc định (repay_account), ghi nhận giao dịch income/repayment với shop = tên ngân hàng và note = "Repay <YYYY-MM>", tự động đồng bộ Google Sheet và làm mới Snapshot Obsidian.
---

# 💸 Skill: Tất Toán Công Nợ Theo Kỳ (`/repay`)

Dùng skill này khi người dùng bấm nút **`💸 Repay <Cycle>`** trong Obsidian hoặc nhắn:
- *"Lâm vừa trả nợ kỳ 2026-11"*
- *"Repay 2026-11 cho Tuấn"*
- *"Repay 20tr cho Tuấn kỳ 2026-11 vào VPBank"*

---

## 1. Quy Tắc Tự Động
1. **Tự động tra cứu từ Live DB (Turso):**
   - Tài khoản nhận tiền (`--account`): Lấy `people.repay_account_id` (ví dụ Lâm ➔ `VIB`, Tuấn ➔ `VPBank`).
   - Số tiền (`--amount`): Nếu người dùng không nhập số tiền cụ thể, mặc định lấy toàn bộ `net_debt` của kỳ đó trong `v_person_cycle_debt`.
   - `shop`: Tự động gán bằng **tên ngân hàng nhận tiền** (ví dụ `VIB`, `VPBank`).
   - `note`: Mặc định `"Repay <YYYY-MM>"` (ví dụ `"Repay 2026-11"`).
2. **Lệnh CLI chuẩn:**
   ```bash
   python3 scripts/neon_cli.py repay-debt --person "Lâm" --cycle "2026-11"
   ```
   *(Thêm `--amount 5000000` nếu trả một phần, hoặc `--account "VPBank"` nếu muốn đổi ngân hàng nhận.)*
3. **Hiển thị Chat Card:** Luôn in `chat_balance_card_markdown` ra khung chat sau khi chạy xong để người dùng thấy ngay số dư ngân hàng mới + dư nợ còn lại.
