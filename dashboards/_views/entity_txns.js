const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";

const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";
const fmtShort = (n) => {
  const val = Number(n || 0);
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + " tỷ";
  if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1) + " tr";
  if (abs >= 1e3) return sign + Math.round(abs / 1e3) + " k";
  return sign + Math.round(abs) + " đ";
};

function slugify(name) {
  const map = {
    "à":"a","á":"a","ạ":"a","ả":"a","ã":"a","â":"a","ầ":"a","ấ":"a","ậ":"a","ẩ":"a","ẫ":"a","ă":"a","ằ":"a","ắ":"a","ặ":"a","ẳ":"a","ẵ":"a",
    "è":"e","é":"e","ẹ":"e","ẻ":"e","ẽ":"e","ê":"e","ề":"e","ế":"e","ệ":"e","ể":"e","ễ":"e",
    "ì":"i","í":"i","ị":"i","ỉ":"i","ĩ":"i",
    "ò":"o","ó":"o","ọ":"o","ỏ":"o","õ":"o","ô":"o","ồ":"o","ố":"o","ộ":"o","ổ":"o","ỗ":"o","ơ":"o","ờ":"o","ớ":"o","ợ":"o","ở":"o","ỡ":"o",
    "ù":"u","ú":"u","ụ":"u","ủ":"u","ũ":"u","ư":"u","ừ":"u","ứ":"u","ự":"u","ử":"u","ữ":"u",
    "ỳ":"y","ý":"y","ỵ":"y","ỷ":"y","ỹ":"y","đ":"d"
  };
  return String(name || "").toLowerCase().split("").map(c => map[c] || c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function classifyTxn(t) {
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || t.category_name === "Internal Transfer") {
    return {
      code: "pocket_transfer",
      badge: "🔵 🔄 LUÂN CHUYỂN NỘI BỘ / HŨ",
      bg: "rgba(56,189,248,0.16)",
      fg: "#38bdf8",
      border: "rgba(56,189,248,0.4)",
      sign: t.type === "income" ? "+" : "-"
    };
  }
  if (t.type === "income" || t.subtype === "repayment") {
    return {
      code: "in_repay",
      badge: t.person_name ? "🟢 +THU NỢ (" + t.person_name + ")" : "🟢 +THU VÀO",
      bg: "rgba(34,197,94,0.16)",
      fg: "#4ade80",
      border: "rgba(34,197,94,0.4)",
      sign: "+"
    };
  }
  if (t.person_name || t.subtype === "lent") {
    return {
      code: "out_debt",
      badge: "🟠 🤝 CHO VAY / QUẸT HỘ (" + (t.person_name || "Nợ") + ")",
      bg: "rgba(245,158,11,0.18)",
      fg: "#fbbf24",
      border: "rgba(245,158,11,0.45)",
      sign: "-"
    };
  }
  return {
    code: "out_personal",
    badge: "🔴 💸 CHI TIÊU CÁ NHÂN",
    bg: "rgba(244,63,94,0.16)",
    fg: "#fb7185",
    border: "rgba(244,63,94,0.4)",
    sign: "-"
  };
}

const root = dv.el("div", "", { cls: "entity-pro-view" });
const style = document.createElement("style");
style.textContent = `
  .entity-pro-view { font-family: var(--font-interface); margin-top: 8px; }
  .ep-banner { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; padding: 14px 16px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 12px; }
  .ep-thumb-card { height: 68px; width: auto; object-fit: contain; display: block; background: transparent; }
  .ep-thumb-avatar { height: 56px; width: 56px; object-fit: contain; display: block; }
  .ep-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 10px; flex: 1; min-width: 260px; }
  .ep-kpi { padding: 10px 12px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 8px; }
  .ep-kpi .k-lbl { font-size: 11px; color: var(--text-muted); text-transform: uppercase; }
  .ep-kpi .k-val { font-size: 15.5px; font-weight: 700; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .ep-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 12px; background: var(--background-secondary-alt); border: 1px solid var(--background-modifier-border); border-radius: 8px; margin-bottom: 10px; }
  .ep-controls label { font-size: 12px; color: var(--text-muted); font-weight: 600; display: flex; align-items: center; gap: 5px; }
  .ep-select, .ep-input { padding: 4px 8px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; }
  .ep-summary-bar { display: flex; flex-wrap: wrap; gap: 14px; padding: 8px 12px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 8px; margin-bottom: 10px; font-size: 12px; }
  .ep-table-wrap { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 10px 12px; overflow-x: auto; }
  .ep-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .ep-table th, .ep-table td { padding: 7px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; }
  .ep-table th { color: var(--text-muted); font-weight: 600; background: var(--background-primary-alt); }
  .ep-table td.num, .ep-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .ep-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
`;
root.appendChild(style);

let snap = null;
try {
  if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
    snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
  }
} catch (e) {}

