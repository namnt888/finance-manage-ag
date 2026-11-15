# 🍕 Quản Lý Tài Chính Cá Nhân Thực Thụ & Phân Tích Chi Tiêu (Shop / Grab / Danh Mục)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [[accounts/cards/_INDEX|💳 26 Thẻ Tín Dụng]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]]
>
> **Cơ chế phân tích:** Tự động bóc tách **Chi Tiêu Cá Nhân Thực Thụ (`person_id IS NULL`)**, loại trừ các khoản chuyển khoản nội bộ (`Internal Transfer`, `Credit Pay`, `Create Initial`, rút/nạp Hũ Sinh Lời) và loại trừ các khoản quẹt hộ/cho vay để phản ánh **chính xác 100% số tiền bạn thực sự tiêu cho bản thân & gia đình**.

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

const BRAND_RULES = [
  { key: "Grab (Di chuyển / GrabFood)", rx: /grab/i, color: "#22c55e" },
  { key: "Shopee / ShopeePay", rx: /shopee/i, color: "#f97316" },
  { key: "Lazada / Tiktok Shop", rx: /lazada|tiktok/i, color: "#ec4899" },
  { key: "Ăn uống / Cafe / Nhà hàng", rx: /food|ăn|cafe|coffee|nhà hàng|kfc|pizza|highland|starbucks/i, color: "#f59e0b" },
  { key: "Vật tư & Xây dựng (Materials / Construction)", rx: /material|construction|vật tư|xây dựng|sơn|gạch|nội thất/i, color: "#6366f1" },
  { key: "Mua Vàng & Tích sản (Gold / Saving)", rx: /gold|vàng|saving|tiết kiệm|chứng chỉ/i, color: "#eab308" },
  { key: "Golf & Thể thao / Giải trí", rx: /golf|sport|gym|movie|cgv|netflix|spotify|youtube/i, color: "#14b8a6" },
  { key: "Thuê nhà / Điện / Nước / Viễn thông", rx: /rent|thuê|điện|nước|internet|viettel|fpt|vnpt/i, color: "#38bdf8" },
  { key: "Siêu thị & Bách hoá (Coop / Winmart / BHX)", rx: /siêu thị|winmart|coop|bách hóa|bhx|lotte|aeon|mega/i, color: "#a855f7" },
  { key: "Bảo hiểm / Y tế / Giáo dục", rx: /bảo hiểm|AIA|manulife|prudential|bệnh viện|thuốc|học phí/i, color: "#f43f5e" }
];

function detectBrand(t) {
  const hay = `${t.shop_name || ""} ${t.notes || ""} ${t.category_name || ""}`;
  for (const r of BRAND_RULES) {
    if (r.rx.test(hay)) return { name: r.key, color: r.color };
  }
  if (t.shop_name && t.shop_name.trim() !== "") return { name: "🛍️ " + t.shop_name.trim(), color: "#94a3b8" };
  if (t.category_name && t.category_name.trim() !== "") return { name: "📂 " + t.category_name.trim(), color: "#64748b" };
  return { name: "📦 Chi tiêu cá nhân khác", color: "#475569" };
}

function isTruePersonalExpense(t) {
  if (t.type !== "expense") return false;
  if (t.person_name && String(t.person_name).trim() !== "") return false;
  if (t.subtype === "lent" || t.subtype === "repayment") return false;
  const cat = String(t.category_name || "");
  if (["Internal Transfer", "Credit Pay", "Create Initial"].includes(cat)) return false;
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || /batch/i.test(note)) return false;
  return true;
}

const root = dv.el("div", "", { cls: "personal-analytics-root" });
const style = document.createElement("style");
style.textContent = `
  .personal-analytics-root { font-family: var(--font-interface); }
  .pa-controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 10px 14px; background: var(--background-secondary-alt); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 12px; }
  .pa-controls label { font-size: 12px; color: var(--text-muted); font-weight: 600; display: flex; align-items: center; gap: 6px; }
  .pa-select, .pa-input { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12.5px; }
  .pa-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .pa-kpi { padding: 12px 14px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; }
  .pa-kpi .lbl { font-size: 11px; color: var(--text-muted); text-transform: uppercase; }
  .pa-kpi .val { font-size: 17.5px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .pa-kpi .sub { font-size: 11px; color: var(--text-muted); margin-top: 3px; }
  .pa-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 12px; margin-bottom: 14px; }
  .pa-box { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 14px; overflow-x: auto; }
  .pa-box h3 { margin: 0 0 10px 0; font-size: 14px; }
  .pa-bar-bg { width: 100%; height: 9px; background: rgba(148,163,184,0.18); border-radius: 999px; overflow: hidden; margin-top: 4px; }
  .pa-bar-fg { height: 100%; border-radius: 999px; }
  .pa-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .pa-table th, .pa-table td { padding: 7px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; }
  .pa-table td.num, .pa-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
`;
root.appendChild(style);

