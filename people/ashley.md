---
person_id: "2905b832-912c-4af4-a824-9cc57133f4f8"
person_name: "Ashley"
person_label: "Ashley"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1783079784/4552937_uzbe3v.png"
sheet_url: "https://docs.google.com/spreadsheets/d/160f2vROaDSfex56bAaACOnLIp0vWRbdSCSSIzlG1dJA/edit?usp=sharing"
repay_account_name: "VIB"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Ashley (`Ashley`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Ashley" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-10` | 2 | 0 đ | 0 đ | 0 đ | 13.399.666 đ | **-13.399.666 đ** |
| `2026-09` | 14 | 8.897.351 đ | 183.992 đ | 8.713.359 đ | 8.713.360 đ | **-1 đ** |
| `2026-08` | 18 | 14.497.720 đ | 757.560 đ | 13.740.160 đ | 9.295.419 đ | **4.444.741 đ** |
| `2026-07` | 23 | 10.266.120 đ | 224.079 đ | 10.042.041 đ | 14.486.000 đ | **-4.443.959 đ** |
| `2026-06` | 4 | 13.558.966 đ | 500.000 đ | 13.058.966 đ | 13.058.966 đ | **0 đ** |
| `2026-05` | 5 | 11.651.583 đ | 682.890 đ | 10.968.693 đ | 11.017.770 đ | **-49.077 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Ashley** (`Ashley`) |
| **Tài khoản nhận trả nợ mặc định** | [[accounts/banks/vib\|🏦 VIB]] (`322338`) |
| **Google Sheet Đối Soát** | [🔗 Mở Sheet](https://docs.google.com/spreadsheets/d/160f2vROaDSfex56bAaACOnLIp0vWRbdSCSSIzlG1dJA/edit?usp=sharing) |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Ashley" --cycle "2026-11"` |
