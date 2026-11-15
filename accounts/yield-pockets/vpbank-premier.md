---
account_id: "ee53d222-314d-43b6-bb81-7d0086213814"
account_name: "Vpbank Premier"
type: "yield_pocket"
parent_bank: "VPBank"
parent_bank_link: "[[accounts/banks/vpbank|VPBank]]"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: Vpbank Premier

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/vpbank|🏦 VPBank]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

## 1. Thông Số & Số Dư Hiện Tại
| Chỉ tiêu | Giá trị |
| :--- | :--- |
| **Tên Hũ Sinh Lời** | **Vpbank Premier** |
| **Tài khoản Ngân hàng Gốc** | [[accounts/banks/vpbank|VPBank]] (`8668668899`) |
| **Số dư đang gửi trong Hũ (`own_balance`)** | **478.013.267 đ** |
| **Tổng số dư khả dụng hợp nhất (`available_balance`)** | **605.431.558 đ** |
| **Lãi suất / Cơ chế sinh lời** | ~3.5% - 4.5%/năm theo kỳ hạn ngày |
| **Chuyển khoản trực tiếp ra ngoài?** | ❌ **KHÔNG ĐƯỢC PHÉP** (Phải rút về [[accounts/banks/vpbank|VPBank]] trước) |

## 2. Quy Tắc Tự Động Luồng Chảy 2 Bước (`submit_agent_txn`)
Khi bạn nhắn câu lệnh (ví dụ: *"Bank Tuấn 20tr từ Vpbank Premier"*), hệ thống **Zero-Hallucination RPC (`public.submit_agent_txn`)** tự động xử lý:
1. **Bút toán 1 (Rút Hũ):** `-Vpbank Premier` (`expense`, `is_sync_sheet = false`, ghi chú: `Rút Vpbank Premier -> VPBank`).
2. **Bút toán 2 (Nạp về TK Gốc):** `+VPBank` (`income`, `is_sync_sheet = false`, ghi chú: `Từ Vpbank Premier chuyển sang`).
3. **Bút toán 3 (Chuyển khoản từ TK Gốc tới Người nhận):** `-VPBank` (`expense / lent`, `shop_source = "VPBank"`, tự động đồng bộ Google Sheet của người nhận).
