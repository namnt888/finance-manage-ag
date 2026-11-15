# 🏛️ Trung Tâm Điều Hành Tài Chính Cá Nhân (Pro Edition — Mac & iPadOS)

> **Kiến trúc Dual-Mode (Zero-Plugin Charts + Thumbnail Images + iPadOS Ready):**
> - **Hiển thị Hình Thẻ & Avatar (`image_url`):** Giữ nguyên tỷ lệ gốc (original aspect ratio, không bo góc/crop đối với thẻ tín dụng).
> - **Click Xem Chi Tiết Giao Dịch Ở Mọi Nơi:** Bấm vào tên **Ngân hàng**, **Thẻ tín dụng**, **Hũ Sinh Lời** hoặc **Người nợ (`👤 Tuấn`, `👤 Lâm`, `👤 Ashley`...)** để mở trang chi tiết có sẵn bảng lọc/tìm kiếm/sắp xếp giao dịch.
> - 🔗 **Đi tới nhanh:** [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân (Grab/Shop)]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank & Batch]] • [[accounts/cards/_INDEX|💳 26 Thẻ Tín Dụng]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]]

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";

const YIELD_POCKET_META = {
  "Vpbank Premier": { parent: "VPBank", mode: "YIELD_POCKET" },
  "MSB Saving": { parent: "MSB", mode: "YIELD_POCKET" },
  "Shinhan Premier": { parent: "Shinhan", mode: "YIELD_POCKET" }
};

const BANK_BATCH_META = {
  "VPBank": { pocket: "Vpbank Premier", mode: "LINKED_BANK_WAIT_DEBIT", cards: "VPBank Diamond World, Vpbank Lady, StepUP, Shopee, Z JCB" },
  "Shinhan": { pocket: "Shinhan Premier", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Shinhan Supreme, Shinhan Cashback 365" },
  "MSB": { pocket: "MSB Saving", mode: "LINKED_BANK_WAIT_DEBIT", cards: "MSB Online - Rei, MSB mDigi - Rei" },
  "MSB Mom": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "MSB Online - Mom, MSB mDigi - Mom" },
  "VIB": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Vib Max, VIB Super Card, VIB Travel Elite, VIB Online 2in1" },
  "VIB mom": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "VIB Online 2in1 - Mom" },
  "MBB Bank": { pocket: "—", mode: "SOURCE_BATCH_BANK", cards: "Mbb JCB Ultimate, Mbb JCB Platinum" },
  "Techcombank": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Techcombank Spark" },
  "Techcombank - Nam": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Techcombank Everyday #Rei" },
  "Techcombank - Mom": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Techcombank Everyday Mom" },
  "Sacombank": { pocket: "—", mode: "DIRECT_CARD_PAY", cards: "Sacombank Cashback, Sacombank O2" },
  "TPBank": { pocket: "—", mode: "DIRECT_CARD_PAY", cards: "TPBank EVO Visa" },
  "Vcb Salad": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "VCB Visa Signature" }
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

function getAccountWikiLink(name, type) {
  if (!name) return null;
  if (YIELD_POCKET_META[name]) return "accounts/yield-pockets/" + slugify(name);
  if (type === "credit_card") return "accounts/cards/" + slugify(name);
  if (type === "bank" || type === "savings") return "accounts/banks/" + slugify(name);
  return "accounts/banks/" + slugify(name);
}

function getPersonWikiLink(name) {
  if (!name) return null;
  return "people/" + slugify(name);
}

const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";
const fmtShortVND = (n) => {
  const val = Number(n || 0);
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + " tỷ";
  if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1) + " tr";
  if (abs >= 1e3) return sign + Math.round(abs / 1e3) + " k";
  return sign + Math.round(abs) + " đ";
};

async function loadSnapshotFromVault() {
  try {
    const adapter = app.vault.adapter;
    if (await adapter.exists(SNAPSHOT_REL_PATH)) {
      const raw = await adapter.read(SNAPSHOT_REL_PATH);
      return { source: "Vault Snapshot (Mac & iPad Ready)", data: JSON.parse(raw) };
    }
  } catch (e) {}
  return null;
}

