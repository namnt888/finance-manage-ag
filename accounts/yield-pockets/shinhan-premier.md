---
account_id: "e0000000-0000-0000-0000-000000000103"
account_name: "Shinhan Premier"
type: "yield_pocket"
parent_bank: "Shinhan"
parent_bank_link: "[[accounts/banks/shinhan|Shinhan]]"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: Shinhan Premier

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/shinhan|🏦 Shinhan]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

## 1. Thông Số & Số Dư Hiện Tại
| Chỉ tiêu | Giá trị |
| :--- | :--- |
| **Tên Hũ Sinh Lời** | **Shinhan Premier** |
| **Tài khoản Ngân hàng Gốc** | [[accounts/banks/shinhan|Shinhan]] (`0389191959`) |
| **Số dư đang gửi trong Hũ (`own_balance`)** | **15.643.491 đ** |
| **Tổng số dư khả dụng hợp nhất (`available_balance`)** | **19.804.451 đ** |
| **Lãi suất / Cơ chế sinh lời** | Tài khoản sinh lời Shinhan Premier |
| **Chuyển khoản trực tiếp ra ngoài?** | ❌ **KHÔNG ĐƯỢC PHÉP** (Phải rút về [[accounts/banks/shinhan|Shinhan]] trước) |

## 2. Quy Tắc Tự Động Luồng Chảy 2 Bước (`submit_agent_txn`)
Khi bạn nhắn câu lệnh (ví dụ: *"Bank Tuấn 20tr từ Shinhan Premier"*), hệ thống **Zero-Hallucination RPC (`public.submit_agent_txn`)** tự động xử lý:
1. **Bút toán 1 (Rút Hũ):** `-Shinhan Premier` (`expense`, `is_sync_sheet = false`, ghi chú: `Rút Shinhan Premier -> Shinhan`).
2. **Bút toán 2 (Nạp về TK Gốc):** `+Shinhan` (`income`, `is_sync_sheet = false`, ghi chú: `Từ Shinhan Premier chuyển sang`).
3. **Bút toán 3 (Chuyển khoản từ TK Gốc tới Người nhận):** `-Shinhan` (`expense / lent`, `shop_source = "Shinhan"`, tự động đồng bộ Google Sheet của người nhận).
