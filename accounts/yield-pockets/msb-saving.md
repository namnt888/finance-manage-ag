---
account_id: "88b3eb77-3a5a-4ef3-a9eb-66df5b269a30"
account_name: "MSB Saving"
type: "yield_pocket"
parent_bank: "MSB"
parent_bank_link: "[[accounts/banks/msb|MSB]]"
direct_external_transfer_allowed: false
---

# 🌱 Hũ Sinh Lời: MSB Saving

> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/msb|🏦 MSB]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]

## 1. Thông Số & Số Dư Hiện Tại
| Chỉ tiêu | Giá trị |
| :--- | :--- |
| **Tên Hũ Sinh Lời** | **MSB Saving** |
| **Tài khoản Ngân hàng Gốc** | [[accounts/banks/msb|MSB]] (`04201012971663`) |
| **Số dư đang gửi trong Hũ (`own_balance`)** | **10.009.366 đ** |
| **Tổng số dư khả dụng hợp nhất (`available_balance`)** | **10.005.352 đ** |
| **Lãi suất / Cơ chế sinh lời** | ~3.8%/năm hũ sinh lời MSB |
| **Chuyển khoản trực tiếp ra ngoài?** | ❌ **KHÔNG ĐƯỢC PHÉP** (Phải rút về [[accounts/banks/msb|MSB]] trước) |

## 2. Quy Tắc Tự Động Luồng Chảy 2 Bước (`submit_agent_txn`)
Khi bạn nhắn câu lệnh (ví dụ: *"Bank Tuấn 20tr từ MSB Saving"*), hệ thống **Zero-Hallucination RPC (`public.submit_agent_txn`)** tự động xử lý:
1. **Bút toán 1 (Rút Hũ):** `-MSB Saving` (`expense`, `is_sync_sheet = false`, ghi chú: `Rút MSB Saving -> MSB`).
2. **Bút toán 2 (Nạp về TK Gốc):** `+MSB` (`income`, `is_sync_sheet = false`, ghi chú: `Từ MSB Saving chuyển sang`).
3. **Bút toán 3 (Chuyển khoản từ TK Gốc tới Người nhận):** `-MSB` (`expense / lent`, `shop_source = "MSB"`, tự động đồng bộ Google Sheet của người nhận).
