---
title: "03 — Batch Transfers, Linked Banks & Wealth Portfolio"
tags: [dashboard, batch, wealth, gold]
---

# 🏦 Batch Transfer (MBB / VIB) & Danh Mục Tài Sản (`v_batch_pending_clear`)

## 1. Danh Sách Batch Transfer & Trạng Thái Khấu Trừ Thẻ Liên Kết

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
  const items = await queryNeon(`
    SELECT
      batch_name,
      source_bank_type,
      target_card_name,
      cleared_linked_bank_name,
      transfer_mode,
      amount,
      item_status,
      note
    FROM public.v_batch_pending_clear
    ORDER BY created_at DESC
    LIMIT 25
  `);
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
  const wealth = await queryNeon(`
    SELECT account_name, type, available_balance
    FROM public.v_account_available_balance
    WHERE is_active = true AND type IN ('investment', 'savings')
    ORDER BY available_balance DESC
  `);
  const totalWealth = wealth.reduce((s, r) => s + Number(r.available_balance || 0), 0);
  dv.paragraph(\`### 🏆 Tổng Giá Trị Đầu Tư & Tích Lũy: **\${fmtVND(totalWealth)}**\`);
  dv.table(
    ["Danh mục tài sản", "Phân loại", "Giá trị hiện tại"],
    wealth.map(w => [w.account_name, w.type, fmtVND(w.available_balance)])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
