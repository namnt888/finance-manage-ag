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

function classifyTxn(t) {
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || t.category_name === "Internal Transfer") {
    return {
      code: "pocket_transfer",
      badge: "🔄 Nội bộ / Hũ",
      bg: "#0369a1",
      fg: "#ffffff",
      amtColor: "#0284c7",
      sign: t.type === "income" ? "+" : "-"
    };
  }
  if (t.type === "income" || t.subtype === "repayment") {
    return {
      code: "in_repay",
      badge: t.person_name ? "+Thu nợ" : "+Thu vào",
      bg: "#15803d",
      fg: "#ffffff",
      amtColor: "#16a34a",
      sign: "+"
    };
  }
  if (t.person_name || t.subtype === "lent") {
    return {
      code: "out_debt",
      badge: "🤝 Cho vay / Quẹt hộ",
      bg: "#b45309",
      fg: "#ffffff",
      amtColor: "#d97706",
      sign: "-"
    };
  }
  return {
    code: "out_personal",
    badge: "💸 Chi cá nhân",
    bg: "#be123c",
    fg: "#ffffff",
    amtColor: "#e11d48",
    sign: "-"
  };
}

const root = dv.el("div", "", { cls: "ep-clean-root" });
const style = document.createElement("style");
style.textContent = `
  .ep-clean-root { font-family: var(--font-interface); color: var(--text-normal); margin-top: 6px; }
  .ep-sec { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
  .ep-sec-title { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); margin: 0 0 10px 0; display: flex; justify-content: space-between; align-items: center; }
  .ep-summary-row { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
  .ep-thumb-card { height: 56px; width: auto; object-fit: contain; display: block; }
  .ep-thumb-icon { height: 46px; width: 46px; object-fit: contain; display: block; }
  .ep-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; flex: 1; min-width: 240px; }
  .ep-kpi { padding: 8px 10px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 8px; }
  .ep-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; }
  .ep-kpi .val { font-size: 15px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .ep-links-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); font-size: 12px; align-items: center; }
  .ep-filter-grid { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .ep-search-box { flex: 1; min-width: 220px; display: flex; align-items: center; gap: 6px; background: var(--background-primary); border: 1.5px solid var(--interactive-accent); border-radius: 8px; padding: 4px 10px; }
  .ep-search-box input { border: none !important; background: transparent !important; width: 100%; font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; }
  .ep-select { padding: 5px 8px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; }
  .ep-report-totals { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 8px; margin-bottom: 10px; }
  .ep-bar-row { margin-bottom: 7px; }
  .ep-bar-bg { width: 100%; height: 7px; background: rgba(148,163,184,0.22); border-radius: 999px; overflow: hidden; margin-top: 3px; }
  .ep-bar-fg { height: 100%; border-radius: 999px; }
  .ep-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .ep-table th, .ep-table td { padding: 7px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; }
  .ep-table th { color: var(--text-muted); font-weight: 600; background: var(--background-primary-alt); }
  .ep-table td.num, .ep-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .ep-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; color: #ffffff !important; text-decoration: none !important; white-space: nowrap; }
  .ep-person-link { text-decoration: none !important; }
  .ep-id-btn { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 5px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); font-family: var(--font-monospace); font-size: 11px; color: var(--text-muted); cursor: pointer; }
  .ep-id-btn:hover { border-color: var(--interactive-accent); color: var(--text-normal); }
  .ep-bulk-bar { display: none; position: sticky; top: 8px; z-index: 40; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 10px 14px; margin-bottom: 10px; border-radius: 10px; background: #0f172a; border: 1.5px solid #38bdf8; box-shadow: 0 10px 26px rgba(0,0,0,0.35); color: #ffffff; font-size: 12.5px; font-weight: 600; }
  .ep-bulk-bar.active { display: flex; }
  .ep-bulk-metrics { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; font-variant-numeric: tabular-nums; }
  .ep-bulk-chip { background: rgba(255,255,255,0.1); padding: 3px 8px; border-radius: 6px; font-size: 11.5px; }
  .ep-bulk-btn { padding: 5px 10px; border-radius: 6px; border: none; cursor: pointer; font-size: 12px; font-weight: 700; }
  .ep-col-panel { display: none; flex-wrap: wrap; gap: 8px 14px; padding: 10px 12px; margin-top: 8px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 8px; font-size: 12px; }
  .ep-col-panel.open { display: flex; }
  .ep-col-panel label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-weight: 600; }
  .ep-repay-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); align-items: center; }
  .ep-repay-btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 999px; border: none; background: #15803d; color: #ffffff; font-size: 11.5px; font-weight: 700; cursor: pointer; }
  .ep-repay-btn:hover { background: #166534; }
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
  const mode = cfg.mode || "account";
  const targetName = String(cfg.name || "").trim();
  const targetLower = targetName.toLowerCase();

  const acctByName = {};
  for (const b of (snap.balances || [])) {
    if (b.account_name) acctByName[String(b.account_name).toLowerCase()] = b;
    if (b.account_id) acctByName[String(b.account_id).toLowerCase()] = b;
    if (b.wiki_path) {
      const slug = String(b.wiki_path).split("/").pop().toLowerCase();
      if (slug) acctByName[slug] = b;
    }
  }
  const personByName = {};
  for (const p of (snap.people || [])) {
    if (p.person_name) personByName[String(p.person_name).toLowerCase()] = p;
    if (p.person_label) personByName[String(p.person_label).toLowerCase()] = p;
    if (p.wiki_path) {
      const slug = String(p.wiki_path).split("/").pop().toLowerCase();
      if (slug) personByName[slug] = p;
    }
  }

  const acct = acctByName[targetLower];
  const person = personByName[targetLower];
  const resolvedAcctLower = (acct ? acct.account_name : targetName).toLowerCase();
  const resolvedPersonLower = (person ? person.person_name : targetName).toLowerCase();

  const baseTxns = (snap.recent_txns || []).filter(t => {
    if (mode === "person") return String(t.person_name || "").toLowerCase() === resolvedPersonLower;
    const aName = String(t.account_name || "").toLowerCase();
    if (aName === resolvedAcctLower) return true;
    if (acct && acct.is_yield_pocket && String(t.notes || "").toLowerCase().includes(resolvedAcctLower)) return true;
    return false;
  });

  const allCycles = Array.from(new Set(baseTxns.map(t => t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7)).filter(Boolean))).sort().reverse();
  const allYears = Array.from(new Set(allCycles.map(c => c.slice(0, 4)).filter(Boolean))).sort().reverse();
  const currentCycle = allCycles[0] || new Date().toISOString().slice(0, 7);
  const currentYear = allYears[0] || String(new Date().getFullYear());

  // =========================================================================
  // SECTION 1: COMPACT SUMMARY
  // =========================================================================
  const secSummary = document.createElement("div");
  secSummary.className = "ep-sec";
  let summaryHtml = `<div class="ep-sec-title"><span>📌 1. Tóm Tắt Thực Thể (Summary)</span><a class="internal-link" data-href="dashboards/00-Command-Center" href="dashboards/00-Command-Center" style="font-size:11.5px;">🏠 Về Command Center</a></div>`;
  summaryHtml += `<div class="ep-summary-row">`;

  const imgUrl = mode === "person" ? (person && person.image_url) : (acct && acct.image_url);
  if (imgUrl) {
    summaryHtml += `<img src="${imgUrl}" class="${acct && acct.type === 'credit_card' ? 'ep-thumb-card' : 'ep-thumb-icon'}" alt="" />`;
  }

  summaryHtml += `<div class="ep-kpis">`;
  if (mode === "person") {
    const pDebts = (snap.debts || []).filter(d => String(d.person_name || "").toLowerCase() === resolvedPersonLower);
    const totFinal = pDebts.reduce((s, d) => s + Number(d.total_final_price || 0), 0);
    const totRepaid = pDebts.reduce((s, d) => s + Number(d.total_repaid || 0), 0);
    const netDebt = pDebts.reduce((s, d) => s + Number(d.net_debt || 0), 0);
    const displayPerson = person ? person.person_name : targetName;
    summaryHtml += `
      <div class="ep-kpi"><div class="lbl">👤 Người Nợ</div><div class="val">${displayPerson}</div></div>
      <div class="ep-kpi"><div class="lbl">📤 Tổng Phải Thu</div><div class="val">${fmtVND(totFinal)}</div></div>
      <div class="ep-kpi"><div class="lbl">🟢 Đã Trả</div><div class="val" style="color:#16a34a">${fmtVND(totRepaid)}</div></div>
      <div class="ep-kpi"><div class="lbl">🟠 Còn Nợ Ròng</div><div class="val" style="color:${netDebt > 0 ? '#d97706' : '#16a34a'}">${fmtVND(netDebt)}</div></div>
    `;
  } else if (acct && acct.type === "credit_card") {
    const cbRows = (snap.cashback || []).filter(c => String(c.account_name || "").toLowerCase() === targetLower);
    const latestCb = cbRows[0] || {};
    summaryHtml += `
      <div class="ep-kpi"><div class="lbl">💳 Hạn Mức / Chu Kỳ</div><div class="val">${fmtShort(acct.effective_credit_limit)} <span style="font-size:11px;color:var(--text-muted)">(SK ${acct.billing_day || "—"} • Hạn ${acct.payment_due_day || "—"})</span></div></div>
      <div class="ep-kpi"><div class="lbl">🔴 Dư Nợ Hiện Tại</div><div class="val" style="color:#e11d48">${fmtVND(acct.utilized_debt)}</div></div>
      <div class="ep-kpi"><div class="lbl">🟢 Khả Dụng Còn Lại</div><div class="val" style="color:#16a34a">${fmtVND(acct.available_balance)}</div></div>
      <div class="ep-kpi"><div class="lbl">✨ CB Kỳ ${latestCb.cycle_tag || "Này"}</div><div class="val" style="color:#0284c7">${fmtVND(latestCb.est_cashback || 0)}</div></div>
    `;
  } else if (acct) {
    summaryHtml += `
      <div class="ep-kpi"><div class="lbl">🏦 Số Tài Khoản</div><div class="val"><code>${acct.account_number || "—"}</code></div></div>
      <div class="ep-kpi"><div class="lbl">💰 Số Dư Riêng (Own)</div><div class="val">${fmtVND(acct.own_balance)}</div></div>
      <div class="ep-kpi"><div class="lbl">🟢 Khả Dụng Gộp</div><div class="val" style="color:#16a34a">${fmtVND(acct.available_balance)}</div></div>
      <div class="ep-kpi"><div class="lbl">🔀 Chế Độ Luồng Tiền</div><div class="val"><span class="ep-pill" style="background:#4338ca">${acct.batch_routing_mode || acct.type}</span></div></div>
    `;
  }
  summaryHtml += `</div></div>`;

  // Dynamic Backlinks Row inside Summary
  const linksParts = [];
  if (acct) {
    if (acct.parent_account_name) {
      const pObj = acctByName[String(acct.parent_account_name).toLowerCase()];
      const pWiki = pObj ? pObj.wiki_path : "accounts/banks/_INDEX";
      linksParts.push(`<span>🏦 <b>TK Gốc:</b> <a class="internal-link" data-href="${pWiki}" href="${pWiki}">${acct.parent_account_name}</a> (Tự động rút về TK gốc trước khi CK)</span>`);
    }
    if (Array.isArray(acct.child_yield_pockets) && acct.child_yield_pockets.length > 0) {
      const ypLinks = acct.child_yield_pockets.map(yp => {
        const ypObj = acctByName[String(yp).toLowerCase()];
        const ypWiki = ypObj ? ypObj.wiki_path : "accounts/yield-pockets/" + yp;
        return `<a class="internal-link" data-href="${ypWiki}" href="${ypWiki}">🌱 ${yp}</a>`;
      }).join(", ");
      linksParts.push(`<span><b>Hũ Sinh Lời Liên Kết:</b> ${ypLinks}</span>`);
    }
    if (Array.isArray(acct.linked_cards) && acct.linked_cards.length > 0) {
      const cLinks = acct.linked_cards.map(cn => {
        const cObj = acctByName[String(cn).toLowerCase()];
        const cWiki = cObj ? cObj.wiki_path : "accounts/cards/_INDEX";
        return `<a class="internal-link" data-href="${cWiki}" href="${cWiki}">💳 ${cn}</a>`;
      }).join(", ");
      linksParts.push(`<span><b>Thẻ Trích Nợ Liên Kết:</b> ${cLinks}</span>`);
    }
  }
  if (person) {
    if (person.repay_account_name) {
      const rbObj = acctByName[String(person.repay_account_name).toLowerCase()];
      const rbWiki = rbObj ? rbObj.wiki_path : "accounts/banks/_INDEX";
      linksParts.push(`<span>🏦 <b>TK Nhận Trả Nợ:</b> <a class="internal-link" data-href="${rbWiki}" href="${rbWiki}">${person.repay_account_name}</a></span>`);
    }
    if (person.sheet_url) {
      linksParts.push(`<span>📊 <a href="${person.sheet_url}" target="_blank"><b>Mở Google Sheet Đối Soát</b></a></span>`);
    }
  }
  if (linksParts.length > 0) {
    summaryHtml += `<div class="ep-links-row">${linksParts.join(" &nbsp;•&nbsp; ")}</div>`;
  }
  if (mode === "person") {
    const openDebts = (snap.debts || [])
      .filter(d => String(d.person_name || "").toLowerCase() === resolvedPersonLower && Math.round(Number(d.net_debt || 0)) > 0)
      .sort((a, b) => String(b.debt_cycle_tag || "").localeCompare(String(a.debt_cycle_tag || "")));
    if (openDebts.length > 0) {
      const targetBank = (person && person.repay_account_name) || "VPBank";
      const pName = (person && person.person_name) || targetName;
      summaryHtml += `<div class="ep-repay-strip"><span style="font-size:12px;font-weight:700;color:var(--text-muted);">💸 Repay Nhanh (về ${targetBank}):</span>`;
      for (const od of openDebts) {
        summaryHtml += `<button type="button" class="ep-repay-btn" data-person="${pName}" data-cycle="${od.debt_cycle_tag}" data-amt="${Math.round(Number(od.net_debt))}" data-bank="${targetBank}">💸 Repay ${od.debt_cycle_tag}: ${fmtVND(od.net_debt)}</button>`;
      }
      summaryHtml += `</div>`;
    }
  }
  secSummary.innerHTML = summaryHtml;
  secSummary.querySelectorAll(".ep-repay-btn").forEach(btn => {
    btn.onclick = async () => {
      const p = btn.getAttribute("data-person");
      const c = btn.getAttribute("data-cycle");
      const b = btn.getAttribute("data-bank");
      const a = btn.getAttribute("data-amt");
      const cmd = `python3 scripts/neon_cli.py repay-debt --person "${p}" --cycle "${c}"`;
      try {
        await navigator.clipboard.writeText(cmd);
        new Notice(`💸 Đã copy lệnh Repay ${c} (${fmtVND(a)} về ${b})! Dán vào Terminal hoặc Agent để thực thi.`);
      } catch (e) {
        new Notice(cmd);
      }
    };
  });
  root.appendChild(secSummary);

  // =========================================================================
  // SECTION 2: DEDICATED FILTER & SEARCH BAR
  // =========================================================================
  const state = {
    periodScope: "ALL", // "CURRENT_CYCLE" | "YEAR_<YYYY>" | "CYCLE_<YYYY-MM>" | "ALL"
    color: "ALL",
    topN: "5",          // "3" | "5" | "10" | "ALL"
    sort: "DATE_DESC",
    search: ""
  };

  const secFilter = document.createElement("div");
  secFilter.className = "ep-sec";
  secFilter.innerHTML = `<div class="ep-sec-title"><span>🎛️ 2. Bộ Lọc & Tìm Kiếm Giao Dịch (Filter & Search)</span></div>`;

  const filterGrid = document.createElement("div");
  filterGrid.className = "ep-filter-grid";

  // Search Box (Prominent)
  const searchBox = document.createElement("div");
  searchBox.className = "ep-search-box";
  searchBox.innerHTML = `<span>🔍</span>`;
  const inpSearch = document.createElement("input");
  inpSearch.type = "text";
  inpSearch.placeholder = "Tìm giao dịch: gõ ghi chú, shop, người nợ, số tiền...";
  inpSearch.oninput = (e) => { state.search = e.target.value; renderReportAndTxns(); };
  searchBox.appendChild(inpSearch);
  filterGrid.appendChild(searchBox);

  // Period Scope Selector (Current Cycle/Month vs Entire Year vs All Time vs Specific Cycle)
  const selScope = document.createElement("select");
  selScope.className = "ep-select";
  selScope.innerHTML = `
    <option value="ALL">♾️ Thời gian: Toàn bộ (${baseTxns.length} GD)</option>
    <option value="CURRENT_CYCLE">📅 Kỳ / Tháng mới nhất (${currentCycle})</option>
    ${allYears.map(y => `<option value="YEAR_${y}">🗓️ Cả năm ${y} (Entire Year)</option>`).join("")}
    <optgroup label="Chọn từng kỳ cụ thể">
      ${allCycles.map(c => `<option value="CYCLE_${c}">Kỳ ${c}</option>`).join("")}
    </optgroup>
  `;
  selScope.onchange = (e) => { state.periodScope = e.target.value; renderReportAndTxns(); };
  filterGrid.appendChild(selScope);

  // Transaction Type Color Selector
  const selColor = document.createElement("select");
  selColor.className = "ep-select";
  selColor.innerHTML = `
    <option value="ALL">🎨 Loại GD: Tất cả</option>
    <option value="in_repay">🟢 +Thu vào / Thu nợ</option>
    <option value="out_debt">🟠 🤝 Cho vay / Quẹt hộ</option>
    <option value="out_personal">🔴 💸 Chi tiêu cá nhân</option>
    <option value="pocket_transfer">🔵 🔄 Luân chuyển Nội bộ / Hũ</option>
  `;
  selColor.onchange = (e) => { state.color = e.target.value; renderReportAndTxns(); };
  filterGrid.appendChild(selColor);

  // Report Top-N Filter (Hide small items, show biggest)
  const selTopN = document.createElement("select");
  selTopN.className = "ep-select";
  selTopN.innerHTML = `
    <option value="3">📊 Report: Top 3 lớn nhất (Ẩn mục nhỏ)</option>
    <option value="5" selected>📊 Report: Top 5 lớn nhất (Ẩn mục nhỏ)</option>
    <option value="10">📊 Report: Top 10 lớn nhất</option>
    <option value="ALL">📊 Report: Hiện tất cả</option>
  `;
  selTopN.onchange = (e) => { state.topN = e.target.value; renderReportAndTxns(); };
  filterGrid.appendChild(selTopN);

  // Sort Selector
  const selSort = document.createElement("select");
  selSort.className = "ep-select";
  selSort.innerHTML = `
    <option value="DATE_DESC">↕️ Mới nhất trước</option>
    <option value="DATE_ASC">↕️ Cũ nhất trước</option>
    <option value="AMT_DESC">↕️ Số tiền: Lớn ➔ Nhỏ</option>
    <option value="AMT_ASC">↕️ Số tiền: Nhỏ ➔ Lớn</option>
  `;
  selSort.onchange = (e) => { state.sort = e.target.value; renderReportAndTxns(); };
  filterGrid.appendChild(selSort);

  // Column Visibility Toggle (Saved to localStorage)
  const ALL_COLS = [
    { key: "id", label: "ID", defaultOn: true },
    { key: "time", label: "Thời gian", defaultOn: true },
    { key: "cycle", label: "Kỳ", defaultOn: true },
    { key: "type", label: "Loại GD", defaultOn: true },
    { key: "account", label: "Tài khoản / Thẻ", defaultOn: true },
    { key: "person", label: "Người nợ", defaultOn: true },
    { key: "shop", label: "Shop / Danh mục", defaultOn: true },
    { key: "notes", label: "Ghi chú", defaultOn: true },
    { key: "amount", label: "Số tiền gốc", defaultOn: true },
    { key: "back_share", label: "Back (Share % / đ)", defaultOn: true },
    { key: "total_back", label: "Total Back", defaultOn: false },
    { key: "profit", label: "Profit (Thực nhận - Share)", defaultOn: false },
    { key: "final_price", label: "Sau CB", defaultOn: true },
  ];
  const COL_STORAGE_KEY = "ep_visible_cols_v1";
  let colVis = {};
  ALL_COLS.forEach(c => { colVis[c.key] = c.defaultOn; });
  try {
    const savedCols = localStorage.getItem(COL_STORAGE_KEY);
    if (savedCols) colVis = Object.assign(colVis, JSON.parse(savedCols));
  } catch (e) {}

  const btnCols = document.createElement("button");
  btnCols.type = "button";
  btnCols.className = "ep-select";
  btnCols.style.cursor = "pointer";
  btnCols.textContent = "⚙️ Cột hiển thị";
  filterGrid.appendChild(btnCols);

  const colPanel = document.createElement("div");
  colPanel.className = "ep-col-panel";
  colPanel.innerHTML = ALL_COLS.map(c =>
    `<label><input type="checkbox" data-col="${c.key}" ${colVis[c.key] ? "checked" : ""} /> ${c.label}</label>`
  ).join("");
  btnCols.onclick = () => { colPanel.classList.toggle("open"); };
  colPanel.querySelectorAll("input[type=checkbox]").forEach(cb => {
    cb.onchange = (e) => {
      const k = e.target.getAttribute("data-col");
      colVis[k] = e.target.checked;
      try { localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(colVis)); } catch (err) {}
      renderReportAndTxns();
    };
  });

  secFilter.appendChild(filterGrid);
  secFilter.appendChild(colPanel);
  root.appendChild(secFilter);

  // =========================================================================
  // SECTION 3: DEDICATED REPORT & TOP BREAKDOWN
  // =========================================================================
  const secReport = document.createElement("div");
  secReport.className = "ep-sec";
  root.appendChild(secReport);

  // =========================================================================
  // SECTION 4: DEDICATED TRANSACTIONS TABLE
  // =========================================================================
  const secTxns = document.createElement("div");
  secTxns.className = "ep-sec";
  root.appendChild(secTxns);

  function renderReportAndTxns() {
    let rows = baseTxns.filter(t => {
      const cTag = t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7);
      if (state.periodScope === "CURRENT_CYCLE" && cTag !== currentCycle) return false;
      if (state.periodScope.startsWith("YEAR_")) {
        const y = state.periodScope.slice(5);
        if (!String(cTag).startsWith(y) && !String(t.ngay || "").startsWith(y)) return false;
      }
      if (state.periodScope.startsWith("CYCLE_")) {
        const c = state.periodScope.slice(6);
        if (cTag !== c) return false;
      }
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

    let sumIn = 0, sumPersonalOut = 0, sumDebtOut = 0, sumInternal = 0, sumCb = 0;
    const groupMap = {};

    for (const r of rows) {
      const cls = classifyTxn(r);
      const amt = Math.abs(Number(r.amount || 0));
      if (cls.code === "in_repay") sumIn += amt;
      else if (cls.code === "out_debt") sumDebtOut += amt;
      else if (cls.code === "out_personal") sumPersonalOut += amt;
      else sumInternal += amt;
      sumCb += Number(r.computed_sum_back || 0);

      // Group outgoing/active items for Top-N Report (exclude internal pocket transfers)
      if (cls.code !== "pocket_transfer") {
        const grpKey = mode === "person"
          ? (r.shop_name || r.account_name || r.category_name || "Khác")
          : (r.person_name ? ("👤 Nợ: " + r.person_name) : (r.shop_name || r.category_name || "Chi tiêu khác"));
        if (!groupMap[grpKey]) groupMap[grpKey] = { name: grpKey, total: 0, count: 0, color: cls.bg };
        groupMap[grpKey].total += amt;
        groupMap[grpKey].count += 1;
      }
    }

    const sortedGroups = Object.values(groupMap).sort((a, b) => b.total - a.total);
    const totalGroupVolume = sortedGroups.reduce((s, g) => s + g.total, 0);
    const topLimit = state.topN === "ALL" ? sortedGroups.length : parseInt(state.topN, 10);
    const visibleGroups = sortedGroups.slice(0, topLimit);
    const hiddenGroups = sortedGroups.slice(topLimit);
    const hiddenTotal = hiddenGroups.reduce((s, g) => s + g.total, 0);
    const hiddenCount = hiddenGroups.reduce((s, g) => s + g.count, 0);

    const barsHtml = visibleGroups.map(g => {
      const pct = totalGroupVolume > 0 ? ((g.total / totalGroupVolume) * 100).toFixed(1) : "0.0";
      return `<div class="ep-bar-row">
        <div style="display:flex;justify-content:space-between;font-size:12px;">
          <span><b>${g.name}</b> <span style="color:var(--text-muted)">(${g.count} GD)</span></span>
          <span><b>${fmtVND(g.total)}</b> <span style="color:var(--text-muted)">(${pct}%)</span></span>
        </div>
        <div class="ep-bar-bg"><div class="ep-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:${g.color};"></div></div>
      </div>`;
    }).join("");

    const hiddenHtml = hiddenGroups.length > 0
      ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">➕ Đã ẩn <b>${hiddenGroups.length} nhóm nhỏ lẻ</b> (${hiddenCount} GD • Tổng ${fmtVND(hiddenTotal)}) để gọn báo cáo. Đổi <b>Report: Hiện tất cả</b> nếu muốn mở rộng.</div>`
      : "";

    secReport.innerHTML = `
      <div class="ep-sec-title">
        <span>📊 3. Báo Cáo Tổng Thu / Chi & Phân Tích Trọng Tâm (Report)</span>
        <span>Khung chọn: <b>${selScope.options[selScope.selectedIndex].text}</b></span>
      </div>
      <div class="ep-report-totals">
        <div class="ep-kpi"><div class="lbl">🟢 Tổng Thu (+In / Thu nợ)</div><div class="val" style="color:#16a34a">+${fmtVND(sumIn)}</div></div>
        <div class="ep-kpi"><div class="lbl">🔴 Tổng Chi Cá Nhân (-Out)</div><div class="val" style="color:#e11d48">-${fmtVND(sumPersonalOut)}</div></div>
        <div class="ep-kpi"><div class="lbl">🟠 Cho Vay / Quẹt Hộ (Nợ)</div><div class="val" style="color:#d97706">-${fmtVND(sumDebtOut)}</div></div>
        <div class="ep-kpi"><div class="lbl">✨ Cashback / Luân Chuyển Hũ</div><div class="val" style="color:#0284c7">CB: ${fmtVND(sumCb)}</div></div>
      </div>
      ${barsHtml || "<div style='font-size:12px;color:var(--text-muted);'>Không có dữ liệu biểu đồ cho bộ lọc này.</div>"}
      ${hiddenHtml}
    `;

    const selectedIds = new Set();
    const rowById = {};
    rows.slice(0, 150).forEach(r => { if (r.id) rowById[r.id] = r; });

    const fmtBackShare = (t) => {
      const pct = Number(t.cashback_share_percent || 0);
      const fix = Number(t.cashback_share_fixed || 0);
      const sumBack = Number(t.computed_sum_back || 0);
      if (sumBack <= 0 && pct <= 0 && fix <= 0) return "—";
      const tags = [];
      if (pct > 0) tags.push(`${pct}%`);
      if (fix > 0) tags.push(`+${fmtShort(fix)}`);
      const tagStr = tags.length ? `<span style="color:var(--text-muted);font-size:11px;">(${tags.join(" ")})</span> ` : "";
      return `${tagStr}<span style="color:#16a34a;font-weight:700;">${fmtVND(sumBack)}</span>`;
    };

    secTxns.innerHTML = `
      <div class="ep-sec-title">
        <span>🧾 4. Danh Sách Giao Dịch Chi Tiết (Transactions)</span>
        <span>Hiển thị <b>${Math.min(rows.length, 150)} / ${rows.length}</b> giao dịch khớp lọc</span>
      </div>
      <div class="ep-bulk-bar" id="ep-bulk-bar">
        <div class="ep-bulk-metrics" id="ep-bulk-metrics">✅ Đã chọn 0 giao dịch</div>
        <div style="display:flex;gap:8px;align-items:center;">
          <button type="button" class="ep-bulk-btn" id="ep-copy-ids" style="background:#2563eb;color:#ffffff;">📋 Copy IDs (Gửi Agent sửa)</button>
          <button type="button" class="ep-bulk-btn" id="ep-clear-ids" style="background:#475569;color:#ffffff;">✖️ Bỏ chọn</button>
        </div>
      </div>
      ${rows.length === 0 ? "<p style='font-size:12.5px;color:var(--text-muted);margin:0;'>Không tìm thấy giao dịch nào khớp từ khoá / bộ lọc.</p>" : `
      <div style="overflow-x:auto;">
        <table class="ep-table">
          <thead>
            <tr>
              <th style="width:28px;text-align:center;"><input type="checkbox" id="ep-check-all" title="Chọn tất cả" /></th>
              ${colVis.id ? "<th>ID</th>" : ""}
              ${colVis.time ? "<th>Thời gian</th>" : ""}
              ${colVis.cycle ? "<th>Kỳ</th>" : ""}
              ${colVis.type ? "<th>Loại GD</th>" : ""}
              ${colVis.account ? "<th>Tài khoản / Thẻ</th>" : ""}
              ${colVis.person ? "<th>Người nợ</th>" : ""}
              ${colVis.shop ? "<th>Shop / Danh mục</th>" : ""}
              ${colVis.notes ? "<th>Ghi chú chi tiết</th>" : ""}
              ${colVis.amount ? '<th class="num">Số tiền</th>' : ""}
              ${colVis.back_share ? '<th class="num">Back (Share)</th>' : ""}
              ${colVis.total_back ? '<th class="num">Total Back</th>' : ""}
              ${colVis.profit ? '<th class="num">Profit</th>' : ""}
              ${colVis.final_price ? '<th class="num">Sau CB</th>' : ""}
            </tr>
          </thead>
          <tbody>
            ${rows.slice(0, 150).map(t => {
              const cls = classifyTxn(t);
              const pObj = t.person_name ? personByName[String(t.person_name).toLowerCase()] : null;
              const pWiki = pObj ? pObj.wiki_path : null;
              const personCell = t.person_name
                ? `<a class="internal-link ep-person-link" data-href="${pWiki}" href="${pWiki}"><span class="ep-pill" style="background:#b45309;">👤 ${t.person_name}</span></a>`
                : "—";
              const aObj = t.account_name ? acctByName[String(t.account_name).toLowerCase()] : null;
              const aWiki = aObj ? aObj.wiki_path : null;
              const acctCell = aWiki
                ? `<a class="internal-link" data-href="${aWiki}" href="${aWiki}"><b>${t.account_name}</b></a>`
                : `<b>${t.account_name || "—"}</b>`;
              const shortId = t.id ? String(t.id).slice(0, 8) : "—";
              const totalBack = Number(t.total_back || 0);
              const profitVal = Number(t.profit || 0);
              return `<tr>
                <td style="text-align:center;"><input type="checkbox" class="ep-row-check" data-id="${t.id || ""}" /></td>
                ${colVis.id ? `<td style="white-space:nowrap;">${t.id ? `<button type="button" class="ep-id-btn" data-copy="${t.id}" title="Copy full ID: ${t.id}"><span>${shortId}</span><span>📋</span></button>` : "—"}</td>` : ""}
                ${colVis.time ? `<td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>` : ""}
                ${colVis.cycle ? `<td><code>${t.debt_cycle_tag || t.persisted_cycle_tag || "—"}</code></td>` : ""}
                ${colVis.type ? `<td><span class="ep-pill" style="background:${cls.bg};">${cls.badge}</span></td>` : ""}
                ${colVis.account ? `<td>${acctCell}</td>` : ""}
                ${colVis.person ? `<td>${personCell}</td>` : ""}
                ${colVis.shop ? `<td>${t.shop_name || t.category_name || "—"}</td>` : ""}
                ${colVis.notes ? `<td>${t.notes || "—"}</td>` : ""}
                ${colVis.amount ? `<td class="num" style="color:${cls.amtColor};font-weight:700;">${cls.sign}${fmtVND(t.amount)}</td>` : ""}
                ${colVis.back_share ? `<td class="num" style="white-space:nowrap;">${fmtBackShare(t)}</td>` : ""}
                ${colVis.total_back ? `<td class="num" style="color:#0284c7;font-weight:700;">${totalBack > 0 ? fmtVND(totalBack) : "—"}</td>` : ""}
                ${colVis.profit ? `<td class="num" style="color:${profitVal >= 0 ? '#16a34a' : '#e11d48'};font-weight:700;">${(totalBack > 0 || Number(t.computed_sum_back || 0) > 0) ? fmtVND(profitVal) : "—"}</td>` : ""}
                ${colVis.final_price ? `<td class="num">${fmtVND(t.final_price)}</td>` : ""}
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`}
    `;

    const bulkBar = secTxns.querySelector("#ep-bulk-bar");
    const bulkMetrics = secTxns.querySelector("#ep-bulk-metrics");
    const updateBulkUI = () => {
      if (!bulkBar || !bulkMetrics) return;
      let sumAmt = 0, sumShare = 0, sumTotalCb = 0, sumProfit = 0, sumFinal = 0;
      selectedIds.forEach(id => {
        const r = rowById[id];
        if (!r) return;
        sumAmt += Number(r.amount || 0);
        sumShare += Number(r.computed_sum_back || 0);
        sumTotalCb += Number(r.total_back || 0);
        sumProfit += Number(r.profit || 0);
        sumFinal += Number(r.final_price || 0);
      });
      bulkMetrics.innerHTML = `
        <span>✅ Đã chọn <b>${selectedIds.size}</b> GD</span>
        <span class="ep-bulk-chip">Gốc: <b>${fmtVND(sumAmt)}</b></span>
        <span class="ep-bulk-chip">Back (Share): <b>${fmtVND(sumShare)}</b></span>
        <span class="ep-bulk-chip">Total Back: <b>${fmtVND(sumTotalCb)}</b></span>
        <span class="ep-bulk-chip">Profit: <b style="color:${sumProfit >= 0 ? '#4ade80' : '#fb7185'}">${fmtVND(sumProfit)}</b></span>
        <span class="ep-bulk-chip">Sau CB: <b>${fmtVND(sumFinal)}</b></span>
      `;
      bulkBar.classList.toggle("active", selectedIds.size > 0);
    };

    const checkAll = secTxns.querySelector("#ep-check-all");
    if (checkAll) {
      checkAll.onchange = (e) => {
        const checked = e.target.checked;
        secTxns.querySelectorAll(".ep-row-check").forEach(cb => {
          cb.checked = checked;
          const id = cb.getAttribute("data-id");
          if (id) { if (checked) selectedIds.add(id); else selectedIds.delete(id); }
        });
        updateBulkUI();
      };
    }

    secTxns.querySelectorAll(".ep-row-check").forEach(cb => {
      cb.onchange = (e) => {
        const id = cb.getAttribute("data-id");
        if (!id) return;
        if (e.target.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        updateBulkUI();
      };
    });

    secTxns.querySelectorAll(".ep-id-btn").forEach(btn => {
      btn.onclick = async () => {
        const fullId = btn.getAttribute("data-copy");
        if (!fullId) return;
        try {
          await navigator.clipboard.writeText(fullId);
          new Notice(`📋 Đã copy ID: ${fullId}`);
        } catch (err) {
          new Notice(`ID: ${fullId}`);
        }
      };
    });

    const copyIdsBtn = secTxns.querySelector("#ep-copy-ids");
    if (copyIdsBtn) {
      copyIdsBtn.onclick = async () => {
        const list = Array.from(selectedIds);
        if (!list.length) return;
        const payload = `Txn IDs (${list.length}):\n` + list.join("\n");
        try {
          await navigator.clipboard.writeText(payload);
          new Notice(`📋 Đã copy ${list.length} Txn IDs vào clipboard!`);
        } catch (err) {
          new Notice(payload);
        }
      };
    }

    const clearIdsBtn = secTxns.querySelector("#ep-clear-ids");
    if (clearIdsBtn) {
      clearIdsBtn.onclick = () => {
        selectedIds.clear();
        if (checkAll) checkAll.checked = false;
        secTxns.querySelectorAll(".ep-row-check").forEach(cb => { cb.checked = false; });
        updateBulkUI();
      };
    }
  }

  renderReportAndTxns();
}
