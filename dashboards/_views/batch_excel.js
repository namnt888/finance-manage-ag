/**
 * BatchExcelView — Modular OOP DataviewJS Controller for Obsidian (Dashboard 10)
 * Tracks Card Auto-Pay Batches & Legacy Batch Items (MBB / VIB), shows exact batch totals,
 * lets user download CSV locally, and copies 1-click CLI commands to generate bank-ready .xlsx
 * cloned byte-for-byte from batches/templates/{mbb,vib}.xlsx.
 *
 * Compatible with macOS & iPadOS Obsidian (no node, no require).
 */
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const BRIDGE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev";

const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " ₫";
const escHtml = (s) => String(s ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

function detectBankCode(sourceName) {
  const s = String(sourceName || "").toLowerCase();
  if (s.includes("vib")) return "VIB";
  if (s.includes("mb") || s.includes("mbb")) return "MBB";
  if (s.includes("vcb") || s.includes("vietcombank")) return "VCB";
  if (s.includes("vpbank") || s.includes("vpb")) return "VPB";
  if (s.includes("shinhan")) return "SHBVN";
  if (s.includes("tcb") || s.includes("techcombank")) return "TCB";
  return "OTHER";
}

class BatchExcelView {
  constructor(dv, app, Notice) {
    this.dv = dv;
    this.app = app;
    this.Notice = Notice;
    this.snap = null;
    this.isLive = false;
    this.acctByName = {};
    this.state = {
      cycle: "ALL",
      bank: "ALL",
      status: "ALL",
      search: "",
    };
  }

  getToken() {
    try { return localStorage.getItem("ep_bridge_token") || ""; } catch (e) { return ""; }
  }

  setToken(tok) {
    try {
      if (tok) localStorage.setItem("ep_bridge_token", tok);
      else localStorage.removeItem("ep_bridge_token");
    } catch (e) {}
  }

  async copyText(text, label = "Nội dung") {
    let ok = false;
    try { await navigator.clipboard.writeText(String(text)); ok = true; } catch (e) {}
    if (!ok) {
      const el = document.createElement("textarea");
      el.value = String(text);
      el.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(el);
      el.select();
      try { ok = document.execCommand("copy"); } catch (e) {}
      el.remove();
    }
    if (typeof this.Notice === "function") new this.Notice(ok ? `📋 Đã sao chép ${label}` : "Không thể sao chép");
  }

  downloadCsv(filename, headers, rows) {
    const csvEscape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.map(csvEscape).join(","), ...rows.map((r) => r.map(csvEscape).join(","))];
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (typeof this.Notice === "function") new this.Notice(`📥 Đã tải ${filename}`);
  }

  promptTokenModal() {
    return new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;";
      bd.innerHTML = `
        <div style="background:var(--background-primary);border:1px solid var(--background-modifier-border);border-radius:10px;padding:16px;width:min(400px,90vw);color:var(--text-normal);">
          <h4 style="margin:0 0 8px;">⚡ Kết nối Live DB (Turso)</h4>
          <p style="font-size:12px;color:var(--text-muted);margin:0 0 10px;">Nhập <code>BRIDGE_API_TOKEN</code> 1 lần duy nhất:</p>
          <input type="password" id="bx-tok-in" placeholder="Dán BRIDGE_API_TOKEN..." style="width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-secondary);color:var(--text-normal);margin-bottom:10px;box-sizing:border-box;" />
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="bx-tok-no" class="bx-btn">Huỷ</button>
            <button type="button" id="bx-tok-ok" class="bx-btn active">Lưu & Kết nối</button>
          </div>
        </div>`;
      const done = (v) => { bd.remove(); resolve(v); };
      bd.querySelector("#bx-tok-no").onclick = () => done("");
      bd.querySelector("#bx-tok-ok").onclick = () => done((bd.querySelector("#bx-tok-in")?.value || "").trim());
      bd.querySelector("#bx-tok-in").onkeydown = (e) => { if (e.key === "Enter") done((e.target.value || "").trim()); };
      document.body.appendChild(bd);
      setTimeout(() => bd.querySelector("#bx-tok-in")?.focus(), 40);
    });
  }

  async loadLocalSnapshot() {
    try {
      if (await this.app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
        this.snap = JSON.parse(await this.app.vault.adapter.read(SNAPSHOT_REL_PATH));
        this.indexAccounts();
      }
    } catch (e) {
      this.snap = null;
    }
  }

  async fetchLiveSnapshot(tok) {
    const res = await fetch(`${BRIDGE_URL}/api/full-snapshot?_t=${Date.now()}`, {
      headers: { "X-Bridge-Token": tok },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const fresh = await res.json();
    this.snap = fresh;
    this.indexAccounts();
    try { await this.app.vault.adapter.write(SNAPSHOT_REL_PATH, JSON.stringify(fresh)); } catch (e) {}
  }

  indexAccounts() {
    this.acctByName = {};
    for (const a of (this.snap?.balances || [])) {
      if (a.account_name) this.acctByName[String(a.account_name).toLowerCase()] = a;
    }
  }

  buildAutopayGroups() {
    const raw = Array.isArray(this.snap?.autopay_cycles) ? this.snap.autopay_cycles : [];
    const byCycle = new Map();
    for (const row of raw) {
      const key = row.cycle_id || `${row.cycle_month}|${row.cluster_key}`;
      if (!byCycle.has(key)) {
        const src = row.source_account_name || "Chưa gán Bank";
        byCycle.set(key, {
          cycle_id: key,
          cycle_month: row.cycle_month || "—",
          cluster_key: row.cluster_key || "",
          cluster_name: row.cluster_name || "Batch Cluster",
          source_account_name: src,
          bank_code: detectBankCode(src),
          due_date: String(row.due_date || "").slice(0, 10) || "—",
          status: row.status || "missing_batch",
          total_amount: Number(row.total_amount || 0),
          items: [],
        });
      }
      if (row.item_id || row.card_account_name) {
        const cardMeta = this.acctByName[String(row.card_account_name || "").toLowerCase()] || {};
        byCycle.get(key).items.push({
          item_id: row.item_id || "",
          card_account_name: row.card_account_name || "—",
          account_number: cardMeta.account_number || "—",
          receiver_name: cardMeta.receiver_name || "NGUYEN THANH NAM",
          statement_amount: Number(row.statement_amount || 0),
          item_status: row.item_status || row.status || "pending",
        });
      }
    }
    const groups = Array.from(byCycle.values());
    for (const g of groups) {
      const sumItems = g.items.reduce((s, it) => s + Number(it.statement_amount || 0), 0);
      if (sumItems > 0) g.total_amount = sumItems;
    }
    return groups.sort((a, b) => String(b.cycle_month).localeCompare(String(a.cycle_month)) || String(a.due_date).localeCompare(String(b.due_date)));
  }

  injectStyles(root) {
    const style = document.createElement("style");
    style.textContent = `
      .bx-root { font-family: var(--font-interface); color: var(--text-normal); margin-top: 6px; display: flex; flex-direction: column; gap: 12px; }
      .bx-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 10px 12px; }
      .bx-search { flex: 1; min-width: 190px; display: flex; align-items: center; gap: 6px; background: var(--background-primary); border: 1.5px solid var(--interactive-accent); border-radius: 8px; padding: 4px 10px; }
      .bx-search input { border: none !important; background: transparent !important; width: 100%; font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; }
      .bx-select, .bx-btn { padding: 5px 9px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; cursor: pointer; }
      .bx-btn.active { background: rgba(217,119,6,0.16); border-color: #d97706; color: #d97706; }
      .bx-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 9px; }
      .bx-kpi { padding: 10px 12px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 9px; }
      .bx-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; }
      .bx-kpi .val { font-size: 16px; font-weight: 800; margin-top: 3px; font-variant-numeric: tabular-nums; }
      .bx-kpi .sub { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
      .bx-card { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; }
      .bx-card-hdr { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--background-modifier-border); }
      .bx-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .bx-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 700; white-space: nowrap; }
      .bx-pill.mbb { background: rgba(37,99,235,0.16); color: #3b82f6; }
      .bx-pill.vib { background: rgba(217,119,6,0.18); color: #f59e0b; }
      .bx-pill.paid { background: rgba(22,163,74,0.18); color: #22c55e; }
      .bx-pill.pending { background: rgba(225,29,72,0.14); color: #f43f5e; }
      .bx-pill.muted { background: rgba(148,163,184,0.2); color: var(--text-muted); }
      .bx-table-wrap { overflow-x: auto; }
      .bx-table { width: 100%; border-collapse: collapse; font-size: 12px; }
      .bx-table th, .bx-table td { padding: 6px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; }
      .bx-table th { font-size: 11px; text-transform: uppercase; color: var(--text-muted); font-weight: 700; }
      .bx-table td.num, .bx-table th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .bx-muted { color: var(--text-muted); font-size: 11.5px; }
    `;
    root.appendChild(style);
  }

  render() {
    const groups = this.buildAutopayGroups();
    const cycles = Array.from(new Set(groups.map((g) => g.cycle_month).filter((c) => c && c !== "—"))).sort().reverse();
    const prevCycle = this.state.cycle;
    this.cycleSelect.innerHTML = `<option value="ALL">📅 Tất cả kỳ (${cycles.length})</option>` +
      cycles.map((c) => `<option value="${escHtml(c)}" ${c === prevCycle ? "selected" : ""}>📅 Kỳ ${escHtml(c)}</option>`).join("");
    if (prevCycle !== "ALL" && !cycles.includes(prevCycle)) this.state.cycle = "ALL";

    const q = this.state.search.trim().toLowerCase();
    const filtered = groups.filter((g) => {
      if (this.state.cycle !== "ALL" && g.cycle_month !== this.state.cycle) return false;
      if (this.state.bank !== "ALL" && g.bank_code !== this.state.bank) return false;
      const isPaid = g.status === "completed" || g.status === "paid";
      if (this.state.status === "PENDING" && isPaid) return false;
      if (this.state.status === "PAID" && !isPaid) return false;
      if (q) {
        const hay = `${g.cluster_name} ${g.source_account_name} ${g.cycle_month} ${g.items.map((i) => i.card_account_name).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalAll = filtered.reduce((s, g) => s + Number(g.total_amount || 0), 0);
    const totalPending = filtered.filter((g) => g.status !== "completed" && g.status !== "paid").reduce((s, g) => s + Number(g.total_amount || 0), 0);
    const totalPaid = filtered.filter((g) => g.status === "completed" || g.status === "paid").reduce((s, g) => s + Number(g.total_amount || 0), 0);
    const totalItems = filtered.reduce((s, g) => s + g.items.length, 0);

    this.kpiEl.innerHTML = `
      <div class="bx-kpi">
        <div class="lbl">Tổng tiền Batch đang lọc</div>
        <div class="val" style="color:var(--interactive-accent);">${fmtVND(totalAll)}</div>
        <div class="sub">${filtered.length} cụm · ${totalItems} dòng lệnh</div>
      </div>
      <div class="bx-kpi">
        <div class="lbl">Đang chờ chuyển (PENDING)</div>
        <div class="val" style="color:#f43f5e;">${fmtVND(totalPending)}</div>
        <div class="sub">Cần xuất .xlsx MBB / VIB</div>
      </div>
      <div class="bx-kpi">
        <div class="lbl">Đã chuyển & Hạch toán (PAID)</div>
        <div class="val" style="color:#22c55e;">${fmtVND(totalPaid)}</div>
        <div class="sub">Đã đồng bộ Turso</div>
      </div>
      <div class="bx-kpi">
        <div class="lbl">Templates hỗ trợ (.xlsx gốc)</div>
        <div class="val">MBB · VIB</div>
        <div class="sub">Clone 100% XML tại <code>batches/templates/</code></div>
      </div>
    `;

    this.listEl.innerHTML = "";
    if (!filtered.length) {
      this.listEl.innerHTML = `<div class="bx-card"><p class="bx-muted">Không có batch nào khớp bộ lọc hiện tại. Bấm <strong>🔄 Live DB</strong> hoặc tạo batch mới qua Gemini <code>/mcp/os</code> / Telegram <code>/autopay</code>.</p></div>`;
    } else {
      for (const g of filtered) {
        const isPaid = g.status === "completed" || g.status === "paid";
        const bankPillCls = g.bank_code === "VIB" ? "vib" : g.bank_code === "MBB" ? "mbb" : "muted";
        const cliBank = g.bank_code === "MBB" ? "MBB" : "VIB";
        const cliCmd = `python3 scripts/batch_xlsx.py generate --bank ${cliBank} --from-autopay-month ${g.cycle_month}`;

        const card = document.createElement("div");
        card.className = "bx-card";
        card.innerHTML = `
          <div class="bx-card-hdr">
            <div>
              <strong>${escHtml(g.cluster_name)}</strong>
              <span class="bx-pill ${bankPillCls}">${escHtml(g.bank_code)} · ${escHtml(g.source_account_name)}</span>
              <span class="bx-pill ${isPaid ? "paid" : "pending"}">${isPaid ? "✅ PAID" : `⏳ ${escHtml(g.status)}`}</span>
              <div class="bx-muted" style="margin-top:3px;">Kỳ <code>${escHtml(g.cycle_month)}</code> • Hạn TT: <code>${escHtml(g.due_date)}</code> • Tổng batch: <strong style="color:var(--text-normal);">${fmtVND(g.total_amount)}</strong></div>
            </div>
            <div class="bx-actions">
              <button type="button" class="bx-btn" data-act="copy-total">📋 Copy tổng</button>
              <button type="button" class="bx-btn" data-act="copy-cli">⚡ Copy lệnh .xlsx (${cliBank})</button>
              <button type="button" class="bx-btn" data-act="send-tg">📤 Gửi .xlsx về Tele</button>
              <button type="button" class="bx-btn active" data-act="dl-csv">📥 Tải CSV</button>
            </div>
          </div>
          <div class="bx-table-wrap">
            <table class="bx-table">
              <thead>
                <tr>
                  <th>STT</th>
                  <th>Thẻ / TK nhận</th>
                  <th>Người thụ hưởng</th>
                  <th>STK nhận</th>
                  <th class="num">Số tiền</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                ${g.items.length ? g.items.map((it, idx) => `
                  <tr>
                    <td>${idx + 1}</td>
                    <td>${escHtml(it.card_account_name)}</td>
                    <td>${escHtml(it.receiver_name)}</td>
                    <td><code>${escHtml(it.account_number)}</code></td>
                    <td class="num" style="font-weight:700;">${fmtVND(it.statement_amount)}</td>
                    <td><span class="bx-pill ${it.item_status === "paid" ? "paid" : "pending"}">${escHtml(it.item_status)}</span></td>
                  </tr>`).join("") : `<tr><td colspan="6" class="bx-muted">Chưa có dòng thẻ nào trong cụm này.</td></tr>`}
              </tbody>
            </table>
          </div>
        `;

        card.querySelector('[data-act="copy-total"]').onclick = () => this.copyText(Math.round(g.total_amount), `tổng tiền ${fmtVND(g.total_amount)}`);
        card.querySelector('[data-act="copy-cli"]').onclick = () => this.copyText(cliCmd, `lệnh xuất .xlsx (${cliBank})`);
        card.querySelector('[data-act="send-tg"]').onclick = async (ev) => {
          const btn = ev.currentTarget;
          let tok = this.getToken();
          if (!tok) { tok = await this.promptTokenModal(); if (!tok) return; this.setToken(tok); }
          btn.textContent = "⏳...";
          try {
            const res = await fetch(`${BRIDGE_URL}/api/batch-export`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Bridge-Token": tok },
              body: JSON.stringify({ bank: cliBank, cycle_month: g.cycle_month, send_telegram: true }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            if (typeof this.Notice === "function") new this.Notice(`✅ Đang gửi ${cliBank}_Batch_${g.cycle_month}.xlsx (${fmtVND(data.total_amount)}) về Telegram!`);
          } catch (err) {
            if (typeof this.Notice === "function") new this.Notice(`⚠️ Lỗi xuất .xlsx: ${err.message}`);
          } finally {
            btn.textContent = "📤 Gửi .xlsx về Tele";
          }
        };
        card.querySelector('[data-act="dl-csv"]').onclick = () => {
          const fname = `${cliBank}_Batch_${g.cycle_month}_${g.cluster_key || "cluster"}.csv`.replace(/[^a-zA-Z0-9._-]/g, "_");
          this.downloadCsv(
            fname,
            ["STT", "Nguoi_Thu_Huong", "STK_Nhan", "So_Tien", "Noi_Dung", "Ngan_Hang_Nguon", "Trang_Thai"],
            g.items.map((it, idx) => [
              idx + 1,
              it.receiver_name,
              it.account_number,
              Math.round(it.statement_amount),
              `Batch ${g.cycle_month} ${it.card_account_name}`,
              g.source_account_name,
              it.item_status,
            ]),
          );
        };
        this.listEl.appendChild(card);
      }
    }

    // Legacy batch_items history table
    const legacy = Array.isArray(this.snap?.batches) ? this.snap.batches.slice(0, 30) : [];
    if (legacy.length) {
      this.legacyEl.style.display = "block";
      this.legacyEl.innerHTML = `
        <div class="bx-card-hdr">
          <strong>📚 Lịch Sử Batch Items (${legacy.length} dòng gần nhất)</strong>
          <span class="bx-muted">Từ bảng <code>batches</code> / <code>batch_items</code></span>
        </div>
        <div class="bx-table-wrap">
          <table class="bx-table">
            <thead>
              <tr><th>Kỳ</th><th>Batch</th><th>Bank nguồn</th><th>Thẻ nhận</th><th>TK chờ trích nợ</th><th class="num">Số tiền</th><th>Trạng thái</th></tr>
            </thead>
            <tbody>
              ${legacy.map((b) => `
                <tr>
                  <td><code>${escHtml(b.month_year || "—")}</code></td>
                  <td>${escHtml(b.batch_name || b.phase_name || "—")}</td>
                  <td>${escHtml(b.source_account_name || "—")}</td>
                  <td>${escHtml(b.target_card_name || "—")}</td>
                  <td>${escHtml(b.cleared_linked_bank_name || "Trả thẳng thẻ")}</td>
                  <td class="num" style="font-weight:700;">${fmtVND(b.amount)}</td>
                  <td><span class="bx-pill ${b.item_status === "completed" || b.item_status === "paid" ? "paid" : "pending"}">${escHtml(b.item_status || "pending")}</span></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      `;
    } else {
      this.legacyEl.style.display = "none";
    }
  }

  async mount() {
    const root = this.dv.el("div", "", { cls: "bx-root" });
    this.injectStyles(root);
    await this.loadLocalSnapshot();

    const savedTok = this.getToken();
    if (savedTok) {
      try { await this.fetchLiveSnapshot(savedTok); this.isLive = true; } catch (e) { this.isLive = false; }
    }

    const toolbar = document.createElement("div");
    toolbar.className = "bx-toolbar";

    const btnLive = document.createElement("button");
    btnLive.type = "button";
    btnLive.className = "bx-btn";
    const syncBtn = () => {
      btnLive.style.borderColor = this.isLive ? "#16a34a" : "var(--background-modifier-border)";
      btnLive.style.color = this.isLive ? "#16a34a" : "var(--text-normal)";
      btnLive.textContent = this.isLive ? "⚡ Live DB (ON)" : "🔄 Live DB";
    };
    syncBtn();
    btnLive.onclick = async () => {
      let tok = this.getToken();
      if (!tok) {
        tok = await this.promptTokenModal();
        if (!tok) return;
        this.setToken(tok);
      }
      btnLive.textContent = "⏳...";
      try {
        await this.fetchLiveSnapshot(tok);
        this.isLive = true;
        syncBtn();
        this.render();
      } catch (err) {
        if (/HTTP 401/i.test(err.message)) this.setToken("");
        this.isLive = false;
        syncBtn();
        if (typeof this.Notice === "function") new this.Notice(`Lỗi Live DB: ${err.message}`);
      }
    };
    toolbar.appendChild(btnLive);

    this.cycleSelect = document.createElement("select");
    this.cycleSelect.className = "bx-select";
    this.cycleSelect.onchange = (e) => { this.state.cycle = e.target.value; this.render(); };
    toolbar.appendChild(this.cycleSelect);

    const selBank = document.createElement("select");
    selBank.className = "bx-select";
    selBank.innerHTML = `
      <option value="ALL">🏦 Tất cả Bank</option>
      <option value="MBB">🔵 MB Bank (MBB)</option>
      <option value="VIB">🟠 VIB</option>
      <option value="VCB">🟢 Vietcombank (VCB)</option>
      <option value="VPB">🟢 VPBank (VPB)</option>
    `;
    selBank.onchange = (e) => { this.state.bank = e.target.value; this.render(); };
    toolbar.appendChild(selBank);

    const selStatus = document.createElement("select");
    selStatus.className = "bx-select";
    selStatus.innerHTML = `
      <option value="ALL">📋 Tất cả trạng thái</option>
      <option value="PENDING">⏳ Chờ chuyển</option>
      <option value="PAID">✅ Đã chuyển</option>
    `;
    selStatus.onchange = (e) => { this.state.status = e.target.value; this.render(); };
    toolbar.appendChild(selStatus);

    const searchBox = document.createElement("div");
    searchBox.className = "bx-search";
    searchBox.innerHTML = `<span>🔍</span>`;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.placeholder = "Tìm cụm, thẻ, bank nguồn...";
    inp.oninput = (e) => { this.state.search = e.target.value; this.render(); };
    searchBox.appendChild(inp);
    toolbar.appendChild(searchBox);

    this.kpiEl = document.createElement("div");
    this.kpiEl.className = "bx-kpis";
    this.listEl = document.createElement("div");
    this.listEl.style.cssText = "display:flex;flex-direction:column;gap:10px;";
    this.legacyEl = document.createElement("div");
    this.legacyEl.className = "bx-card";

    root.appendChild(toolbar);
    root.appendChild(this.kpiEl);
    root.appendChild(this.listEl);
    root.appendChild(this.legacyEl);

    this.render();
  }
}

await new BatchExcelView(dv, app, Notice).mount();