let snap = null;
try {
  if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
    snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
  }
} catch (e) {}

if (!snap) {
  root.innerHTML += "<p>⚠️ Chưa có dữ liệu Snapshot.</p>";
} else {
  const allPersonal = (snap.recent_txns || []).filter(isTruePersonalExpense);
  const months = Array.from(new Set(allPersonal.map(t => (t.ngay || "").slice(0, 7)).filter(Boolean))).sort().reverse();
  const categories = Array.from(new Set(allPersonal.map(t => t.category_name || "Chưa phân loại"))).sort();

  const state = { month: "ALL", category: "ALL", keyword: "" };

  const ctrl = document.createElement("div");
  ctrl.className = "pa-controls";

  const lblMonth = document.createElement("label");
  lblMonth.textContent = "📅 Tháng chi tiêu:";
  const selMonth = document.createElement("select");
  selMonth.className = "pa-select";
  selMonth.innerHTML = `<option value="ALL">Tất cả các tháng (${months.length})</option>` +
    months.map(m => `<option value="${m}">Tháng ${m}</option>`).join("");
  selMonth.onchange = (e) => { state.month = e.target.value; render(); };
  lblMonth.appendChild(selMonth);
  ctrl.appendChild(lblMonth);

  const lblCat = document.createElement("label");
  lblCat.textContent = "📂 Danh mục:";
  const selCat = document.createElement("select");
  selCat.className = "pa-select";
  selCat.innerHTML = `<option value="ALL">Tất cả danh mục (${categories.length})</option>` +
    categories.map(c => `<option value="${c}">${c}</option>`).join("");
  selCat.onchange = (e) => { state.category = e.target.value; render(); };
  lblCat.appendChild(selCat);
  ctrl.appendChild(lblCat);

  const lblKw = document.createElement("label");
  lblKw.textContent = "🔍 Hỏi nhanh dịch vụ (vd: grab, shopee, vàng):";
  const inpKw = document.createElement("input");
  inpKw.className = "pa-input";
  inpKw.placeholder = "Gõ grab, shopee, golf, điện...";
  inpKw.oninput = (e) => { state.keyword = e.target.value; render(); };
  lblKw.appendChild(inpKw);
  ctrl.appendChild(lblKw);

  root.appendChild(ctrl);
  const content = document.createElement("div");
  root.appendChild(content);

  function render() {
    const monthBase = allPersonal.filter(t => state.month === "ALL" || (t.ngay || "").slice(0, 7) === state.month);
    const monthTotal = monthBase.reduce((s, t) => s + Number(t.amount || 0), 0);

    const filtered = monthBase.filter(t => {
      if (state.category !== "ALL" && (t.category_name || "Chưa phân loại") !== state.category) return false;
      if (state.keyword.trim() !== "") {
        const q = state.keyword.toLowerCase().trim();
        const hay = `${t.shop_name || ""} ${t.notes || ""} ${t.category_name || ""} ${t.account_name || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const filteredTotal = filtered.reduce((s, t) => s + Number(t.amount || 0), 0);
    const filteredCb = filtered.reduce((s, t) => s + Number(t.computed_sum_back || 0), 0);
    const shareOfMonthPct = monthTotal > 0 ? ((filteredTotal / monthTotal) * 100).toFixed(1) : "0.0";

    // Group by Brand / Service
    const byBrand = {};
    for (const t of filtered) {
      const b = detectBrand(t);
      if (!byBrand[b.name]) byBrand[b.name] = { name: b.name, color: b.color, total: 0, count: 0, cb: 0 };
      byBrand[b.name].total += Number(t.amount || 0);
      byBrand[b.name].count += 1;
      byBrand[b.name].cb += Number(t.computed_sum_back || 0);
    }
    const brandList = Object.values(byBrand).sort((a, b) => b.total - a.total);

    // Group by Category
    const byCat = {};
    for (const t of filtered) {
      const c = t.category_name || "Chưa phân loại";
      if (!byCat[c]) byCat[c] = { name: c, total: 0, count: 0 };
      byCat[c].total += Number(t.amount || 0);
      byCat[c].count += 1;
    }
    const catList = Object.values(byCat).sort((a, b) => b.total - a.total);

    content.innerHTML = `
      <div class="pa-kpis">
        <div class="pa-kpi">
          <div class="lbl">💸 Tổng Chi Tiêu Cá Nhân (${state.month === "ALL" ? "Toàn kỳ" : state.month})</div>
          <div class="val" style="color:#fb7185">${fmtVND(monthTotal)}</div>
          <div class="sub">${monthBase.length} giao dịch cá nhân thực thụ</div>
        </div>
        <div class="pa-kpi">
          <div class="lbl">🎯 Chi Tiêu Theo Bộ Lọc Hiện Tại</div>
          <div class="val" style="color:#fbbf24">${fmtVND(filteredTotal)}</div>
          <div class="sub">Chiếm <b>${shareOfMonthPct}%</b> tổng chi tiêu (${filtered.length} đơn)</div>
        </div>
        <div class="pa-kpi">
          <div class="lbl">✨ Cashback Thu Về Từ Chi Cá Nhân</div>
          <div class="val" style="color:#4ade80">${fmtVND(filteredCb)}</div>
          <div class="sub">Giảm chi phí thực tế còn <b>${fmtVND(filteredTotal - filteredCb)}</b></div>
        </div>
      </div>

      <div class="pa-grid">
        <div class="pa-box" style="margin-bottom:0;">
          <h3>🛍️ Biểu Đồ Tỷ Trọng Theo Thương Hiệu / Dịch Vụ (Grab, Shopee, Vàng...)</h3>
          ${brandList.slice(0, 10).map(b => {
            const pct = monthTotal > 0 ? ((b.total / monthTotal) * 100).toFixed(1) : "0.0";
            return `<div style="margin-bottom:10px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span><b>${b.name}</b> <span style="color:var(--text-muted)">(${b.count} đơn)</span></span>
                <span><b>${fmtVND(b.total)}</b> <span style="color:${b.color};font-weight:700;">(${pct}%)</span></span>
              </div>
              <div class="pa-bar-bg"><div class="pa-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:${b.color};"></div></div>
            </div>`;
          }).join("") || "<p style='color:var(--text-muted);font-size:12px;'>Không có giao dịch khớp bộ lọc.</p>"}
        </div>

        <div class="pa-box" style="margin-bottom:0;">
          <h3>📂 Biểu Đồ Tỷ Trọng Theo Danh Mục (Category)</h3>
          ${catList.slice(0, 10).map(c => {
            const pct = monthTotal > 0 ? ((c.total / monthTotal) * 100).toFixed(1) : "0.0";
            return `<div style="margin-bottom:10px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span><b>${c.name}</b> <span style="color:var(--text-muted)">(${c.count} đơn)</span></span>
                <span><b>${fmtVND(c.total)}</b> <span style="color:#38bdf8;font-weight:700;">(${pct}%)</span></span>
              </div>
              <div class="pa-bar-bg"><div class="pa-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:#38bdf8;"></div></div>
            </div>`;
          }).join("")}
        </div>
      </div>

      <div class="pa-box">
        <h3>🧾 Danh Sách Giao Dịch Chi Tiêu Cá Nhân (${filtered.length} khoản)</h3>
        <table class="pa-table">
          <thead><tr><th>Thời gian</th><th>Dịch vụ / Shop</th><th>Danh mục</th><th>Tài khoản / Thẻ</th><th>Nội dung</th><th class="num">Số tiền</th><th class="num">% Tháng</th><th class="num">Cashback</th></tr></thead>
          <tbody>
            ${filtered.slice(0, 120).map(t => {
              const b = detectBrand(t);
              const pct = monthTotal > 0 ? ((Number(t.amount || 0) / monthTotal) * 100).toFixed(2) : "0.00";
              return `<tr>
                <td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                <td><b style="color:${b.color}">${b.name}</b></td>
                <td><code>${t.category_name || "—"}</code></td>
                <td><b>${t.account_name || "—"}</b></td>
                <td>${t.notes || "—"}</td>
                <td class="num" style="color:#fb7185;font-weight:700;">-${fmtVND(t.amount)}</td>
                <td class="num">${pct}%</td>
                <td class="num" style="color:#4ade80;">${Number(t.computed_sum_back || 0) > 0 ? fmtVND(t.computed_sum_back) : "—"}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  render();
}
```
