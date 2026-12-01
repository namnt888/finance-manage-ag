# 🧭 Danh Mục Agent Skills (`skills/`)

Tất cả skill được phân nhóm theo nghiệp vụ và đặt tên file theo tên chức năng (`<skill-name>.md`) để dễ tìm kiếm và quản lý.

Gemini chỉ upload một file: [SKILL.md](SKILL.md), gồm workflow Yield tự đủ (hai leg, lãi `subtype=interest`, preview/approval, migration guard và giới hạn snapshot).

---

## 1. Giao Dịch & Chứng Từ (`transactions/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [submit-txn.md](transactions/submit-txn.md) | Ghi giao dịch thu/chi/chuyển khoản chuẩn hoá, bắt buộc `category_id` & trả UUID receipt | `/submit` · `neon_cli.py submit-txn` / `submit-batch` |
| [samsung-image-to-txn.md](transactions/samsung-image-to-txn.md) | OCR ảnh bill/chuyển khoản đa ngân hàng qua Vision Router; live STK match + Telegram draft (không ghi trước ✅). 8C balance reconciliation còn tiếp | `/image-txn` · Telegram Bot · `neon_cli.py submit-txn` |
| [refund-flow.md](transactions/refund-flow.md) | Ghi nhận & đối soát hoàn tiền (`Refund` / chờ hoàn) | `/refund` · `neon_cli.py submit-txn` |

## 2. Ngân Hàng, Lương & Dịch Vụ (`banking/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [salary-flow.md](banking/salary-flow.md) | Luồng nhận lương `Vcb Salad`, trả thẻ `VCB Visa Signature`, phân phối tiền sang `Vcb Digi` / Hũ | `/salary` · `neon_cli.py submit-batch` |
| [services-cron.md](banking/services-cron.md) | Luồng 3 bước `Vcb Digi` & dịch vụ monthly (Holding -> `run-services-cron` -> `Bills & Utilities`) | `/services-cron` · `neon_cli.py run-services-cron` |
| [batch-transfer.md](banking/batch-transfer.md) | Tạo file Batch Excel MBB/VIB và quản lý `pending_auto_debit` | `/batch` · `scripts/batch_xlsx.py` |
| [card-autopay-cycle.md](banking/card-autopay-cycle.md) | Chu trình 3 bước nhắc hạn & tự động hạch toán cụm thẻ (`T-10` Batch -> `08:00` Check số dư -> `17:00` Auto-Pay Repay) | `/autopay` · MCP & CF Worker Cron |
| [yield-interest.md](banking/yield-interest.md) | Theo dõi số dư & rút/nạp Hũ sinh lời bằng transfer hai leg; [dashboard](../dashboards/04-Yield-Pockets.md) dùng snapshot có giới hạn | `/interest` · `neon_cli.py balances` |

## 3. Công Nợ Cá Nhân (`debt/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [repay-debt.md](debt/repay-debt.md) | Tất toán công nợ theo người & kỳ (`repayment`) + đồng bộ Google Sheet | `/repay` · `neon_cli.py repay-debt` |
| [debt-rollover.md](debt/debt-rollover.md) | Đảo nợ / chuyển kỳ nợ cá nhân sang tháng mới | `/rollover` · `neon_cli.py rollover-debt` |

## 4. Thẻ Tín Dụng & Cashback (`cards/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [card-advisor.md](cards/card-advisor.md) | Tư vấn chọn thẻ quẹt tối ưu cashback, kiểm tra min-spend & cap | `/advisor` · `neon_cli.py cashback` |
| [card-rule-fetcher.md](cards/card-rule-fetcher.md) | Tra cứu & cập nhật rule thẻ mới từ `rcgv.vn` | `/card-rule` · `scripts/rcgv_card_rules.py` |
| **Volunteer Cashback** | Trả góp non-VIB real = 0; VIB thiếu chứng cứ và offset chưa allocation là `null`. Cycle cap/estimate chưa được xác minh đầy đủ. | MCP `get_finance_cashback_summary` · [Dashboard](../dashboards/09-Volunteer-Cashback.md) · [Recovery](../plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/DONE.md) |

## 5. Báo Cáo & Đối Soát (`reports/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [monthly-report.md](reports/monthly-report.md) | Tổng hợp báo cáo tài chính, cashback & công nợ cuối tháng | `/report` · `neon_cli.py` |
| [reconcile-statement.md](reports/reconcile-statement.md) | Đối soát sao kê ngân hàng / thẻ tín dụng với Live DB (Turso) | `/reconcile` · `neon_cli.py sql` |
| [research-analytics.md](reports/research-analytics.md) | Research lịch sử, analytics (monthly/category/account/debt/cashback/trend), audit & DB diagnostics qua MCP read-only | `/research` · MCP `get_finance_*` |

## 6. Tài Sản & Đầu Tư (`wealth/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [wealth-gold.md](wealth/wealth-gold.md) | Quản lý vàng SJC/9999, chứng chỉ quỹ & tài sản đầu tư | `/wealth` · `neon_cli.py balances --type investment` |

## 7. Kiểm Thử & Xác Minh Kết Nối (`testing/`)
| Skill | Mục đích | Trigger / CLI |
|---|---|---|
| [e2e-db-read-write.md](testing/e2e-db-read-write.md) | Bộ test E2E nhiều Pha (Pha 0→6) kiểm tra kết nối dùng chung Turso, full quyền Read/Write/Update/Idempotency/Delete & Zero-Residual Data | `/e2e-test` · `neon_cli.py` · MCP `/mcp/read` & `/mcp/write` |
