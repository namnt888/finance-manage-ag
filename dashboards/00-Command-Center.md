---
title: "00 — Financial Command Center (Mac & iPad)"
tags: [dashboard, command-center, neon-live]
---

# ⚡ Financial Command Center (Live Neon DB)

> [!TIP] Tương thích 100% macOS & iPadOS
> Dashboard này gọi trực tiếp **Neon Serverless HTTP SQL API** (`fetch`) từ `.env.local` (hoặc `config/neon-connection.local.md` nếu dùng iCloud/Obsidian Sync trên iPad). Không cần mở server Next.js hay Docker.

## 📊 1. Tổng Quan Số Dư Ngân Hàng & Số Dư Sinh Lời (`v_account_available_balance`)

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
  const rows = await queryNeon(`
    SELECT account_name, type, account_number, own_balance, available_balance
    FROM public.v_account_available_balance
    WHERE is_active = true AND type IN ('bank', 'savings', 'ewallet')
    ORDER BY available_balance DESC
  `);
  const totalLiquid = rows.reduce((s, r) => s + Number(r.available_balance || 0), 0);
  dv.paragraph(\`### 💰 Tổng Thanh Khoản (Bank + Sinh lời): **\${fmtVND(totalLiquid)}**\`);
  dv.table(
    ["Tài khoản", "Loại", "STK", "Số dư riêng", "Số dư khả dụng"],
    rows.map(r => [
      r.account_name,
      r.type,
      r.account_number || "—",
      fmtVND(r.own_balance),
      fmtVND(r.available_balance)
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```

---

## 🧾 2. 20 Giao Dịch Mới Nhất (`v_transactions_enriched`)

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
  const txns = await queryNeon(`
    SELECT
      to_char(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS ngay,
      type,
      account_name,
      person_name,
      amount,
      final_price,
      notes,
      persisted_cycle_tag
    FROM public.v_transactions_enriched
    WHERE status = 'posted'
    ORDER BY occurred_at DESC
    LIMIT 20
  `);
  dv.table(
    ["Thời gian", "Loại", "Tài khoản/Thẻ", "Người nợ", "Số tiền gốc", "Sau Cashback", "Nội dung", "Kỳ SK"],
    txns.map(t => [
      t.ngay,
      t.type,
      t.account_name || "—",
      t.person_name || "—",
      fmtVND(t.amount),
      fmtVND(t.final_price),
      t.notes || "",
      t.persisted_cycle_tag || "—"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
