# 🏛️ Trung Tâm Điều Hành Tài Chính Cá Nhân (Dynamic Pro Edition — Mac & iPadOS)

> 🔗 **Điều hướng nhanh:** [[dashboards/06-Accounts-Card-Grid|🗂️ Accounts Card Grid]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Chi Tiêu Cá Nhân]] • [[dashboards/05-Services-Subscriptions|🔁 Services & Cron]] • [[dashboards/07-Prompt-Parser|🪄 Prompt Parser]] • [[dashboards/09-Volunteer-Cashback|🤝 Volunteer Cashback]] • [[dashboards/10-Batch-Excel-Exports|📦 Batch Excel]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [[accounts/cards/_INDEX|💳 26 Thẻ Tín Dụng]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]]

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) ;
const fmtShort = (n) => {
  const val = Number(n || 0);
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + " tỷ";
  if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1) + " tr";
  if (abs >= 1e3) return sign + Math.round(abs / 1e3) + " k";
  return sign + Math.round(abs) ;
};

function classifyTxn(t) {
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || t.category_name === "Internal Transfer") {
    const isIn = t.type === "income";
    return { code: "pocket_transfer", badge: isIn ? "🔄 Nhận nội bộ" : "🔄 Chuyển đi", bg: isIn ? "#22c55e" : "#fb7185", amtColor: isIn ? "#4ade80" : "#fb7185", sign: isIn ? "+" : "-" };
  }
  if (t.type === "income" || t.subtype === "repayment") {
    return { code: "in_repay", badge: t.person_name ? "+Thu nợ" : "+Thu vào", bg: "#15803d", amtColor: "#16a34a", sign: "+" };
  }
  if (t.person_name || t.subtype === "lent") {
    return { code: "out_debt", badge: "🤝 Quẹt hộ", bg: "#b45309", amtColor: "#d97706", sign: "-" };
  }
  return { code: "out_personal", badge: "💸 Chi cá nhân", bg: "#be123c", amtColor: "#e11d48", sign: "-" };
}

const root = dv.el("div", "", { cls: "cc-pro-root" });
const styleEl = document.createElement("style");
styleEl.textContent = `
  .cc-pro-root { font-family: var(--font-interface); color: var(--text-normal); }
  .cc-sec { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
  .cc-sec-hdr { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); margin: 0 0 10px 0; display: flex; justify-content: space-between; align-items: center; }
  .cc-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .cc-tab { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-muted); cursor: pointer; font-weight: 600; font-size: 12.5px; }
  .cc-tab.active { background: var(--interactive-accent); color: var(--text-on-accent); border-color: var(--interactive-accent); }
  .cc-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; }
  .cc-kpi { padding: 10px 12px; border-radius: 8px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); }
  .cc-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; }
  .cc-kpi .val { font-size: 17px; font-weight: 700; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .cc-kpi .sub { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
  .cc-filter-grid { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .cc-search { flex: 1; min-width: 220px; display: flex; align-items: center; gap: 6px; background: var(--background-primary); border: 1.5px solid var(--interactive-accent); border-radius: 8px; padding: 4px 10px; }
  .cc-search input { border: none !important; background: transparent !important; width: 100%; font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; }
  .cc-select { padding: 5px 8px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; }
  .cc-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 12px; }
  .cc-bar-row { margin-bottom: 8px; }
  .cc-bar-bg { width: 100%; height: 7px; background: rgba(148,163,184,0.22); border-radius: 999px; overflow: hidden; margin-top: 3px; }
  .cc-bar-fg { height: 100%; border-radius: 999px; }
  .cc-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .cc-table th, .cc-table td { padding: 7px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; }
  .cc-table th { color: var(--text-muted); font-weight: 600; background: var(--background-primary-alt); }
  .cc-table td.num, .cc-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .cc-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; color: #ffffff !important; text-decoration: none !important; white-space: nowrap; }
  .cc-link-clean { text-decoration: none !important; }
  .cc-thumb-card { height: 26px; width: auto; object-fit: contain; vertical-align: middle; margin-right: 7px; }
  .cc-thumb-icon { height: 22px; width: 22px; object-fit: contain; vertical-align: middle; margin-right: 6px; }
`;
root.appendChild(styleEl);

