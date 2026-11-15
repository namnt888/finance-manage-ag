---
title: "02 — People Debt Matrix & Cycle Rollover"
tags: [dashboard, people, debt]
---

# 🤝 Bảng Theo Dõi Công Nợ Cá Nhân Theo Kỳ (`v_person_cycle_debt`)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const debts = snap.debts || [];
  const totalReceivable = debts.reduce((s, r) => s + Number(r.net_debt || 0), 0);

  dv.paragraph("### 📌 Tổng Dư Nợ Cần Thu Các Kỳ Đang Mở: **" + fmtVND(totalReceivable) + "**");
  dv.table(
    ["Người nợ", "Kỳ nợ", "Tổng gốc", "Cashback chia", "Phải trả", "Đã trả", "Dư nợ còn lại (Net)", "Số GD", "Google Sheet"],
    debts.map(d => [
      d.person_name,
      d.debt_cycle_tag,
      fmtVND(d.total_original),
      fmtVND(d.total_cashback),
      fmtVND(d.total_final_price),
      fmtVND(d.total_repaid),
      "**" + fmtVND(d.net_debt) + "**",
      d.txn_count,
      d.sheet_url ? ("[Mở Sheet](" + d.sheet_url + ")") : "—"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
