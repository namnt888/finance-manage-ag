---
name: research-analytics
description: Research transaction history, aggregated finance analytics and audit evidence through read-only Finance OS MCP tools.
---

# Research, Analytics & Audit qua MCP (`finance-manage-ag-bridge`)

> Dùng cho Gemini, Claude và ChatGPT khi cần **nghiên cứu lịch sử, phân tích chi tiêu, audit dữ liệu**. Tất cả tool dưới đây **read-only**, aggregation chạy trong database (Turso/libSQL primary), không tải toàn bộ ledger về chat.

## 0. Kết nối & chẩn đoán

| Câu hỏi | Tool |
|---|---|
| Bridge còn sống? version? tool list? | `ping` |
| DB nào đang phục vụ thật (Turso hay D1 fallback)? migration? lỗi gần nhất? | `get_finance_database_status` |
| Backend + record count + latency | `get_finance_health` |
| Tổng số giao dịch, số dòng từng bảng, lỗi dữ liệu tổng quát | `get_finance_statistics` |

- Chẩn đoán MCP: `ping`/health/tools/list phải phản hồi dưới ~1 giây. Không có kết quả tool sau 8–10 giây thì dừng chờ/dừng retry.
- Một Gemini UI bị treo không chứng minh "không có dữ liệu" hoặc "MCP không tồn tại". Chỉ mô tả kết nối đang kẹt trong UI.
- Yêu cầu người dùng reconnect hoặc remove/add lại connector; kiểm tra OAuth/Bearer và `X-Bridge-Token` đúng cơ chế (đặc biệt khi token/header không khớp cấu hình).
- Khi chẩn đoán kết nối, tuyệt đối không gửi write với `confirm=true`.
- Nếu MCP không khả dụng, trả một thông báo trạng thái rõ ràng rồi dừng, không lặp probe/retry suy đoán. Chỉ đề xuất REST fallback khi endpoint đã được cấu hình/sẵn sàng và không lộ secret.
- `active_database` = DB **thực tế** vừa phục vụ request; `configured_primary` luôn là `turso`.
- `is_fallback_active=true` nghĩa là Turso đang lỗi và đọc từ D1 (dữ liệu có thể cũ). Khi đó **không ghi**: Bridge từ chối mọi write cho tới khi Turso hồi phục.
- Không bao giờ hardcode tổng số giao dịch (ví dụ 1080/1096). Luôn đọc `total_count` live.

## 1. Lịch sử giao dịch — `get_finance_transactions`

Tham số: `limit` (mặc định 20, tối đa 100), `offset`, `account_name` | `account_id`, `exact_match`, `type` (`expense|income|transfer`), `category_name`, `person_name`, `shop_source`, `start_date`/`end_date` (alias `from_date`/`to_date`), `cycle_tag`, `keyword` (notes/shop/category/person), `sort_by` (`occurred_at|amount|created_at`), `sort_order` (alias `order`).

Response: `transactions`, `count`, `total_count`, `limit`, `offset`, `next_offset`, `has_more`, `sort_by`, `sort_order`, `applied_filters`, `served_by`.

```json
{"limit": 5}
{"account_name": "ACB Platinum", "exact_match": true, "limit": 20}
{"keyword": "grab", "start_date": "2026-11-01", "end_date": "2026-11-30"}
{"limit": 20, "offset": 20}
```

- Phân trang: lặp `offset = next_offset` cho tới khi `has_more=false`. Thứ tự ổn định (`sort_by`, rồi `occurred_at`, `created_at`, `id`).
- Hai thẻ tên gần giống (`ACB Platinum` và `Acb Platinum #mom`) → luôn dùng `exact_match=true` hoặc `account_id`.
- Với Bank ↔ Yield, xem hai leg `Internal Transfer` cùng source/destination; không đếm khoản chi ngoài legacy là leg chuyển tiền. Dashboard snapshot chỉ chứa một số giao dịch gần nhất toàn hệ thống, không phải lịch sử đầy đủ.

## 2. Phân tích tổng hợp

| Nhu cầu | Tool | Ví dụ |
|---|---|---|
| Thu/chi/net theo tháng | `get_finance_monthly_summary` | `{"months": 6}` |
| Chi theo category (share %) | `get_finance_category_summary` | `{"start_date":"2026-11-01","end_date":"2026-11-30","limit":10}` |
| Thu/chi theo tài khoản + số dư hiện tại | `get_finance_account_summary` | `{"months":1,"account_name":"ACB"}` |
| Nợ theo người + từng kỳ | `get_finance_person_debts` | `{"person_name":"Lam"}` |
| Cashback theo kỳ/thẻ | `get_finance_cashback_summary` | `{"cycle_tag":"2026-11"}` |
| Xu hướng chi top-N, MoM % | `get_finance_spending_trends` | `{"months":6,"group_by":"category","top":5}` |

Response chung: `period`, `currency` (`VND`), `total_income`, `total_expense`, `net_cash_flow`, `transaction_count`, `breakdown`, `data_completeness`.

- Mặc định **loại trừ dòng không phải thu/chi kinh tế**: `internal_transfer`, `credit_pay`, `create_initial`, `create_initial_(income)`, `balance_adjustment`. Muốn gồm tất cả: `include_internal=true`; muốn tự chọn: `exclude_category_codes=[...]`.
- Đọc `data_completeness` trước khi kết luận: `excluded_transaction_count`, `uncategorized_count`, `future_dated_count`, `served_by`.

## 3. Audit & đối chiếu

| Nhu cầu | Tool |
|---|---|
| Số dư từng tài khoản có khớp ledger không, orphan refs, amount ≤ 0 | `get_finance_reconciliation` (`include_ok=true` để xem cả tài khoản OK) |
| Lịch sử insert/update/delete giao dịch (trigger DB, before/after) | `get_finance_audit_logs` (`source=transaction|admin|all`) |
| Ngày tương lai, lệch amount/final_price, kỳ cashback cũ | `get_finance_data_quality` |
| Sao kê có số dư lũy kế | `get_finance_statement` |
| Thẻ thiếu Credit Pay theo kỳ | `get_finance_credit_pay_coverage` |
| Danh mục, shop, alias | `get_finance_categories`, `get_finance_shops`, `get_finance_aliases` |

## 4. Quy tắc ghi (nhắc lại)

- Research/analysis **không bao giờ** tự kích hoạt write.
- Write tools (`submit_*`, `update_finance_transaction`, `delete_finance_transaction`) nhận `idempotency_key` tùy chọn (8–128 ký tự). Gửi lại cùng key + cùng payload → trả kết quả cũ với `idempotent_replay=true`, không ghi trùng. Cùng key khác payload → `IDEMPOTENCY_KEY_REUSED`.
- Bridge validate `amount > 0`, `type`, account và category trước khi ghi.
- Delete và mọi admin update: `confirm=false` để preview → hỏi user → `confirm=true`.

## 5. Mã lỗi

JSON-RPC `error.data.error_code`: `VALIDATION_ERROR` (-32602), `ACCOUNT_NOT_FOUND`, `CATEGORY_NOT_FOUND`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_IN_PROGRESS`, `DATABASE_AUTHENTICATION_FAILED`, `DATABASE_TIMEOUT`, `DATABASE_UNAVAILABLE`, `PRIMARY_AND_FALLBACK_UNAVAILABLE`, `UNKNOWN_TOOL` (-32601), `TOOL_EXECUTION_ERROR`.
