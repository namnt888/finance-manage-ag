---
title: "00 — All-in-One Financial Command Center (Mac & iPad)"
tags: [dashboard, command-center, interactive, neon-live]
---

# ⚡ Financial Command Center (All-in-One Interactive UI)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

async function loadData() {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  return JSON.parse(rawSnap);
}

try {
  const snap = await loadData();
  const balances = snap.balances || [];
  const debts = snap.debts || [];
  const cashback = snap.cashback || [];
  const txns = snap.recent_txns || [];
  const batches = snap.batches || [];

  const root = dv.el("div", "");
  const styleEl = document.createElement("style");
  styleEl.textContent = `
    .fos-wrap { font-family: var(--font-interface); color: var(--text-normal); }
    .fos-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .fos-kpi { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 10px 14px; }
    .fos-kpi-label { font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .fos-kpi-val { font-size: 18px; font-weight: 700; margin-top: 4px; color: var(--text-normal); }
    .fos-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; border-bottom: 1px solid var(--background-modifier-border); padding-bottom: 10px; }
    .fos-tab { padding: 7px 14px; border-radius: 8px; border: 1px solid var(--background-modifier-border); background: var(--background-secondary); color: var(--text-muted); cursor: pointer; font-weight: 600; font-size: 13px; }
    .fos-tab.active { background: var(--interactive-accent); color: var(--text-on-accent); border-color: var(--interactive-accent); }
    .fos-filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--background-secondary); padding: 10px 12px; border-radius: 10px; margin-bottom: 12px; border: 1px solid var(--background-modifier-border); }
    .fos-filters label { font-size: 12px; color: var(--text-muted); display: flex; align-items: center; gap: 6px; }
    .fos-filters select, .fos-filters input { background: var(--background-primary); color: var(--text-normal); border: 1px solid var(--background-modifier-border); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
    .fos-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .fos-table th, .fos-table td { padding: 7px 9px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; }
    .fos-table th { color: var(--text-muted); font-weight: 600; background: var(--background-secondary); }
    .fos-num { text-align: right !important; font-variant-numeric: tabular-nums; }
    .fos-person-card { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; margin-bottom: 8px; overflow: hidden; }
    .fos-person-summary { padding: 10px 14px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-weight: 600; list-style: none; }
    .fos-person-summary::-webkit-details-marker { display: none; }
    .fos-badge { display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; background: var(--background-primary); border: 1px solid var(--background-modifier-border); }
    .fos-debt-pos { color: #f87171; font-weight: 700; }
    .fos-debt-zero { color: #4ade80; font-weight: 600; }
  `;
  root.appendChild(styleEl);

  const container = document.createElement("div");
  container.className = "fos-wrap";
  root.appendChild(container);

  // KPI calculations
  const liquidAccounts = balances.filter(b => ["bank", "savings", "ewallet"].includes(b.type));
  const totalLiquid = liquidAccounts.reduce((s, r) => s + Number(r.available_balance || 0), 0);
  const totalReceivable = debts.reduce((s, r) => s + Number(r.net_debt || 0), 0);
  const currentCycleCb = cashback.filter(c => c.cycle_tag === "2026-11");
  const totalNetProfit = currentCycleCb.reduce((s, r) => s + Number(r.net_vol_profit || 0), 0);
  const wealthAccounts = balances.filter(b => ["investment", "savings"].includes(b.type));
  const totalWealth = wealthAccounts.reduce((s, r) => s + Number(r.available_balance || 0), 0);

  const kpiDiv = document.createElement("div");
  kpiDiv.className = "fos-kpis";
  kpiDiv.innerHTML =
    '<div class="fos-kpi"><div class="fos-kpi-label">💰 Thanh khoản (Bank + Sinh lời)</div><div class="fos-kpi-val">' + fmtVND(totalLiquid) + '</div></div>' +
    '<div class="fos-kpi"><div class="fos-kpi-label">🤝 Tổng Nợ Cần Thu (People)</div><div class="fos-kpi-val">' + fmtVND(totalReceivable) + '</div></div>' +
    '<div class="fos-kpi"><div class="fos-kpi-label">🔥 Lời Cashback Kỳ 2026-11</div><div class="fos-kpi-val">' + fmtVND(totalNetProfit) + '</div></div>' +
    '<div class="fos-kpi"><div class="fos-kpi-label">🏆 Đầu Tư & Tích Lũy</div><div class="fos-kpi-val">' + fmtVND(totalWealth) + '</div></div>';
  container.appendChild(kpiDiv);

  // Tab Bar
  const tabs = [
    { id: "debts", label: "🤝 Công Nợ (Gộp theo Người & Kỳ)" },
    { id: "cards", label: "💳 24 Thẻ & Cashback Cap" },
    { id: "txns", label: "🧾 Sổ Giao Dịch & Thanh Khoản" },
    { id: "batches", label: "🏦 Batch Transfer & Tài Sản" }
  ];
  let activeTab = "debts";
  const tabBar = document.createElement("div");
  tabBar.className = "fos-tabs";
  const viewBody = document.createElement("div");
  container.appendChild(tabBar);
  container.appendChild(viewBody);

  function renderTabs() {
    tabBar.innerHTML = "";
    tabs.forEach(t => {
      const btn = document.createElement("button");
      btn.className = "fos-tab" + (activeTab === t.id ? " active" : "");
      btn.textContent = t.label;
      btn.onclick = () => { activeTab = t.id; renderTabs(); renderActiveView(); };
      tabBar.appendChild(btn);
    });
  }

  // TAB 1: PEOPLE DEBT (GROUPED BY PERSON OR FILTERED BY CYCLE)
  function renderDebtsTab() {
    viewBody.innerHTML = "";
    const allCycles = Array.from(new Set(debts.map(d => d.debt_cycle_tag).filter(Boolean))).sort().reverse();
    const allPeople = Array.from(new Set(debts.map(d => d.person_name).filter(Boolean))).sort();

    const filterBar = document.createElement("div");
    filterBar.className = "fos-filters";
    filterBar.innerHTML =
      '<label>Chế độ: <select id="f-debt-mode"><option value="person">👤 Gộp theo Người (Gọn)</option><option value="cycle">📅 Bảng phẳng theo Kỳ</option></select></label>' +
      '<label>Kỳ nợ: <select id="f-debt-cycle"><option value="ALL">Tất cả kỳ</option>' + allCycles.map(c => '<option value="' + c + '">' + c + '</option>').join("") + '</select></label>' +
      '<label>Người: <select id="f-debt-person"><option value="ALL">Tất cả (' + allPeople.length + ')</option>' + allPeople.map(p => '<option value="' + p + '">' + p + '</option>').join("") + '</select></label>' +
      '<label>Trạng thái: <select id="f-debt-status"><option value="UNPAID">🔥 Còn dư nợ (!= 0 đ)</option><option value="ALL">Tất cả (Gồm đã trả hết)</option></select></label>';
    viewBody.appendChild(filterBar);

    const contentDiv = document.createElement("div");
    viewBody.appendChild(contentDiv);

    function updateDebtView() {
      const mode = filterBar.querySelector("#f-debt-mode").value;
      const cycle = filterBar.querySelector("#f-debt-cycle").value;
      const person = filterBar.querySelector("#f-debt-person").value;
      const status = filterBar.querySelector("#f-debt-status").value;

      const filtered = debts.filter(d => {
        if (cycle !== "ALL" && d.debt_cycle_tag !== cycle) return false;
        if (person !== "ALL" && d.person_name !== person) return false;
        if (status === "UNPAID" && Math.round(Number(d.net_debt || 0)) === 0) return false;
        return true;
      });

      if (mode === "person") {
        // Group by person_name
        const byPerson = {};
        filtered.forEach(d => {
          const p = d.person_name || "Khác";
          if (!byPerson[p]) {
            byPerson[p] = { person_name: p, sheet_url: d.sheet_url, total_orig: 0, total_cb: 0, total_final: 0, total_repaid: 0, total_net: 0, cycles: [] };
          }
          byPerson[p].total_orig += Number(d.total_original || 0);
          byPerson[p].total_cb += Number(d.total_cashback || 0);
          byPerson[p].total_final += Number(d.total_final_price || 0);
          byPerson[p].total_repaid += Number(d.total_repaid || 0);
          byPerson[p].total_net += Number(d.net_debt || 0);
          if (!byPerson[p].sheet_url && d.sheet_url) byPerson[p].sheet_url = d.sheet_url;
          byPerson[p].cycles.push(d);
        });

        const groups = Object.values(byPerson).sort((a, b) => b.total_net - a.total_net);
        if (groups.length === 0) {
          contentDiv.innerHTML = "<p>Không có khoản nợ nào khớp bộ lọc.</p>";
          return;
        }
        contentDiv.innerHTML = groups.map((g, idx) => {
          const netCls = Math.round(g.total_net) > 0 ? "fos-debt-pos" : "fos-debt-zero";
          const sheetLink = g.sheet_url ? '<a href="' + g.sheet_url + '" target="_blank" style="margin-left:8px;font-size:12px;">📄 Google Sheet</a>' : "";
          const rowsHtml = g.cycles.map(c =>
            '<tr>' +
              '<td><b>' + c.debt_cycle_tag + '</b></td>' +
              '<td class="fos-num">' + fmtVND(c.total_original) + '</td>' +
              '<td class="fos-num">' + fmtVND(c.total_cashback) + '</td>' +
              '<td class="fos-num">' + fmtVND(c.total_final_price) + '</td>' +
              '<td class="fos-num">' + fmtVND(c.total_repaid) + '</td>' +
              '<td class="fos-num ' + (Number(c.net_debt) > 0 ? "fos-debt-pos" : "fos-debt-zero") + '">' + fmtVND(c.net_debt) + '</td>' +
              '<td class="fos-num">' + c.txn_count + ' GD</td>' +
            '</tr>'
          ).join("");
          return (
            '<details class="fos-person-card" ' + (idx < 3 ? "open" : "") + '>' +
              '<summary class="fos-person-summary">' +
                '<div>👤 <b>' + g.person_name + '</b> <span class="fos-badge">' + g.cycles.length + ' kỳ</span>' + sheetLink + '</div>' +
                '<div>Tổng còn nợ: <span class="' + netCls + '">' + fmtVND(g.total_net) + '</span></div>' +
              '</summary>' +
              '<div style="padding: 0 12px 10px;">' +
                '<table class="fos-table">' +
                  '<thead><tr><th>Kỳ nợ</th><th class="fos-num">Tổng gốc</th><th class="fos-num">Cashback chia</th><th class="fos-num">Phải trả</th><th class="fos-num">Đã trả</th><th class="fos-num">Còn nợ (Net)</th><th class="fos-num">Số GD</th></tr></thead>' +
                  '<tbody>' + rowsHtml + '</tbody>' +
                '</table>' +
              '</div>' +
            '</details>'
          );
        }).join("");
      } else {
        contentDiv.innerHTML =
          '<table class="fos-table">' +
            '<thead><tr><th>Người nợ</th><th>Kỳ nợ</th><th class="fos-num">Tổng gốc</th><th class="fos-num">Cashback</th><th class="fos-num">Phải trả</th><th class="fos-num">Đã trả</th><th class="fos-num">Dư nợ còn lại</th><th>Sheet</th></tr></thead>' +
            '<tbody>' +
              filtered.map(d =>
                '<tr>' +
                  '<td><b>' + d.person_name + '</b></td>' +
                  '<td>' + d.debt_cycle_tag + '</td>' +
                  '<td class="fos-num">' + fmtVND(d.total_original) + '</td>' +
                  '<td class="fos-num">' + fmtVND(d.total_cashback) + '</td>' +
                  '<td class="fos-num">' + fmtVND(d.total_final_price) + '</td>' +
                  '<td class="fos-num">' + fmtVND(d.total_repaid) + '</td>' +
                  '<td class="fos-num ' + (Number(d.net_debt) > 0 ? "fos-debt-pos" : "fos-debt-zero") + '">' + fmtVND(d.net_debt) + '</td>' +
                  '<td>' + (d.sheet_url ? '<a href="' + d.sheet_url + '" target="_blank">Mở</a>' : '—') + '</td>' +
                '</tr>'
              ).join("") +
            '</tbody>' +
          '</table>';
      }
    }

    filterBar.querySelectorAll("select").forEach(s => { s.onchange = updateDebtView; });
    updateDebtView();
  }

  // TAB 2: CREDIT CARDS & CASHBACK CAPS
  function renderCardsTab() {
    viewBody.innerHTML = "";
    const allCycles = Array.from(new Set(cashback.map(c => c.cycle_tag).filter(Boolean))).sort().reverse();

    const filterBar = document.createElement("div");
    filterBar.className = "fos-filters";
    filterBar.innerHTML =
      '<label>Kỳ SK: <select id="f-cb-cycle"><option value="' + (allCycles[0] || "ALL") + '">' + (allCycles[0] || "Mới nhất") + '</option><option value="ALL">Tất cả kỳ</option>' + allCycles.slice(1).map(c => '<option value="' + c + '">' + c + '</option>').join("") + '</select></label>' +
      '<label>Min-Spend: <select id="f-cb-min"><option value="ALL">Tất cả</option><option value="NEED">⏳ Chưa đạt Min-Spend</option><option value="MET">✅ Đã đạt Min-Spend</option></select></label>' +
      '<label>Tìm thẻ: <input id="f-cb-q" type="text" placeholder="Shinhan, VIB, VPBank..." /></label>';
    viewBody.appendChild(filterBar);

    const contentDiv = document.createElement("div");
    viewBody.appendChild(contentDiv);

    const balByCard = {};
    balances.filter(b => b.type === "credit_card").forEach(b => { balByCard[b.account_name] = b; });

    function updateCardsView() {
      const cyc = filterBar.querySelector("#f-cb-cycle").value;
      const minMode = filterBar.querySelector("#f-cb-min").value;
      const q = filterBar.querySelector("#f-cb-q").value.trim().toLowerCase();

      const filtered = cashback.filter(r => {
        if (cyc !== "ALL" && r.cycle_tag !== cyc) return false;
        if (minMode === "NEED" && r.is_min_spend_met) return false;
        if (minMode === "MET" && !r.is_min_spend_met) return false;
        if (q && !String(r.account_name || "").toLowerCase().includes(q)) return false;
        return true;
      });

      contentDiv.innerHTML =
        '<table class="fos-table">' +
          '<thead><tr><th>Thẻ tín dụng</th><th>Kỳ SK</th><th class="fos-num">Đã chi tiêu</th><th class="fos-num">Min Spend</th><th>ĐK Hoàn</th><th class="fos-num">Cap còn trống</th><th class="fos-num">Lời ròng (Profit)</th><th class="fos-num">Hạn mức khả dụng</th></tr></thead>' +
          '<tbody>' +
            filtered.map(r => {
              const b = balByCard[r.account_name] || {};
              return (
                '<tr>' +
                  '<td><b>' + r.account_name + '</b></td>' +
                  '<td>' + r.cycle_tag + '</td>' +
                  '<td class="fos-num">' + fmtVND(r.spent_amount) + '</td>' +
                  '<td class="fos-num">' + fmtVND(r.min_spend_required) + '</td>' +
                  '<td>' + (r.is_min_spend_met ? "✅ Đạt" : ("⏳ Thiếu " + fmtVND(r.min_spend_needed))) + '</td>' +
                  '<td class="fos-num">' + (r.remaining_cb_cap !== null && r.remaining_cb_cap !== undefined ? fmtVND(r.remaining_cb_cap) : "∞") + '</td>' +
                  '<td class="fos-num"><b>' + fmtVND(r.net_vol_profit) + '</b></td>' +
                  '<td class="fos-num">' + (b.available_balance !== undefined ? fmtVND(b.available_balance) : "—") + '</td>' +
                '</tr>'
              );
            }).join("") +
          '</tbody>' +
        '</table>';
    }

    filterBar.querySelectorAll("select").forEach(s => { s.onchange = updateCardsView; });
    filterBar.querySelector("#f-cb-q").oninput = updateCardsView;
    updateCardsView();
  }

  // TAB 3: TRANSACTIONS & LIQUID BALANCES
  function renderTxnsTab() {
    viewBody.innerHTML = "";
    const allCycles = Array.from(new Set(txns.map(t => t.persisted_cycle_tag).filter(Boolean))).sort().reverse();
    const allAccounts = Array.from(new Set(txns.map(t => t.account_name).filter(Boolean))).sort();
    const allPeople = Array.from(new Set(txns.map(t => t.person_name).filter(Boolean))).sort();

    const filterBar = document.createElement("div");
    filterBar.className = "fos-filters";
    filterBar.innerHTML =
      '<label>Kỳ SK: <select id="f-tx-cycle"><option value="ALL">Tất cả kỳ</option>' + allCycles.map(c => '<option value="' + c + '">' + c + '</option>').join("") + '</select></label>' +
      '<label>Tài khoản/Thẻ: <select id="f-tx-acc"><option value="ALL">Tất cả TK/Thẻ</option>' + allAccounts.map(a => '<option value="' + a + '">' + a + '</option>').join("") + '</select></label>' +
      '<label>Người nợ: <select id="f-tx-person"><option value="ALL">Tất cả</option>' + allPeople.map(p => '<option value="' + p + '">' + p + '</option>').join("") + '</select></label>' +
      '<label>Loại: <select id="f-tx-type"><option value="ALL">Tất cả</option><option value="expense">Chi tiêu (expense)</option><option value="income">Thu vào (income)</option></select></label>' +
      '<label>Tìm: <input id="f-tx-q" type="text" placeholder="Nội dung, số tiền..." /></label>';
    viewBody.appendChild(filterBar);

    const contentDiv = document.createElement("div");
    viewBody.appendChild(contentDiv);

    function updateTxnsView() {
      const cyc = filterBar.querySelector("#f-tx-cycle").value;
      const acc = filterBar.querySelector("#f-tx-acc").value;
      const per = filterBar.querySelector("#f-tx-person").value;
      const typ = filterBar.querySelector("#f-tx-type").value;
      const q = filterBar.querySelector("#f-tx-q").value.trim().toLowerCase();

      const filtered = txns.filter(t => {
        if (cyc !== "ALL" && t.persisted_cycle_tag !== cyc) return false;
        if (acc !== "ALL" && t.account_name !== acc) return false;
        if (per !== "ALL" && t.person_name !== per) return false;
        if (typ !== "ALL" && t.type !== typ) return false;
        if (q && !(String(t.notes || "").toLowerCase().includes(q) || String(t.account_name || "").toLowerCase().includes(q) || String(t.amount || "").includes(q))) return false;
        return true;
      }).slice(0, 80);

      const sumAmt = filtered.reduce((s, t) => s + Number(t.amount || 0), 0);
      contentDiv.innerHTML =
        '<div style="margin-bottom:8px;font-size:12px;color:var(--text-muted);">Hiển thị <b>' + filtered.length + '</b> giao dịch — Tổng gốc: <b>' + fmtVND(sumAmt) + '</b></div>' +
        '<table class="fos-table">' +
          '<thead><tr><th>Thời gian</th><th>Loại</th><th>Tài khoản/Thẻ</th><th>Người nợ</th><th class="fos-num">Số tiền gốc</th><th class="fos-num">Sau Cashback</th><th>Nội dung</th><th>Kỳ SK</th></tr></thead>' +
          '<tbody>' +
            filtered.map(t =>
              '<tr>' +
                '<td>' + t.ngay + '</td>' +
                '<td>' + (t.subtype === "repayment" ? "💰 Thu nợ" : t.type) + '</td>' +
                '<td><b>' + (t.account_name || "—") + '</b></td>' +
                '<td>' + (t.person_name || "—") + '</td>' +
                '<td class="fos-num">' + fmtVND(t.amount) + '</td>' +
                '<td class="fos-num">' + fmtVND(t.final_price) + '</td>' +
                '<td>' + (t.notes || "") + '</td>' +
                '<td>' + (t.persisted_cycle_tag || "—") + '</td>' +
              '</tr>'
            ).join("") +
          '</tbody>' +
        '</table>';
    }

    filterBar.querySelectorAll("select").forEach(s => { s.onchange = updateTxnsView; });
    filterBar.querySelector("#f-tx-q").oninput = updateTxnsView;
    updateTxnsView();
  }

  // TAB 4: BATCH TRANSFER & WEALTH
  function renderBatchesTab() {
    viewBody.innerHTML = "";
    const allBanks = Array.from(new Set(batches.map(b => b.source_bank_type).filter(Boolean))).sort();

    const filterBar = document.createElement("div");
    filterBar.className = "fos-filters";
    filterBar.innerHTML =
      '<label>Ngân hàng Batch: <select id="f-bt-bank"><option value="ALL">Tất cả (' + allBanks.join(", ") + ')</option>' + allBanks.map(b => '<option value="' + b + '">' + b + '</option>').join("") + '</select></label>' +
      '<label>Cơ chế trả: <select id="f-bt-mode"><option value="ALL">Tất cả</option><option value="LINKED_BANK_WAIT_DEBIT">⏳ Chờ trích nợ TK liên kết</option><option value="DIRECT_CARD_PAY">⚡ Trả thẳng thẻ</option></select></label>';
    viewBody.appendChild(filterBar);

    const contentDiv = document.createElement("div");
    viewBody.appendChild(contentDiv);

    function updateBatchesView() {
      const bnk = filterBar.querySelector("#f-bt-bank").value;
      const md = filterBar.querySelector("#f-bt-mode").value;
      const filtered = batches.filter(i => {
        if (bnk !== "ALL" && i.source_bank_type !== bnk) return false;
        if (md !== "ALL" && i.transfer_mode !== md) return false;
        return true;
      });
      contentDiv.innerHTML =
        '<table class="fos-table">' +
          '<thead><tr><th>Batch</th><th>Nguồn</th><th>Thẻ đích</th><th>TK Bank liên kết</th><th>Cơ chế</th><th class="fos-num">Số tiền</th><th>Trạng thái</th><th>Ghi chú</th></tr></thead>' +
          '<tbody>' +
            filtered.map(i =>
              '<tr>' +
                '<td><b>' + i.batch_name + '</b></td>' +
                '<td>' + i.source_bank_type + '</td>' +
                '<td>' + (i.target_card_name || "—") + '</td>' +
                '<td>' + (i.cleared_linked_bank_name || "Trả thẳng") + '</td>' +
                '<td>' + (i.transfer_mode === "LINKED_BANK_WAIT_DEBIT" ? "⏳ Chờ trích nợ TK" : "⚡ Trả thẳng thẻ") + '</td>' +
                '<td class="fos-num"><b>' + fmtVND(i.amount) + '</b></td>' +
                '<td>' + i.item_status + '</td>' +
                '<td>' + (i.note || "") + '</td>' +
              '</tr>'
            ).join("") +
          '</tbody>' +
        '</table>';
    }

    filterBar.querySelectorAll("select").forEach(s => { s.onchange = updateBatchesView; });
    updateBatchesView();
  }

  function renderActiveView() {
    if (activeTab === "debts") renderDebtsTab();
    else if (activeTab === "cards") renderCardsTab();
    else if (activeTab === "txns") renderTxnsTab();
    else renderBatchesTab();
  }

  renderTabs();
  renderActiveView();
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
