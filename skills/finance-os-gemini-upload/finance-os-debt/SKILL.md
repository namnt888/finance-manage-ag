---
name: finance-os-debt
description: Thu nợ và chuyển kỳ công nợ.
---

# Finance OS — Thu nợ và chuyển kỳ công nợ

Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.

## Nghiệp vụ `debt-rollover`

# Skill: Person Debt Rollover (`debt-rollover`)

## 1. Zero-Hallucination Architecture (`SERVICE_PENDING`)
- Uses virtual account **`SERVICE_PENDING` (`77777777-8888-8888-8888-777777777777`)** so rolling over debt never pollutes real bank or credit card balances.
- **Rollover Remaining Debt (`--increase` omitted):**
  1. **Source Cycle (`from_cycle`):** Inserts `income` / `repayment` on `SERVICE_PENDING` with note `[Debt Rollover] Rollover remaining debt to YYYY-MM` (closes `from_cycle` to `0 đ`).
  2. **Target Cycle (`to_cycle`):** Inserts `expense` / `lent` on `SERVICE_PENDING` with note `[Debt Rollover] Debt rolled over from YYYY-MM` (carries exact debt forward).
- Automatically triggers Google Sheet `FULL_SYNC` for **both** `from_cycle` and `to_cycle` and refreshes `dashboards/_data/neon_snapshot.json`.

## 2. Step-by-Step Execution
1. **Check current debt by cycle:**
   ```bash
   python3 scripts/neon_cli.py debts --person "Tuấn"
   ```
2. **Execute Atomic Rollover + Dual Sheet Sync:**
   ```bash
   python3 scripts/neon_cli.py rollover-debt \
     --person "Tuấn" \
     --from-cycle "2026-10" \
     --to-cycle "2026-11"
   ```
   *(Optional: pass `--amount <VND>` for partial rollover or `--increase` for Increase Debt mode).*

---

## Nghiệp vụ `repay-debt`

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
