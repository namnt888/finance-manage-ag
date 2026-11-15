# 🏛️ Trung Tâm Điều Hành Tài Chính Cá Nhân (Pro Edition — Mac & iPadOS)

> **Kiến trúc Dual-Mode (Zero-Plugin Charts + iPadOS Ready):**
> - **Không cần cài thêm Plugin biểu đồ:** Toàn bộ biểu đồ cột (Cashflow In/Out/Debt), thanh tiến độ Cashback Cap và phân bổ công nợ được vẽ bằng **Pure SVG/HTML5** ngay trong DataviewJS (chạy mượt 100% trên cả Mac & iPad).
> - **Đa nền tảng:** Tự động đọc `dashboards/_data/neon_snapshot.json` (`0ms` trên iPad/Mac) hoặc bấm **⚡ Live Neon Refresh** trên Mac.
> - 🔗 **Cheat Sheet & Danh mục:** [[accounts/banks/_INDEX|🗺️ Master Cheat Sheet Bank & Batch]] • [[accounts/cards/_INDEX|💳 26 Thẻ Tín Dụng]] • [[batches/templates/_TEMPLATE_SCHEMAS|📐 Schema Batch Excel]]

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";

const BANK_SLUGS = {
  "VPBank": "accounts/banks/vpbank",
  "MSB": "accounts/banks/msb",
  "MSB Mom": "accounts/banks/msb-mom",
  "Shinhan": "accounts/banks/shinhan",
  "VIB": "accounts/banks/vib",
  "VIB mom": "accounts/banks/vib-mom",
  "MBB Bank": "accounts/banks/mbb-bank",
  "Techcombank": "accounts/banks/techcombank",
  "Techcombank - Mom": "accounts/banks/techcombank-mom",
  "Techcombank - Nam": "accounts/banks/techcombank-nam",
  "Cake": "accounts/banks/cake",
  "TPBank": "accounts/banks/tpbank",
  "Sacombank": "accounts/banks/sacombank",
  "Vcb Salad": "accounts/banks/vcb-salad",
  "Vcb Digi": "accounts/banks/vcb-digi",
  "Vietin": "accounts/banks/vietin",
  "Uob": "accounts/banks/uob",
  "Vpbank Premier": "accounts/yield-pockets/vpbank-premier",
  "MSB Saving": "accounts/yield-pockets/msb-saving",
  "Shinhan Premier": "accounts/yield-pockets/shinhan-premier"
};

const YIELD_POCKET_META = {
  "Vpbank Premier": { parent: "VPBank", mode: "YIELD_POCKET" },
  "MSB Saving": { parent: "MSB", mode: "YIELD_POCKET" },
  "Shinhan Premier": { parent: "Shinhan", mode: "YIELD_POCKET" }
};

const BANK_BATCH_META = {
  "VPBank": { pocket: "Vpbank Premier", mode: "LINKED_BANK_WAIT_DEBIT", cards: "VPBank Diamond World, Vpbank Lady, StepUP, Shopee, Z JCB" },
  "Shinhan": { pocket: "Shinhan Premier", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Shinhan Supreme, Shinhan Cashback 365" },
  "MSB": { pocket: "MSB Saving", mode: "LINKED_BANK_WAIT_DEBIT", cards: "MSB Visa Online, MSB Mastercard mDigi" },
  "MSB Mom": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "MSB Visa Online - Mom, MSB mDigi - Mom" },
  "VIB": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Vib Max, VIB SuperCard, Family Link, LazCard" },
  "VIB mom": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "VIB Super Card - Mom, Family Link - Mom, Cash Back - Mom" },
  "MBB Bank": { pocket: "—", mode: "SOURCE_BATCH_BANK", cards: "MBB JCB Ultimate, MBB Visa Modern Youth" },
  "Techcombank": { pocket: "—", mode: "LINKED_BANK_WAIT_DEBIT", cards: "Techcombank Spark, Visa Eco" },
  "Sacombank": { pocket: "—", mode: "DIRECT_CARD_PAY", cards: "Sacombank Visa Platinum Cashback" },
  "TPBank": { pocket: "—", mode: "DIRECT_CARD_PAY", cards: "TPBank EVO Visa" }
};

