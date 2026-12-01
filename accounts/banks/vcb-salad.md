---
account_id: "e220a018-2ef4-4b89-b451-6bac2dc8a473"
account_name: "Vcb Salad"
type: "bank"
account_number: "9389191959"
image_url: "https://res.cloudinary.com/dwzciowzf/image/upload/v1780743624/Icon-Vietcombank_r9prpf.webp"
batch_routing_mode: "LINKED_BANK_WAIT_DEBIT"
child_yield_pockets: []
linked_credit_cards: ["VCB Visa Signature"]
---

# 🏦 Vcb Salad (`9389191959`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[skills/banking/salary-flow|💼 Skill Luồng Lương & Trả Thẻ]] • [[accounts/cards/vcb-visa-signature|💳 VCB Visa Signature]]

## 🔄 Quy Trình Vận Hành Chuẩn
1. **Nhận lương hàng tháng (ngày 27–30):** ghi `income`, `category = Salary`, `notes = "Salad T<tháng>"`.
2. **Trả thẻ liên kết `VCB Visa Signature` (sao kê ngày 15 / top-up):** tạo cặp **2 vế `Internal Transfer`** (`expense` trên `Vcb Salad` + `income` trên `VCB Visa Signature`).
3. **Phân phối tiền hàng tháng:** chuyển sang [[accounts/banks/vcb-digi|Vcb Digi]] để giữ chỗ trả dịch vụ (`Google One`, `YouTube`, `iCloud`) hoặc chuyển sang `VPBank` / `Vpbank Premier` (`Internal Transfer`).

> Chi tiết lệnh & mẫu `submit-batch`: xem [[skills/banking/salary-flow|skills/banking/salary-flow/SKILL.md]].

```dataviewjs
const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");
const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);
await render(dv, app, Notice, { mode: "bank", name: "Vcb Salad" });
```
