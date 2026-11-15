---
person_id: "9eacab21-c5fc-4885-ab9a-55103733923f"
person_name: "Ngoc"
person_label: "Kannie"
image_url: ""
sheet_url: ""
repay_account_name: ""
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Ngoc (`Kannie`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Ngoc" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-07` | 1 | 18.698 đ | 0 đ | 18.698 đ | 0 đ | **18.698 đ** |
| `2026-06` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-05` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-04` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-03` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-02` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |
| `2026-01` | 1 | 43.150 đ | 0 đ | 43.150 đ | 0 đ | **43.150 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Ngoc** (`Kannie`) |
| **Tài khoản nhận trả nợ mặc định** | — (`—`) |
| **Google Sheet Đối Soát** | — |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Ngoc" --cycle "2026-11"` |
