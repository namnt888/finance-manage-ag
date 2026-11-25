---
title: "Volunteer Cashback & Savings Offset Tracker"
tags: [dashboard, volunteer-cashback, savings-offset, installment]
---

# 🤝 Volunteer Cashback & Savings Offset Tracker

Nội dung live phải lấy từ MCP `get_finance_cashback_summary` / `get_finance_snapshot`; trang không hardcode số dư hoặc lãi thực.

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0)));

const live = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
let snap;
try { snap = JSON.parse(live); }
catch { dv.paragraph("⚠️ Không đọc được snapshot live."); throw new Error("snapshot"); }
if (snap.volunteer?.data_completeness !== "complete") {
  dv.paragraph("⚠️ Số liệu Volunteer chưa đủ căn cứ: cashback thực theo giao dịch và lãi tiết kiệm ghép nguồn chưa được xác minh. Không dùng snapshot này để kết luận lãi/lỗ.");
} else {
const cards = snap.volunteer?.detail || [];
const volunteerPrincipal = cards.reduce((sum, row) => sum + Number(row.principal_installment || 0), 0);
const shared = cards.reduce((sum, row) => sum + Number(row.shared_cashback || 0), 0);
const vibReal = cards
  .filter((row) => /^(Vib |VIB )/i.test(row.account_name || ""))
  .reduce((sum, row) => sum + Number(row.real_cashback_earned || row.real_awarded || 0), 0);
const nonVibReal = cards
  .filter((row) => !/^(Vib |VIB )/i.test(row.account_name || ""))
  .reduce((sum, row) => sum + Number(row.real_cashback_earned || 0), 0);
const volunteerCost = cards.reduce((sum, row) => sum + Number(row.volunteer_cashback_cost || 0), 0);
const savingsOffset = Number(snap.volunteer?.savings_interest_offset || 0);
const netProfit = vibReal + nonVibReal - shared + savingsOffset;

dv.header(2, "KPI Tổng Quan");
dv.table(
  ["Chỉ tiêu", "Giá trị"],
  [
    ["Gốc chi hộ trả góp", fmtVND(volunteerPrincipal)],
    ["Cashback đã giảm cho bạn bè", fmtVND(shared)],
    ["Real Cashback VIB", fmtVND(vibReal)],
    ["Real Cashback Non-VIB", fmtVND(nonVibReal)],
    ["Chi phí Volunteer cần bù", fmtVND(volunteerCost)],
    ["Lãi tiết kiệm / Yield bù đắp", fmtVND(savingsOffset)],
    ["Lãi/Lỗ ròng sau bù đắp", fmtVND(netProfit)],
  ],
);

dv.header(2, "Chi Tiết Giao Dịch Volunteer Cashback");
dv.table(
  ["Thẻ", "Người", "Kỳ", "Gốc", "Cashback share", "Real Cashback", "Chi phí cần bù", "Trạng thái"],
  cards.map((row) => [
    row.account_name || "—",
    row.person_name || "—",
    row.cycle_tag || "—",
    fmtVND(row.principal_installment || 0),
    fmtVND(row.shared_cashback || 0),
    fmtVND(row.real_cashback_earned || 0),
    fmtVND(row.volunteer_cashback_cost || 0),
    row.is_volunteer_cashback ? "⚠️ Cần bù" : "✅ Ghép đủ",
  ]),
);
}
```

## Break-even Savings Calculator

Nhập dữ liệu bằng công thức live/DataviewJS; không ghi công thức kinh tế vào giao dịch.

- Chế độ rút gốc đều: hòa vốn khi lãi năm kỳ vọng xấp xỉ chi phí Volunteer chia vốn bình quân gửi tiết kiệm.
- Chế độ gửi nguyên cục: hòa vốn khi lãi năm × vốn gốc × số năm khớp chi phí cần bù.
- Tất cả kết quả sau khi so với `savings_interest_offset` thực tế từ ledger.
