---
person_id: "31898cb0-d2bf-45c8-bd1c-2124f38a22c6"
person_name: "Tuấn"
person_label: "Tuấn"
image_url: "https://img.icons8.com/stickers/1200/t.jpg"
sheet_url: "https://docs.google.com/spreadsheets/d/1VuAzJYvoybqqyA8pHWGKfatNkVXZoeALqTY8Kf9ADs8/"
repay_account_name: "VPBank"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Tuấn (`Tuấn`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Tuấn" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 10 | 175.950.596 đ | 0 đ | 175.950.596 đ | 100.000.000 đ | **75.950.596 đ** |
| `2026-10` | 10 | 430.319.243 đ | 0 đ | 430.319.243 đ | 330.820.000 đ | **99.499.243 đ** |
| `2026-09` | 12 | 322.584.591 đ | 1.595.000 đ | 320.989.591 đ | 320.990.000 đ | **-409 đ** |
| `2026-08` | 15 | 229.483.048 đ | 6.183.455 đ | 223.299.593 đ | 223.270.350 đ | **29.243 đ** |
| `2026-07` | 6 | 22.608.259 đ | 0 đ | 22.608.259 đ | 22.609.000 đ | **-741 đ** |
| `2026-06` | 9 | 142.235.149 đ | 3.068.119 đ | 139.167.030 đ | 139.167.030 đ | **0 đ** |
| `2026-05` | 5 | 24.744.251 đ | 512.979 đ | 24.231.272 đ | 24.232.000 đ | **-728 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Tuấn** (`Tuấn`) |
| **Tài khoản nhận trả nợ mặc định** | [[accounts/banks/vpbank\|🏦 VPBank]] (`8668668899`) |
| **Google Sheet Đối Soát** | [🔗 Mở Sheet](https://docs.google.com/spreadsheets/d/1VuAzJYvoybqqyA8pHWGKfatNkVXZoeALqTY8Kf9ADs8/) |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Tuấn" --cycle "2026-11"` |
