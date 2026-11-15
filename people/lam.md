---
person_id: "228cac56-bff8-4ff0-ab39-ce71409828d2"
person_name: "Lam"
person_label: "Lâm"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1771500001/ChatGPT_Image_11_34_40_19_thg_2_2026_snz58e.png"
sheet_url: "https://docs.google.com/spreadsheets/d/1ZbrVMs4-HmDXpgrC6_NMicIwlVN5j5RLP4LqE-62y_Q"
repay_account_name: "VIB"
---

# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: Lam (`Lâm`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

## 1. Bảng Điều Khiển Công Nợ & Lịch Sử Giao Dịch Chi Tiết (Live Filter / Search / Sort)
```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "person", name: "Lam" });
```

---

## 2. Tổng Hợp Công Nợ Theo Kỳ (`v_person_cycle_debt`)
| Kỳ Công Nợ | Số GD | Tổng Gốc | Đã Chia CB | Phải Thu (`Final`) | Đã Trả (`Repaid`) | Còn Nợ Ròng (`Net Debt`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2026-11` | 12 | 5.441.802 đ | 282.384 đ | 5.159.418 đ | 0 đ | **5.159.418 đ** |
| `2026-10` | 7 | 5.944.856 đ | 331.237 đ | 5.613.619 đ | 0 đ | **5.613.619 đ** |
| `2026-09` | 8 | 5.530.824 đ | 269.674 đ | 5.261.150 đ | 5.261.151 đ | **-1 đ** |
| `2026-08` | 11 | 4.662.530 đ | 200.509 đ | 4.462.021 đ | 4.462.021 đ | **0 đ** |
| `2026-07` | 10 | 5.069.270 đ | 233.817 đ | 4.835.453 đ | 4.835.453 đ | **0 đ** |
| `2026-06` | 11 | 4.723.062 đ | 103.301 đ | 4.619.761 đ | 4.619.761 đ | **0 đ** |
| `2026-05` | 12 | 7.358.612 đ | 240.712 đ | 7.117.900 đ | 7.117.900 đ | **0 đ** |

---

## 3. Thông Tin Thanh Toán & Đồng Bộ Google Sheet
| Thuộc tính | Giá trị |
| :--- | :--- |
| **Tên định danh (`person_name`)** | **Lam** (`Lâm`) |
| **Tài khoản nhận trả nợ mặc định** | [[accounts/banks/vib\|🏦 VIB]] (`322338`) |
| **Google Sheet Đối Soát** | [🔗 Mở Sheet](https://docs.google.com/spreadsheets/d/1ZbrVMs4-HmDXpgrC6_NMicIwlVN5j5RLP4LqE-62y_Q) |
| **Lệnh CLI Đồng Bộ Sheet Nhanh** | `python3 scripts/neon_cli.py sync-sheet --person "Lam" --cycle "2026-11"` |
