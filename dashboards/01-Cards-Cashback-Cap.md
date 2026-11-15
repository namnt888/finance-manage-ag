---
title: "01 — Credit Cards, Available Limit & Cashback Caps"
tags: [dashboard, cards, cashback]
---

# 💳 Quản Lý 24 Thẻ Tín Dụng, Hạn Mức & Cashback Cap

## 1. Hạn Mức Khả Dụng & Dư Nợ Thẻ (`v_account_available_balance`)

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
  const cards = await queryNeon(`
    SELECT
      account_name,
      family_root_name,
      is_family,
      billing_day,
      payment_due_day,
      effective_credit_limit,
      available_balance,
      (effective_credit_limit - available_balance) AS utilized_debt
    FROM public.v_account_available_balance
    WHERE is_active = true AND type = 'credit_card'
    ORDER BY account_name ASC
  `);
  dv.table(
    ["Thẻ tín dụng", "Nhóm hạn mức", "Ngày SK", "Hạn TT", "Hạn mức", "Đã dùng", "Khả dụng còn lại"],
    cards.map(c => [
      \`[[accounts/cards/\${c.account_name}|\${c.account_name}]]\`,
      c.is_family ? \`🔗 \${c.family_root_name}\` : "Độc lập",
      c.billing_day || "—",
      c.payment_due_day || "—",
      fmtVND(c.effective_credit_limit),
      fmtVND(c.utilized_debt),
      fmtVND(c.available_balance)
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```

---

## 2. Theo Dõi Min-Spend, Hạn Mức Hoàn Tiền Còn Lại & Vol/Profit (`v_card_cycle_cashback`)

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
  const cb = await queryNeon(`
    SELECT
      account_name,
      cycle_tag,
      spent_amount,
      min_spend_required,
      is_min_spend_met,
      min_spend_needed,
      est_cashback,
      max_cashback_cap,
      remaining_cb_cap,
      shared_cashback,
      net_vol_profit
    FROM public.v_card_cycle_cashback
    WHERE cycle_tag IS NOT NULL
    ORDER BY cycle_tag DESC, spent_amount DESC
    LIMIT 30
  `);
  dv.table(
    ["Thẻ", "Kỳ SK", "Đã chi tiêu", "Min Spend", "Đạt ĐK?", "Cashback Ước tính", "Cap tối đa", "Cap còn trống", "Chia sẻ", "Lời ròng (Profit)"],
    cb.map(r => [
      r.account_name,
      r.cycle_tag,
      fmtVND(r.spent_amount),
      fmtVND(r.min_spend_required),
      r.is_min_spend_met ? "✅ Đạt" : \`⏳ Thiếu \${fmtVND(r.min_spend_needed)}\`,
      fmtVND(r.est_cashback),
      r.max_cashback_cap ? fmtVND(r.max_cashback_cap) : "Không giới hạn",
      r.remaining_cb_cap !== null ? fmtVND(r.remaining_cb_cap) : "∞",
      fmtVND(r.shared_cashback),
      fmtVND(r.net_vol_profit)
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