if (!snap) {
  root.innerHTML += "<p>⚠️ Chưa có dữ liệu Snapshot. Chạy <code>python3 scripts/neon_cli.py sync-snapshot</code>.</p>";
} else {
  const mode = cfg.mode || "account"; // "card" | "bank" | "yield_pocket" | "person"
  const targetName = String(cfg.name || "").trim();
  const targetLower = targetName.toLowerCase();

  const acct = (snap.balances || []).find(b => String(b.account_name || "").toLowerCase() === targetLower);
  const person = (snap.people || []).find(p =>
    String(p.person_name || "").toLowerCase() === targetLower ||
    String(p.person_label || "").toLowerCase() === targetLower
  );

  // Filter matching transactions
  const baseTxns = (snap.recent_txns || []).filter(t => {
    if (mode === "person") {
      return String(t.person_name || "").toLowerCase() === targetLower;
    }
    const aName = String(t.account_name || "").toLowerCase();
    if (aName === targetLower) return true;
    // Also include parent/child linked pocket notes if viewing yield pocket or parent bank
    if (mode === "yield_pocket" && String(t.notes || "").toLowerCase().includes(targetLower)) return true;
    return false;
  });

  // Render Top Live Banner with Official Thumbnail Image + KPIs
  const banner = document.createElement("div");
  banner.className = "ep-banner";

  const imgUrl = mode === "person" ? (person && person.image_url) : (acct && acct.image_url);
  if (imgUrl) {
    const img = document.createElement("img");
    img.src = imgUrl;
    img.className = mode === "card" ? "ep-thumb-card" : "ep-thumb-avatar";
    img.alt = targetName;
    banner.appendChild(img);
  }

  const kpiWrap = document.createElement("div");
  kpiWrap.className = "ep-kpis";

  if (mode === "person") {
    const pDebts = (snap.debts || []).filter(d => String(d.person_name || "").toLowerCase() === targetLower);
    const totOrig = pDebts.reduce((s, d) => s + Number(d.total_original || 0), 0);
    const totFinal = pDebts.reduce((s, d) => s + Number(d.total_final_price || 0), 0);
    const totRepaid = pDebts.reduce((s, d) => s + Number(d.total_repaid || 0), 0);
    const netDebt = pDebts.reduce((s, d) => s + Number(d.net_debt || 0), 0);
    const sheetUrl = (person && person.sheet_url) || (pDebts[0] && pDebts[0].sheet_url);

    kpiWrap.innerHTML = `
      <div class="ep-kpi"><div class="k-lbl">👤 Người Nợ</div><div class="k-val">${targetName}</div></div>
      <div class="ep-kpi"><div class="k-lbl">📤 Tổng Phải Thu (Sau CB)</div><div class="k-val">${fmtVND(totFinal)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">🟢 Đã Trả (Repaid)</div><div class="k-val" style="color:#4ade80">${fmtVND(totRepaid)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">🟠 Còn Nợ Ròng (Net Debt)</div><div class="k-val" style="color:${netDebt > 0 ? '#fbbf24' : '#4ade80'}">${fmtVND(netDebt)}</div></div>
      ${sheetUrl ? `<div class="ep-kpi"><div class="k-lbl">📊 Google Sheet</div><div class="k-val"><a href="${sheetUrl}" target="_blank" style="font-size:13px;">🔗 Mở Sheet</a></div></div>` : ""}
    `;
  } else if (acct && acct.type === "credit_card") {
    const cbRows = (snap.cashback || []).filter(c => String(c.account_name || "").toLowerCase() === targetLower);
    const latestCb = cbRows[0] || {};
    kpiWrap.innerHTML = `
      <div class="ep-kpi"><div class="k-lbl">💳 Hạn Mức Tín Dụng</div><div class="k-val">${fmtVND(acct.effective_credit_limit)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">🔴 Dư Nợ Đã Dùng</div><div class="k-val" style="color:#fb7185">${fmtVND(acct.utilized_debt)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">🟢 Hạn Mức Khả Dụng</div><div class="k-val" style="color:#4ade80">${fmtVND(acct.available_balance)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">📊 Đã Chi Kỳ ${latestCb.cycle_tag || "Này"}</div><div class="k-val" style="color:#38bdf8">${fmtVND(latestCb.spent_amount || 0)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">✨ Cashback Ước Tính / Cap</div><div class="k-val" style="color:#4ade80">${fmtVND(latestCb.est_cashback || 0)} <span style="font-size:11px;color:var(--text-muted)">(Còn ${latestCb.remaining_cb_cap !== null && latestCb.remaining_cb_cap !== undefined ? fmtShort(latestCb.remaining_cb_cap) : "∞"})</span></div></div>
    `;
  } else if (acct) {
    kpiWrap.innerHTML = `
      <div class="ep-kpi"><div class="k-lbl">🏦 Số Tài Khoản</div><div class="k-val"><code>${acct.account_number || "—"}</code></div></div>
      <div class="ep-kpi"><div class="k-lbl">💰 Số Dư Riêng (Own)</div><div class="k-val">${fmtVND(acct.own_balance)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">🟢 Khả Dụng Gộp (Available)</div><div class="k-val" style="color:#4ade80">${fmtVND(acct.available_balance)}</div></div>
      <div class="ep-kpi"><div class="k-lbl">🧾 Tổng Giao Dịch Lưu Trữ</div><div class="k-val" style="color:#38bdf8">${baseTxns.length} GD</div></div>
    `;
  } else {
    kpiWrap.innerHTML = `<div class="ep-kpi"><div class="k-lbl">Tài khoản / Thực thể</div><div class="k-val">${targetName} (${baseTxns.length} GD)</div></div>`;
  }

  banner.appendChild(kpiWrap);
  root.appendChild(banner);

  // Controls Bar (Cycle Filter + Color Type Filter + Sort + Search)
  const cycles = Array.from(new Set(baseTxns.map(t => t.debt_cycle_tag || t.persisted_cycle_tag).filter(Boolean))).sort().reverse();
  const state = { cycle: "ALL", color: "ALL", sort: "DATE_DESC", search: "" };

  const ctrl = document.createElement("div");
  ctrl.className = "ep-controls";

  const lblCycle = document.createElement("label");
  lblCycle.textContent = "📅 Kỳ:";
  const selCycle = document.createElement("select");
  selCycle.className = "ep-select";
  selCycle.innerHTML = `<option value="ALL">Tất cả (${cycles.length} kỳ)</option>` +
    cycles.map(c => `<option value="${c}">${c}</option>`).join("");
  selCycle.onchange = (e) => { state.cycle = e.target.value; renderTable(); };
  lblCycle.appendChild(selCycle);
  ctrl.appendChild(lblCycle);

  const lblColor = document.createElement("label");
  lblColor.textContent = "🎨 Phân loại:";
  const selColor = document.createElement("select");
  selColor.className = "ep-select";
  selColor.innerHTML = `
    <option value="ALL">Tất cả màu giao dịch</option>
    <option value="in_repay">🟢 +Thu vào / Thu nợ</option>
    <option value="out_debt">🟠 🤝 Cho vay / Quẹt hộ (Nợ)</option>
    <option value="out_personal">🔴 💸 Chi tiêu cá nhân</option>
    <option value="pocket_transfer">🔵 🔄 Luân chuyển Nội bộ / Hũ</option>
  `;
  selColor.onchange = (e) => { state.color = e.target.value; renderTable(); };
  lblColor.appendChild(selColor);
  ctrl.appendChild(lblColor);

  const lblSort = document.createElement("label");
  lblSort.textContent = "↕️ Sắp xếp:";
  const selSort = document.createElement("select");
  selSort.className = "ep-select";
  selSort.innerHTML = `
    <option value="DATE_DESC">Mới nhất ➔ Cũ nhất</option>
    <option value="DATE_ASC">Cũ nhất ➔ Mới nhất</option>
    <option value="AMT_DESC">Số tiền Cao ➔ Thấp</option>
    <option value="AMT_ASC">Số tiền Thấp ➔ Cao</option>
  `;
  selSort.onchange = (e) => { state.sort = e.target.value; renderTable(); };
  lblSort.appendChild(selSort);
  ctrl.appendChild(lblSort);

  const lblSearch = document.createElement("label");
  lblSearch.textContent = "🔍 Tìm kiếm:";
  const inpSearch = document.createElement("input");
  inpSearch.className = "ep-input";
  inpSearch.placeholder = "Ghi chú, shop, người nợ, số tiền...";
  inpSearch.oninput = (e) => { state.search = e.target.value; renderTable(); };
  lblSearch.appendChild(inpSearch);
  ctrl.appendChild(lblSearch);

  root.appendChild(ctrl);

  const summaryBar = document.createElement("div");
  summaryBar.className = "ep-summary-bar";
  root.appendChild(summaryBar);

  const tableWrap = document.createElement("div");
  tableWrap.className = "ep-table-wrap";
  root.appendChild(tableWrap);

  function renderTable() {
    let rows = baseTxns.filter(t => {
      const cTag = t.debt_cycle_tag || t.persisted_cycle_tag;
      if (state.cycle !== "ALL" && cTag !== state.cycle) return false;
      const cls = classifyTxn(t);
      if (state.color !== "ALL" && cls.code !== state.color) return false;
      if (state.search.trim() !== "") {
        const q = state.search.toLowerCase().trim();
        const hay = `${t.notes || ""} ${t.shop_name || ""} ${t.category_name || ""} ${t.person_name || ""} ${t.account_name || ""} ${t.amount || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    rows = rows.slice().sort((a, b) => {
      if (state.sort === "DATE_ASC") return String(a.ngay || "").localeCompare(String(b.ngay || ""));
      if (state.sort === "AMT_DESC") return Number(b.amount || 0) - Number(a.amount || 0);
      if (state.sort === "AMT_ASC") return Number(a.amount || 0) - Number(b.amount || 0);
      return String(b.ngay || "").localeCompare(String(a.ngay || ""));
    });

    let sumIn = 0, sumDebt = 0, sumPersonal = 0, sumCb = 0;
    for (const r of rows) {
      const cls = classifyTxn(r);
      const amt = Math.abs(Number(r.amount || 0));
      if (cls.code === "in_repay") sumIn += amt;
      else if (cls.code === "out_debt") sumDebt += amt;
      else if (cls.code === "out_personal") sumPersonal += amt;
      sumCb += Number(r.computed_sum_back || 0);
    }

    summaryBar.innerHTML = `
      <span>🧾 <b>Hiển thị:</b> ${rows.length} / ${baseTxns.length} GD</span>
      <span>🟢 <b>Tổng Thu (+In):</b> <span style="color:#4ade80">${fmtVND(sumIn)}</span></span>
      <span>🟠 <b>Cho Vay / Quẹt Hộ:</b> <span style="color:#fbbf24">${fmtVND(sumDebt)}</span></span>
      <span>🔴 <b>Chi Cá Nhân:</b> <span style="color:#fb7185">${fmtVND(sumPersonal)}</span></span>
      <span>✨ <b>Tổng Cashback:</b> <span style="color:#38bdf8">${fmtVND(sumCb)}</span></span>
    `;

    if (rows.length === 0) {
      tableWrap.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;margin:4px 0;">Không có giao dịch nào khớp bộ lọc hiện tại.</p>`;
      return;
    }

    tableWrap.innerHTML = `
      <table class="ep-table">
        <thead>
          <tr>
            <th>Thời gian</th>
            <th>Kỳ</th>
            <th>Phân loại (Màu)</th>
            <th>Tài khoản / Thẻ</th>
            <th>Người nợ</th>
            <th>Danh mục / Shop</th>
            <th>Nội dung chi tiết</th>
            <th class="num">Số tiền gốc</th>
            <th class="num">Cashback</th>
            <th class="num">Sau CB</th>
          </tr>
        </thead>
        <tbody>
          ${rows.slice(0, 150).map(t => {
            const cls = classifyTxn(t);
            const pSlug = t.person_name ? "people/" + slugify(t.person_name) : null;
            const personBadge = t.person_name
              ? `<a class="internal-link" data-href="${pSlug}" href="${pSlug}"><span class="ep-badge" style="background:rgba(245,158,11,0.16);color:#fbbf24">👤 ${t.person_name}</span></a>`
              : "—";
            return `<tr>
              <td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
              <td><code>${t.debt_cycle_tag || t.persisted_cycle_tag || "—"}</code></td>
              <td><span class="ep-badge" style="background:${cls.bg};color:${cls.fg};border:1px solid ${cls.border};">${cls.badge}</span></td>
              <td><b>${t.account_name || "—"}</b></td>
              <td>${personBadge}</td>
              <td>${t.shop_name || t.category_name || "—"}</td>
              <td>${t.notes || "—"}</td>
              <td class="num" style="color:${cls.fg};font-weight:700;">${cls.sign}${fmtVND(t.amount)}</td>
              <td class="num" style="color:#38bdf8;">${Number(t.computed_sum_back || 0) > 0 ? fmtVND(t.computed_sum_back) : "—"}</td>
              <td class="num">${fmtVND(t.final_price)}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    `;
  }

  renderTable();
}
