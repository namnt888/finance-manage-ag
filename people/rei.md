---
person_id: "8e5cc5d9-ba46-4d5e-9303-151e7e985a8f"
person_name: "Rei"
person_label: "Me"
image_url: ""
sheet_url: ""
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Rei (`Me`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Rei" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 6 | 101.243 đ | 0 đ | 101.243 đ | 7.241.800 đ | **-7.140.557 đ** |
| `2026-10` | 5 | 79.076 đ | 0 đ | 79.076 đ | 7.241.800 đ | **-7.162.724 đ** |
| `2026-09` | 5 | 79.076 đ | 0 đ | 79.076 đ | 7.241.800 đ | **-7.162.724 đ** |
| `2026-08` | 4 | 229.362 đ | 0 đ | 229.362 đ | 0 đ | **229.362 đ** |
| `2026-07` | 5 | 29.297.393 đ | 0 đ | 29.297.393 đ | 10.518.200 đ | **18.779.193 đ** |
| `2026-06` | 4 | 4.029.506 đ | 63.112 đ | 3.966.394 đ | 0 đ | **3.966.394 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Rei** (`Me`) |
| **Tài khoản nhận trả nợ mặc định** | — (`—`) |
| **Google Sheet Đối Soát** | — |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Rei" --cycle "2026-11"` |
