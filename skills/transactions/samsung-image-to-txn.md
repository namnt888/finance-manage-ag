---
name: samsung-image-to-txn
description: Parse banking app screenshots, VietQR receipts, or notification captures (from Samsung Modes & Routines, Telegram, or local chat) into structured transactions and submit to Live DB (Turso).
triggers:
  - /image-txn
  - parse ảnh giao dịch
  - chụp màn hình bank
---

# Skill: Banking Screenshot / OCR to Transaction (`samsung-image-to-txn`)

## 1. Luồng Nhận Ảnh
- **Mặc định:** chụp màn hình thông báo/ứng dụng bank → crop chỉ vùng số tiền, số dư và thông tin cần thiết → Share vào Telegram Bot.
- **Tuỳ chọn 1 chạm:** HTTP Shortcuts/MacroDroid POST ảnh tới `/webhook/samsung` với `push_telegram: true`; Samsung Routine thuần không tự gửi HTTP.
- Telegram/Bridge dùng Vision Router theo thứ tự `Cloudflare Workers AI → Gemini → OpenRouter free → Mistral`; ảnh không gửi sang provider text-only.
- Không gọi provider hai lần cho cùng request. Nếu timeout/quota, dùng fallback trong tổng budget 20 giây.

## 2. Schema Bóc Tách
- `kind`: `transaction` hoặc `balance_snapshot`.
- `amount`: số VND nguyên dương, không giữ dấu `,`, `.`, `VND`, `đ`.
- `type`: `expense`, `income`, `transfer`; `null` cho ảnh số dư.
- `account_name` và `matched_account_id`: chỉ chọn từ Turso account catalog active; không gửi/hardcode STK hay số thẻ vào prompt.
- `occurred_at`, `notes`, `shop_source`, `person_name`, `cashback_share_percent`.
- `confidence`: số từ 0 đến 1; dưới `0.7` hoặc không khớp account phải mở picker, không đoán.

## 3. Phê Duyệt & Ghi Ledger
- Mọi ảnh `transaction` chỉ tạo preview `confirm=false` và approval HMAC hết hạn 5 phút.
- Không submit dù `confidence >= 0.9` nếu chưa có nút `✅ Ghi DB` hoặc request xác nhận ký hợp lệ.
- Khi submit, dùng `LEDGER.submitBound`/CLI tương ứng; receipt bắt buộc có UUID thật và balance card từ DB.
- Chia sẻ lại cùng ảnh phải bị duplicate guard chặn; không lặp submit sau timeout nếu không có cùng idempotency key.

## 4. Ảnh Số Dư
- `balance_snapshot` chỉ đối soát read-only; Bridge tính `diff = số dư app - Live DB`.
- Không tự tạo `Balance Adjustment`, không để LLM tính chênh lệch, không ghi ledger.
- Lệch số dư chỉ hiện gợi ý evidence gần nhất và nút nháp giao dịch bù; nháp vẫn cần `✅` mới ghi.

## 5. Bảo Mật
- Không log ảnh, base64/data URI, API key, số thẻ hoặc STK.
- Chỉ log provider/model/latency và trạng thái fallback.
- Provider Cloudflare dùng Worker binding `AI`, không PAT. Model Meta cần xác nhận license một lần bằng prompt `agree` trước lần chạy production đầu tiên.

## Chỉnh bản nháp trên Telegram
Sau khi đọc ảnh, thẻ nháp có nút `🏷 Category`, `👤 Gắn người`, `↔️ Đổi thành thu/chi`, `🔄 Đổi TK`. Các nút này chỉ sửa nháp; giao dịch chỉ được ghi sau `✅ Ghi DB` và phải in UUID thật từ Live DB.

## Mọi ngân hàng, phiếu chuyển khoản & timeout
- Parser không gắn với một bank: đọc theo nhãn (Debit/Credit Account, Tài khoản nguồn/nhận, số dư, +/-). Số tài khoản chỉ được đối chiếu trong Worker (không gửi số TK DB cho model).
- Phiếu có cả TK nguồn và TK nhận khớp DB → draft `Internal Transfer` (chỉ nút ✅/❌); chỉ khớp một phía → từ chối, hướng dẫn nhắn text; không khớp phía nào → luồng chi/thu thường.
- Vision gọi Cloudflare trước, sau 7s chưa xong thì chạy song song Gemini (mỗi provider ≤15s, tổng ≤22s); provider đầu tiên trả JSON hợp lệ thắng.
