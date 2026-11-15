---
title: "00 — Financial Command Center (Mac & iPad)"
tags: [dashboard, command-center, neon-live]
---

# ⚡ Financial Command Center (Mac & iPad Ready)

> [!TIP] Cơ chế Hybrid Render (Không cần sync `.env.local` lên iPad/iOS!)
> 1. **Instant Vault Snapshot (`0ms`, Offline-Ready trên iPad/iPhone):** Đọc trực tiếp từ file `dashboards/_data/neon_snapshot.json` (tự động cập nhật mỗi khi chạy `neon_cli.py submit-txn`, `sync-snapshot` hoặc GitHub Actions). Không chứa bất kỳ mật khẩu DB nào nên sync qua Git / iCloud / Obsidian Sync an toàn tuyệt đối.
> 2. **Live Cloud / Local Fetch:** Trên Mac (có `.env.local`) hoặc trên iPad (nếu cấu hình Cloudflare Worker URL trong `localStorage`), bảng sẽ tự động lấy số liệu mới nhất từ Neon PostgreSQL.
> 3. **Alternate Web UI (PWA):** Khi chạy Cloudflare Worker (`bridges/cloudflare-worker`), bạn có thể mở trực tiếp `https://<worker-domain>/ui` trên Safari iPad/iPhone như một Web App độc lập!

## 📊 1. Tổng Quan Số Dư Ngân Hàng & Số Dư Sinh Lời (`v_account_available_balance`)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

async function loadDashboardData() {
  // 1. Load Vault Snapshot (works 100% on iPad/iOS & Offline without .env.local)
  let snap = null;
  try {
    const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
    snap = JSON.parse(rawSnap);
  } catch (e) {}

  // 2. Optional Live Neon SQL fetch on Mac (if .env.local exists)
  try {
    const existsEnv = await app.vault.adapter.exists(".env.local");
    if (existsEnv) {
      const rawEnv = await app.vault.adapter.read(".env.local");
      const line = rawEnv.split("\n").find(l => l.trim().startsWith("NEON_DATABASE_URL="));
      if (line) {
        const dbUrl = line.split("=", 2)[1].replace(/^['"]|['"]$/g, "").trim();
        const atIdx = dbUrl.indexOf("@");
        const slashIdx = dbUrl.indexOf("/", atIdx);
        const host = dbUrl.substring(atIdx + 1, slashIdx);
        const res = await fetch("https://" + host + "/sql", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Neon-Connection-String": dbUrl },
          body: JSON.stringify({
            query: "SELECT account_name, type, account_number, own_balance, available_balance FROM public.v_account_available_balance WHERE is_active = true AND type IN ('bank', 'savings', 'ewallet') ORDER BY available_balance DESC",
            params: []
          })
        });
        if (res.ok) {
          const data = await res.json();
          return { mode: "🟢 Live Neon SQL (Mac)", rows: data.rows || [] };
        }
      }
    }
  } catch (e) {}

  if (snap && snap.balances) {
    const rows = snap.balances
      .filter(r => ["bank", "savings", "ewallet"].includes(r.type))
      .sort((a, b) => Number(b.available_balance || 0) - Number(a.available_balance || 0));
    return { mode: "⚡ Vault Snapshot (" + (snap.updated_at || "").slice(0, 16) + ")", rows };
  }
  throw new Error("Không tìm thấy dữ liệu. Hãy chạy: python3 scripts/neon_cli.py sync-snapshot");
}

try {
  const { mode, rows } = await loadDashboardData();
  const totalLiquid = rows.reduce((s, r) => s + Number(r.available_balance || 0), 0);
  dv.paragraph("### 💰 Tổng Thanh Khoản (Bank + Sinh lời): **" + fmtVND(totalLiquid) + "**  `(" + mode + ")`");
  dv.table(
    ["Tài khoản", "Loại", "STK", "Số dư riêng", "Số dư khả dụng"],
    rows.map(r => [
      r.account_name,
      r.type,
      r.account_number || "—",
      fmtVND(r.own_balance),
      "**" + fmtVND(r.available_balance) + "**"
    ])
  );
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```

---

## 🧾 2. 20 Giao Dịch Mới Nhất (`v_transactions_enriched`)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const txns = (snap.recent_txns || []).slice(0, 20);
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
