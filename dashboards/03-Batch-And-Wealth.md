---
title: "03 — Batch Transfers, Linked Banks & Wealth Portfolio"
tags: [dashboard, batch, wealth, gold]
---

# 🏦 Batch Transfer (MBB / VIB) & Danh Mục Tài Sản (`v_batch_pending_clear`)

## 1. Danh Sách Batch Transfer & Trạng Thái Khấu Trừ Thẻ Liên Kết

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const items = (snap.batches || []).slice(0, 25);

  dv.table(
    ["Batch", "Nguồn", "Thẻ đích", "TK Bank liên kết", "Cơ chế trả", "Số tiền", "Trạng thái", "Ghi chú"],
    items.map(i => [
      i.batch_name,
      i.source_bank_type,
      i.target_card_name || "—",
      i.cleared_linked_bank_name || "Trả thẳng thẻ",
      i.transfer_mode === "LINKED_BANK_WAIT_DEBIT" ? "⏳ Chờ trích nợ TK" : "⚡ Trả thẳng thẻ",
      fmtVND(i.amount),
      i.item_status,
      i.note || ""
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```

---

## 2. Danh Mục Đầu Tư, Chứng Chỉ Tiền Gửi & Vàng

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const wealth = (snap.balances || [])
    .filter(w => ["investment", "savings"].includes(w.type))
    .sort((a, b) => Number(b.available_balance || 0) - Number(a.available_balance || 0));

  const totalWealth = wealth.reduce((s, r) => s + Number(r.available_balance || 0), 0);
  dv.paragraph("### 🏆 Tổng Giá Trị Đầu Tư & Tích Lũy: **" + fmtVND(totalWealth) + "**");
  dv.table(
    ["Danh mục tài sản", "Phân loại", "Giá trị hiện tại"],
    wealth.map(w => [
      w.account_name,
      w.type,
      "**" + fmtVND(w.available_balance) + "**"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