let snap = null;
let ccLive = false;
const ccTok = (() => { try { return localStorage.getItem("ep_bridge_token") || ""; } catch (e) { return ""; } })();
const fetchCcLive = async (tok) => {
  const url = `https://finance-manage-ag-bridge.namnt05.workers.dev/api/full-snapshot?_t=${Date.now()}`;
  let j = null;
  try {
    const r = await fetch(url, { headers: { "X-Bridge-Token": tok } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    j = await r.json();
  } catch (fetchErr) {
    try {
      const reqFn = (typeof window !== "undefined" && window.requestUrl) || (typeof require === "function" && require("obsidian")?.requestUrl);
      if (typeof reqFn === "function") {
        const resp = await reqFn({ url, method: "GET", headers: { "X-Bridge-Token": tok } });
        if (resp.status >= 400) throw new Error(`HTTP ${resp.status}`);
        j = resp.json || JSON.parse(resp.text);
      } else {
        throw fetchErr;
      }
    } catch (e2) {
      const msg = e2?.message || fetchErr?.message || "Fetch failed";
      if (/401/.test(msg)) { try { localStorage.removeItem("ep_bridge_token"); } catch (e) {} }
      try {
        if (typeof app?.vault?.adapter?.write === "function") {
          const lp = "logs/obsidian-live.log";
          let prev = "";
          try { if (await app.vault.adapter.exists(lp)) prev = await app.vault.adapter.read(lp); } catch (e) {}
          await app.vault.adapter.write(lp, (prev + `[${new Date().toISOString()}] [command-center] ${msg} (tok_len=${String(tok || "").length})\n`).slice(-16000));
        }
      } catch (e) {}
      throw new Error(msg);
    }
  }
  if (typeof app?.vault?.adapter?.write === "function") {
    app.vault.adapter.write(SNAPSHOT_REL_PATH, JSON.stringify(j)).catch(() => {});
  }
  return j;
};
if (ccTok) {
  try {
    snap = await fetchCcLive(ccTok);
    ccLive = true;
  } catch (e) {}
}
if (!snap) {
  try {
    if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
      snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
    }
  } catch (e) {}
}

const ccLiveBar = document.createElement("div");
ccLiveBar.style.cssText = "display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-bottom:8px;";
const ccLiveBtn = document.createElement("button");
ccLiveBtn.type = "button";
ccLiveBtn.className = "cc-tab";
ccLiveBtn.style.borderColor = ccLive ? "#16a34a" : "var(--background-modifier-border)";
ccLiveBtn.style.color = ccLive ? "#16a34a" : "var(--text-normal)";
ccLiveBtn.textContent = ccLive ? "⚡ Live DB (ON)" : "🔄 Live DB";
ccLiveBtn.onclick = async () => {
  let tok = "";
  try { tok = localStorage.getItem("ep_bridge_token") || ""; } catch (e) {}
  if (!tok) {
    tok = await new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;";
      bd.innerHTML = `<div style="background:var(--background-primary);border:1px solid var(--background-modifier-border);border-radius:10px;padding:16px;width:min(400px,90vw);color:var(--text-normal);"><h4 style="margin:0 0 8px;">⚡ Kết nối Live DB</h4><p style="font-size:12px;color:var(--text-muted);margin:0 0 10px;">Nhập <code>BRIDGE_API_TOKEN</code> 1 lần duy nhất:</p><input type="password" id="cc-tok-in" placeholder="Dán BRIDGE_API_TOKEN..." style="width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-secondary);color:var(--text-normal);margin-bottom:10px;box-sizing:border-box;" /><div style="display:flex;justify-content:flex-end;gap:8px;"><button type="button" id="cc-tok-no" class="cc-tab">Huỷ</button><button type="button" id="cc-tok-ok" class="cc-tab active">Lưu & Sync</button></div></div>`;
      const done = (v) => { bd.remove(); resolve(v); };
      bd.querySelector("#cc-tok-no").onclick = () => done("");
      bd.querySelector("#cc-tok-ok").onclick = () => done((bd.querySelector("#cc-tok-in")?.value || "").trim());
      bd.querySelector("#cc-tok-in").onkeydown = (e) => { if (e.key === "Enter") done((e.target.value || "").trim()); };
      document.body.appendChild(bd);
      setTimeout(() => bd.querySelector("#cc-tok-in")?.focus(), 40);
    });
    if (!tok) return;
    try { localStorage.setItem("ep_bridge_token", tok); } catch (e) {}
  }
  ccLiveBtn.textContent = "⏳...";
  try {
    await fetchCcLive(tok);
    ccLiveBtn.style.borderColor = "#16a34a";
    ccLiveBtn.style.color = "#16a34a";
    ccLiveBtn.textContent = "⚡ Live DB (ON)";
    new Notice("⚡ Đã ghi Live DB vào Obsidian! Reload note để xem số mới.");
  } catch (err) {
    if (/HTTP 401/i.test(err.message)) { try { localStorage.removeItem("ep_bridge_token"); } catch (e) {} }
    ccLiveBtn.textContent = "🔄 Live DB";
    new Notice(`❌ Lỗi Live DB: ${err.message}`);
  }
};
ccLiveBar.appendChild(ccLiveBtn);
root.appendChild(ccLiveBar);

