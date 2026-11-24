/**
 * Purpose: Render the existing standalone mobile dashboard.
 * Owns: Static HTML, styles and client-side presentation.
 * Dependencies: Snapshot HTTP route at runtime.
 * Invariants: Markup and existing API contract remain unchanged.
 */
export function renderMobileWebUI() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>Finance OS — iPad & Mobile Dashboard</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --text: #f8fafc; --muted: #94a3b8; --accent: #38bdf8; --ok: #4ade80; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); margin: 0; padding: 16px; }
    h1 { font-size: 20px; margin: 0 0 12px; display: flex; justify-content: space-between; align-items: center; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .kpi { background: var(--card); border-radius: 12px; padding: 14px; border: 1px solid #334155; }
    .kpi .label { color: var(--muted); font-size: 12px; }
    .kpi .val { font-size: 20px; font-weight: 700; color: var(--ok); margin-top: 4px; }
    .section { background: var(--card); border-radius: 12px; padding: 14px; margin-bottom: 16px; border: 1px solid #334155; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #334155; }
    th { color: var(--muted); font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    button { background: var(--accent); color: #0f172a; border: none; padding: 8px 14px; border-radius: 8px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <h1>⚡ Finance OS (Mac / iPad / iOS) <button onclick="loadAll()">🔄 Làm mới</button></h1>
  <div class="grid" id="kpis"></div>
  <div class="section"><h3>💳 Thẻ Tín Dụng & Hạn Mức Cashback</h3><table id="tbl-cards"></table></div>
  <div class="section"><h3>🤝 Công Nợ Cá Nhân Theo Kỳ</h3><table id="tbl-debts"></table></div>
  <div class="section"><h3>🏦 Số Dư Ngân Hàng & Sinh Lời</h3><table id="tbl-banks"></table></div>
  <script>
    const fmt = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n || 0))) + ' đ';
    async function loadAll() {
      let token = localStorage.getItem('BRIDGE_API_TOKEN');
      if (!token) {
        token = prompt('Nhập mã PIN / BRIDGE_API_TOKEN (lưu 1 lần trên iPad):') || '';
        localStorage.setItem('BRIDGE_API_TOKEN', token);
      }
      const res = await fetch('/api/snapshot?token=' + encodeURIComponent(token));
      if (!res.ok) { localStorage.removeItem('BRIDGE_API_TOKEN'); alert('Sai token hoặc lỗi kết nối'); return; }
      const d = await res.json();
      const banks = d.balances.filter(b => ['bank','savings','ewallet'].includes(b.type));
      const totalLiquid = banks.reduce((s, r) => s + Number(r.available_balance || 0), 0);
      const totalDebt = d.debts.reduce((s, r) => s + Number(r.net_debt || 0), 0);
      document.getElementById('kpis').innerHTML =
        '<div class="kpi"><div class="label">Tổng Thanh Khoản (Bank + Sinh lời)</div><div class="val">' + fmt(totalLiquid) + '</div></div>' +
        '<div class="kpi"><div class="label">Tổng Nợ Cần Thu (People Debt)</div><div class="val">' + fmt(totalDebt) + '</div></div>';
      document.getElementById('tbl-cards').innerHTML =
        '<tr><th>Thẻ</th><th>Kỳ SK</th><th class="num">Đã chi</th><th class="num">Cap còn lại</th><th class="num">Lời ròng</th></tr>' +
        d.cashback.slice(0, 20).map(c => '<tr><td>' + c.account_name + '</td><td>' + c.cycle_tag + '</td><td class="num">' + fmt(c.spent_amount) + '</td><td class="num">' + (c.remaining_cb_cap !== null ? fmt(c.remaining_cb_cap) : '∞') + '</td><td class="num">' + fmt(c.net_vol_profit) + '</td></tr>').join('');
      document.getElementById('tbl-debts').innerHTML =
        '<tr><th>Người nợ</th><th>Kỳ</th><th class="num">Phải trả</th><th class="num">Đã trả</th><th class="num">Còn nợ</th></tr>' +
        d.debts.slice(0, 20).map(r => '<tr><td>' + r.person_name + '</td><td>' + r.debt_cycle_tag + '</td><td class="num">' + fmt(r.total_final_price) + '</td><td class="num">' + fmt(r.total_repaid) + '</td><td class="num"><b>' + fmt(r.net_debt) + '</b></td></tr>').join('');
      document.getElementById('tbl-banks').innerHTML =
        '<tr><th>Tài khoản</th><th>Loại</th><th class="num">Khả dụng</th></tr>' +
        banks.map(b => '<tr><td>' + b.account_name + '</td><td>' + b.type + '</td><td class="num"><b>' + fmt(b.available_balance) + '</b></td></tr>').join('');
    }
    loadAll();
  </script>
</body>
</html>`;
}
