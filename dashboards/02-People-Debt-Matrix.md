---
title: "02 — People Debt Matrix & Cycle Rollover"
tags: [dashboard, people, debt]
---

# 🤝 Bảng Theo Dõi Công Nợ Cá Nhân Theo Kỳ (`v_person_cycle_debt`)

```dataviewjs
// Universal Mac + iPad Neon HTTP SQL Helper (Works on Desktop & iPadOS WebKit)
async function queryNeon(sql, params = []) {
  let rawEnv = "";
  try {
    rawEnv = await app.vault.adapter.read(".env.local");
  } catch (e) {
    try {
      rawEnv = await app.vault.adapter.read("config/neon-connection.local.md");
    } catch (e2) {
      throw new Error("Không tìm thấy .env.local hoặc config/neon-connection.local.md trong Vault.");
    }
  }
  const match = rawEnv.match(/NEON_DATABASE_URL\s*=\s*['"]?([^'"\n\r]+)['"]?/);
  if (!match) throw new Error("Chưa cấu hình NEON_DATABASE_URL trong .env.local");
  const dbUrl = match[1].trim();
  const hostMatch = dbUrl.match(/@([^:/?]+)/);
  if (!hostMatch) throw new Error("NEON_DATABASE_URL không hợp lệ");
  const endpoint = `https://${hostMatch[1]}/sql`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": dbUrl
    },
    body: JSON.stringify({ query: sql, params })
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Neon HTTP ${res.status}: ${errText}`);
  }
  const data = await res.json();
  return data.rows || [];
}
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const debts = await queryNeon(`
    SELECT
      person_name,
      debt_cycle_tag,
      total_original,
      total_cashback,
      total_final_price,
      total_repaid,
      net_debt,
      txn_count,
      sheet_url
    FROM public.v_person_cycle_debt
    WHERE net_debt <> 0 OR debt_cycle_tag >= '2026-08'
    ORDER BY debt_cycle_tag DESC, net_debt DESC
  `);
  const totalReceivable = debts.reduce((s, r) => s + Number(r.net_debt || 0), 0);
  dv.paragraph(\`### 📌 Tổng Dư Nợ Cần Thu Các Kỳ Đang Mở: **\${fmtVND(totalReceivable)}**\`);
  dv.table(
    ["Người nợ", "Kỳ nợ", "Tổng gốc", "Cashback chia", "Phải trả", "Đã trả", "Dư nợ còn lại (Net)", "Số GD", "Google Sheet"],
    debts.map(d => [
      d.person_name,
      d.debt_cycle_tag,
      fmtVND(d.total_original),
      fmtVND(d.total_cashback),
      fmtVND(d.total_final_price),
      fmtVND(d.total_repaid),
      \`**\${fmtVND(d.net_debt)}**\`,
      d.txn_count,
      d.sheet_url ? \`[Mở Sheet](\${d.sheet_url})\` : "—"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
