---
person_id: "b0bf3361-585f-4c7e-a2ff-231e683f3736"
person_name: "tam"
person_label: "Tâm"
image_url: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTcw42APRVRAW8B3pcUrAAr_yU_PNoBYYe_fQ&s"
sheet_url: ""
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: tam (`Tâm`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "tam" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-10` | 6 | 30.113.000 đ | 764.922 đ | 29.348.078 đ | 30.927.333 đ | **-1.579.255 đ** |
| `2026-09` | 3 | 4.009.000 đ | 100.225 đ | 3.908.775 đ | 5.579.333 đ | **-1.670.558 đ** |
| `2026-08` | 6 | 24.025.000 đ | 788.836 đ | 23.236.164 đ | 23.330.719 đ | **-94.555 đ** |
| `2026-06` | 2 | 4.015.000 đ | 92.345 đ | 3.922.655 đ | 3.923.000 đ | **-345 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **tam** (`Tâm`) |
| **Tài khoản nhận trả nợ mặc định** | — (`—`) |
| **Google Sheet Đối Soát** | — |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "tam" --cycle "2026-11"` |
