---
account_id: "80f93443-44d3-479f-8d35-f94ced10f087"
account_name: "Vcb Digi"
type: "bank"
account_number: "0441000804422"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780741181/vcb-digicard_mqwji5.webp"
batch_routing_mode: "STANDARD_BANK"
child_yield_pockets: []
linked_credit_cards: []
---

# 🏦 Vcb Digi (`0441000804422`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[skills/banking/services-cron|🔁 Skill Vcb Digi & Services Monthly]]

## 🔄 Quy Trình Vận Hành Chuẩn (Monthly Services)
`Vcb Digi` là tài khoản trung gian chuyên dùng để giữ tiền và thanh toán các gói dịch vụ dùng chung hàng tháng (**Google One** `133k`, **Youtube** `175,456`, **iCloud** `299k`):
1. **Nạp holding vào `Vcb Digi`:** chuyển từ [[accounts/banks/vcb-salad|Vcb Salad]] hoặc `VPBank` sang `Vcb Digi` (cặp 2 vế `Internal Transfer`, notes `... (holding chờ paid service)`).
2. **Chia công nợ đầu tháng (ngày 01):** chạy `python3 scripts/neon_cli.py run-services-cron --execute` để tự động tạo các dòng `expense` (`subtype = lent`) trên `Vcb Digi` cho từng thành viên trong `public.subscriptions` (bỏ qua slot còn `prepaid_until`), tịnh tiến `next_due +1 tháng` và sync Google Sheet.
3. **Thanh toán thực tế cho Apple / Google:** khi bank bị trừ tiền thật -> ghi `expense` trên `Vcb Digi`, `category = Bills & Utilities`, `person = NULL`, `notes = "Thanh toán YouTube / iCloud / Google One"` (tách biệt với bước chia nợ `lent`).

> Chi tiết lệnh & cron: xem [[skills/banking/services-cron|skills/banking/services-cron/SKILL.md]].

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vcb Digi" });
```
