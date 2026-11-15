---
person_id: "6db46f7d-1e57-475e-ba62-d8ab47a64e05"
person_name: "My"
person_label: "My"
image_url: ""
sheet_url: "https://docs.google.com/spreadsheets/d/1-56IPBtp_DPiThKZYv026uQAKx5X4hAX5rB9zPyR1z4/edit"
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: My (`My`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "My" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-10` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-09` | 3 | 49.833 đ | 0 đ | 49.833 đ | 200.000 đ | **-150.167 đ** |
| `2026-08` | 3 | 92.983 đ | 0 đ | 92.983 đ | 100.000 đ | **-7.017 đ** |
| `2026-07` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-06` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-05` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-04` | 2 | 43.150 đ | 0 đ | 43.150 đ | 36.000.000 đ | **-35.956.850 đ** |
| `2026-03` | 1 | 41.000 đ | 0 đ | 41.000 đ | 0 đ | **41.000 đ** |
| `2026-02` | 2 | 241.000 đ | 0 đ | 241.000 đ | 0 đ | **241.000 đ** |
| `2026-01` | 4 | 35.680.700 đ | 0 đ | 35.680.700 đ | 0 đ | **35.680.700 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **My** (`My`) |
| **Tài khoản nhận trả nợ mặc định** | — (`—`) |
| **Google Sheet Đối Soát** | [🔗 Mở Sheet](https://docs.google.com/spreadsheets/d/1-56IPBtp_DPiThKZYv026uQAKx5X4hAX5rB9zPyR1z4/edit) |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "My" --cycle "2026-11"` |