function slugifyCard(name) {
  return String(name || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function getAccountWikiLink(name, type) {
  if (BANK_SLUGS[name]) return BANK_SLUGS[name];
  if (type === "credit_card") return "accounts/cards/" + slugifyCard(name);
  return null;
}

const fmtVND = (n) => {
  const val = Number(n || 0);
  return new Intl.NumberFormat("vi-VN").format(Math.round(val)) + " đ";
};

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
  } catch (e) {
    console.warn("Vault snapshot read error:", e);
  }
  return null;
}

async function fetchLiveFromNeon() {
  const adapter = app.vault.adapter;
  if (!(await adapter.exists(".env.local"))) {
    throw new Error("Không tìm thấy .env.local trên thiết bị này.");
  }
  const envText = await adapter.read(".env.local");
  const m = envText.match(/NEON_DATABASE_URL=["']?([^"'\r\n]+)["']?/);
  if (!m) throw new Error("Thiếu NEON_DATABASE_URL trong .env.local");
  const dbUrl = m[1].trim();
  const hostMatch = dbUrl.match(/@([^:/?]+)/);
  const endpoint = "https://" + hostMatch[1] + "/sql";

  const q = async (sql) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Neon-Connection-String": dbUrl },
      body: JSON.stringify({ query: sql, params: [] })
    });
    if (!res.ok) throw new Error("Neon HTTP " + res.status);
    return (await res.json()).rows || [];
  };

  const [balances, cashback, debts, batches, recent_txns] = await Promise.all([
    q("SELECT account_id, account_name, type, is_active, family_root_name, is_family, account_number, billing_day, payment_due_day, cashback_type, own_credit_limit, effective_credit_limit, own_balance, available_balance, (effective_credit_limit - available_balance) AS utilized_debt FROM public.v_account_available_balance WHERE is_active = true ORDER BY type, account_name"),
    q("SELECT account_id, account_name, billing_day, cashback_type, cycle_tag, spent_amount, min_spend_required, is_min_spend_met, min_spend_needed, est_cashback, max_cashback_cap, remaining_cb_cap, shared_cashback, net_vol_profit, real_awarded FROM public.v_card_cycle_cashback WHERE cycle_tag IS NOT NULL ORDER BY cycle_tag DESC, spent_amount DESC LIMIT 150"),
    q("SELECT person_id, person_name, person_label, debt_cycle_tag, total_original, total_cashback, total_final_price, total_repaid, net_debt, txn_count, sheet_url FROM public.v_person_cycle_debt ORDER BY debt_cycle_tag DESC, net_debt DESC"),
    q("SELECT batch_item_id, batch_id, batch_name, month_year, phase_name, source_bank_type, source_account_name, receiver_name, bank_code, bank_number, amount, item_status, target_card_name, cleared_linked_bank_name, transfer_mode, note, created_at FROM public.v_batch_pending_clear ORDER BY created_at DESC LIMIT 100"),
    q("SELECT id, to_char(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS ngay, type, subtype, account_name, person_name, category_name, shop_name, amount, final_price, computed_sum_back, notes, persisted_cycle_tag, effective_debt_cycle AS debt_cycle_tag FROM public.v_transactions_enriched WHERE status = 'posted' ORDER BY occurred_at DESC LIMIT 250")
  ]);

  const snap = { updated_at: new Date().toISOString(), balances, cashback, debts, batches, recent_txns };
  await adapter.write(SNAPSHOT_REL_PATH, JSON.stringify(snap, null, 2));
  return { source: "Live Neon HTTP SQL (Đã lưu Snapshot)", data: snap };
}

