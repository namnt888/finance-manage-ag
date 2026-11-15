---
person_id: "d8bb0ad9-9be0-41bf-b9ec-40c696fde84a"
person_name: "Thảo"
person_label: "Thảo"
image_url: ""
sheet_url: ""
repay_account_name: "VPBank"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Thảo (`Thảo`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Thảo" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-10` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-09` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-08` | 2 | 92.983 đ | 0 đ | 92.983 đ | 0 đ | **92.983 đ** |
| `2026-07` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-06` | 4 | 358.150 đ | 0 đ | 358.150 đ | 358.150 đ | **0 đ** |
| `2026-05` | 2 | 43.150 đ | 0 đ | 43.150 đ | 43.150 đ | **0 đ** |
| `2026-04` | 2 | 43.150 đ | 0 đ | 43.150 đ | 43.150 đ | **0 đ** |
| `2026-03` | 2 | 43.150 đ | 0 đ | 43.150 đ | 43.150 đ | **0 đ** |
| `2026-02` | 2 | 43.150 đ | 0 đ | 43.150 đ | 43.150 đ | **0 đ** |
| `2026-01` | 2 | 43.150 đ | 0 đ | 43.150 đ | 43.150 đ | **0 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Thảo** (`Thảo`) |
| **Tài khoản nhận trả nợ mặc định** | [[accounts/banks/vpbank\|🏦 VPBank]] (`8668668899`) |
| **Google Sheet Đối Soát** | — |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Thảo" --cycle "2026-11"` |
