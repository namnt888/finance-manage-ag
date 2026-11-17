# 🍕 Quản Lý Tài Chính Cá Nhân Thực Thụ & Phân Tích Chi Tiêu

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [[accounts/cards/_INDEX|💳 26 Thẻ Tín Dụng]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]]
>
> **Cơ chế phân tích 100% Dynamic:** Tự động bóc tách **Chi Tiêu Cá Nhân Thực Thụ (`person_id IS NULL`)** trực tiếp từ DB Snapshot, loại trừ các khoản chuyển khoản nội bộ (`Internal Transfer`, `Credit Pay`, `Create Initial`, `Create Initial (Income)`, rút/nạp Hũ Sinh Lời) và loại trừ các khoản quẹt hộ/cho vay. Chia rõ **4 khu vực độc lập: (1) Summary • (2) Filter & Search • (3) Report (Top-N) • (4) Transactions**.

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) ;

const PALETTE = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#4f46e5", "#ea580c", "#16a34a", "#dc2626"];
function dynamicColor(str) {
  let h = 0;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function extractDynamicMerchantOrTopic(t) {
  if (t.shop_name && String(t.shop_name).trim() !== "") {
    const name = String(t.shop_name).trim();
    return { name: "🛍️ " + name, color: dynamicColor(name) };
  }
  const note = String(t.notes || "").trim();
  const cat = String(t.category_name || "Chưa phân loại").trim();
  if (note) {
    const cleaned = note.replace(/[0-9.,]+/g, "").trim().split(/[-–—,/|]/)[0].trim();
    if (cleaned.length >= 2 && cleaned.length <= 28) {
      return { name: `${cleaned} (${cat})`, color: dynamicColor(cleaned) };
    }
  }
  return { name: "📂 " + cat, color: dynamicColor(cat) };
}

function isTruePersonalExpense(t) {
  if (t.type !== "expense") return false;
  if (t.person_name && String(t.person_name).trim() !== "") return false;
  if (t.subtype === "lent" || t.subtype === "repayment") return false;
  const cat = String(t.category_name || "");
  if (["Internal Transfer", "Credit Pay", "Create Initial", "Create Initial (Income)"].includes(cat)) return false;
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || /batch/i.test(note)) return false;
  return true;
}

const root = dv.el("div", "", { cls: "pa-v2-root" });
const style = document.createElement("style");
style.textContent = `
  .pa-v2-root { font-family: var(--font-interface); display: flex; flex-direction: column; gap: 14px; }
  .pa-sec { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 12px; padding: 14px 16px; }
  .pa-sec-hdr { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--background-modifier-border); }
  .pa-sec-title { font-size: 13.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; margin: 0; }
  .pa-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
  .pa-kpi { padding: 10px 12px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 9px; }
  .pa-kpi .lbl { font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 600; }
  .pa-kpi .val { font-size: 16.5px; font-weight: 800; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .pa-kpi .sub { font-size: 11px; color: var(--text-muted); margin-top: 3px; }
  .pa-filter-grid { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .pa-filter-grid label { font-size: 12px; color: var(--text-muted); font-weight: 600; display: flex; align-items: center; gap: 6px; }
  .pa-select, .pa-input { padding: 6px 10px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12.5px; }
  .pa-search { min-width: 260px; flex: 1; border: 1.5px solid var(--interactive-accent) !important; }
  .pa-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; }
  .pa-card { background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 9px; padding: 11px 13px; }
  .pa-bar-bg { width: 100%; height: 8px; background: rgba(148,163,184,0.2); border-radius: 999px; overflow: hidden; margin-top: 4px; }
  .pa-bar-fg { height: 100%; border-radius: 999px; }
  .pa-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .pa-table th, .pa-table td { padding: 7px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; }
  .pa-table td.num, .pa-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .pa-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; color: #ffffff !important; text-decoration: none !important; }
`;
root.appendChild(style);

let snap = null;
try {
  if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
    snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
  }
} catch (e) {}

