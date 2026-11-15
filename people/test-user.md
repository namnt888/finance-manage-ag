---
person_id: "164ad372-852a-4bbb-a28c-da54b382ef7b"
person_name: "Test User"
person_label: "Test User"
image_url: ""
sheet_url: "https://docs.google.com/spreadsheets/d/1cUv2shQl3WnLl1VmgpAY59P2ZU2syCYcujXJ5PGiTmk/edit?pli=1&gid=1252164137#gid=1252164137"
repay_account_name: "BATCH_CLEARING"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Test User (`Test User`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Test User" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-08` | 1 | 0 đ | 0 đ | 0 đ | 2.000.000 đ | **-2.000.000 đ** |
| `2026-07` | 7 | 11.000.000 đ | 0 đ | 11.000.000 đ | 2.000.000 đ | **9.000.000 đ** |
| `2026-06` | 6 | 3.203.000 đ | 12.320 đ | 3.190.680 đ | 20.000 đ | **3.170.680 đ** |
| `2026-05` | 1 | 500.000 đ | 90.000 đ | 410.000 đ | 0 đ | **410.000 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Test User** (`Test User`) |
| **Tài khoản nhận trả nợ mặc định** | [[accounts/banks/batch-clearing\|🏦 BATCH_CLEARING]] (`—`) |
| **Google Sheet Đối Soát** | [🔗 Mở Sheet](https://docs.google.com/spreadsheets/d/1cUv2shQl3WnLl1VmgpAY59P2ZU2syCYcujXJ5PGiTmk/edit?pli=1&gid=1252164137#gid=1252164137) |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Test User" --cycle "2026-11"` |
