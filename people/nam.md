---
person_id: "982e871e-fb70-4081-993f-8476ea7e92cd"
person_name: "Nam"
person_label: "Riddle"
image_url: ""
sheet_url: ""
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Nam (`Riddle`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Nam" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 1 | 29.243 đ | 0 đ | 29.243 đ | 0 đ | **29.243 đ** |
| `2026-10` | 1 | 29.243 đ | 0 đ | 29.243 đ | 0 đ | **29.243 đ** |
| `2026-09` | 1 | 29.243 đ | 0 đ | 29.243 đ | 0 đ | **29.243 đ** |
| `2026-08` | 3 | 537.243 đ | 8.000 đ | 529.243 đ | 500.000 đ | **29.243 đ** |
| `2026-07` | 1 | 29.243 đ | 0 đ | 29.243 đ | 0 đ | **29.243 đ** |
| `2026-06` | 1 | 29.243 đ | 0 đ | 29.243 đ | 0 đ | **29.243 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Nam** (`Riddle`) |
| **Tài khoản nhận trả nợ mặc định** | — (`—`) |
| **Google Sheet Đối Soát** | — |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Nam" --cycle "2026-11"` |