function classifyTxn(t) {
  const note = String(t.notes || "");
  if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->")) {
    return {
      code: "pocket_transfer",
      badge: "🔄 HŨ SINH LỜI ⇄ TK GỐC",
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

const root = dv.el("div", "", { cls: "finance-pro-root" });

const styleEl = document.createElement("style");
styleEl.textContent = `
  .finance-pro-root { font-family: var(--font-interface); color: var(--text-normal); }
  .f-topbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 10px 14px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 12px; }
  .f-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
  .f-tab-btn { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-muted); cursor: pointer; font-weight: 600; font-size: 12.5px; transition: all 0.15s ease; }
  .f-tab-btn.active { background: var(--interactive-accent); color: var(--text-on-accent); border-color: var(--interactive-accent); }
  .f-filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 14px; background: var(--background-secondary-alt); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 12px; }
  .f-filters label { font-size: 12px; color: var(--text-muted); font-weight: 600; display: flex; align-items: center; gap: 6px; }
  .f-select, .f-input { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12.5px; }
  .f-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .f-kpi { padding: 12px 14px; border-radius: 10px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); }
  .f-kpi .k-title { font-size: 11.5px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.4px; }
  .f-kpi .k-val { font-size: 18px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .f-kpi .k-sub { font-size: 11px; color: var(--text-muted); margin-top: 3px; }
  .f-card-box { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 14px; overflow-x: auto; }
  .f-card-box h3 { margin: 0 0 10px 0; font-size: 14.5px; display: flex; justify-content: space-between; align-items: center; }
  .f-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .f-table th, .f-table td { padding: 7px 9px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; }
  .f-table th { color: var(--text-muted); font-weight: 600; background: var(--background-primary-alt); }
  .f-table td.num, .f-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .f-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.2px; }
  .f-bar-wrap { width: 100%; height: 8px; background: rgba(148,163,184,0.2); border-radius: 999px; overflow: hidden; margin-top: 4px; }
  .f-bar-fill { height: 100%; border-radius: 999px; }
  .f-chart-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; margin-bottom: 14px; }
`;
root.appendChild(styleEl);

let loaded = await loadSnapshotFromVault();
if (!loaded) {
  try { loaded = await fetchLiveFromNeon(); } catch (e) {}
}

if (!loaded || !loaded.data) {
  root.innerHTML += "<p>⚠️ Không tìm thấy dữ liệu. Hãy chạy <code>python3 scripts/neon_cli.py sync-snapshot</code>.</p>";
} else {
  let currentSource = loaded.source;
  let snap = loaded.data;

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
    txnSearch: ""
  };

  const topbar = document.createElement("div");
  topbar.className = "f-topbar";
  const tabsWrap = document.createElement("div");
  tabsWrap.className = "f-tabs";

  const tabDefs = [
    { id: "overview", label: "🏠 Tổng Quan & Biểu Đồ" },
    { id: "accounts", label: "🏦 Tài Khoản & Cheat Sheet Bank" },
    { id: "debts", label: "🤝 Công Nợ (Gộp Theo Người)" },
    { id: "cards", label: "💳 Thẻ & Cashback Cap" },
    { id: "txns", label: "🧾 Giao Dịch (In/Out/Nợ Màu Mè)" }
  ];

  const statusWrap = document.createElement("div");
  statusWrap.style.display = "flex";
  statusWrap.style.alignItems = "center";
  statusWrap.style.gap = "8px";
  statusWrap.style.fontSize = "11.5px";
  statusWrap.style.color = "var(--text-muted)";

  const statusText = document.createElement("span");
  const refreshBtn = document.createElement("button");
  refreshBtn.className = "f-tab-btn";
  refreshBtn.textContent = "⚡ Live Neon Refresh";
  refreshBtn.onclick = async () => {
    refreshBtn.textContent = "⏳ Đang đồng bộ...";
    try {
      const res = await fetchLiveFromNeon();
      currentSource = res.source;
      snap = res.data;
      renderContent();
    } catch (e) {
      new Notice("Chỉ hỗ trợ Live Refresh trên Mac có .env.local. Trên iPad dùng Vault Snapshot: " + e.message);
    } finally {
      refreshBtn.textContent = "⚡ Live Neon Refresh";
    }
  };

  statusWrap.appendChild(statusText);
  statusWrap.appendChild(refreshBtn);
  topbar.appendChild(tabsWrap);
  topbar.appendChild(statusWrap);
  root.appendChild(topbar);

  const filterBar = document.createElement("div");
  filterBar.className = "f-filters";
  root.appendChild(filterBar);

  const contentArea = document.createElement("div");
  root.appendChild(contentArea);

  function renderFilterBar() {
    filterBar.innerHTML = "";

    // Common Cycle & Person filters for Overview, Debts, Cards, Txns
    if (["overview", "debts", "cards", "txns"].includes(state.tab)) {
      const lblCycle = document.createElement("label");
      lblCycle.textContent = "📅 Kỳ:";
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

    // Specialized Account Filters when on Accounts & Cheat Sheet tab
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

    // Specialized Transaction Color Filter when on Txns tab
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

  function buildChartsHTML(txnsFiltered, peopleList, cardsFiltered) {
    // 1. Aggregate Cashflow by Category Color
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

    // 2. Top Debtors Visual Stacked Bars
    const topDebtors = peopleList.filter(p => p.net_debt > 0 || p.total_final_price > 0).slice(0, 6);
    const debtBars = topDebtors.map(p => {
      const total = Math.max(p.total_final_price, p.net_debt, 1);
      const repaidPct = Math.min(100, Math.round((p.total_repaid / total) * 100));
      const remainPct = Math.max(0, 100 - repaidPct);
      return `<div style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;">
          <span><b>👤 ${p.person_name}</b> <span style="color:var(--text-muted)">(${p.cycles.size} kỳ)</span></span>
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
        <h3>🤝 Biểu Đồ Tỷ Trọng Công Nợ & Tiến Độ Trả Nợ</h3>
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

    // Compute KPIs (avoid double counting child yield pockets in total liquid)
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

    // TAB 1: OVERVIEW + CHARTS
    if (state.tab === "overview") {
      html += buildChartsHTML(txnsFiltered, peopleList, cardsFiltered);

      html += `<div class="f-card-box">
        <h3><span>🤝 Bảng Tóm Tắt Công Nợ Gộp Theo Người</span><span style="font-size:12px;color:var(--text-muted)">Bấm tab 🏦 Tài Khoản hoặc 🧾 Giao Dịch để xem chi tiết</span></h3>
        <table class="f-table">
          <thead><tr><th>Người nợ</th><th>Các kỳ</th><th class="num">Số GD</th><th class="num">Tổng sau CB</th><th class="num">Đã trả</th><th class="num">Còn nợ ròng</th></tr></thead>
          <tbody>
            ${peopleList.slice(0, 10).map(p => `
              <tr>
                <td><b>👤 ${p.person_name}</b></td>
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

    // TAB 2: ACCOUNTS & BANK CHEAT SHEET (WITH DROPDOWN FILTERS & SEARCH + BACKLINKS)
    if (state.tab === "accounts") {
      const acctFiltered = balances.filter(b => {
        if (state.acctType === "bank" && !["bank", "savings"].includes(b.type)) return false;
        if (state.acctType === "credit_card" && b.type !== "credit_card") return false;
        if (state.acctType === "savings_invest" && !["savings", "investment"].includes(b.type)) return false;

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
              <th>Tài khoản / Thẻ (Click mở Note)</th>
              <th>Phân loại</th>
              <th>Số TK / Chu kỳ</th>
              <th>Hũ Sinh Lời / TK Gốc</th>
              <th>Luồng Batch Transfer</th>
              <th class="num">Số dư riêng (Own)</th>
              <th class="num">Khả dụng (Available)</th>
            </tr>
          </thead>
          <tbody>
            ${acctFiltered.map(a => {
              const name = a.account_name;
              const wiki = getAccountWikiLink(name, a.type);
              const linkHtml = wiki
                ? `<a class="internal-link" data-href="${wiki}" href="${wiki}"><b>${name}</b></a>`
                : `<b>${name}</b>`;
              const yMeta = YIELD_POCKET_META[name];
              const bMeta = BANK_BATCH_META[name];

              let typeBadge = `<span class="f-badge" style="background:rgba(148,163,184,0.15);color:#cbd5e1">${a.type}</span>`;
              if (yMeta) typeBadge = `<span class="f-badge" style="background:rgba(56,189,248,0.2);color:#38bdf8">🌱 Hũ Sinh Lời</span>`;
              else if (a.type === "bank") typeBadge = `<span class="f-badge" style="background:rgba(34,197,94,0.16);color:#4ade80">🏦 Ngân hàng</span>`;
              else if (a.type === "credit_card") typeBadge = `<span class="f-badge" style="background:rgba(168,85,247,0.18);color:#c084fc">💳 Thẻ tín dụng</span>`;

              let pocketCol = "—";
              if (yMeta) {
                const pWiki = BANK_SLUGS[yMeta.parent];
                pocketCol = `⚠️ Rút về <a class="internal-link" data-href="${pWiki}" href="${pWiki}"><b>${yMeta.parent}</b></a> trước khi CK`;
              } else if (bMeta && bMeta.pocket !== "—") {
                const ypWiki = BANK_SLUGS[bMeta.pocket];
                pocketCol = `🌱 Có hũ <a class="internal-link" data-href="${ypWiki}" href="${ypWiki}"><b>${bMeta.pocket}</b></a>`;
              }

              let batchCol = "—";
              if (bMeta) {
                batchCol = `<span class="f-badge" style="background:rgba(245,158,11,0.16);color:#fbbf24">${bMeta.mode}</span>`;
              } else if (yMeta) {
                batchCol = `<span class="f-badge" style="background:rgba(244,63,94,0.16);color:#fb7185">❌ Không CK trực tiếp</span>`;
              }

              const numOrCycle = a.type === "credit_card"
                ? `SK ngày ${a.billing_day || "—"}`
                : `<code>${a.account_number || "—"}</code>`;

              return `<tr>
                <td>${linkHtml}</td>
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

    // TAB 3: DEBTS GROUPED BY PERSON
    if (state.tab === "debts") {
      html += `<div class="f-card-box">
        <h3>🤝 Chi Tiết Công Nợ Theo Người (${state.cycle === "ALL" ? "Gộp Tất Cả Kỳ" : "Kỳ " + state.cycle})</h3>
        <table class="f-table">
          <thead><tr><th>Người nợ</th><th>Kỳ</th><th class="num">Số GD</th><th class="num">Gốc</th><th class="num">Chia CB</th><th class="num">Phải thu</th><th class="num">Đã trả</th><th class="num">Còn nợ</th></tr></thead>
          <tbody>
            ${debtsRaw.map(d => `
              <tr>
                <td><b>👤 ${d.person_name}</b></td>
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

    // TAB 4: CREDIT CARDS & VISUAL CAP PROGRESS BARS
    if (state.tab === "cards") {
      html += `<div class="f-card-box">
        <h3>💳 Tiến Độ Min-Spend & Hạn Mức Cashback (${state.cycle === "ALL" ? "Kỳ Mới Nhất " + (allCycles[0] || "") : "Kỳ " + state.cycle})</h3>
        <table class="f-table">
          <thead><tr><th>Thẻ Tín Dụng (Click mở Rule)</th><th>Kỳ SK</th><th class="num">Đã chi tiêu</th><th>Tiến độ Min-Spend</th><th class="num">CB Ước tính</th><th>Cap còn lại</th><th class="num">Lời ròng</th></tr></thead>
          <tbody>
            ${cardsFiltered.map(c => {
              const wiki = getAccountWikiLink(c.account_name, "credit_card");
              const maxCap = Number(c.max_cashback_cap || 0);
              const estCb = Number(c.est_cashback || 0);
              const capPct = maxCap > 0 ? Math.min(100, Math.round((estCb / maxCap) * 100)) : 0;
              return `<tr>
                <td><a class="internal-link" data-href="${wiki}" href="${wiki}"><b>💳 ${c.account_name}</b></a></td>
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

    // TAB 5: COLOR-CODED TRANSACTIONS LEDGER (IN / OUT / DEBT / YIELD POCKET)
    if (state.tab === "txns") {
      html += `<div class="f-card-box">
        <h3>🧾 Sổ Cái Giao Dịch Phân Màu In / Out / Nợ (${txnsFiltered.length} dòng)</h3>
        <table class="f-table">
          <thead><tr><th>Thời gian</th><th>Phân loại (Màu)</th><th>Tài khoản / Thẻ</th><th>Người nợ</th><th>Ghi chú & Luồng chảy</th><th class="num">Số tiền</th><th class="num">Sau CB</th></tr></thead>
          <tbody>
            ${txnsFiltered.slice(0, 100).map(t => {
              const cls = classifyTxn(t);
              const wiki = getAccountWikiLink(t.account_name, "");
              const acctCell = wiki
                ? `<a class="internal-link" data-href="${wiki}" href="${wiki}"><b>${t.account_name}</b></a>`
                : `<b>${t.account_name || "—"}</b>`;
              return `<tr>
                <td style="white-space:nowrap;font-size:11.5px;color:var(--text-muted);">${t.ngay || "—"}</td>
                <td><span class="f-badge" style="background:${cls.bg};color:${cls.fg};border:1px solid ${cls.border};">${cls.badge}</span></td>
                <td>${acctCell}</td>
                <td>${t.person_name ? `<span class="f-badge" style="background:rgba(245,158,11,0.15);color:#fbbf24">👤 ${t.person_name}</span>` : "—"}</td>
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