if (!snap) {
  root.innerHTML += "<div class='pa-sec'>⚠️ Chưa có dữ liệu Snapshot.</div>";
} else {
  const allPersonal = (snap.recent_txns || []).filter(isTruePersonalExpense);
  const months = Array.from(new Set(allPersonal.map(t => (t.ngay || "").slice(0, 7)).filter(Boolean))).sort().reverse();
  const years = Array.from(new Set(allPersonal.map(t => (t.ngay || "").slice(0, 4)).filter(Boolean))).sort().reverse();
  const latestMonth = months[0] || "2026-11";
  const latestYear = years[0] || "2026";
  const categories = Array.from(new Set(allPersonal.map(t => t.category_name || "Chưa phân loại"))).sort();

  const state = {
    scope: "CURRENT_MONTH",
    month: latestMonth,
    category: "ALL",
    topN: "5",
    keyword: ""
  };

  const secSummary = document.createElement("div");
  secSummary.className = "pa-sec";

  const secFilter = document.createElement("div");
  secFilter.className = "pa-sec";
  secFilter.innerHTML = `
    <div class="pa-sec-hdr">
      <h4 class="pa-sec-title">🎛️ 2. Filter & Search (Tìm Kiếm Giao Dịch & Chọn Kỳ Báo Cáo)</h4>
    </div>
    <div class="pa-filter-grid">
      <label style="flex:1;min-width:260px;">🔍 Tìm kiếm Txn:
        <input id="pa-q" class="pa-input pa-search" type="text" placeholder="Gõ tên dịch vụ, ghi chú, tài khoản, số tiền..." />
      </label>
      <label>📅 Phạm vi tổng thu/chi:
        <select id="pa-scope" class="pa-select">
          <option value="CURRENT_MONTH">📅 Tháng hiện tại (${latestMonth})</option>
          <option value="ENTIRE_YEAR">🗓️ Cả năm (${latestYear})</option>
          <option value="ALL">♾️ Toàn bộ lịch sử</option>
          ${months.map(m => `<option value="MONTH:${m}">📆 Tháng ${m}</option>`).join("")}
        </select>
      </label>
      <label>📂 Danh mục:
        <select id="pa-cat" class="pa-select">
          <option value="ALL">Tất cả danh mục (${categories.length})</option>
          ${categories.map(c => `<option value="${c}">${c}</option>`).join("")}
        </select>
      </label>
      <label>📊 Hiển thị Report:
        <select id="pa-topn" class="pa-select">
          <option value="3">Top 3 khoản lớn nhất (Ẩn khoản nhỏ)</option>
          <option value="5" selected>Top 5 khoản lớn nhất (Ẩn khoản nhỏ)</option>
          <option value="10">Top 10 khoản lớn nhất</option>
          <option value="ALL">Hiện tất cả</option>
        </select>
      </label>
    </div>
  `;

  const secReport = document.createElement("div");
  secReport.className = "pa-sec";

  const secTxns = document.createElement("div");
  secTxns.className = "pa-sec";

  root.appendChild(secSummary);
  root.appendChild(secFilter);
  root.appendChild(secReport);
  root.appendChild(secTxns);

  function render() {
    const scopeTxns = allPersonal.filter(t => {
      const ym = (t.ngay || "").slice(0, 7);
      const y = (t.ngay || "").slice(0, 4);
      if (state.scope === "CURRENT_MONTH") return ym === latestMonth;
      if (state.scope === "ENTIRE_YEAR") return y === latestYear;
      if (state.scope.startsWith("MONTH:")) return ym === state.scope.slice(6);
      return true;
    });

    const scopeTotal = scopeTxns.reduce((s, t) => s + Number(t.amount || 0), 0);

    const filtered = scopeTxns.filter(t => {
      if (state.category !== "ALL" && (t.category_name || "Chưa phân loại") !== state.category) return false;
      if (state.keyword.trim() !== "") {
        const q = state.keyword.toLowerCase().trim();
        const hay = `${t.shop_name || ""} ${t.notes || ""} ${t.category_name || ""} ${t.account_name || ""} ${t.amount || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const filteredTotal = filtered.reduce((s, t) => s + Number(t.amount || 0), 0);
    const filteredCb = filtered.reduce((s, t) => s + Number(t.computed_sum_back || 0), 0);
    const sharePct = scopeTotal > 0 ? ((filteredTotal / scopeTotal) * 100).toFixed(1) : "0.0";

    // Section 1: Summary
    secSummary.innerHTML = `
      <div class="pa-sec-hdr">
        <h4 class="pa-sec-title">📌 1. Summary — Tổng Quan Chi Tiêu Cá Nhân</h4>
        <span style="font-size:11.5px;color:var(--text-muted);">Đang xem: <b>${state.scope}</b></span>
      </div>
      <div class="pa-kpis">
        <div class="pa-kpi">
          <div class="lbl">💸 Tổng Chi Kỳ Đang Chọn</div>
          <div class="val" style="color:#e11d48">${fmtVND(scopeTotal)}</div>
          <div class="sub">${scopeTxns.length} giao dịch cá nhân thực thụ</div>
        </div>
        <div class="pa-kpi">
          <div class="lbl">🎯 Chi Tiêu Khớp Bộ Lọc</div>
          <div class="val" style="color:#d97706">${fmtVND(filteredTotal)}</div>
          <div class="sub">Chiếm <b>${sharePct}%</b> tổng kỳ (${filtered.length} đơn)</div>
        </div>
        <div class="pa-kpi">
          <div class="lbl">✨ Cashback Thu Về</div>
          <div class="val" style="color:#16a34a">${fmtVND(filteredCb)}</div>
          <div class="sub">Chi thực tế sau hoàn: <b>${fmtVND(filteredTotal - filteredCb)}</b></div>
        </div>
      </div>
    `;

    // Section 3: Report (Top-N)
    const byTopic = {};
    const byCat = {};
    for (const t of filtered) {
      const tp = extractDynamicMerchantOrTopic(t);
      if (!byTopic[tp.name]) byTopic[tp.name] = { name: tp.name, color: tp.color, total: 0, count: 0 };
      byTopic[tp.name].total += Number(t.amount || 0);
      byTopic[tp.name].count += 1;

      const c = t.category_name || "Chưa phân loại";
      if (!byCat[c]) byCat[c] = { name: c, color: dynamicColor(c), total: 0, count: 0 };
      byCat[c].total += Number(t.amount || 0);
      byCat[c].count += 1;
    }

    const topicAll = Object.values(byTopic).sort((a, b) => b.total - a.total);
    const catAll = Object.values(byCat).sort((a, b) => b.total - a.total);
    const limitN = state.topN === "ALL" ? 999 : Number(state.topN || 5);

    const topicTop = topicAll.slice(0, limitN);
    const topicHiddenCount = Math.max(0, topicAll.length - topicTop.length);
    const topicHiddenSum = topicAll.slice(limitN).reduce((s, x) => s + x.total, 0);

    const catTop = catAll.slice(0, limitN);
    const catHiddenCount = Math.max(0, catAll.length - catTop.length);
    const catHiddenSum = catAll.slice(limitN).reduce((s, x) => s + x.total, 0);

    secReport.innerHTML = `
      <div class="pa-sec-hdr">
        <h4 class="pa-sec-title">📊 3. Report — Phân Tích Top Khoản Chi Lớn Nhất (${state.topN === "ALL" ? "Tất cả" : "Top " + limitN})</h4>
        <span style="font-size:11.5px;color:var(--text-muted);">Tự động gom các khoản nhỏ để biểu đồ gọn gàng</span>
      </div>
      <div class="pa-grid">
        <div class="pa-card">
          <div style="font-size:12px;font-weight:700;margin-bottom:8px;">🛍️ Top Dịch Vụ / Nội Dung Chi Tiêu</div>
          ${topicTop.map(b => {
            const pct = filteredTotal > 0 ? ((b.total / filteredTotal) * 100).toFixed(1) : "0.0";
            return `<div style="margin-bottom:8px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span><b>${b.name}</b> <span style="color:var(--text-muted)">(${b.count} đơn)</span></span>
                <span><b>${fmtVND(b.total)}</b> <span style="color:${b.color};font-weight:700;">(${pct}%)</span></span>
              </div>
              <div class="pa-bar-bg"><div class="pa-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:${b.color};"></div></div>
            </div>`;
          }).join("") || "<div style='font-size:12px;color:var(--text-muted);'>Không có dữ liệu.</div>"}
          ${topicHiddenCount > 0 ? `<div style="font-size:11.5px;color:var(--text-muted);padding-top:6px;border-top:1px dashed var(--background-modifier-border);">➕ Đã ẩn <b>${topicHiddenCount}</b> nhóm nhỏ khác: <b>${fmtVND(topicHiddenSum)}</b></div>` : ""}
        </div>

        <div class="pa-card">
          <div style="font-size:12px;font-weight:700;margin-bottom:8px;">📂 Top Danh Mục (Category)</div>
          ${catTop.map(c => {
            const pct = filteredTotal > 0 ? ((c.total / filteredTotal) * 100).toFixed(1) : "0.0";
            return `<div style="margin-bottom:8px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span><b>${c.name}</b> <span style="color:var(--text-muted)">(${c.count} đơn)</span></span>
                <span><b>${fmtVND(c.total)}</b> <span style="color:${c.color};font-weight:700;">(${pct}%)</span></span>
              </div>
              <div class="pa-bar-bg"><div class="pa-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:${c.color};"></div></div>
            </div>`;
          }).join("") || "<div style='font-size:12px;color:var(--text-muted);'>Không có dữ liệu.</div>"}
          ${catHiddenCount > 0 ? `<div style="font-size:11.5px;color:var(--text-muted);padding-top:6px;border-top:1px dashed var(--background-modifier-border);">➕ Đã ẩn <b>${catHiddenCount}</b> danh mục nhỏ khác: <b>${fmtVND(catHiddenSum)}</b></div>` : ""}
        </div>
      </div>
    `;

    // Section 4: Transactions
    secTxns.innerHTML = `
      <div class="pa-sec-hdr">
        <h4 class="pa-sec-title">🧾 4. Transactions — Danh Sách Giao Dịch Cá Nhân (${filtered.length} khoản)</h4>
      </div>
      <div style="overflow-x:auto;max-height:480px;overflow-y:auto;">
        <table class="pa-table">
          <thead>
            <tr>
              <th>Ngày</th>
              <th>Tài khoản / Thẻ</th>
              <th>Danh mục</th>
              <th>Nội dung / Shop</th>
              <th class="num">Số tiền</th>
              <th class="num">% Kỳ</th>
              <th class="num">Cashback</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.slice(0, 120).map(t => {
              const pct = filteredTotal > 0 ? ((Number(t.amount || 0) / filteredTotal) * 100).toFixed(1) : "0.0";
              return `<tr>
                <td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                <td><span class="pa-badge" style="background:#334155;">🏦 ${t.account_name || "—"}</span></td>
                <td><span class="pa-badge" style="background:#4338ca;">📂 ${t.category_name || "—"}</span></td>
                <td>${t.notes || t.shop_name || "—"}</td>
                <td class="num" style="color:#e11d48;font-weight:800;">-${fmtVND(t.amount)}</td>
                <td class="num">${pct}%</td>
                <td class="num" style="color:#16a34a;font-weight:700;">${Number(t.computed_sum_back || 0) > 0 ? "+" + fmtVND(t.computed_sum_back) : "—"}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  secFilter.querySelector("#pa-q").oninput = (e) => { state.keyword = e.target.value; render(); };
  secFilter.querySelector("#pa-scope").onchange = (e) => { state.scope = e.target.value; render(); };
  secFilter.querySelector("#pa-cat").onchange = (e) => { state.category = e.target.value; render(); };
  secFilter.querySelector("#pa-topn").onchange = (e) => { state.topN = e.target.value; render(); };

  render();
}
```
