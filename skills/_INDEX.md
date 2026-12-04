# 🧭 Danh Mục Agent Skills (`skills/`)

18 skill nghiệp vụ được phân nhóm tại `skills/<domain>/<skill-name>/SKILL.md`: tên nghiệp vụ nằm ở folder, file luôn có tên chính xác **`SKILL.md`** để upload Gemini.

**Upload tối đa 10 file:** dùng [bộ Gemini 8 file](finance-os-gemini-upload/SKILL.md), gồm master và 7 bundle theo domain; upload cả 8 vào cùng Gem và chỉ `@` master `name: finance-os-gemini-upload`. Tạo lại sau khi sửa nguồn bằng `python3 scripts/build_gemini_upload.py`; kiểm tra drift bằng `python3 scripts/build_gemini_upload.py --check`. Không trộn bộ này với bộ legacy bên dưới.

**Bộ legacy 19 file:** Upload sẵn [SKILL.md tổng](SKILL.md) và cả 18 file bên dưới vào Knowledge của cùng Gem. Khi mở chat, chỉ `@` master (`name: finance-manage-ag`); master chọn và đọc skill theo trường `name` duy nhất (chính là tên folder, ví dụ `name: yield-interest`), không yêu cầu `@` tất cả file một lần.

Tên hiển thị Gemini có thể tự đổi vì mọi file đều tên `SKILL.md`; selector `name` bên trong nội dung vẫn giữ nguyên. [Routing registry của master](SKILL.md#3-domain-routing-registry) bao phủ đủ 18 skill, gồm Auto-Pay, research và testing. Khi cập nhật, thay đúng skill trong Knowledge và bỏ bản cũ; sửa repo không tự đồng bộ sang Gemini.

Link không tự attach/nạp file. Chat chỉ truy cập được skill nếu nguồn Knowledge/file thực sự được cấp cho nó; upload ở chat khác không đảm bảo khả dụng. Nếu thiếu/mơ hồ một skill, chỉ bổ sung/thay thế skill đó, không cần `@` lại cả bộ. Các quy tắc chung (preview/approval, UUID, idempotency, secrets) của master luôn áp dụng.

---

## 1. Giao Dịch & Chứng Từ (`transactions/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [submit-txn/SKILL.md](transactions/submit-txn/SKILL.md) | Ghi giao dịch thu/chi/chuyển khoản chuẩn hoá, bắt buộc `category_id` & trả UUID receipt | `/submit` · `neon_cli.py submit-txn` / `submit-batch` |
| [samsung-image-to-txn/SKILL.md](transactions/samsung-image-to-txn/SKILL.md) | OCR ảnh, Telegram draft và 8C đối soát số dư read-only đã deploy; E2E ảnh thật chờ 8D | `/image-txn` · Telegram Bot · `neon_cli.py submit-txn` |
| [refund-flow/SKILL.md](transactions/refund-flow/SKILL.md) | Ghi nhận & đối soát hoàn tiền (`Refund` / chờ hoàn) | `/refund` · `neon_cli.py submit-txn` |

## 2. Ngân Hàng, Lương & Dịch Vụ (`banking/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [salary-flow/SKILL.md](banking/salary-flow/SKILL.md) | Luồng nhận lương `Vcb Salad`, trả thẻ `VCB Visa Signature`, phân phối tiền sang `Vcb Digi` / Hũ | `/salary` · `neon_cli.py submit-batch` |
| [services-cron/SKILL.md](banking/services-cron/SKILL.md) | Luồng 3 bước `Vcb Digi` & dịch vụ monthly (Holding -> `run-services-cron` -> `Bills & Utilities`) | `/services-cron` · `neon_cli.py run-services-cron` |
| [batch-transfer/SKILL.md](banking/batch-transfer/SKILL.md) | Tạo file Batch Excel MBB/VIB và quản lý `pending_auto_debit` | `/batch` · `scripts/batch_xlsx.py` |
| [card-autopay-cycle/SKILL.md](banking/card-autopay-cycle/SKILL.md) | Chu trình 3 bước nhắc hạn & tự động hạch toán cụm thẻ (`T-10` Batch -> `08:00` Check số dư -> `17:00` Auto-Pay Repay) | `/autopay` · MCP & CF Worker Cron |
| [autopay-settlement-stage/SKILL.md](banking/autopay-settlement-stage/SKILL.md) | Đối soát Credit Pay đã rải và xác nhận paid theo UUID | `/autopay` · MCP |
| [yield-interest/SKILL.md](banking/yield-interest/SKILL.md) | Theo dõi số dư & rút/nạp Hũ sinh lời bằng transfer hai leg; [dashboard](../dashboards/04-Yield-Pockets.md) dùng snapshot có giới hạn | `/interest` · `neon_cli.py balances` |

## 3. Công Nợ Cá Nhân (`debt/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [repay-debt/SKILL.md](debt/repay-debt/SKILL.md) | Tất toán công nợ theo người & kỳ (`repayment`) + đồng bộ Google Sheet | `/repay` · `neon_cli.py repay-debt` |
| [debt-rollover/SKILL.md](debt/debt-rollover/SKILL.md) | Đảo nợ / chuyển kỳ nợ cá nhân sang tháng mới | `/rollover` · `neon_cli.py rollover-debt` |

## 4. Thẻ Tín Dụng & Cashback (`cards/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [card-advisor/SKILL.md](cards/card-advisor/SKILL.md) | Tư vấn chọn thẻ quẹt tối ưu cashback, kiểm tra min-spend & cap | `/advisor` · `neon_cli.py cashback` |
| [card-rule-fetcher/SKILL.md](cards/card-rule-fetcher/SKILL.md) | Tra cứu & cập nhật rule thẻ mới từ `rcgv.vn` | `/card-rule` · `scripts/rcgv_card_rules.py` |
| **Volunteer Cashback** | Trả góp non-VIB real = 0; VIB thiếu chứng cứ và offset chưa allocation là `null`. Cycle cap/estimate chưa được xác minh đầy đủ. | MCP `get_finance_cashback_summary` · [Dashboard](../dashboards/09-Volunteer-Cashback.md) · [Recovery](../plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/DONE.md) |

## 5. Báo Cáo & Đối Soát (`reports/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [monthly-report/SKILL.md](reports/monthly-report/SKILL.md) | Tổng hợp báo cáo tài chính, cashback & công nợ cuối tháng | `/report` · `neon_cli.py` |
| [reconcile-statement/SKILL.md](reports/reconcile-statement/SKILL.md) | Đối soát sao kê ngân hàng / thẻ tín dụng với Live DB (Turso) | `/reconcile` · `neon_cli.py sql` |
| [research-analytics/SKILL.md](reports/research-analytics/SKILL.md) | Research lịch sử, analytics (monthly/category/account/debt/cashback/trend), audit & DB diagnostics qua MCP read-only | `/research` · MCP `get_finance_*` |

## 6. Tài Sản & Đầu Tư (`wealth/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [wealth-gold/SKILL.md](wealth/wealth-gold/SKILL.md) | Quản lý vàng SJC/9999, chứng chỉ quỹ & tài sản đầu tư | `/wealth` · `neon_cli.py balances --type investment` |

## 7. Kiểm Thử & Xác Minh Kết Nối (`testing/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [e2e-db-read-write/SKILL.md](testing/e2e-db-read-write/SKILL.md) | Bộ test E2E nhiều Pha (Pha 0→6) kiểm tra kết nối dùng chung Turso, full quyền Read/Write/Update/Idempotency/Delete & Zero-Residual Data | `/e2e-test` · `neon_cli.py` · MCP `/mcp/read` & `/mcp/write` |
