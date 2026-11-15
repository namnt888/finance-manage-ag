---
title: "01 — Credit Cards, Available Limit & Cashback Caps"
tags: [dashboard, cards, cashback]
---

# 💳 Quản Lý 24 Thẻ Tín Dụng, Hạn Mức & Cashback Cap

## 1. Hạn Mức Khả Dụng & Dư Nợ Thẻ (`v_account_available_balance`)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const cards = (snap.balances || [])
    .filter(c => c.type === "credit_card")
    .sort((a, b) => String(a.account_name).localeCompare(String(b.account_name)));

  const totalLimit = cards.filter(c => !c.is_family || c.account_name === c.family_root_name)
    .reduce((s, c) => s + Number(c.effective_credit_limit || 0), 0);

  dv.paragraph("### 💳 Tổng số thẻ đang hoạt động: **" + cards.length + " thẻ**");
  dv.table(
    ["Thẻ tín dụng", "Nhóm hạn mức", "Ngày SK", "Hạn TT", "Hạn mức", "Đã dùng", "Khả dụng còn lại"],
    cards.map(c => [
      c.account_name,
      c.is_family ? ("🔗 " + c.family_root_name) : "Độc lập",
      c.billing_day || "—",
      c.payment_due_day || "—",
      fmtVND(c.effective_credit_limit),
      fmtVND(Number(c.effective_credit_limit || 0) - Number(c.available_balance || 0)),
      "**" + fmtVND(c.available_balance) + "**"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```

---

## 2. Theo Dõi Min-Spend, Hạn Mức Hoàn Tiền Còn Lại & Vol/Profit (`v_card_cycle_cashback`)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const cb = (snap.cashback || []).slice(0, 35);

  dv.table(
    ["Thẻ", "Kỳ SK", "Đã chi tiêu", "Min Spend", "Đạt ĐK?", "Cashback Ước tính", "Cap tối đa", "Cap còn trống", "Chia sẻ", "Lời ròng (Profit)"],
    cb.map(r => [
      r.account_name,
      r.cycle_tag,
      fmtVND(r.spent_amount),
      fmtVND(r.min_spend_required),
      r.is_min_spend_met ? "✅ Đạt" : ("⏳ Thiếu " + fmtVND(r.min_spend_needed)),
      fmtVND(r.est_cashback),
      r.max_cashback_cap ? fmtVND(r.max_cashback_cap) : "Không giới hạn",
      r.remaining_cb_cap !== null && r.remaining_cb_cap !== undefined ? fmtVND(r.remaining_cb_cap) : "∞",
      fmtVND(r.shared_cashback),
      "**" + fmtVND(r.net_vol_profit) + "**"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
