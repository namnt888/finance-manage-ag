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
- Cloudflare là lượt đầu. Sau 7 giây vẫn chưa trả kết quả thì hedge Gemini; mỗi provider tối đa 15 giây, tổng request tối đa 22 giây. Provider đầu tiên trả JSON hợp lệ thắng, không retry cùng model trong vòng UI.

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
- Phase 8C sẽ gắn `idempotency_key = img:<sha256>` cho ảnh ổn định. Trước khi phase đó live, không hứa same-image replay; mỗi thao tác submit vẫn phải dùng cùng idempotency key nếu retry sau timeout.
- Branch 8C đang thử hash bytes ảnh Telegram sau fetch và ảnh base64 HTTP; ảnh bị nén/crop lại có thể tạo key khác. HTTP preview từ chối URL ảnh từ xa (`IMAGE_BASE64_REQUIRED`); gửi `image_base64` hoặc data URI, và `push_telegram` chỉ nhận `image_base64`. Chưa deploy production.

## 4. Ảnh Số Dư — Phase 8C (chưa live)
- Hiện tại ảnh `balance_snapshot` được nhận diện nhưng Telegram báo luồng read-only đối soát chưa bật; không coi là đã đối soát.
- Khi 8C live: Bridge tính deterministic `diff = số dư app - Live DB`; model không được tính.
- Không tự tạo `Balance Adjustment`, không ghi ledger/audit/Sheet. Lệch chỉ hiện evidence + nút nháp giao dịch bù; nháp vẫn cần `✅` mới ghi.
- Branch 8C đang thử đối soát Telegram: cần chọn rõ số dư riêng/tổng khi có hũ; lệch tổng family không tự quy vào một tài khoản. Đây chưa phải contract production.

## 5. Bảo Mật
- Không log ảnh, base64/data URI, API key, số thẻ hoặc STK.
- Chỉ log provider/model/latency và trạng thái fallback.
- Provider Cloudflare dùng Worker binding `AI`, không PAT. Model Meta cần xác nhận license một lần bằng prompt `agree` trước lần chạy production đầu tiên.

## Chỉnh bản nháp trên Telegram
Sau khi đọc ảnh, thẻ nháp có nút `🏷 Category`, `👤 Gắn người`, `↔️ Đổi thành thu/chi`, `🔄 Đổi TK`. Các nút này chỉ sửa nháp; giao dịch chỉ được ghi sau `✅ Ghi DB` và phải in UUID thật từ Live DB.

## Mọi ngân hàng, phiếu chuyển khoản & timeout
- Parser không gắn với một bank: đọc theo nhãn (Debit/Credit Account, Tài khoản nguồn/nhận, số dư, +/-). Số tài khoản chỉ được đối chiếu trong Worker (không gửi số TK DB cho model).
- Phiếu có cả TK nguồn và TK nhận khớp Live DB duy nhất → auto-suggest draft `Internal Transfer` (ví dụ `Vcb Salad → Vcb Digi`, chỉ nút `✅ Ghi DB`/`❌ Huỷ`).
- OCR/catalog thiếu hoặc có nhiều khớp → không đoán: mở picker riêng cho TK nguồn rồi TK nhận, có `🔄 Tài khoản khác` để mở full list. `📋 Copy lệnh` chỉ gửi câu để user giữ/chỉnh, không thay đổi Live DB.
- Không khớp hai phía nào mà hình là chuyển cho bên thứ ba → rơi về luồng expense bình thường và user chọn tài khoản nguồn/category.
