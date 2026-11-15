---
person_id: "57f5aa4a-0f4d-4c21-a8af-1c6e3f83a571"
person_name: "nhu-le"
person_label: "Như Lê"
image_url: ""
sheet_url: "https://docs.google.com/spreadsheets/d/1-56IPBtp_DPiThKZYv026uQAKx5X4hAX5rB9zPyR1z4/edit"
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: nhu-le (`Như Lê`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "nhu-le" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-10` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-09` | 1 | 49.833 đ | 0 đ | 49.833 đ | 0 đ | **49.833 đ** |
| `2026-08` | 2 | 92.983 đ | 0 đ | 92.983 đ | 0 đ | **92.983 đ** |
| `2026-07` | 1 | 24.452 đ | 0 đ | 24.452 đ | 0 đ | **24.452 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **nhu-le** (`Như Lê`) |
| **Tài khoản nhận trả nợ mặc định** | — (`—`) |
| **Google Sheet Đối Soát** | [🔗 Mở Sheet](https://docs.google.com/spreadsheets/d/1-56IPBtp_DPiThKZYv026uQAKx5X4hAX5rB9zPyR1z4/edit) |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "nhu-le" --cycle "2026-11"` |