function classifyTxn(t) {
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || t.category_name === "Internal Transfer") {
    return {
      code: "pocket_transfer",
      badge: "🔵 🔄 LUÂN CHUYỂN HŨ / NỘI BỘ",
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

const BRAND_RULES = [
  { key: "Grab (Di chuyển / GrabFood)", rx: /grab/i, color: "#22c55e" },
  { key: "Shopee / ShopeePay", rx: /shopee/i, color: "#f97316" },
  { key: "Lazada / Tiktok Shop", rx: /lazada|tiktok/i, color: "#ec4899" },
  { key: "Vật tư & Xây dựng (Materials / Construction)", rx: /material|construction|vật tư|xây dựng|sơn|gạch/i, color: "#6366f1" },
  { key: "Mua Vàng & Tích sản (Gold / Saving)", rx: /gold|vàng|saving|tiết kiệm/i, color: "#eab308" },
  { key: "Golf & Thể thao / Giải trí", rx: /golf|sport|gym|movie|netflix/i, color: "#14b8a6" },
  { key: "Thuê nhà / Điện / Nước / Viễn thông", rx: /rent|thuê|điện|nước|internet|viettel|fpt/i, color: "#38bdf8" }
];

function detectPersonalBrand(t) {
  const hay = `${t.shop_name || ""} ${t.notes || ""} ${t.category_name || ""}`;
  for (const r of BRAND_RULES) {
    if (r.rx.test(hay)) return { name: r.key, color: r.color };
  }
  if (t.shop_name && t.shop_name.trim() !== "") return { name: "🛍️ " + t.shop_name.trim(), color: "#94a3b8" };
  if (t.category_name && t.category_name.trim() !== "") return { name: "📂 " + t.category_name.trim(), color: "#64748b" };
  return { name: "📦 Chi tiêu cá nhân khác", color: "#475569" };
}

const root = dv.el("div", "", { cls: "finance-pro-root" });
const styleEl = document.createElement("style");
styleEl.textContent = `
  .finance-pro-root { font-family: var(--font-interface); color: var(--text-normal); }
  .f-topbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 10px 14px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 12px; }
  .f-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
  .f-tab-btn { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-muted); cursor: pointer; font-weight: 600; font-size: 12.5px; }
  .f-tab-btn.active { background: var(--interactive-accent); color: var(--text-on-accent); border-color: var(--interactive-accent); }
  .f-filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 14px; background: var(--background-secondary-alt); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 12px; }
  .f-filters label { font-size: 12px; color: var(--text-muted); font-weight: 600; display: flex; align-items: center; gap: 6px; }
  .f-select, .f-input { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12.5px; }
  .f-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .f-kpi { padding: 12px 14px; border-radius: 10px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); }
  .f-kpi .k-title { font-size: 11.5px; color: var(--text-muted); text-transform: uppercase; }
  .f-kpi .k-val { font-size: 18px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .f-kpi .k-sub { font-size: 11px; color: var(--text-muted); margin-top: 3px; }
  .f-card-box { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 14px; overflow-x: auto; }
  .f-card-box h3 { margin: 0 0 10px 0; font-size: 14.5px; display: flex; justify-content: space-between; align-items: center; }
  .f-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .f-table th, .f-table td { padding: 7px 9px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; }
  .f-table th { color: var(--text-muted); font-weight: 600; background: var(--background-primary-alt); }
  .f-table td.num, .f-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .f-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .f-bar-wrap { width: 100%; height: 8px; background: rgba(148,163,184,0.2); border-radius: 999px; overflow: hidden; margin-top: 4px; }
  .f-bar-fill { height: 100%; border-radius: 999px; }
  .f-chart-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; margin-bottom: 14px; }
  .f-thumb-card { height: 28px; width: auto; object-fit: contain; vertical-align: middle; margin-right: 8px; }
  .f-thumb-icon { height: 24px; width: 24px; object-fit: contain; vertical-align: middle; margin-right: 8px; }
`;
root.appendChild(styleEl);

let loaded = await loadSnapshotFromVault();
if (!loaded || !loaded.data) {
  root.innerHTML += "<p>⚠️ Không tìm thấy dữ liệu. Hãy chạy <code>python3 scripts/neon_cli.py sync-snapshot</code>.</p>";
} else {
  let currentSource = loaded.source;
  let snap = loaded.data;

  const acctImgMap = {};
  const acctTypeMap = {};
  for (const b of (snap.balances || [])) {
    if (b.image_url) acctImgMap[b.account_name] = b.image_url;
    acctTypeMap[b.account_name] = b.type;
  }
  const personImgMap = {};
  for (const p of (snap.people || [])) {
    if (p.image_url) personImgMap[p.person_name] = p.image_url;
  }

  const allCycles = Array.from(new Set([
    ...(snap.debts || []).map(d => d.debt_cycle_tag),
    ...(snap.cashback || []).map(c => c.cycle_tag),
    ...(snap.recent_txns || []).map(t => t.debt_cycle_tag || t.persisted_cycle_tag)
  ].filter(Boolean))).sort().reverse();

  const allPeople = Array.from(new Set(
    (snap.debts || []).map(d => d.person_name).filter(Boolean)
  )).sort();

  const state = {
    tab: "overview",
    cycle: "ALL",
    person: "ALL",
    acctType: "ALL",
    acctGroup: "ALL",
    acctSearch: "",
    txnColorFilter: "ALL",
    txnSearch: "",
    personalKeyword: ""
  };

  const topbar = document.createElement("div");
  topbar.className = "f-topbar";
  const tabsWrap = document.createElement("div");
  tabsWrap.className = "f-tabs";

  const tabDefs = [
    { id: "overview", label: "🏠 Tổng Quan & Biểu Đồ" },
    { id: "personal", label: "🍕 Chi Tiêu Cá Nhân (Grab/Shop)" },
    { id: "accounts", label: "🏦 Tài Khoản & Cheat Sheet Bank" },
    { id: "debts", label: "🤝 Công Nợ (Click Xem Từng Người)" },
    { id: "cards", label: "💳 Thẻ & Cashback Cap" },
    { id: "txns", label: "🧾 Sổ Cái Giao Dịch (Màu Mè)" }
  ];

  const statusText = document.createElement("span");
  statusText.style.fontSize = "11.5px";
  statusText.style.color = "var(--text-muted)";
  topbar.appendChild(tabsWrap);
  topbar.appendChild(statusText);
  root.appendChild(topbar);

  const filterBar = document.createElement("div");
  filterBar.className = "f-filters";
  root.appendChild(filterBar);

  const contentArea = document.createElement("div");
  root.appendChild(contentArea);

  function renderAcctBadge(name, explicitType) {
    const t = explicitType || acctTypeMap[name] || "bank";
    const wiki = getAccountWikiLink(name, t);
    const img = acctImgMap[name];
    const imgHtml = img
      ? `<img src="${img}" class="${t === 'credit_card' ? 'f-thumb-card' : 'f-thumb-icon'}" alt="" />`
      : "";
    return wiki
      ? `<a class="internal-link" data-href="${wiki}" href="${wiki}">${imgHtml}<b>${name}</b></a>`
      : `${imgHtml}<b>${name || "—"}</b>`;
  }

  function renderPersonBadge(name) {
    if (!name) return "—";
    const wiki = getPersonWikiLink(name);
    const img = personImgMap[name];
    const imgHtml = img ? `<img src="${img}" class="f-thumb-icon" style="border-radius:50%;" alt="" />` : "👤 ";
    return `<a class="internal-link" data-href="${wiki}" href="${wiki}"><span class="f-badge" style="background:rgba(245,158,11,0.16);color:#fbbf24;">${imgHtml}${name}</span></a>`;
  }

  function renderFilterBar() {
    filterBar.innerHTML = "";

    if (["overview", "personal", "debts", "cards", "txns"].includes(state.tab)) {
      const lblCycle = document.createElement("label");
      lblCycle.textContent = "📅 Kỳ / Tháng:";
      const selCycle = document.createElement("select");
      selCycle.className = "f-select";
      selCycle.innerHTML = `<option value="ALL">Tất cả các kỳ (${allCycles.length})</option>` +
        allCycles.map(c => `<option value="${c}" ${state.cycle === c ? "selected" : ""}>Kỳ ${c}</option>`).join("");
      selCycle.onchange = (e) => { state.cycle = e.target.value; renderContent(); };
      lblCycle.appendChild(selCycle);
      filterBar.appendChild(lblCycle);
    }

    if (["overview", "debts", "txns"].includes(state.tab)) {
      const lblPerson = document.createElement("label");
      lblPerson.textContent = "👤 Người nợ:";
      const selPerson = document.createElement("select");
      selPerson.className = "f-select";
      selPerson.innerHTML = `<option value="ALL">Tất cả (${allPeople.length} người)</option>` +
        allPeople.map(p => `<option value="${p}" ${state.person === p ? "selected" : ""}>${p}</option>`).join("");
      selPerson.onchange = (e) => { state.person = e.target.value; renderContent(); };
      lblPerson.appendChild(selPerson);
      filterBar.appendChild(lblPerson);
    }

    if (state.tab === "personal") {
      const lblKw = document.createElement("label");
      lblKw.textContent = "🔍 Lọc dịch vụ (Grab, Shopee, Vàng...):";
      const inpKw = document.createElement("input");
      inpKw.className = "f-input";
      inpKw.placeholder = "Gõ grab, shopee, golf, điện...";
      inpKw.value = state.personalKeyword;
      inpKw.oninput = (e) => { state.personalKeyword = e.target.value; renderContent(); };
      lblKw.appendChild(inpKw);
      filterBar.appendChild(lblKw);
    }

    if (state.tab === "accounts") {
      const lblType = document.createElement("label");
      lblType.textContent = "🏦 Loại TK:";
      const selType = document.createElement("select");
      selType.className = "f-select";
      const typeOpts = [
        ["ALL", "Tất cả loại tài khoản"],
        ["bank", "🏦 Ngân hàng & Hũ sinh lời (Bank)"],
        ["credit_card", "💳 Thẻ tín dụng (Credit Card)"],
        ["savings_invest", "📈 Tiết kiệm & Đầu tư (Savings/Invest)"]
      ];
      selType.innerHTML = typeOpts.map(([v, l]) => `<option value="${v}" ${state.acctType === v ? "selected" : ""}>${l}</option>`).join("");
      selType.onchange = (e) => { state.acctType = e.target.value; renderContent(); };
      lblType.appendChild(selType);
      filterBar.appendChild(lblType);

      const lblGrp = document.createElement("label");
      lblGrp.textContent = "🔀 Luồng Batch / Nhóm:";
      const selGrp = document.createElement("select");
      selGrp.className = "f-select";
      const grpOpts = [
        ["ALL", "Tất cả luồng"],
        ["YIELD_POCKET", "🌱 Hũ Sinh Lời & TK Gốc (VPB/MSB/Shinhan)"],
        ["LINKED_BANK_WAIT_DEBIT", "⏳ Chờ trích nợ tự động (LINKED_BANK_WAIT_DEBIT)"],
        ["DIRECT_CARD_PAY", "⚡ Trả thẳng số thẻ (DIRECT_CARD_PAY)"],
        ["MOM_FAMILY", "👨‍👩‍👦 Tài khoản & Thẻ của Mom"]
      ];
      selGrp.innerHTML = grpOpts.map(([v, l]) => `<option value="${v}" ${state.acctGroup === v ? "selected" : ""}>${l}</option>`).join("");
      selGrp.onchange = (e) => { state.acctGroup = e.target.value; renderContent(); };
      lblGrp.appendChild(selGrp);
      filterBar.appendChild(lblGrp);

      const lblSearch = document.createElement("label");
      lblSearch.textContent = "🔍 Tìm TK:";
      const inpSearch = document.createElement("input");
      inpSearch.className = "f-input";
      inpSearch.placeholder = "Tên bank, thẻ, số TK...";
      inpSearch.value = state.acctSearch;
      inpSearch.oninput = (e) => { state.acctSearch = e.target.value; renderContent(); };
      lblSearch.appendChild(inpSearch);
      filterBar.appendChild(lblSearch);
    }

    if (state.tab === "txns") {
      const lblCol = document.createElement("label");
      lblCol.textContent = "🎨 Phân loại màu:";
      const selCol = document.createElement("select");
      selCol.className = "f-select";
      const colOpts = [
        ["ALL", "Tất cả màu giao dịch"],
        ["out_debt", "🟠 Cho vay / Quẹt hộ (Nợ)"],
        ["in_repay", "🟢 Thu nợ / Thu nhập (+In)"],
        ["out_personal", "🔴 Chi tiêu cá nhân (-Out)"],
        ["pocket_transfer", "🔵 Rút / Nạp Hũ Sinh Lời"]
      ];
      selCol.innerHTML = colOpts.map(([v, l]) => `<option value="${v}" ${state.txnColorFilter === v ? "selected" : ""}>${l}</option>`).join("");
      selCol.onchange = (e) => { state.txnColorFilter = e.target.value; renderContent(); };
      lblCol.appendChild(selCol);
      filterBar.appendChild(lblCol);

      const lblTSearch = document.createElement("label");
      lblTSearch.textContent = "🔍 Tìm GD:";
      const inpTSearch = document.createElement("input");
      inpTSearch.className = "f-input";
      inpTSearch.placeholder = "Ghi chú, tên TK, shop...";
      inpTSearch.value = state.txnSearch;
      inpTSearch.oninput = (e) => { state.txnSearch = e.target.value; renderContent(); };
      lblTSearch.appendChild(inpTSearch);
      filterBar.appendChild(lblTSearch);
    }
  }

  function buildChartsHTML(txnsFiltered, peopleList) {
    let sumIn = 0, sumDebtOut = 0, sumPersonalOut = 0, sumPocketMove = 0;
    for (const t of txnsFiltered) {
      const c = classifyTxn(t);
      const amt = Math.abs(Number(t.amount || 0));
      if (c.code === "in_repay") sumIn += amt;
      else if (c.code === "out_debt") sumDebtOut += amt;
      else if (c.code === "out_personal") sumPersonalOut += amt;
      else if (c.code === "pocket_transfer" && t.type === "expense") sumPocketMove += amt;
    }
    const maxFlow = Math.max(sumIn, sumDebtOut, sumPersonalOut, sumPocketMove, 1);

    const flowBars = [
      { label: "🟢 Thu vào / Thu nợ (+In)", val: sumIn, color: "#22c55e" },
      { label: "🟠 Cho vay / Quẹt hộ (Debt Out)", val: sumDebtOut, color: "#f59e0b" },
      { label: "🔴 Chi tiêu cá nhân (Personal Out)", val: sumPersonalOut, color: "#f43f5e" },
      { label: "🔵 Rút Hũ Sinh Lời về TK Gốc", val: sumPocketMove, color: "#38bdf8" }
    ].map(b => {
      const pct = Math.min(100, Math.round((b.val / maxFlow) * 100));
      return `<div style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;">
          <span><b>${b.label}</b></span>
          <span style="color:${b.color};font-weight:700;">${fmtVND(b.val)}</span>
        </div>
        <div class="f-bar-wrap"><div class="f-bar-fill" style="width:${pct}%;background:${b.color};"></div></div>
      </div>`;
    }).join("");

    const topDebtors = peopleList.filter(p => p.net_debt > 0 || p.total_final_price > 0).slice(0, 6);
    const debtBars = topDebtors.map(p => {
      const total = Math.max(p.total_final_price, p.net_debt, 1);
      const repaidPct = Math.min(100, Math.round((p.total_repaid / total) * 100));
      const remainPct = Math.max(0, 100 - repaidPct);
      return `<div style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;">
          <span>${renderPersonBadge(p.person_name)} <span style="color:var(--text-muted)">(${p.cycles.size} kỳ)</span></span>
          <span>Đã trả: <b style="color:#4ade80">${fmtShortVND(p.total_repaid)}</b> | Còn nợ: <b style="color:#fbbf24">${fmtVND(p.net_debt)}</b></span>
        </div>
        <div class="f-bar-wrap" style="display:flex;">
          <div style="width:${repaidPct}%;background:#22c55e;height:100%;" title="Đã trả"></div>
          <div style="width:${remainPct}%;background:#f59e0b;height:100%;" title="Còn nợ"></div>
        </div>
      </div>`;
    }).join("");

    return `<div class="f-chart-grid">
      <div class="f-card-box" style="margin-bottom:0;">
        <h3>📊 Biểu Đồ Dòng Tiền In / Out / Nợ (Pure SVG/HTML5)</h3>
        ${flowBars}
      </div>
      <div class="f-card-box" style="margin-bottom:0;">
        <h3>🤝 Biểu Đồ Tỷ Trọng Công Nợ (Click Tên Để Xem Giao Dịch)</h3>
        ${debtBars || "<p style='color:var(--text-muted);font-size:12px;'>Không có khoản nợ nào.</p>"}
      </div>
    </div>`;
  }

  function renderContent() {
    tabsWrap.innerHTML = "";
    for (const t of tabDefs) {
      const b = document.createElement("button");
      b.className = "f-tab-btn" + (state.tab === t.id ? " active" : "");
      b.textContent = t.label;
      b.onclick = () => { state.tab = t.id; renderFilterBar(); renderContent(); };
      tabsWrap.appendChild(b);
    }

    const updatedStr = snap.updated_at ? snap.updated_at.slice(0, 16).replace("T", " ") : "—";
    statusText.textContent = `${currentSource} • Cập nhật: ${updatedStr} UTC`;

    const balances = snap.balances || [];
    const debtsRaw = (snap.debts || []).filter(d =>
      (state.cycle === "ALL" || d.debt_cycle_tag === state.cycle) &&
      (state.person === "ALL" || d.person_name === state.person) &&
      Number(d.net_debt || 0) !== 0
    );

    const byPerson = {};
    for (const d of debtsRaw) {
      const p = d.person_name || "Khác";
      if (!byPerson[p]) {
        byPerson[p] = {
          person_name: p,
          total_final_price: 0,
          total_repaid: 0,
          net_debt: 0,
          txn_count: 0,
          cycles: new Set(),
          rows: [],
          sheet_url: d.sheet_url
        };
      }
      byPerson[p].total_final_price += Number(d.total_final_price || 0);
      byPerson[p].total_repaid += Number(d.total_repaid || 0);
      byPerson[p].net_debt += Number(d.net_debt || 0);
      byPerson[p].txn_count += Number(d.txn_count || 0);
      if (d.debt_cycle_tag) byPerson[p].cycles.add(d.debt_cycle_tag);
      byPerson[p].rows.push(d);
    }
    const peopleList = Object.values(byPerson).sort((a, b) => b.net_debt - a.net_debt);

    const cardsFiltered = (snap.cashback || []).filter(c =>
      (state.cycle === "ALL" ? c.cycle_tag === allCycles[0] : c.cycle_tag === state.cycle) &&
      Number(c.spent_amount || 0) > 0
    );

    const txnsFiltered = (snap.recent_txns || []).filter(t => {
      const cTag = t.debt_cycle_tag || t.persisted_cycle_tag;
      if (state.cycle !== "ALL" && cTag !== state.cycle) return false;
      if (state.person !== "ALL" && t.person_name !== state.person) return false;
      if (state.txnColorFilter !== "ALL" && classifyTxn(t).code !== state.txnColorFilter) return false;
      if (state.txnSearch.trim() !== "") {
        const q = state.txnSearch.toLowerCase().trim();
        const hay = `${t.notes || ""} ${t.account_name || ""} ${t.person_name || ""} ${t.shop_name || ""} ${t.amount || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const bankAndSavings = balances.filter(b => ["bank", "savings", "ewallet"].includes(b.type));
    const totalLiquid = bankAndSavings
      .filter(b => !YIELD_POCKET_META[b.account_name])
      .reduce((s, b) => s + Number(b.available_balance || 0), 0);
    const totalYieldPocket = bankAndSavings
      .filter(b => Boolean(YIELD_POCKET_META[b.account_name]))
      .reduce((s, b) => s + Number(b.own_balance || 0), 0);
    const totalReceivable = peopleList.reduce((s, p) => s + p.net_debt, 0);
    const totalProfit = cardsFiltered.reduce((s, c) => s + Number(c.net_vol_profit || 0), 0);

    let html = `
      <div class="f-kpis">
        <div class="f-kpi">
          <div class="k-title">💰 Tổng Thanh Khoản Hợp Nhất</div>
          <div class="k-val" style="color:#4ade80">${fmtVND(totalLiquid)}</div>
          <div class="k-sub">Trong Hũ Sinh Lời: <b>${fmtVND(totalYieldPocket)}</b></div>
        </div>
        <div class="f-kpi">
          <div class="k-title">🤝 Tổng Công Nợ Cần Thu</div>
          <div class="k-val" style="color:#fbbf24">${fmtVND(totalReceivable)}</div>
          <div class="k-sub">${peopleList.length} người • Kỳ: ${state.cycle === "ALL" ? "Tất cả" : state.cycle}</div>
        </div>
        <div class="f-kpi">
          <div class="k-title">✨ Lợi Nhuận Cashback Ròng</div>
          <div class="k-val" style="color:#38bdf8">${fmtVND(totalProfit)}</div>
          <div class="k-sub">${cardsFiltered.length} thẻ phát sinh giao dịch</div>
        </div>
      </div>
    `;

    // TAB 1: OVERVIEW
    if (state.tab === "overview") {
      html += buildChartsHTML(txnsFiltered, peopleList);
      html += `<div class="f-card-box">
        <h3><span>🤝 Bảng Tóm Tắt Công Nợ Gộp Theo Người (Click Tên Để Mở Sổ Cái Chi Tiết)</span></h3>
        <table class="f-table">
          <thead><tr><th>Người nợ (Click xem chi tiết)</th><th>Các kỳ</th><th class="num">Số GD</th><th class="num">Tổng sau CB</th><th class="num">Đã trả</th><th class="num">Còn nợ ròng</th></tr></thead>
          <tbody>
            ${peopleList.slice(0, 12).map(p => `
              <tr>
                <td>${renderPersonBadge(p.person_name)}</td>
                <td><span class="f-badge" style="background:rgba(56,189,248,0.15);color:#38bdf8">${Array.from(p.cycles).slice(0, 4).join(", ")}</span></td>
                <td class="num">${p.txn_count}</td>
                <td class="num">${fmtVND(p.total_final_price)}</td>
                <td class="num" style="color:#4ade80">${fmtVND(p.total_repaid)}</td>
                <td class="num"><b style="color:${p.net_debt > 0 ? "#fbbf24" : "#4ade80"}">${fmtVND(p.net_debt)}</b></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>`;
    }

    // TAB 2: PERSONAL SPENDING ANALYTICS (GRAB, SHOPEE, GOLD, CATEGORIES...)
    if (state.tab === "personal") {
      const personalBase = (snap.recent_txns || []).filter(t => {
        if (t.type !== "expense" || t.person_name) return false;
        if (["Internal Transfer", "Credit Pay", "Create Initial"].includes(t.category_name || "")) return false;
        const note = String(t.notes || "");
        if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || /batch/i.test(note)) return false;
        const cTag = t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7);
        if (state.cycle !== "ALL" && cTag !== state.cycle) return false;
        return true;
      });
      const totalMonthPersonal = personalBase.reduce((s, t) => s + Number(t.amount || 0), 0);
      const kwFiltered = personalBase.filter(t => {
        if (state.personalKeyword.trim() === "") return true;
        const q = state.personalKeyword.toLowerCase().trim();
        return `${t.shop_name || ""} ${t.notes || ""} ${t.category_name || ""}`.toLowerCase().includes(q);
      });
      const kwTotal = kwFiltered.reduce((s, t) => s + Number(t.amount || 0), 0);
      const kwPct = totalMonthPersonal > 0 ? ((kwTotal / totalMonthPersonal) * 100).toFixed(1) : "0.0";

      const byBrand = {};
      for (const t of kwFiltered) {
        const b = detectPersonalBrand(t);
        if (!byBrand[b.name]) byBrand[b.name] = { name: b.name, color: b.color, total: 0, count: 0 };
        byBrand[b.name].total += Number(t.amount || 0);
        byBrand[b.name].count += 1;
      }
      const brandList = Object.values(byBrand).sort((a, b) => b.total - a.total);

      html += `<div class="f-card-box">
        <h3>
          <span>🍕 Phân Tích Chi Tiêu Cá Nhân Thực Thụ (${state.cycle === "ALL" ? "Tất cả kỳ" : "Kỳ " + state.cycle})</span>
          <span style="font-size:12px;color:#fbbf24;">Bộ lọc hiện tại: <b>${fmtVND(kwTotal)}</b> (${kwPct}% tổng chi cá nhân)</span>
        </h3>
        ${brandList.slice(0, 8).map(b => {
          const pct = totalMonthPersonal > 0 ? ((b.total / totalMonthPersonal) * 100).toFixed(1) : "0.0";
          return `<div style="margin-bottom:9px;">
            <div style="display:flex;justify-content:space-between;font-size:12px;">
              <span><b>${b.name}</b> (${b.count} đơn)</span>
              <span><b>${fmtVND(b.total)}</b> <b style="color:${b.color}">(${pct}%)</b></span>
            </div>
            <div class="f-bar-wrap"><div class="f-bar-fill" style="width:${Math.min(100, Number(pct))}%;background:${b.color};"></div></div>
          </div>`;
        }).join("")}
      </div>
      <div class="f-card-box">
        <h3>🧾 Danh Sách Giao Dịch Chi Tiêu Cá Nhân (${kwFiltered.length} đơn)</h3>
        <table class="f-table">
          <thead><tr><th>Thời gian</th><th>Dịch vụ / Shop</th><th>Danh mục</th><th>Tài khoản / Thẻ</th><th>Nội dung</th><th class="num">Số tiền</th><th class="num">% Tổng</th></tr></thead>
          <tbody>
            ${kwFiltered.slice(0, 80).map(t => {
              const b = detectPersonalBrand(t);
              const pct = totalMonthPersonal > 0 ? ((Number(t.amount || 0) / totalMonthPersonal) * 100).toFixed(2) : "0.00";
              return `<tr>
                <td style="font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                <td><b style="color:${b.color}">${b.name}</b></td>
                <td><code>${t.category_name || "—"}</code></td>
                <td>${renderAcctBadge(t.account_name, "")}</td>
                <td>${t.notes || "—"}</td>
                <td class="num" style="color:#fb7185;font-weight:700;">-${fmtVND(t.amount)}</td>
                <td class="num">${pct}%</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
    }

    // TAB 3: ACCOUNTS & BANK CHEAT SHEET (WITH IMAGES & BACKLINKS)
    if (state.tab === "accounts") {
      const acctFiltered = balances.filter(b => {
        if (state.acctType === "bank" && !["bank", "savings"].includes(b.type)) return false;
        if (state.acctType === "credit_card" && b.type !== "credit_card") return false;
        if (state.acctType === "savings_invest" && !["savings", "investment", "invest"].includes(b.type)) return false;

        const name = b.account_name || "";
        const bMeta = BANK_BATCH_META[name];
        const yMeta = YIELD_POCKET_META[name];

        if (state.acctGroup === "YIELD_POCKET" && !(yMeta || (bMeta && bMeta.pocket !== "—"))) return false;
        if (state.acctGroup === "LINKED_BANK_WAIT_DEBIT" && !(bMeta && bMeta.mode === "LINKED_BANK_WAIT_DEBIT")) return false;
        if (state.acctGroup === "DIRECT_CARD_PAY" && !(bMeta && bMeta.mode === "DIRECT_CARD_PAY")) return false;
        if (state.acctGroup === "MOM_FAMILY" && !name.toLowerCase().includes("mom")) return false;

        if (state.acctSearch.trim() !== "") {
          const q = state.acctSearch.toLowerCase().trim();
          const hay = `${name} ${b.account_number || ""} ${b.type || ""} ${bMeta ? bMeta.cards : ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      html += `<div class="f-card-box">
        <h3>
          <span>🗺️ Cheat Sheet Định Tuyến Bank ⇄ Hũ Sinh Lời ⇄ Batch Transfer</span>
          <a class="internal-link" data-href="accounts/banks/_INDEX" href="accounts/banks/_INDEX" style="font-size:12px;">📄 Mở File _INDEX.md Toàn Bộ Bank</a>
        </h3>
        <table class="f-table">
          <thead>
            <tr>
              <th>Tài khoản / Thẻ (Click mở Sổ Cái GD)</th>
              <th>Phân loại</th>
              <th>Số TK / Chu kỳ</th>
              <th>Hũ Sinh Lời / TK Gốc (Backlink)</th>
              <th>Luồng Batch Transfer</th>
              <th class="num">Số dư riêng (Own)</th>
              <th class="num">Khả dụng (Available)</th>
            </tr>
          </thead>
          <tbody>
            ${acctFiltered.map(a => {
              const name = a.account_name;
              const yMeta = YIELD_POCKET_META[name];
              const bMeta = BANK_BATCH_META[name];

              let typeBadge = `<span class="f-badge" style="background:rgba(148,163,184,0.15);color:#cbd5e1">${a.type}</span>`;
              if (yMeta) typeBadge = `<span class="f-badge" style="background:rgba(56,189,248,0.2);color:#38bdf8">🌱 Hũ Sinh Lời</span>`;
              else if (a.type === "bank") typeBadge = `<span class="f-badge" style="background:rgba(34,197,94,0.16);color:#4ade80">🏦 Ngân hàng</span>`;
              else if (a.type === "credit_card") typeBadge = `<span class="f-badge" style="background:rgba(168,85,247,0.18);color:#c084fc">💳 Thẻ tín dụng</span>`;

              let pocketCol = "—";
              if (yMeta) {
                const pWiki = getAccountWikiLink(yMeta.parent, "bank");
                pocketCol = `⚠️ Rút về <a class="internal-link" data-href="${pWiki}" href="${pWiki}"><b>🏦 ${yMeta.parent}</b></a> trước khi CK`;
              } else if (bMeta && bMeta.pocket !== "—") {
                const ypWiki = getAccountWikiLink(bMeta.pocket, "bank");
                pocketCol = `🌱 Có hũ <a class="internal-link" data-href="${ypWiki}" href="${ypWiki}"><b>${bMeta.pocket}</b></a>`;
              }

              let batchCol = "—";
              if (bMeta) {
                batchCol = `<span class="f-badge" style="background:rgba(245,158,11,0.16);color:#fbbf24">${bMeta.mode}</span>`;
              } else if (yMeta) {
                batchCol = `<span class="f-badge" style="background:rgba(244,63,94,0.16);color:#fb7185">❌ Không CK trực tiếp</span>`;
              }

              const numOrCycle = a.type === "credit_card"
                ? `SK ngày ${a.billing_day ?? "—"} • Hạn ${a.payment_due_day ?? "—"}`
                : `<code>${a.account_number || "—"}</code>`;

              return `<tr>
                <td>${renderAcctBadge(name, a.type)}</td>
                <td>${typeBadge}</td>
                <td>${numOrCycle}</td>
                <td>${pocketCol}</td>
                <td>${batchCol}</td>
                <td class="num">${fmtVND(a.own_balance)}</td>
                <td class="num"><b style="color:#4ade80">${fmtVND(a.available_balance)}</b></td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
    }

    // TAB 4: DEBTS (WITH CLICKABLE PERSON LINKS)
    if (state.tab === "debts") {
      html += `<div class="f-card-box">
        <h3>🤝 Chi Tiết Công Nợ Theo Người (${state.cycle === "ALL" ? "Gộp Tất Cả Kỳ" : "Kỳ " + state.cycle}) — Click Tên Để Mở Lịch Sử GD</h3>
        <table class="f-table">
          <thead><tr><th>Người nợ (Click xem chi tiết)</th><th>Kỳ</th><th class="num">Số GD</th><th class="num">Gốc</th><th class="num">Chia CB</th><th class="num">Phải thu</th><th class="num">Đã trả</th><th class="num">Còn nợ</th></tr></thead>
          <tbody>
            ${debtsRaw.map(d => `
              <tr>
                <td>${renderPersonBadge(d.person_name)}</td>
                <td><code>${d.debt_cycle_tag}</code></td>
                <td class="num">${d.txn_count}</td>
                <td class="num">${fmtVND(d.total_original)}</td>
                <td class="num">${fmtVND(d.total_cashback)}</td>
                <td class="num">${fmtVND(d.total_final_price)}</td>
                <td class="num" style="color:#4ade80">${fmtVND(d.total_repaid)}</td>
                <td class="num"><b style="color:#fbbf24">${fmtVND(d.net_debt)}</b></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>`;
    }

    // TAB 5: CREDIT CARDS (WITH CARD THUMBNAILS & CAP PROGRESS)
    if (state.tab === "cards") {
      html += `<div class="f-card-box">
        <h3>💳 Tiến Độ Min-Spend & Hạn Mức Cashback (${state.cycle === "ALL" ? "Kỳ Mới Nhất " + (allCycles[0] || "") : "Kỳ " + state.cycle})</h3>
        <table class="f-table">
          <thead><tr><th>Thẻ Tín Dụng (Click mở Rule & GD)</th><th>Kỳ SK</th><th class="num">Đã chi tiêu</th><th>Tiến độ Min-Spend</th><th class="num">CB Ước tính</th><th>Cap còn lại</th><th class="num">Lời ròng</th></tr></thead>
          <tbody>
            ${cardsFiltered.map(c => {
              const maxCap = Number(c.max_cashback_cap || 0);
              const estCb = Number(c.est_cashback || 0);
              const capPct = maxCap > 0 ? Math.min(100, Math.round((estCb / maxCap) * 100)) : 0;
              return `<tr>
                <td>${renderAcctBadge(c.account_name, "credit_card")}</td>
                <td><code>${c.cycle_tag}</code></td>
                <td class="num">${fmtVND(c.spent_amount)}</td>
                <td>${c.is_min_spend_met
                  ? '<span class="f-badge" style="background:rgba(34,197,94,0.18);color:#4ade80">✅ Đạt chuẩn</span>'
                  : '<span class="f-badge" style="background:rgba(245,158,11,0.18);color:#fbbf24">⏳ Thiếu ' + fmtShortVND(c.min_spend_needed) + '</span>'}</td>
                <td class="num">${fmtVND(c.est_cashback)}</td>
                <td style="min-width:140px;">
                  <div style="display:flex;justify-content:space-between;font-size:11px;">
                    <span>${c.remaining_cb_cap !== null ? fmtShortVND(c.remaining_cb_cap) : "∞"}</span>
                    <span>${maxCap > 0 ? capPct + "%" : ""}</span>
                  </div>
                  ${maxCap > 0 ? `<div class="f-bar-wrap"><div class="f-bar-fill" style="width:${capPct}%;background:${capPct >= 90 ? '#f43f5e' : '#38bdf8'};"></div></div>` : ""}
                </td>
                <td class="num"><b style="color:#4ade80">${fmtVND(c.net_vol_profit)}</b></td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
    }

    // TAB 6: TRANSACTIONS LEDGER
    if (state.tab === "txns") {
      html += `<div class="f-card-box">
        <h3>🧾 Sổ Cái Giao Dịch Phân Màu In / Out / Nợ (${txnsFiltered.length} dòng)</h3>
        <table class="f-table">
          <thead><tr><th>Thời gian</th><th>Phân loại (Màu)</th><th>Tài khoản / Thẻ</th><th>Người nợ</th><th>Ghi chú & Luồng chảy</th><th class="num">Số tiền</th><th class="num">Sau CB</th></tr></thead>
          <tbody>
            ${txnsFiltered.slice(0, 120).map(t => {
              const cls = classifyTxn(t);
              return `<tr>
                <td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                <td><span class="f-badge" style="background:${cls.bg};color:${cls.fg};border:1px solid ${cls.border};">${cls.badge}</span></td>
                <td>${renderAcctBadge(t.account_name, "")}</td>
                <td>${renderPersonBadge(t.person_name)}</td>
                <td>${t.notes || t.shop_name || "—"}</td>
                <td class="num" style="color:${cls.fg};font-weight:700;">${cls.sign}${fmtVND(t.amount)}</td>
                <td class="num">${fmtVND(t.final_price)}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
    }

    contentArea.innerHTML = html;
  }

  renderFilterBar();
  renderContent();
}
```