if (!snap) {
  root.innerHTML += "<p>⚠️ Chưa có dữ liệu Snapshot. Chạy <code>python3 scripts/neon_cli.py sync-snapshot</code>.</p>";
} else {
  const balances = snap.balances || [];
  const acctByName = {};
  for (const b of balances) acctByName[String(b.account_name || "").toLowerCase()] = b;

  const peopleByName = {};
  for (const p of (snap.people || [])) {
    peopleByName[String(p.person_name || "").toLowerCase()] = p;
    if (p.person_label) peopleByName[String(p.person_label).toLowerCase()] = p;
  }

  const allCycles = Array.from(new Set([
    ...(snap.debts || []).map(d => d.debt_cycle_tag),
    ...(snap.cashback || []).map(c => c.cycle_tag),
    ...(snap.recent_txns || []).map(t => t.debt_cycle_tag || t.persisted_cycle_tag)
  ].filter(Boolean))).sort().reverse();
  const allYears = Array.from(new Set(allCycles.map(c => c.slice(0, 4)).filter(Boolean))).sort().reverse();
  const currentCycle = allCycles[0] || new Date().toISOString().slice(0, 7);

  const allPeopleNames = Array.from(new Set((snap.debts || []).map(d => d.person_name).filter(Boolean))).sort();

  const state = {
    tab: "overview",
    periodScope: "CURRENT_CYCLE", // "CURRENT_CYCLE" | "YEAR_<YYYY>" | "ALL" | "CYCLE_<YYYY-MM>"
    person: "ALL",
    acctType: "ALL",
    acctMode: "ALL",
    colorType: "ALL",
    topN: "5",
    search: ""
  };

  function renderAcctLink(name) {
    if (!name) return "—";
    const a = acctByName[String(name).toLowerCase()];
    const wiki = a ? a.wiki_path : null;
    const img = a && a.image_url ? `<img src="${a.image_url}" class="${a.type === 'credit_card' ? 'cc-thumb-card' : 'cc-thumb-icon'}" alt="" />` : "";
    return wiki ? `<a class="internal-link" data-href="${wiki}" href="${wiki}">${img}<b>${name}</b></a>` : `${img}<b>${name}</b>`;
  }

  function renderPersonPill(name) {
    if (!name) return "—";
    const p = peopleByName[String(name).toLowerCase()];
    const wiki = p ? p.wiki_path : ("people/" + String(name).toLowerCase());
    return `<a class="internal-link cc-link-clean" data-href="${wiki}" href="${wiki}"><span class="cc-pill" style="background:#4338ca;">👤 ${name}</span></a>`;
  }

  function matchPeriod(cycleOrDate) {
    const tag = String(cycleOrDate || "").slice(0, 7);
    if (state.periodScope === "ALL") return true;
    if (state.periodScope === "CURRENT_CYCLE") return tag === currentCycle;
    if (state.periodScope.startsWith("YEAR_")) return tag.startsWith(state.periodScope.slice(5));
    if (state.periodScope.startsWith("CYCLE_")) return tag === state.periodScope.slice(6);
    return true;
  }

  const tabsBar = document.createElement("div");
  tabsBar.className = "cc-tabs";
  root.appendChild(tabsBar);

  // 4 Distinct Sections across the entire Command Center
  const secSummary = document.createElement("div");
  secSummary.className = "cc-sec";
  root.appendChild(secSummary);

  const secFilter = document.createElement("div");
  secFilter.className = "cc-sec";
  root.appendChild(secFilter);

  const secReport = document.createElement("div");
  secReport.className = "cc-sec";
  root.appendChild(secReport);

  const secDetails = document.createElement("div");
  secDetails.className = "cc-sec";
  root.appendChild(secDetails);

  const tabDefs = [
    { id: "overview", label: "🏠 1. Tổng Quan & Giao Dịch" },
    { id: "personal", label: "🍕 2. Chi Tiêu Cá Nhân (Shop/Danh Mục)" },
    { id: "accounts", label: "🏦 3. Tài Khoản & Cheat Sheet Bank" },
    { id: "debts", label: "🤝 4. Công Nợ Theo Người" },
    { id: "cards", label: "💳 5. Thẻ & Cashback Cap" }
  ];

  function renderFilterSection() {
    secFilter.innerHTML = `<div class="cc-sec-hdr"><span>🎛️ SECTION 2: Bộ Lọc & Tìm Kiếm Nhanh (Filter & Search)</span></div>`;
    const grid = document.createElement("div");
    grid.className = "cc-filter-grid";

    // Universal Search Input
    const sBox = document.createElement("div");
    sBox.className = "cc-search";
    sBox.innerHTML = `<span>🔍</span>`;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.value = state.search;
    inp.placeholder = state.tab === "accounts"
      ? "Tìm tên ngân hàng, thẻ, số tài khoản..."
      : "Tìm giao dịch, ghi chú, tên shop (Grab, Shopee...), người nợ, số tiền...";
    inp.oninput = (e) => { state.search = e.target.value; renderDynamicSections(); };
    sBox.appendChild(inp);
    grid.appendChild(sBox);

    // Time Scope Selector (Current Month/Cycle, Entire Year, All Time, Specific Cycle)
    const selPeriod = document.createElement("select");
    selPeriod.className = "cc-select";
    selPeriod.innerHTML = `
      <option value="CURRENT_CYCLE" ${state.periodScope === "CURRENT_CYCLE" ? "selected" : ""}>📅 Kỳ / Tháng Hiện Tại (${currentCycle})</option>
      ${allYears.map(y => `<option value="YEAR_${y}" ${state.periodScope === "YEAR_" + y ? "selected" : ""}>🗓️ Cả Năm ${y} (Entire Year)</option>`).join("")}
      <option value="ALL" ${state.periodScope === "ALL" ? "selected" : ""}>♾️ Toàn Bộ Lịch Sử (All Time)</option>
      <optgroup label="Chọn từng kỳ cụ thể">
        ${allCycles.map(c => `<option value="CYCLE_${c}" ${state.periodScope === "CYCLE_" + c ? "selected" : ""}>Kỳ ${c}</option>`).join("")}
      </optgroup>
    `;
    selPeriod.onchange = (e) => { state.periodScope = e.target.value; renderDynamicSections(); };
    grid.appendChild(selPeriod);

    // Top-N Report Filter
    const selTop = document.createElement("select");
    selTop.className = "cc-select";
    selTop.innerHTML = `
      <option value="3" ${state.topN === "3" ? "selected" : ""}>📊 Report: Top 3 Lớn Nhất (Ẩn mục nhỏ)</option>
      <option value="5" ${state.topN === "5" ? "selected" : ""}>📊 Report: Top 5 Lớn Nhất (Ẩn mục nhỏ)</option>
      <option value="10" ${state.topN === "10" ? "selected" : ""}>📊 Report: Top 10 Lớn Nhất</option>
      <option value="ALL" ${state.topN === "ALL" ? "selected" : ""}>📊 Report: Hiện Tất Cả</option>
    `;
    selTop.onchange = (e) => { state.topN = e.target.value; renderDynamicSections(); };
    grid.appendChild(selTop);

    if (["overview", "debts"].includes(state.tab)) {
      const selP = document.createElement("select");
      selP.className = "cc-select";
      selP.innerHTML = `<option value="ALL">👤 Người nợ: Tất cả (${allPeopleNames.length})</option>` +
        allPeopleNames.map(p => `<option value="${p}" ${state.person === p ? "selected" : ""}>👤 ${p}</option>`).join("");
      selP.onchange = (e) => { state.person = e.target.value; renderDynamicSections(); };
      grid.appendChild(selP);
    }

    if (state.tab === "overview") {
      const selCol = document.createElement("select");
      selCol.className = "cc-select";
      selCol.innerHTML = `
        <option value="ALL" ${state.colorType === "ALL" ? "selected" : ""}>🎨 Màu GD: Tất cả</option>
        <option value="in_repay" ${state.colorType === "in_repay" ? "selected" : ""}>🟢 +Thu nợ</option>
        <option value="out_debt" ${state.colorType === "out_debt" ? "selected" : ""}>🟠 🤝 Quẹt hộ</option>
        <option value="out_personal" ${state.colorType === "out_personal" ? "selected" : ""}>🔴 💸 Chi tiêu</option>
        <option value="pocket_transfer" ${state.colorType === "pocket_transfer" ? "selected" : ""}>🔵 🔄 Nội bộ</option>
      `;
      selCol.onchange = (e) => { state.colorType = e.target.value; renderDynamicSections(); };
      grid.appendChild(selCol);
    }

    if (state.tab === "accounts") {
      const selT = document.createElement("select");
      selT.className = "cc-select";
      selT.innerHTML = `
        <option value="ALL" ${state.acctType === "ALL" ? "selected" : ""}>🏦 Loại TK: Tất cả</option>
        <option value="bank" ${state.acctType === "bank" ? "selected" : ""}>🏦 Ngân hàng & Hũ sinh lời</option>
        <option value="credit_card" ${state.acctType === "credit_card" ? "selected" : ""}>💳 Thẻ tín dụng</option>
        <option value="invest" ${state.acctType === "invest" ? "selected" : ""}>📈 Tiết kiệm & Đầu tư</option>
      `;
      selT.onchange = (e) => { state.acctType = e.target.value; renderDynamicSections(); };
      grid.appendChild(selT);

      const selM = document.createElement("select");
      selM.className = "cc-select";
      selM.innerHTML = `
        <option value="ALL" ${state.acctMode === "ALL" ? "selected" : ""}>🔀 Chế độ: Tất cả</option>
        <option value="YIELD_POCKET" ${state.acctMode === "YIELD_POCKET" ? "selected" : ""}>🌱 Hũ Sinh Lời & TK Gốc</option>
        <option value="LINKED_BANK_WAIT_DEBIT" ${state.acctMode === "LINKED_BANK_WAIT_DEBIT" ? "selected" : ""}>⏳ Chờ trích nợ tự động</option>
        <option value="SOURCE_BATCH_BANK" ${state.acctMode === "SOURCE_BATCH_BANK" ? "selected" : ""}>📦 Ngân hàng nguồn Batch</option>
      `;
      selM.onchange = (e) => { state.acctMode = e.target.value; renderDynamicSections(); };
      grid.appendChild(selM);
    }

    secFilter.appendChild(grid);
  }

  function renderTopNBars(items, totalRef) {
    const sorted = items.slice().sort((a, b) => b.val - a.val);
    const limit = state.topN === "ALL" ? sorted.length : parseInt(state.topN, 10);
    const shown = sorted.slice(0, limit);
    const hidden = sorted.slice(limit);
    const hiddenSum = hidden.reduce((s, x) => s + x.val, 0);
    const base = Math.max(totalRef, sorted.reduce((s, x) => s + x.val, 0), 1);

    let html = shown.map(item => {
      const pct = ((item.val / base) * 100).toFixed(1);
      return `<div class="cc-bar-row">
        <div style="display:flex;justify-content:space-between;font-size:12px;">
          <span>${item.labelHtml} <span style="color:var(--text-muted)">(${item.sub || ""})</span></span>
          <span><b>${fmtVND(item.val)}</b> <span style="color:var(--text-muted)">(${pct}%)</span></span>
        </div>
        <div class="cc-bar-bg"><div class="cc-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:${item.color || '#0284c7'};"></div></div>
      </div>`;
    }).join("");

    if (hidden.length > 0) {
      html += `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">➕ Đã ẩn <b>${hidden.length} mục nhỏ</b> (Tổng ${fmtVND(hiddenSum)}) để gọn báo cáo.</div>`;
    }
    return html || "<div style='font-size:12px;color:var(--text-muted);'>Không có dữ liệu trong kỳ đang chọn.</div>";
  }

  function renderDynamicSections() {
    tabsBar.innerHTML = "";
    for (const t of tabDefs) {
      const btn = document.createElement("button");
      btn.className = "cc-tab" + (state.tab === t.id ? " active" : "");
      btn.textContent = t.label;
      btn.onclick = () => { state.tab = t.id; renderFilterSection(); renderDynamicSections(); };
      tabsBar.appendChild(btn);
    }

    // Filter Transactions by Period, Person, Color, Search
    const txnsPeriod = (snap.recent_txns || []).filter(t => {
      const cTag = t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7);
      if (!matchPeriod(cTag)) return false;
      if (state.person !== "ALL" && t.person_name !== state.person) return false;
      if (state.colorType !== "ALL" && classifyTxn(t).code !== state.colorType) return false;
      if (state.search.trim() !== "" && state.tab !== "accounts") {
        const q = state.search.toLowerCase().trim();
        const hay = `${t.notes || ""} ${t.shop_name || ""} ${t.category_name || ""} ${t.person_name || ""} ${t.account_name || ""} ${t.amount || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    let sumIn = 0, sumPersonalOut = 0, sumDebtOut = 0, sumCb = 0;
    for (const t of txnsPeriod) {
      const c = classifyTxn(t);
      const amt = Math.abs(Number(t.amount || 0));
      if (c.code === "in_repay") sumIn += amt;
      else if (c.code === "out_personal") sumPersonalOut += amt;
      else if (c.code === "out_debt") sumDebtOut += amt;
      sumCb += Number(t.computed_sum_back || 0);
    }

    // Filter Debts by Period & Person
    const debtsFiltered = (snap.debts || []).filter(d =>
      matchPeriod(d.debt_cycle_tag) &&
      (state.person === "ALL" || d.person_name === state.person) &&
      Number(d.net_debt || 0) !== 0
    );
    const byPerson = {};
    for (const d of debtsFiltered) {
      const p = d.person_name || "Khác";
      if (!byPerson[p]) byPerson[p] = { person_name: p, total_final_price: 0, total_repaid: 0, net_debt: 0, txn_count: 0, cycles: new Set() };
      byPerson[p].total_final_price += Number(d.total_final_price || 0);
      byPerson[p].total_repaid += Number(d.total_repaid || 0);
      byPerson[p].net_debt += Number(d.net_debt || 0);
      byPerson[p].txn_count += Number(d.txn_count || 0);
      if (d.debt_cycle_tag) byPerson[p].cycles.add(d.debt_cycle_tag);
    }
    const peopleList = Object.values(byPerson).sort((a, b) => b.net_debt - a.net_debt);

    // Filter Cards by Period
    const cardsFiltered = (snap.cashback || []).filter(c => matchPeriod(c.cycle_tag) && Number(c.spent_amount || 0) > 0);

    // Global Liquid Balance (Dynamic from is_yield_pocket)
    const bankAccts = balances.filter(b => ["bank", "savings", "ewallet"].includes(b.type));
    const totalLiquid = bankAccts.filter(b => !b.is_yield_pocket).reduce((s, b) => s + Number(b.available_balance || 0), 0);
    const totalYield = bankAccts.filter(b => b.is_yield_pocket).reduce((s, b) => s + Number(b.own_balance || 0), 0);
    const totalDebtReceivable = peopleList.reduce((s, p) => s + p.net_debt, 0);

    // =======================================================================
    // SECTION 1: CLEAN SUMMARY
    // =======================================================================
    secSummary.innerHTML = `
      <div class="cc-sec-hdr">
        <span>📌 SECTION 1: Tóm Tắt Chỉ Số Cốt Lõi (Summary)</span>
        <span style="font-weight:500;">Cập nhật: ${(snap.updated_at || "").slice(0, 16).replace("T", " ")} UTC</span>
      </div>
      <div class="cc-kpis">
        <div class="cc-kpi">
          <div class="lbl">💰 Tổng Thanh Khoản Bank</div>
          <div class="val" style="color:#16a34a">${fmtVND(totalLiquid)}</div>
          <div class="sub">Trong Hũ Sinh Lời: <b>${fmtVND(totalYield)}</b></div>
        </div>
        <div class="cc-kpi">
          <div class="lbl">🟢 Tổng Thu (Theo Bộ Lọc)</div>
          <div class="val" style="color:#16a34a">+${fmtVND(sumIn)}</div>
          <div class="sub">Thu nhập & Thu nợ trong kỳ</div>
        </div>
        <div class="cc-kpi">
          <div class="lbl">🔴 Chi Tiêu Cá Nhân Thực Thụ</div>
          <div class="val" style="color:#e11d48">-${fmtVND(sumPersonalOut)}</div>
          <div class="sub">Cashback thu về: <b>${fmtVND(sumCb)}</b></div>
        </div>
        <div class="cc-kpi">
          <div class="lbl">🟠 Công Nợ Phải Thu (Theo Lọc)</div>
          <div class="val" style="color:#d97706">${fmtVND(totalDebtReceivable)}</div>
          <div class="sub">${peopleList.length} người còn dư nợ</div>
        </div>
      </div>
    `;

    // =======================================================================
    // SECTION 3 & 4: REPORT (TOP N) + DEDICATED TABLE PER TAB
    // =======================================================================
    if (state.tab === "overview") {
      const debtItems = peopleList.map(p => ({
        labelHtml: renderPersonPill(p.person_name),
        sub: `${p.txn_count} GD • ${Array.from(p.cycles).join(", ")}`,
        val: p.net_debt,
        color: "#b45309"
      }));
      const flowItems = [
        { labelHtml: "<b>🟢 Tổng Thu (+In)</b>", sub: "Dòng tiền vào", val: sumIn, color: "#15803d" },
        { labelHtml: "<b>🟠 Quẹt hộ (Nợ)</b>", sub: "Sẽ thu hồi", val: sumDebtOut, color: "#b45309" },
        { labelHtml: "<b>🔴 Chi tiêu cá nhân (Personal Out)</b>", sub: "Chi thực thụ", val: sumPersonalOut, color: "#be123c" }
      ];

      secReport.innerHTML = `
        <div class="cc-sec-hdr"><span>📊 SECTION 3: Báo Cáo Dòng Tiền & Top Người Nợ (Ẩn Mục Nhỏ Lẻ)</span></div>
        <div class="cc-grid-2">
          <div><div style="font-size:12px;font-weight:700;margin-bottom:8px;">1. Cân Đối Thu / Chi / Cho Vay</div>${renderTopNBars(flowItems, Math.max(sumIn, sumDebtOut, sumPersonalOut, 1))}</div>
          <div><div style="font-size:12px;font-weight:700;margin-bottom:8px;">2. Top Công Nợ Cần Thu (Click Tên Mở Chi Tiết)</div>${renderTopNBars(debtItems, totalDebtReceivable)}</div>
        </div>
      `;

      secDetails.innerHTML = `
        <div class="cc-sec-hdr"><span>🧾 SECTION 4: Sổ Cái Giao Dịch (${txnsPeriod.length} GD Khớp Bộ Lọc)</span></div>
        <div style="overflow-x:auto;">
          <table class="cc-table">
            <thead><tr><th>Thời gian</th><th>Kỳ</th><th>Phân loại</th><th>Tài khoản / Thẻ</th><th>Người nợ</th><th>Shop / Danh mục</th><th>Nội dung</th><th class="num">Số tiền</th></tr></thead>
            <tbody>
              ${txnsPeriod.slice(0, 100).map(t => {
                const cls = classifyTxn(t);
                return `<tr>
                  <td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                  <td><code>${t.debt_cycle_tag || t.persisted_cycle_tag || "—"}</code></td>
                  <td><span class="cc-pill" style="background:${cls.bg};">${cls.badge}</span></td>
                  <td>${renderAcctLink(t.account_name)}</td>
                  <td>${renderPersonPill(t.person_name)}</td>
                  <td>${t.shop_name || t.category_name || "—"}</td>
                  <td>${t.notes || "—"}</td>
                  <td class="num" style="color:${cls.amtColor};font-weight:700;">${cls.sign}${fmtVND(t.amount)}</td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    if (state.tab === "personal") {
      const personalTxns = txnsPeriod.filter(t => classifyTxn(t).code === "out_personal" && !["Credit Pay", "Create Initial", "Create Initial (Income)"].includes(t.category_name || ""));
      const totalPersonal = personalTxns.reduce((s, t) => s + Number(t.amount || 0), 0);

      const byCat = {}, byShop = {};
      for (const t of personalTxns) {
        const cat = t.category_name || "Chưa phân loại";
        const shop = t.shop_name || t.category_name || (t.notes ? t.notes.slice(0, 24) : "Khác");
        if (!byCat[cat]) byCat[cat] = { labelHtml: `<b>📂 ${cat}</b>`, val: 0, count: 0, color: "#0369a1" };
        byCat[cat].val += Number(t.amount || 0);
        byCat[cat].count += 1;
        byCat[cat].sub = `${byCat[cat].count} đơn`;

        if (!byShop[shop]) byShop[shop] = { labelHtml: `<b>🛍️ ${shop}</b>`, val: 0, count: 0, color: "#be123c" };
        byShop[shop].val += Number(t.amount || 0);
        byShop[shop].count += 1;
        byShop[shop].sub = `${byShop[shop].count} đơn`;
      }

      secReport.innerHTML = `
        <div class="cc-sec-hdr"><span>📊 SECTION 3: Báo Cáo Top Danh Mục & Dịch Vụ Chi Tiêu Cá Nhân Nhiều Nhất</span><span>Tổng chi cá nhân: <b>${fmtVND(totalPersonal)}</b></span></div>
        <div class="cc-grid-2">
          <div><div style="font-size:12px;font-weight:700;margin-bottom:8px;">Top Danh Mục Chi Nhiều Nhất</div>${renderTopNBars(Object.values(byCat), totalPersonal)}</div>
          <div><div style="font-size:12px;font-weight:700;margin-bottom:8px;">Top Shop / Dịch Vụ Chi Nhiều Nhất</div>${renderTopNBars(Object.values(byShop), totalPersonal)}</div>
        </div>
      `;

      secDetails.innerHTML = `
        <div class="cc-sec-hdr"><span>🧾 SECTION 4: Giao Dịch Chi Tiêu Cá Nhân Thực Thụ (${personalTxns.length} đơn)</span></div>
        <div style="overflow-x:auto;">
          <table class="cc-table">
            <thead><tr><th>Thời gian</th><th>Danh mục</th><th>Shop</th><th>Tài khoản / Thẻ</th><th>Nội dung</th><th class="num">Số tiền</th><th class="num">% Tổng</th></tr></thead>
            <tbody>
              ${personalTxns.slice(0, 100).map(t => {
                const pct = totalPersonal > 0 ? ((Number(t.amount || 0) / totalPersonal) * 100).toFixed(1) : "0.0";
                return `<tr>
                  <td style="font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                  <td><code>${t.category_name || "—"}</code></td>
                  <td><b>${t.shop_name || "—"}</b></td>
                  <td>${renderAcctLink(t.account_name)}</td>
                  <td>${t.notes || "—"}</td>
                  <td class="num" style="color:#e11d48;font-weight:700;">-${fmtVND(t.amount)}</td>
                  <td class="num">${pct}%</td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    if (state.tab === "accounts") {
      const acctFiltered = balances.filter(b => {
        if (state.acctType === "bank" && !["bank", "savings"].includes(b.type)) return false;
        if (state.acctType === "credit_card" && b.type !== "credit_card") return false;
        if (state.acctType === "invest" && !["savings", "investment", "invest"].includes(b.type)) return false;
        if (state.acctMode === "YIELD_POCKET" && !(b.is_yield_pocket || (b.child_yield_pockets && b.child_yield_pockets.length > 0))) return false;
        if (state.acctMode === "LINKED_BANK_WAIT_DEBIT" && b.batch_routing_mode !== "LINKED_BANK_WAIT_DEBIT") return false;
        if (state.acctMode === "SOURCE_BATCH_BANK" && b.batch_routing_mode !== "SOURCE_BATCH_BANK") return false;
        if (state.search.trim() !== "") {
          const q = state.search.toLowerCase().trim();
          const hay = `${b.account_name} ${b.account_number || ""} ${b.batch_routing_mode || ""} ${(b.linked_cards || []).join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const topBanks = acctFiltered.filter(b => b.type === "bank" && !b.is_yield_pocket && Number(b.available_balance || 0) > 0).map(b => ({
        labelHtml: renderAcctLink(b.account_name),
        sub: b.account_number || "Bank",
        val: Number(b.available_balance || 0),
        color: "#15803d"
      }));

      secReport.innerHTML = `
        <div class="cc-sec-hdr"><span>📊 SECTION 3: Phân Bổ Thanh Khoản Lớn Nhất Theo Ngân Hàng</span></div>
        ${renderTopNBars(topBanks, totalLiquid)}
      `;

      secDetails.innerHTML = `
        <div class="cc-sec-hdr"><span>🏦 SECTION 4: Bảng Tài Khoản & Cheat Sheet Định Tuyến (${acctFiltered.length} TK)</span></div>
        <div style="overflow-x:auto;">
          <table class="cc-table">
            <thead><tr><th>Tài khoản / Thẻ (Click mở Sổ Cái)</th><th>Số TK / Chu kỳ</th><th>Hũ Sinh Lời / TK Gốc</th><th>Thẻ Liên Kết</th><th>Chế Độ Batch</th><th class="num">Số dư riêng</th><th class="num">Khả dụng</th></tr></thead>
            <tbody>
              ${acctFiltered.map(a => {
                let pocketCell = "—";
                if (a.is_yield_pocket && a.parent_account_name) {
                  pocketCell = `⚠️ Rút về ${renderAcctLink(a.parent_account_name)}`;
                } else if (Array.isArray(a.child_yield_pockets) && a.child_yield_pockets.length > 0) {
                  pocketCell = a.child_yield_pockets.map(yp => renderAcctLink(yp)).join(", ");
                }
                const cardsCell = Array.isArray(a.linked_cards) && a.linked_cards.length > 0
                  ? a.linked_cards.map(cn => renderAcctLink(cn)).join(", ")
                  : "—";
                const numOrCycle = a.type === "credit_card"
                  ? `SK ${a.billing_day ?? "—"} • Hạn ${a.payment_due_day ?? "—"}`
                  : `<code>${a.account_number || "—"}</code>`;
                return `<tr>
                  <td>${renderAcctLink(a.account_name)}</td>
                  <td>${numOrCycle}</td>
                  <td>${pocketCell}</td>
                  <td>${cardsCell}</td>
                  <td><span class="cc-pill" style="background:#4338ca;">${a.batch_routing_mode}</span></td>
                  <td class="num">${fmtVND(a.own_balance)}</td>
                  <td class="num"><b style="color:#16a34a">${fmtVND(a.available_balance)}</b></td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    if (state.tab === "debts") {
      const debtBars = peopleList.map(p => ({
        labelHtml: renderPersonPill(p.person_name),
        sub: `Đã trả: ${fmtShort(p.total_repaid)}`,
        val: p.net_debt,
        color: "#b45309"
      }));

      secReport.innerHTML = `
        <div class="cc-sec-hdr"><span>📊 SECTION 3: Top Công Nợ Theo Người (Click Badge Mở Trang Chi Tiết)</span></div>
        ${renderTopNBars(debtBars, totalDebtReceivable)}
      `;

      secDetails.innerHTML = `
        <div class="cc-sec-hdr"><span>🤝 SECTION 4: Bảng Công Nợ Theo Kỳ (${debtsFiltered.length} dòng)</span></div>
        <div style="overflow-x:auto;">
          <table class="cc-table">
            <thead><tr><th>Người nợ (Click mở Sổ Cái)</th><th>Kỳ</th><th class="num">Số GD</th><th class="num">Tổng gốc</th><th class="num">Phải thu</th><th class="num">Đã trả</th><th class="num">Còn nợ ròng</th></tr></thead>
            <tbody>
              ${debtsFiltered.map(d => `
                <tr>
                  <td>${renderPersonPill(d.person_name)}</td>
                  <td><code>${d.debt_cycle_tag}</code></td>
                  <td class="num">${d.txn_count}</td>
                  <td class="num">${fmtVND(d.total_original)}</td>
                  <td class="num">${fmtVND(d.total_final_price)}</td>
                  <td class="num" style="color:#16a34a">${fmtVND(d.total_repaid)}</td>
                  <td class="num"><b style="color:#d97706">${fmtVND(d.net_debt)}</b></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    if (state.tab === "cards") {
      const cardSpendBars = cardsFiltered.map(c => ({
        labelHtml: renderAcctLink(c.account_name),
        sub: `Kỳ ${c.cycle_tag} • CB: ${fmtShort(c.est_cashback)}`,
        val: Number(c.spent_amount || 0),
        color: "#0369a1"
      }));
      const totalCardSpend = cardsFiltered.reduce((s, c) => s + Number(c.spent_amount || 0), 0);

      secReport.innerHTML = `
        <div class="cc-sec-hdr"><span>📊 SECTION 3: Top Thẻ Chi Tiêu Nhiều Nhất Trong Kỳ</span><span>Tổng chi thẻ: <b>${fmtVND(totalCardSpend)}</b></span></div>
        ${renderTopNBars(cardSpendBars, totalCardSpend)}
      `;

      secDetails.innerHTML = `
        <div class="cc-sec-hdr"><span>💳 SECTION 4: Bảng Theo Dõi Min-Spend & Cashback Cap (${cardsFiltered.length} thẻ)</span></div>
        <div style="overflow-x:auto;">
          <table class="cc-table">
            <thead><tr><th>Thẻ Tín Dụng</th><th>Kỳ SK</th><th class="num">Đã chi tiêu</th><th>Min-Spend</th><th class="num">CB Ước tính</th><th class="num">Cap còn lại</th><th class="num">Lời ròng</th></tr></thead>
            <tbody>
              ${cardsFiltered.map(c => `
                <tr>
                  <td>${renderAcctLink(c.account_name)}</td>
                  <td><code>${c.cycle_tag}</code></td>
                  <td class="num">${fmtVND(c.spent_amount)}</td>
                  <td>${c.is_min_spend_met
                    ? '<span class="cc-pill" style="background:#15803d;">✅ Đạt chuẩn</span>'
                    : '<span class="cc-pill" style="background:#b45309;">⏳ Thiếu ' + fmtShort(c.min_spend_needed) + '</span>'}</td>
                  <td class="num">${fmtVND(c.est_cashback)}</td>
                  <td class="num">${c.remaining_cb_cap !== null ? fmtVND(c.remaining_cb_cap) : "∞"}</td>
                  <td class="num"><b style="color:#16a34a">${fmtVND(c.net_vol_profit)}</b></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `;
    }
  }

  renderFilterSection();
  renderDynamicSections();
}
```
