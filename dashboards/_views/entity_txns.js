/**
 * EntityPageView — Modular OOP DataviewJS Controller for Obsidian
 * Zero hardcoding: 100% driven by `dashboards/_data/neon_snapshot.json`
 */
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const COL_STORAGE_KEY = "ep_visible_cols_v2";
const COL_ORDER_KEY = "ep_col_order_v1";
const COL_WIDTH_KEY = "ep_col_widths_v1";
const LANG_STORAGE_KEY = "ep_ui_lang_v1";

const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0)));
const escAttr = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const ALL_COLS = [
  { key: "id", label: "ID", labelEn: "ID", defaultOn: true, type: "text" },
  { key: "time", label: "Ngày", labelEn: "Date", defaultOn: true, type: "date" },
  { key: "type", label: "Loại", labelEn: "Type", defaultOn: true, type: "text" },
  { key: "account", label: "Tài khoản", labelEn: "Account", defaultOn: true, type: "text" },
  { key: "notes", label: "Ghi chú", labelEn: "Notes", defaultOn: true, type: "text" },
  { key: "person", label: "Người nợ", labelEn: "Person", defaultOn: true, type: "text" },
  { key: "shop", label: "Shop", labelEn: "Shop", defaultOn: true, type: "text" },
  { key: "amount", label: "Số tiền", labelEn: "Amount", defaultOn: true, type: "number" },
  { key: "back_share", label: "Back", labelEn: "Back", defaultOn: true, type: "number" },
  { key: "total_back", label: "Total Back", labelEn: "Total Back", defaultOn: true, type: "number" },
  { key: "profit", label: "Profit", labelEn: "Profit", defaultOn: true, type: "number" },
  { key: "final_price", label: "Final Price", labelEn: "Final Price", defaultOn: true, type: "number", alwaysOn: true },
  { key: "cycle", label: "Kỳ", labelEn: "Cycle", defaultOn: true, type: "text" },
  { key: "category", label: "Category", labelEn: "Category", defaultOn: true, type: "text" },
];

class EntityPageView {
  constructor(dv, app, Notice, cfg) {
    this.dv = dv;
    this.app = app;
    this.Notice = Notice;
    this.cfg = cfg || {};
    this.mode = this.cfg.mode || "account";
    this.targetName = String(this.cfg.name || "").trim();
    this.targetLower = this.targetName.toLowerCase();
    this.snap = null;
    this.acct = null;
    this.person = null;
    this.acctByName = {};
    this.personByName = {};
    this.baseTxns = [];
    this.lang = (() => { try { return localStorage.getItem(LANG_STORAGE_KEY) || "vi"; } catch (e) { return "vi"; } })();
    this.state = {
      periodScope: "CURRENT_CYCLE",
      color: "ALL",
      topN: "5",
      sort: "DATE_DESC",
      search: "",
      globalSearch: false,
      chartType: "bar",
      page: 1,
      pageSize: 50,
      colFilters: [],
    };
    this.colVis = this.loadColumnPrefs();
    this.colOrder = this.loadColOrder();
    this.colWidths = this.loadColWidths();
    this.selectedIds = new Set();
    this.showSelectedOnly = false;
  }

  loadColOrder() {
    const def = ALL_COLS.map((c) => c.key);
    try {
      const saved = JSON.parse(localStorage.getItem(COL_ORDER_KEY) || "null");
      if (Array.isArray(saved) && saved.length) {
        const valid = saved.filter((k) => def.includes(k));
        def.forEach((k) => { if (!valid.includes(k)) valid.push(k); });
        return valid;
      }
    } catch (e) {}
    return def;
  }

  saveColOrder() {
    try { localStorage.setItem(COL_ORDER_KEY, JSON.stringify(this.colOrder)); } catch (e) {}
  }

  loadColWidths() {
    try { return JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || "{}") || {}; } catch (e) { return {}; }
  }

  saveColWidths() {
    try { localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(this.colWidths)); } catch (e) {}
  }

  tr(vi, en) {
    return this.lang === "en" ? en : vi;
  }

  colLabel(c) {
    return this.lang === "en" ? (c.labelEn || c.label) : c.label;
  }

  getColDefaultForMode(c) {
    if (this.mode === "person" && c.key === "person") return false;
    if (["account", "bank", "card", "yield_pocket"].includes(this.mode) && c.key === "account") return false;
    return Boolean(c.defaultOn);
  }

  getVisibleColsForMode() {
    return ALL_COLS.filter((c) => !c.alwaysOn);
  }

  bindFloatingTooltips(container) {
    if (!container) return;
    const hideTip = () => document.querySelectorAll(".ep-float-tip").forEach((el) => el.remove());
    container.querySelectorAll(".ep-tip[data-tip]").forEach((el) => {
      el.addEventListener("mouseenter", () => {
        hideTip();
        const text = el.getAttribute("data-tip");
        if (!text) return;
        const tip = document.createElement("div");
        tip.className = "ep-float-tip";
        tip.textContent = text;
        document.body.appendChild(tip);
        const r = el.getBoundingClientRect();
        const tr = tip.getBoundingClientRect();
        let top = r.top - tr.height - 6;
        if (top < 6) top = r.bottom + 6;
        let left = r.left + r.width / 2 - tr.width / 2;
        left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, left));
        tip.style.top = `${top}px`;
        tip.style.left = `${left}px`;
      });
      el.addEventListener("mouseleave", hideTip);
      el.addEventListener("mousedown", hideTip);
      el.addEventListener("click", hideTip);
    });
  }

  toast(msg) {
    try { if (typeof this.Notice === "function") new this.Notice(msg); } catch (e) {}
    try {
      document.querySelectorAll(".ep-toast").forEach((el) => el.remove());
      const el = document.createElement("div");
      el.className = "ep-toast";
      el.textContent = msg;
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 2200);
    } catch (e) {}
  }

  formatCheckpointAt(value) {
    const parsed = new Date(value || "");
    if (Number.isNaN(parsed.getTime())) return "—";
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Ho_Chi_Minh",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(parsed);
      const part = (type) => parts.find((entry) => entry.type === type)?.value || "";
      return `${part("hour")}:${part("minute")} ${part("day")}/${part("month")}/${part("year")}`;
    } catch (e) {
      return parsed.toISOString().replace("T", " ").slice(0, 16);
    }
  }

  getNextBatchSummary() {
    if (!this.acct) return null;
    const accountName = String(this.acct.account_name || "").toLowerCase();
    const activeAutopay = (this.snap?.autopay_cycles || [])
      .filter((row) => {
        const matches = String(row.source_account_name || "").toLowerCase() === accountName
          || String(row.card_account_name || "").toLowerCase() === accountName;
        return matches && !["completed", "skipped_zero"].includes(String(row.status || "").toLowerCase());
      })
      .sort((a, b) => String(a.due_date || a.cycle_month || "").localeCompare(String(b.due_date || b.cycle_month || "")));
    if (activeAutopay.length) {
      const cycle = activeAutopay[0];
      const cycleRows = activeAutopay.filter((row) => row.cycle_id === cycle.cycle_id);
      return {
        month: cycle.cycle_month || String(cycle.due_date || "").slice(0, 7),
        name: cycle.cluster_name || null,
        status: cycle.status || cycleRows[0]?.item_status || "missing_batch",
        count: cycleRows.filter((row) => row.item_id).length || cycleRows.length,
        batch_count: 1,
        amount: Number(cycle.total_amount || 0),
      };
    }
    const rows = (this.snap?.batches || [])
      .filter((batch) => {
        const accountMatches = String(batch.source_account_name || "").toLowerCase() === accountName
          || String(batch.target_card_name || "").toLowerCase() === accountName
          || String(batch.cleared_linked_bank_name || "").toLowerCase() === accountName;
        const status = String(batch.item_status || batch.status || "").toLowerCase();
        return accountMatches && !["completed", "paid", "cancelled", "canceled", "cleared"].includes(status);
      })
      .sort((a, b) => String(a.month_year || "").localeCompare(String(b.month_year || ""))
        || String(a.created_at || "").localeCompare(String(b.created_at || "")));
    if (!rows.length) return null;
    const batchIds = new Set(rows.map((row) => row.batch_id || row.batch_item_id));
    const total = rows.reduce((sum, row) => sum + Math.abs(Number(row.amount || 0)), 0);
    const statusCounts = {};
    rows.forEach((row) => {
      const status = String(row.item_status || row.status || "pending");
      statusCounts[status] = (statusCounts[status] || 0) + 1;
    });
    const activeStatus = Object.entries(statusCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "pending";
    return {
      month: rows[0].month_year || String(rows[0].created_at || "").slice(0, 7),
      name: rows[0].batch_name || null,
      status: activeStatus,
      count: rows.length,
      batch_count: batchIds.size,
      amount: total,
    };
  }

  amountCopyButton(value, label = "") {
    const raw = String(Math.round(Number(value || 0)));
    return `<button type="button" class="ep-copy-amount" data-copy-amount="${raw}" data-copy-label="${escAttr(label)}" title="${escAttr(this.tr("Sao chép số tiền", "Copy amount"))}">⧉</button>`;
  }

  async copyValue(value, label = "") {
    const text = String(value ?? "");
    let copied = false;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (e) {}
    if (!copied) {
      const input = document.createElement("textarea");
      input.value = text;
      input.style.cssText = "position:fixed;opacity:0;pointer-events:none;";
      document.body.appendChild(input);
      input.select();
      try { copied = document.execCommand("copy"); } catch (e) {}
      input.remove();
    }
    this.toast(copied
      ? `${label || this.tr("Đã sao chép", "Copied")}: ${text}`
      : this.tr("Không thể sao chép", "Unable to copy"));
  }

  loadColumnPrefs() {
    const vis = {};
    ALL_COLS.forEach((c) => { vis[c.key] = this.getColDefaultForMode(c); });
    try {
      const saved = localStorage.getItem(`${COL_STORAGE_KEY}_${this.mode}`);
      if (saved) Object.assign(vis, JSON.parse(saved));
    } catch (e) {}
    return vis;
  }

  saveColumnPrefs() {
    try { localStorage.setItem(`${COL_STORAGE_KEY}_${this.mode}`, JSON.stringify(this.colVis)); } catch (e) {}
  }

  resolveTransferCounterparty(t) {
    const curLower = String(t.account_name || "").toLowerCase();
    const matchAcct = (raw) => {
      if (!raw) return null;
      const clean = String(raw).replace(/\(.*$/, "").trim();
      if (!clean) return null;
      const direct = this.acctByName[clean.toLowerCase()];
      if (direct && String(direct.account_name || "").toLowerCase() !== curLower) {
        return { name: direct.account_name, obj: direct };
      }
      const names = (this.snap?.balances || [])
        .map((b) => b.account_name)
        .filter((n) => n && n.toLowerCase() !== curLower)
        .sort((a, b) => b.length - a.length);
      const lowClean = clean.toLowerCase();
      for (const n of names) {
        if (lowClean.includes(n.toLowerCase())) {
          return { name: n, obj: this.acctByName[n.toLowerCase()] || null };
        }
      }
      return null;
    };

    if (t.target_account_name && String(t.target_account_name).toLowerCase() !== curLower) {
      return { name: t.target_account_name, obj: this.acctByName[String(t.target_account_name).toLowerCase()] || null };
    }
    if (t.shop_name) {
      const m = matchAcct(t.shop_name);
      if (m) return m;
    }
    const note = String(t.notes || "");
    const arrowM = note.match(/->\s*([^\n(]+)/);
    if (arrowM) {
      const m = matchAcct(arrowM[1]);
      if (m) return m;
      const rawName = arrowM[1].trim();
      if (rawName && rawName.toLowerCase() !== curLower) return { name: rawName, obj: null };
    }
    const fromM = note.match(/(?:Từ|Transfer from|From)\s+([^\n(]+?)(?:\s+chuyển|\s+sang|$)/i);
    if (fromM) {
      const m = matchAcct(fromM[1]);
      if (m) return m;
    }
    return matchAcct(note);
  }

  classifyTxn(t) {
    if (t.recon === "waiting_refund") {
      return { code: "waiting_refund", badge: this.tr("⏳ Chờ hoàn", "⏳ Refunding"), bg: "#7c3aed", amtColor: "#7c3aed", sign: (t.type === "income" || t.subtype === "repayment") ? "+" : "-", isWaitingRefund: true };
    }
    const note = String(t.notes || "");
    const lowTxt = `${note} ${t.category_name || ""}`.toLowerCase();
    if (note.startsWith("Rút ") || note.startsWith("Từ ") || note.includes("->") || t.category_name === "Internal Transfer") {
      const curObj = this.acctByName[String(t.account_name || "").toLowerCase()];
      const cp = this.resolveTransferCounterparty(t);
      const involvesYield = Boolean(curObj?.is_yield_pocket || cp?.obj?.is_yield_pocket);
      if (involvesYield) {
        const isWithdraw = note.startsWith("Rút ")
          || (t.type === "income" && Boolean(cp?.obj?.is_yield_pocket))
          || (t.type === "expense" && Boolean(curObj?.is_yield_pocket));
        if (isWithdraw) {
          return { code: "yield_withdraw", badge: this.tr("🌱↙️ Rút Yield", "🌱↙️ Yield Out"), bg: "#0d9488", amtColor: t.type === "income" ? "#16a34a" : "#0d9488", sign: t.type === "income" ? "+" : "-", rowCls: "ep-row-yield-out", cp };
        }
        return { code: "yield_deposit", badge: this.tr("🌱↗️ Nạp Yield", "🌱↗️ Yield In"), bg: "#0284c7", amtColor: "#0284c7", sign: t.type === "income" ? "+" : "-", rowCls: "ep-row-yield-in", cp };
      }
      const isIn = t.type === "income";
      return {
        code: "pocket_transfer",
        badge: isIn ? this.tr("🔄 Nhận nội bộ", "🔄 Transfer In") : this.tr("🔄 Chuyển đi", "🔄 Transfer Out"),
        bg: isIn ? "#22c55e" : "#fb7185",
        amtColor: isIn ? "#4ade80" : "#fb7185",
        sign: isIn ? "+" : "-",
        cp,
      };
    }
    if (t.type === "income" && !lowTxt.includes("thuc hien super sinh loi") && /(lãi|interest|yield|tiền lời)/i.test(lowTxt)) {
      return { code: "yield_interest", badge: this.tr("🌱 Lãi", "🌱 Interest"), bg: "#059669", amtColor: "#16a34a", sign: "+" };
    }
    if (t.type === "income" || t.subtype === "repayment") {
      return { code: "in_repay", badge: t.person_name ? this.tr("💵 Thu nợ", "💵 Repay") : this.tr("📥 Thu vào", "📥 Income"), bg: "#15803d", amtColor: "#16a34a", sign: "+" };
    }
    if (t.person_name || t.subtype === "lent") {
      return { code: "out_debt", badge: this.tr("🤝 Quẹt hộ", "🤝 Lent"), bg: "#b45309", amtColor: "#e11d48", sign: "-" };
    }
    return { code: "out_personal", badge: this.tr("💸 Chi tiêu", "💸 Spend"), bg: "#be123c", amtColor: "#e11d48", sign: "-" };
  }

  formatCycleRange(cycleTag, billingDay) {
    if (!cycleTag || !billingDay || Number(billingDay) <= 0) return cycleTag || "—";
    const parts = String(cycleTag).split("-");
    if (parts.length !== 2) return cycleTag;
    const yr = Number(parts[0]);
    const mo = Number(parts[1]);
    const bDay = Number(billingDay);
    if (!yr || !mo || !bDay) return cycleTag;
    const prevMo = mo === 1 ? 12 : mo - 1;
    const pad = (x) => String(x).padStart(2, "0");
    return `${cycleTag} (${pad(bDay)}.${pad(prevMo)}-${pad(bDay - 1 || 1)}.${pad(mo)})`;
  }

  injectStyles(root) {
    const style = document.createElement("style");
    style.textContent = `
      .ep-clean-root { font-family: var(--font-interface); color: var(--text-normal); margin-top: 6px; }
      .ep-sec { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
      .ep-sec-title { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); margin: 0 0 10px 0; display: flex; justify-content: space-between; align-items: center; }
      details.ep-sec > summary.ep-sec-title { cursor: pointer; list-style: none; margin-bottom: 0; justify-content: center; gap: 10px; text-align: center; flex-wrap: wrap; }
      details.ep-sec[open] > summary.ep-sec-title { margin-bottom: 10px; padding-bottom: 6px; border-bottom: 1px dashed var(--background-modifier-border); }
      details.ep-sec > summary.ep-sec-title::before { content: "▸ "; font-size: 11px; margin-right: 4px; }
      details.ep-sec[open] > summary.ep-sec-title::before { content: "▾ "; }
      .ep-top-bar { display: flex; justify-content: center; gap: 8px; margin-bottom: 8px; }
      .ep-toggle-all { padding: 4px 12px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-secondary); color: var(--text-normal); font-size: 11.5px; font-weight: 700; cursor: pointer; }
      .ep-summary-row { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
      .ep-thumb-card { height: 56px; width: auto; object-fit: contain; display: block; }
      .ep-thumb-icon { height: 46px; width: 46px; object-fit: contain; display: block; }
      .ep-summary-row { padding: 2px 0; }
      .ep-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 8px; flex: 1; min-width: 240px; }
      .ep-kpi { padding: 8px 10px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 8px; }
      .ep-kpi-avail { background: rgba(22,163,74,0.10); border: 1.5px solid rgba(22,163,74,0.45); }
      .ep-kpi-avail.neg { background: rgba(225,29,72,0.10); border: 1.5px solid rgba(225,29,72,0.45); }
      .ep-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; }
      .ep-kpi .val { display: flex; align-items: center; gap: 5px; font-size: 15px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
      .ep-copy-amount { width: 22px; height: 20px; padding: 0; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 12px; line-height: 1; opacity: 0.66; flex-shrink: 0; }
      .ep-copy-amount:hover { opacity: 1; color: var(--interactive-accent); border-color: var(--background-modifier-border); background: var(--background-secondary); }
      .ep-summary-status { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 2px; }
      .ep-summary-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-left: auto; }
      .ep-account-meta { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; align-items: center; }
      .ep-account-meta .ep-hdr-pill { height: 22px; padding: 0 7px; font-size: 10.5px; }
      .ep-year-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); }
      .ep-year-box { padding: 7px 10px; border-radius: 8px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); font-size: 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
      .ep-links-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); font-size: 12px; align-items: center; }
      .ep-repay-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); align-items: center; }
      .ep-repay-btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 999px; border: none; background: #15803d; color: #ffffff; font-size: 11.5px; font-weight: 700; cursor: pointer; }
      .ep-repay-btn:hover { background: #166534; }
      .ep-filter-grid { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
      .ep-search-box { flex: 1; min-width: 220px; height: 32px; box-sizing: border-box; display: flex; align-items: center; gap: 6px; background: var(--background-primary); border: 1.5px solid var(--interactive-accent); border-radius: 7px; padding: 0 8px 0 10px; }
      .ep-search-box input { border: none !important; background: transparent !important; width: 100%; height: 100%; font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; padding: 0; }
      .ep-clear-btn { display: none; align-items: center; justify-content: center; flex-shrink: 0; width: 18px; height: 18px; padding: 0; border-radius: 50%; border: none; background: rgba(148,163,184,0.22); color: var(--text-muted); cursor: pointer; transition: background 0.15s ease, color 0.15s ease, transform 0.12s ease; }
      .ep-clear-btn.visible { display: inline-flex; }
      .ep-clear-btn:hover { background: rgba(225,29,72,0.16); color: #e11d48; transform: scale(1.06); }
      .ep-reset-btn { display: inline-flex; align-items: center; gap: 4px; height: 32px; box-sizing: border-box; padding: 0 11px; border-radius: 7px; border: 1px solid #f59e0b; background: rgba(245,158,11,0.14); color: #d97706; font-size: 12px; font-weight: 700; cursor: pointer; transition: all 0.15s ease; }
      .ep-reset-btn:hover:not(:disabled) { background: rgba(245,158,11,0.24); }
      .ep-reset-btn:disabled { opacity: 0.42; cursor: not-allowed; border-color: var(--background-modifier-border); background: var(--background-primary); color: var(--text-muted); }
      .ep-quick-btn { display: inline-flex; align-items: center; gap: 4px; height: 32px; box-sizing: border-box; padding: 0 10px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap; }
      .ep-quick-btn:hover { border-color: var(--interactive-accent); }
      .ep-quick-btn.active { background: #2563eb; border-color: #2563eb; color: #ffffff; }
      .ep-th-sort { cursor: pointer; user-select: none; white-space: nowrap; }
      .ep-th-sort:hover { color: var(--text-normal); }
      .ep-select { height: 32px; box-sizing: border-box; padding: 0 9px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; cursor: pointer; }
      .ep-btn-tool { display: inline-flex; align-items: center; gap: 5px; height: 32px; box-sizing: border-box; padding: 0 11px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary-alt); color: var(--text-normal); font-size: 12px; font-weight: 700; cursor: pointer; }
      .ep-btn-tool:hover { border-color: var(--interactive-accent); background: var(--background-modifier-hover); }
      .ep-row-waiting td { background: rgba(124,58,237,0.14) !important; }
      .ep-row-waiting td:first-child { box-shadow: inset 3px 0 0 #7c3aed; }
      .ep-row-yield-out td { background: rgba(13,148,136,0.08) !important; }
      .ep-row-yield-out td:first-child { box-shadow: inset 3px 0 0 #0d9488; }
      .ep-row-yield-in td { background: rgba(2,132,199,0.08) !important; }
      .ep-row-yield-in td:first-child { box-shadow: inset 3px 0 0 #0284c7; }
      .ep-xfer-dir { display: inline-flex; align-items: center; justify-content: center; width: 58px; height: 20px; border-radius: 999px; font-size: 10.5px; font-weight: 700; white-space: nowrap; flex-shrink: 0; box-sizing: border-box; }
      .ep-xfer-to { background: rgba(244,63,94,0.12); color: #f43f5e !important; border: 1px solid rgba(244,63,94,0.32); }
      .ep-xfer-from { background: rgba(34,197,94,0.12); color: #22c55e !important; border: 1px solid rgba(34,197,94,0.32); }
      .ep-xfer-acct { display: inline-flex; align-items: center; gap: 4px; width: 145px; height: 20px; padding: 0 7px; border-radius: 999px; font-size: 10.5px; font-weight: 700; background: var(--background-primary); border: 1px solid var(--background-modifier-border); color: var(--text-normal) !important; text-decoration: none !important; overflow: hidden; white-space: nowrap; flex-shrink: 0; box-sizing: border-box; }
      .ep-xfer-acct:hover { border-color: var(--interactive-accent); }
      .ep-xfer-acct-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ep-col-panel { display: none; flex-wrap: wrap; gap: 8px 14px; padding: 10px 12px; margin-top: 8px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 8px; font-size: 12px; }
      .ep-col-panel.open { display: flex; }
      .ep-col-panel label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-weight: 600; }
      .ep-report-totals { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 8px; margin-bottom: 10px; }
      .ep-bar-row { margin-bottom: 7px; }
      .ep-bar-bg { width: 100%; height: 7px; background: rgba(148,163,184,0.22); border-radius: 999px; overflow: hidden; margin-top: 3px; }
      .ep-bar-fg { height: 100%; border-radius: 999px; }
      .ep-cb-cat-card { background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; }
      .ep-cb-cat-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; color: var(--text-muted); margin-bottom: 10px; }
      .ep-cb-cat-row { display: grid; grid-template-columns: minmax(170px, 1.4fr) 1fr auto; gap: 12px; align-items: center; padding: 7px 0; border-bottom: 1px dashed var(--background-modifier-border); }
      .ep-cb-cat-row:last-child { border-bottom: none; }
      .ep-cb-pct { display: inline-block; padding: 1px 6px; border-radius: 999px; background: rgba(22,163,74,0.14); color: #16a34a; font-size: 10.5px; font-weight: 800; margin-left: 5px; }
      .ep-cb-quota-ok { display: inline-block; padding: 2px 8px; border-radius: 999px; background: rgba(22,163,74,0.12); color: #16a34a; font-size: 11px; font-weight: 700; white-space: nowrap; }
      .ep-cb-quota-full { display: inline-block; padding: 2px 8px; border-radius: 999px; background: rgba(217,119,6,0.15); color: #d97706; font-size: 11px; font-weight: 700; white-space: nowrap; }
      .ep-bulk-bar { display: none; position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); width: min(940px, calc(100vw - 40px)); z-index: 9990; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 10px 14px; border-radius: 12px; background: #0f172a; border: 1.5px solid #38bdf8; box-shadow: 0 14px 36px rgba(0,0,0,0.48); color: #ffffff; font-size: 12.5px; font-weight: 600; }
      .ep-bulk-bar.active { display: flex; }
      .ep-bulk-metrics { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; font-variant-numeric: tabular-nums; }
      .ep-bulk-chip { display: inline-flex; align-items: center; gap: 5px; background: rgba(255,255,255,0.1); padding: 3px 8px; border-radius: 6px; font-size: 11.5px; }
      .ep-chip-copy { border: none; background: rgba(255,255,255,0.14); color: #e2e8f0; border-radius: 4px; padding: 1px 5px; font-size: 10.5px; cursor: pointer; line-height: 1.2; }
      .ep-chip-copy:hover { background: #38bdf8; color: #0f172a; }
      .ep-bulk-btn { padding: 5px 10px; border-radius: 6px; border: none; cursor: pointer; font-size: 12px; font-weight: 700; }
      .ep-table { width: max-content; min-width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .ep-table th, .ep-table td { padding: 7px 9px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; white-space: nowrap; }
      .ep-table th { color: var(--text-muted); font-weight: 600; background: var(--background-primary-alt); }
      .ep-table td.num, .ep-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
      .ep-notes-wrap { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-width: 0; }
      .ep-notes-txt { display: inline-block; flex: 1; min-width: 0; max-width: var(--ep-notes-max-width, 240px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
      .ep-acct-txt { display: inline-block; max-width: 155px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
      .ep-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; color: #ffffff !important; text-decoration: none !important; white-space: nowrap; }
      .ep-hdr-pill { display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; color: #ffffff !important; white-space: nowrap; box-sizing: border-box; }
      .ep-type-pill { min-width: 92px; display: inline-flex; align-items: center; justify-content: center; text-align: center; box-sizing: border-box; }
      .ep-person-link { text-decoration: none !important; }
      .ep-id-btn { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 5px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); font-family: var(--font-monospace); font-size: 11px; color: var(--text-muted); cursor: pointer; }
      .ep-id-btn:hover { border-color: var(--interactive-accent); color: var(--text-normal); }
      .ep-id-btn.copied { border-color: #16a34a; color: #16a34a; background: rgba(22,163,74,0.12); }
      .ep-date-info { display: inline-flex; align-items: center; justify-content: center; margin-left: 4px; font-size: 11px; color: var(--text-muted); cursor: pointer; opacity: 0.8; }
      .ep-date-info:hover { color: var(--interactive-accent); opacity: 1; }
      .ep-sync-btn { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 20px; padding: 0; border-radius: 999px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-muted); font-size: 11px; font-weight: 700; cursor: pointer; flex-shrink: 0; margin-left: auto; }
      .ep-sync-btn:hover { border-color: var(--interactive-accent); color: var(--text-normal); }
      .ep-sync-btn.hidden-sheet { border-color: #d97706; background: rgba(245,158,11,0.14); color: #d97706; }
      .ep-table tbody tr.ep-row-selected { background: rgba(56,189,248,0.15) !important; }
      .ep-tip { position: relative; }
      .ep-float-tip { position: fixed; background: #0f172a; color: #f8fafc; padding: 5px 9px; border-radius: 6px; font-size: 11.5px; font-weight: 600; white-space: nowrap; z-index: 99999; pointer-events: none; box-shadow: 0 6px 18px rgba(0,0,0,0.45); border: 1px solid rgba(148,163,184,0.35); }
      .ep-toast { position: fixed; right: 18px; bottom: 18px; z-index: 10000; background: #0f172a; color: #f8fafc; border: 1.5px solid #38bdf8; border-radius: 9px; padding: 8px 14px; font-size: 12.5px; font-weight: 700; box-shadow: 0 10px 28px rgba(0,0,0,0.4); pointer-events: none; }
      .ep-kpi-green { border: 1.5px solid #16a34a !important; background: rgba(22,163,74,0.13) !important; }
      .ep-kpi-alert { border: 1.5px solid #e11d48 !important; background: rgba(225,29,72,0.08) !important; }
      .ep-relationships { container-type: inline-size; margin-top: 10px; }
      .ep-relationships > summary { cursor: pointer; list-style: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; font-size: 11px; font-weight: 800; color: var(--text-muted); text-transform: uppercase; letter-spacing: .4px; }
      .ep-relationships > summary::after { content: "⊕"; font-size: 13px; }
      .ep-relationships[open] > summary::after { content: "⊖"; }
      .ep-relationships-count { font-size: 10.5px; font-weight: 700; text-transform: none; letter-spacing: 0; color: var(--text-muted); }
      .ep-linked-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 8px; margin-top: 7px; }
      .ep-linked-card { min-width: 0; min-height: 70px; padding: 8px 10px; border-radius: 9px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; align-items: center; gap: 9px; font-size: 11.5px; text-decoration: none !important; overflow: hidden; }
      .ep-linked-card:hover { border-color: var(--interactive-accent); }
      .ep-linked-thumb { width: 34px; height: 34px; border-radius: 7px; object-fit: contain; background: var(--background-secondary); }
      .ep-linked-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .ep-linked-name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ep-rel-badge { display: inline-flex; align-items: center; width: fit-content; max-width: 100%; padding: 1px 6px; border-radius: 999px; background: rgba(37,99,235,0.12); color: #2563eb; font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.25px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ep-rel-badge.parent { background: rgba(124,58,237,0.13); color: #7c3aed; }
      .ep-rel-badge.child { background: rgba(2,132,199,0.13); color: #0284c7; }
      .ep-rel-badge.independent { background: rgba(100,116,139,0.14); color: var(--text-muted); }
      .ep-linked-amt { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .ep-linked-amt .ep-copy-amount { margin-left: 2px; vertical-align: middle; }
      @container (max-width: 560px) {
        .ep-linked-cards { grid-template-columns: minmax(0, 1fr); }
        .ep-linked-card { grid-template-columns: 34px minmax(0, 1fr) auto; min-height: 64px; }
      }
      @media (max-width: 560px) {
        .ep-linked-cards { grid-template-columns: minmax(0, 1fr); }
        .ep-relationships > summary { min-height: 34px; }
        .ep-kpis { min-width: 0; grid-template-columns: minmax(0, 1fr); }
      }
      .ep-global-results { display: grid; gap: 7px; margin-top: 7px; }
      .ep-global-result { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: 8px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); }
      .ep-global-entity { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .ep-global-thumb { width: 32px; height: 32px; border-radius: 7px; object-fit: contain; background: var(--background-secondary); flex-shrink: 0; }
      .ep-global-copy { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
      .ep-global-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; }
      .ep-global-meta { color: var(--text-muted); font-size: 11.5px; }
      .ep-pager { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); font-size: 12px; }
      .ep-pager-btns { display: flex; align-items: center; gap: 6px; }
      .ep-pager-btn { padding: 4px 10px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; cursor: pointer; }
      .ep-pager-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      .ep-colfilter-panel { display: none; flex-direction: column; gap: 8px; padding: 10px 12px; margin-top: 8px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 8px; font-size: 12px; }
      .ep-colfilter-panel.open { display: flex; }
      .ep-cf-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .ep-cf-chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .ep-cf-chip { display: inline-flex; align-items: center; gap: 5px; max-width: 260px; padding: 2px 8px; border-radius: 999px; background: rgba(37,99,235,0.14); border: 1px solid rgba(37,99,235,0.35); color: var(--text-normal); font-size: 11.5px; font-weight: 600; }
      .ep-cf-chip-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ep-cf-chip button { border: none; background: transparent; color: #e11d48; cursor: pointer; font-weight: 800; padding: 0 2px; flex-shrink: 0; }
      .ep-th-drag { position: relative; cursor: grab; user-select: none; }
      .ep-th-drag.ep-th-over { box-shadow: inset 3px 0 0 #38bdf8; background: rgba(56,189,248,0.12) !important; }
      .ep-col-resizer { position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; user-select: none; }
      .ep-col-resizer:hover { background: rgba(56,189,248,0.45); }
      .ep-chart-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; align-items: center; margin-top: 8px; }
      .ep-avatar { width: 17px; height: 17px; border-radius: 50%; object-fit: cover; vertical-align: middle; }
      .ep-acct-ico { height: 15px; width: auto; max-width: 24px; object-fit: contain; vertical-align: middle; margin-right: 5px; border-radius: 2px; }
      .ep-shop-ico { height: 18px; width: 18px; object-fit: contain; vertical-align: middle; border-radius: 3px; }
      .ep-ico-btn { padding: 1px 5px; border-radius: 6px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); cursor: pointer; font-size: 11px; line-height: 1.2; margin-left: 4px; vertical-align: middle; }
      .ep-ico-btn:hover { border-color: #16a34a; background: rgba(22,163,74,0.12); }
      .ep-modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.58); z-index: 9999; display: flex; align-items: center; justify-content: center; padding: 16px; }
      .ep-modal { background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 12px; padding: 16px 18px; max-width: 460px; width: 100%; box-shadow: 0 20px 50px rgba(0,0,0,0.45); font-size: 13px; }
      .ep-modal h4 { margin: 0 0 10px 0; font-size: 14.5px; }
      .ep-modal pre { background: var(--background-secondary); padding: 8px 10px; border-radius: 7px; font-size: 11.5px; overflow-x: auto; user-select: all; }
    `;
    root.appendChild(style);
  }

  resolveEntity() {
    for (const b of (this.snap.balances || [])) {
      if (b.account_name) this.acctByName[String(b.account_name).toLowerCase()] = b;
      if (b.account_id) this.acctByName[String(b.account_id).toLowerCase()] = b;
      if (b.wiki_path) {
        const slug = String(b.wiki_path).split("/").pop().toLowerCase();
        if (slug) this.acctByName[slug] = b;
      }
    }
    for (const p of (this.snap.people || [])) {
      if (p.person_name) this.personByName[String(p.person_name).toLowerCase()] = p;
      if (p.person_label) this.personByName[String(p.person_label).toLowerCase()] = p;
      if (p.wiki_path) {
        const slug = String(p.wiki_path).split("/").pop().toLowerCase();
        if (slug) this.personByName[slug] = p;
      }
    }
    this.acct = this.acctByName[this.targetLower] || null;
    this.person = this.personByName[this.targetLower] || null;
    this.resolvedAcctLower = (this.acct ? this.acct.account_name : this.targetName).toLowerCase();
    this.resolvedPersonLower = (this.person ? this.person.person_name : this.targetName).toLowerCase();

    this.baseTxns = (this.snap.recent_txns || []).filter((t) => {
      if (this.mode === "person") return String(t.person_name || "").toLowerCase() === this.resolvedPersonLower;
      const aName = String(t.account_name || "").toLowerCase();
      if (aName === this.resolvedAcctLower) return true;
      if (t.recon === "waiting_refund" && String(t.target_account_name || "").toLowerCase() === this.resolvedAcctLower) return true;
      if (this.acct && this.acct.is_yield_pocket && String(t.notes || "").toLowerCase().includes(this.resolvedAcctLower)) return true;
      return false;
    });

    this.allCycles = Array.from(new Set(this.baseTxns.map((t) => t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7)).filter(Boolean))).sort().reverse();
    this.allYears = Array.from(new Set(this.allCycles.map((c) => c.slice(0, 4)).filter(Boolean))).sort().reverse();
    this.currentCycle = this.allCycles[0] || new Date().toISOString().slice(0, 7);
    this.currentYear = this.allYears[0] || String(new Date().getFullYear());
    this.lastYear = String(Number(this.currentYear) - 1);
  }

  computeYearSummary(yearStr) {
    let totalIn = 0, totalOut = 0, count = 0;
    for (const t of this.baseTxns) {
      const cTag = t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7);
      if (!String(cTag).startsWith(yearStr) && !String(t.ngay || "").startsWith(yearStr)) continue;
      const cls = this.classifyTxn(t);
      const amt = Math.abs(Number(t.amount || 0));
      if (cls.code === "in_repay") totalIn += amt;
      else if (cls.code !== "pocket_transfer") totalOut += amt;
      count += 1;
    }
    return { totalIn, totalOut, count };
  }

  getSelectedCycleForSummary() {
    if (this.state.periodScope === "CURRENT_CYCLE") return this.currentCycle;
    if (this.state.periodScope.startsWith("CYCLE_")) return this.state.periodScope.slice(6);
    return null;
  }

  matchesPeriodScope(t) {
    const cTag = t.debt_cycle_tag || t.persisted_cycle_tag || (t.ngay || "").slice(0, 7);
    if (this.state.periodScope === "CURRENT_CYCLE" && cTag !== this.currentCycle) return false;
    if (this.state.periodScope.startsWith("YEAR_")) {
      const y = this.state.periodScope.slice(5);
      if (!String(cTag).startsWith(y) && !String(t.ngay || "").startsWith(y)) return false;
    }
    if (this.state.periodScope.startsWith("CYCLE_") && cTag !== this.state.periodScope.slice(6)) return false;
    return true;
  }

  renderSummarySection() {
    const sec = this.secSummary;
    const billingDay = this.acct ? this.acct.billing_day : null;
    const selCycle = this.getSelectedCycleForSummary();
    const activeCycle = selCycle || this.currentCycle;
    const cycleDisplay = this.formatCycleRange(activeCycle, billingDay);
    const scopeLabel = this.state.periodScope === "ALL"
      ? this.tr("Toàn bộ", "All Time")
      : (this.state.periodScope.startsWith("YEAR_") ? `${this.tr("Năm", "Year")} ${this.state.periodScope.slice(5)}` : `${this.tr("Kỳ", "Cycle")} ${activeCycle}`);
    const reconciliation = this.acct?.last_reconciliation || null;

    let collapsedBadge = `<span class="ep-pill" style="background:#334155;">${scopeLabel}: ${cycleDisplay}</span>`;

    let row1Kpis = "";
    if (this.mode === "person") {
      const pDebts = (this.snap.debts || []).filter((d) => String(d.person_name || "").toLowerCase() === this.resolvedPersonLower);
      const scopedDebts = selCycle
        ? pDebts.filter((d) => d.debt_cycle_tag === selCycle)
        : (this.state.periodScope.startsWith("YEAR_")
          ? pDebts.filter((d) => String(d.debt_cycle_tag || "").startsWith(this.state.periodScope.slice(5)))
          : pDebts);
      const curDebt = scopedDebts.reduce((s, d) => s + Number(d.net_debt || 0), 0);
      const curRepaid = scopedDebts.reduce((s, d) => s + Number(d.total_repaid || 0), 0);
      const totNet = pDebts.reduce((s, d) => s + Number(d.net_debt || 0), 0);
      const displayPerson = this.person ? this.person.person_name : this.targetName;
      const curDebtHtml = curDebt <= 0 ? this.tr("✅ Đã trả", "✅ Paid") : fmtVND(curDebt);
      const curHdrBadge = curDebt <= 0
        ? `<span class="ep-hdr-pill" style="background:#15803d;">✅ ${scopeLabel}: ${this.tr("Đã trả", "Paid")}</span>`
        : `<span class="ep-hdr-pill" style="background:#be123c;">📅 ${scopeLabel}: ${fmtVND(curDebt)}</span>`;
      const totHdrBadge = totNet <= 0
        ? `<span class="ep-hdr-pill" style="background:#15803d;">✅ ${this.tr("Tổng", "Total")}: ${this.tr("Đã trả", "Paid")}</span>`
        : `<span class="ep-hdr-pill" style="background:#b45309;">🟠 ${this.tr("Tổng nợ", "Total Debt")}: ${fmtVND(totNet)}</span>`;
      collapsedBadge = `${curHdrBadge}${totHdrBadge}`;
      const curCardCls = curDebt <= 0 ? "ep-kpi ep-kpi-green" : "ep-kpi ep-kpi-alert";
      const totCardCls = totNet <= 0 ? "ep-kpi ep-kpi-green" : "ep-kpi ep-kpi-alert";
      row1Kpis = `
        <div class="ep-kpi"><div class="lbl">👤 ${this.tr("Người Nợ", "Person")}</div><div class="val">${displayPerson}</div></div>
        <div class="${curCardCls}"><div class="lbl">📅 ${this.tr("Nợ", "Debt")} ${scopeLabel}</div><div class="val" style="color:${curDebt > 0 ? "#e11d48" : "#16a34a"}"><span>${curDebtHtml}</span>${curDebt > 0 ? this.amountCopyButton(curDebt, this.tr("Nợ kỳ", "Cycle debt")) : ""}</div></div>
        <div class="ep-kpi"><div class="lbl">🟢 ${this.tr("Đã Trả", "Repaid")} ${scopeLabel}</div><div class="val" style="color:#16a34a"><span>${fmtVND(curRepaid)}</span>${this.amountCopyButton(curRepaid, this.tr("Đã trả", "Repaid"))}</div></div>
        <div class="${totCardCls}"><div class="lbl">🟠 ${this.tr("Tổng Còn Nợ (All kỳ)", "Total Net Debt (All)")}</div><div class="val" style="color:${totNet > 0 ? "#d97706" : "#16a34a"}"><span>${totNet <= 0 ? this.tr("✅ Đã trả", "✅ Paid") : fmtVND(totNet)}</span>${totNet > 0 ? this.amountCopyButton(totNet, this.tr("Tổng còn nợ", "Total debt")) : ""}</div></div>
      `;
    } else if (this.acct) {
      let acctDebtOut = 0, acctDebtIn = 0;
      for (const t of this.baseTxns) {
        if (!this.matchesPeriodScope(t)) continue;
        const cls = this.classifyTxn(t);
        if (cls.code === "out_debt") acctDebtOut += Math.abs(Number(t.final_price || t.amount || 0));
        else if (cls.code === "in_repay" && t.person_name) acctDebtIn += Math.abs(Number(t.amount || 0));
      }
      const debtCardHtml = (acctDebtOut > 0 || acctDebtIn > 0)
        ? `<div class="ep-kpi"><div class="lbl">🤝 ${this.tr("Quẹt hộ & Đã thu", "Lent & Repaid")} (${scopeLabel})</div><div class="val" style="font-size:12.5px;"><span style="color:#e11d48">-${fmtVND(acctDebtOut)}</span> • <span style="color:#16a34a">+${fmtVND(acctDebtIn)}</span></div></div>`
        : "";
      if (this.acct.type === "credit_card") {
        const cbRows = (this.snap.cashback || []).filter((c) => String(c.account_name || "").toLowerCase() === this.resolvedAcctLower);
        const matchedCb = selCycle ? cbRows.find((c) => c.cycle_tag === selCycle) : cbRows[0];
        const latestCb = matchedCb || cbRows[0] || {};
        const cTag = selCycle || latestCb.cycle_tag || this.currentCycle;
        const cbVal = matchedCb ? matchedCb.est_cashback : 0;
        collapsedBadge = `<span class="ep-hdr-pill" style="background:#be123c;">${this.tr("Kỳ", "Cycle")} ${this.formatCycleRange(cTag, billingDay)} • ${this.tr("Dư nợ", "Debt")}: ${fmtVND(this.acct.utilized_debt)}</span><span class="ep-hdr-pill" style="background:#0284c7;">✨ CB ${cTag}: ${fmtVND(cbVal)}</span>`;
        row1Kpis = `
          <div class="ep-kpi"><div class="lbl">💳 ${this.tr("Hạn Mức & Chu Kỳ", "Limit & Cycle")}</div><div class="val"><span>${fmtVND(this.acct.effective_credit_limit)}</span>${this.amountCopyButton(this.acct.effective_credit_limit, this.tr("Hạn mức", "Credit limit"))} <span style="font-size:11px;color:var(--text-muted)">(${this.tr("SK", "Stmt")} ${billingDay || "—"} • ${this.tr("Hạn", "Due")} ${this.acct.payment_due_day || "—"})</span></div></div>
          <div class="ep-kpi"><div class="lbl">🔴 ${this.tr("Dư Nợ Hiện Tại", "Current Debt")}</div><div class="val" style="color:#e11d48"><span>${fmtVND(this.acct.utilized_debt)}</span>${this.amountCopyButton(this.acct.utilized_debt, this.tr("Dư nợ", "Current debt"))}</div></div>
          <div class="ep-kpi ep-kpi-avail ${Number(this.acct.available_balance || 0) < 0 ? "neg" : ""}"><div class="lbl">🟢 ${this.tr("Khả Dụng Còn Lại", "Available Credit")}</div><div class="val" style="color:${Number(this.acct.available_balance || 0) >= 0 ? "#16a34a" : "#e11d48"}"><span>${fmtVND(this.acct.available_balance)}</span>${this.amountCopyButton(this.acct.available_balance, this.tr("Khả dụng", "Available credit"))}</div></div>
          <div class="ep-kpi"><div class="lbl">✨ CB ${this.formatCycleRange(cTag, billingDay)}</div><div class="val" style="color:#0284c7"><span>${fmtVND(matchedCb ? matchedCb.est_cashback : 0)}</span>${this.amountCopyButton(matchedCb ? matchedCb.est_cashback : 0, "Cashback")}</div></div>
          ${debtCardHtml}
        `;
      } else {
        const hasYieldLink = (Array.isArray(this.acct.child_yield_pockets) && this.acct.child_yield_pockets.length > 0) || Boolean(this.acct.is_yield_pocket);
        let yieldCardHtml = "";
        if (hasYieldLink) {
          const yieldAccts = new Set([this.resolvedAcctLower]);
          if (Array.isArray(this.acct.child_yield_pockets)) {
            this.acct.child_yield_pockets.forEach((yp) => yieldAccts.add(String(yp).toLowerCase()));
          }
          if (this.acct.parent_account_name) {
            yieldAccts.add(String(this.acct.parent_account_name).toLowerCase());
          }
          let yieldInterest = 0;
          for (const t of (this.snap.recent_txns || [])) {
            const an = String(t.account_name || "").toLowerCase();
            if (!yieldAccts.has(an)) continue;
            if (!this.matchesPeriodScope(t)) continue;
            if (t.type !== "income") continue;
            const txt = `${t.notes || ""} ${t.category_name || ""}`.toLowerCase();
            if (txt.includes("internal transfer") || txt.includes("thuc hien super sinh loi")) continue;
            if (/(lãi|interest|yield|tiền lời)/i.test(txt)) {
              yieldInterest += Math.abs(Number(t.amount || 0));
            }
          }
          yieldCardHtml = `<div class="ep-kpi"><div class="lbl">🌱 ${this.tr("Lãi Sinh Lời", "Yield Interest")} (${scopeLabel})</div><div class="val" style="color:#16a34a">+${fmtVND(yieldInterest)}</div></div>`;

          let singleBal = Number(this.acct.own_balance || 0);
          let yieldBal = 0;
          if (Array.isArray(this.acct.child_yield_pockets) && this.acct.child_yield_pockets.length > 0) {
            yieldBal = this.acct.child_yield_pockets.reduce((s, yp) => s + Number(this.acctByName[String(yp).toLowerCase()]?.own_balance || 0), 0);
          } else if (this.acct.is_yield_pocket) {
            yieldBal = Number(this.acct.own_balance || 0);
            const pObj = this.acctByName[String(this.acct.parent_account_name || "").toLowerCase()];
            singleBal = Number(pObj?.own_balance || 0);
          }
          const totalBal = Number(this.acct.available_balance || 0);
          collapsedBadge = [
            `<span class="ep-hdr-pill" style="background:#0369a1;">${this.tr("Riêng", "Single")}: ${fmtVND(singleBal)}</span>`,
            `<span class="ep-hdr-pill" style="background:#7c3aed;">${this.tr("Sinh lời", "Yield")}: ${fmtVND(yieldBal)}</span>`,
            `<span class="ep-hdr-pill" style="background:#15803d;">${this.tr("Tổng", "Total")}: ${fmtVND(totalBal)}</span>`,
            `<span class="ep-hdr-pill" style="background:#0f766e;">🌱 ${this.tr("Lãi", "Interest")} ${scopeLabel}: +${fmtVND(yieldInterest)}</span>`,
          ].join("");
        } else {
          collapsedBadge = `<span class="ep-hdr-pill" style="background:#15803d;">${this.tr("Khả dụng", "Available")}: ${fmtVND(this.acct.available_balance)}</span>`;
        }
        const nextBatch = this.getNextBatchSummary();
        const batchTitle = nextBatch
          ? `${nextBatch.month}${nextBatch.name ? ` · ${nextBatch.name}` : ""}\n${nextBatch.count} item · ${nextBatch.status} · ${fmtVND(nextBatch.amount)} ₫`
          : this.tr("Không có batch chờ xử lý", "No pending batch");
        const batchLabel = nextBatch
          ? `${nextBatch.month} · ${nextBatch.count} items`
          : this.tr("Không có batch", "No pending batch");
        row1Kpis = `
          <div class="ep-kpi"><div class="lbl">🏦 ${this.tr("Số Tài Khoản", "Account No.")}</div><div class="val"><code>${this.acct.account_number || "—"}</code></div></div>
          <div class="ep-kpi"><div class="lbl">💰 ${this.tr("Số Dư Riêng", "Own Balance")}</div><div class="val" style="color:${Number(this.acct.own_balance || 0) >= 0 ? "#16a34a" : "#e11d48"}"><span>${fmtVND(this.acct.own_balance)}</span>${this.amountCopyButton(this.acct.own_balance, this.tr("Số dư riêng", "Own balance"))}</div></div>
          <div class="ep-kpi ep-kpi-avail ${Number(this.acct.available_balance || 0) < 0 ? "neg" : ""}"><div class="lbl">🟢 ${this.tr("Khả Dụng Gộp", "Available Balance")}</div><div class="val" style="color:${Number(this.acct.available_balance || 0) >= 0 ? "#16a34a" : "#e11d48"}"><span>${fmtVND(this.acct.available_balance)}</span>${this.amountCopyButton(this.acct.available_balance, this.tr("Khả dụng gộp", "Available balance"))}</div></div>
          <div class="ep-kpi"><div class="lbl">📦 ${this.tr("Batch Sắp Tới", "Upcoming Batch")}</div><div class="val"><span class="ep-pill ep-tip" data-tip="${escAttr(batchTitle)}" style="background:${nextBatch ? "#4338ca" : "#64748b"}">${escAttr(batchLabel)}</span></div></div>
          ${yieldCardHtml}
          ${debtCardHtml}
        `;
      }
    }

    const curYrStats = this.computeYearSummary(this.currentYear);
    const prevYrStats = this.computeYearSummary(this.lastYear);
    const imgUrl = this.mode === "person" ? (this.person && this.person.image_url) : (this.acct && this.acct.image_url);
    const imgHtml = imgUrl ? `<img src="${imgUrl}" class="${this.acct && this.acct.type === "credit_card" ? "ep-thumb-card" : "ep-thumb-icon"}" alt="" />` : "";
    const reconciliationBadge = reconciliation
      ? (() => {
          const displayDate = this.formatCheckpointAt(reconciliation.checkpoint_at);
          const verified = Number(reconciliation.verified_available_balance);
          const verifiedText = Number.isFinite(verified) ? fmtVND(verified) : "—";
          const actor = escAttr(reconciliation.reconciled_by || "manual");
          const label = `🔒 Last reconciled: ${displayDate} ICT · ${this.tr("Khả dụng", "Available")}: ${verifiedText} · ${actor}`;
          return `<span class="ep-hdr-pill ep-tip" data-tip="${escAttr(label)}" title="${escAttr(label)}" style="background:#7c3aed;max-width:100%;overflow:hidden;text-overflow:ellipsis;">${label}</span>`;
        })()
      : `<span class="ep-hdr-pill" style="background:#64748b;">🆕 ${this.tr("Chưa đối soát", "No reconciliation")}</span>`;
    const childAccounts = this.acct
      ? (this.snap.balances || []).filter((candidate) => String(candidate.parent_id || "") === String(this.acct.account_id || "") && candidate.type === "credit_card")
      : [];
    const relationshipBadge = this.acct
      ? (() => {
          if (this.acct.is_yield_pocket) return `<span class="ep-rel-badge child">🌱 ${this.tr("Hũ con", "Yield child")}</span>`;
          if (this.acct.type !== "credit_card") return "";
          if (this.acct.parent_id) return `<span class="ep-rel-badge child">🔗 ${this.tr("Child • Hạn mức gộp", "Child • Shared limit")}</span>`;
          if (childAccounts.length) return `<span class="ep-rel-badge parent">🔗 ${this.tr("Parent • Hạn mức gộp", "Parent • Shared limit")}</span>`;
          return `<span class="ep-rel-badge independent">${this.tr("Thẻ độc lập", "Independent card")}</span>`;
        })()
      : "";

    const cycleOptsHtml = `
      <option value="CURRENT_CYCLE">📅 ${this.tr("Kỳ mới nhất", "Latest Cycle")} (${this.formatCycleRange(this.currentCycle, billingDay)})</option>
      <option value="ALL">♾️ ${this.tr("Toàn bộ", "All Time")} (${this.baseTxns.length} ${this.tr("GD", "txns")})</option>
      ${this.allYears.map((y) => `<option value="YEAR_${y}">🗓️ ${this.tr("Cả năm", "Full Year")} ${y}</option>`).join("")}
      <optgroup label="${this.tr("Chọn từng kỳ", "Select Cycle")}">
        ${this.allCycles.map((c) => `<option value="CYCLE_${c}">${this.tr("Kỳ", "Cycle")} ${this.formatCycleRange(c, billingDay)}</option>`).join("")}
      </optgroup>
    `;

    let html = `
      <summary class="ep-sec-title">
        <span>📌 1. ${this.tr("Tóm Tắt", "Summary")} • ${escAttr(this.acct?.account_name || this.person?.person_name || this.targetName)}</span>
        <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <select id="ep-summary-cycle" class="ep-select" style="width:auto;min-width:170px;max-width:240px;height:26px;padding:0 8px;font-size:11.5px;box-sizing:border-box;">${cycleOptsHtml}</select>
          <button type="button" id="ep-summary-entire" class="ep-quick-btn ${this.state.periodScope === "ALL" ? "active" : ""}" style="height:26px;padding:0 9px;font-size:11px;" title="${this.tr("Xem toàn bộ các kỳ", "Toggle Entire cycle")}">♾️ Entire cycle</button>
        </span>
        <a class="internal-link" data-href="dashboards/00-Command-Center" href="dashboards/00-Command-Center" style="font-size:11px;">🏠 Command Center</a>
      </summary>
      <div class="ep-summary-row">${imgHtml}<div class="ep-kpis">${row1Kpis}</div></div>
      <div class="ep-summary-status">
        ${relationshipBadge}
        ${this.acct && this.acct.type !== "credit_card" && this.mode !== "person" ? "" : collapsedBadge}
        <span class="ep-summary-meta">${this.mode === "person" || (this.acct && this.acct.type !== "credit_card") ? "" : reconciliationBadge}</span>
      </div>
      <div class="ep-year-strip">
        <div class="ep-year-box">
          <span><b>🗓️ ${this.tr("Năm", "Year")} ${this.currentYear}</b> <span style="color:var(--text-muted)">(${curYrStats.count} ${this.tr("GD", "txns")})</span></span>
          <span>${this.tr("Thu", "In")}: <b style="color:#16a34a">+${fmtVND(curYrStats.totalIn)}</b> • ${this.tr("Chi", "Out")}: <b style="color:#e11d48">-${fmtVND(curYrStats.totalOut)}</b></span>
        </div>
        <div class="ep-year-box" style="opacity:0.85;">
          <span><b>📆 ${this.tr("Năm", "Year")} ${this.lastYear}</b> <span style="color:var(--text-muted)">(${prevYrStats.count} ${this.tr("GD", "txns")})</span></span>
          <span>${this.tr("Thu", "In")}: <b style="color:#16a34a">+${fmtVND(prevYrStats.totalIn)}</b> • ${this.tr("Chi", "Out")}: <b style="color:#e11d48">-${fmtVND(prevYrStats.totalOut)}</b></span>
        </div>
      </div>
    `;

    const linkedCards = [];
    const linkedKeys = new Set();
    const pushLinkedCard = (roleLabel, icon, objOrName, fallbackWiki, tone = "", tooltipLabel = roleLabel) => {
      const obj = typeof objOrName === "object"
        ? objOrName
        : this.acctByName[String(objOrName).toLowerCase()];
      const name = obj?.account_name || String(objOrName || "");
      const key = String(obj?.account_id || name).toLowerCase();
      if (!name || linkedKeys.has(key)) return;
      linkedKeys.add(key);
      const wiki = obj?.wiki_path || fallbackWiki;
      const bal = obj ? Number(obj.available_balance ?? obj.own_balance ?? 0) : null;
      const balColor = bal === null ? "var(--text-muted)" : (bal >= 0 ? "#16a34a" : "#e11d48");
      const balText = bal === null ? "—" : fmtVND(bal);
      const image = obj?.image_url
        ? `<img src="${escAttr(obj.image_url)}" class="ep-linked-thumb" alt="" />`
        : `<span class="ep-linked-thumb" style="display:grid;place-items:center;font-size:18px;">${icon}</span>`;
      linkedCards.push(`
        <div class="ep-linked-card">
          <a class="internal-link" data-href="${escAttr(wiki)}" href="${escAttr(wiki)}">${image}</a>
          <a class="internal-link ep-linked-main ep-tip" data-tip="${escAttr(`${tooltipLabel} — ${name}`)}" data-href="${escAttr(wiki)}" href="${escAttr(wiki)}" style="color:var(--text-normal);text-decoration:none;">
            <span class="ep-rel-badge ${tone}" title="${escAttr(tooltipLabel)}">${icon} ${escAttr(roleLabel)}</span>
            <b class="ep-linked-name" title="${escAttr(name)}">${escAttr(name)}</b>
          </a>
          <span class="ep-linked-amt" style="color:${balColor};">${balText}${bal === null ? "" : this.amountCopyButton(bal, name)}</span>
        </div>
      `);
    };
    if (this.acct) {
      const normalizedAccountNo = String(this.acct.account_number || "").trim();
      const uniquePaymentBanks = this.acct.type === "credit_card" && normalizedAccountNo
        ? (this.snap.balances || []).filter((candidate) =>
            candidate.type !== "credit_card"
              && String(candidate.account_number || "").trim() === normalizedAccountNo
              && candidate.is_active !== false)
        : [];
      const inferredPaymentBank = !this.acct.payment_bank_name && uniquePaymentBanks.length === 1
        ? uniquePaymentBanks[0]
        : null;
      const paymentBankName = this.acct.payment_bank_name || inferredPaymentBank?.account_name || "";
      if (this.acct.parent_account_name) {
        const parent = this.acctByName[String(this.acct.parent_account_name).toLowerCase()];
        pushLinkedCard(
          this.acct.type === "credit_card" ? this.tr("Parent", "Parent") : this.tr("Tài khoản gốc", "Parent account"),
          this.acct.type === "credit_card" ? "🔗" : "🏦",
          parent || this.acct.parent_account_name,
          parent?.wiki_path || "accounts/banks/_INDEX",
          "parent",
          this.acct.type === "credit_card" ? this.tr("Parent • Shared limit", "Parent • Shared limit") : this.tr("Parent account", "Parent account"),
        );
      }
      const relatedFamily = (this.snap.balances || []).filter((candidate) => {
        if (candidate.type !== "credit_card" || candidate.account_id === this.acct.account_id) return false;
        if (this.acct.parent_id) return String(candidate.parent_id || "") === String(this.acct.parent_id);
        return String(candidate.parent_id || "") === String(this.acct.account_id);
      });
      relatedFamily.forEach((candidate) => {
        const currentIsParent = !this.acct.parent_id;
        pushLinkedCard(
          currentIsParent ? this.tr("Child", "Child") : this.tr("Sibling", "Sibling"),
          "🔗",
          candidate,
          candidate.wiki_path,
          "child",
          currentIsParent ? this.tr("Child • Shared limit", "Child • Shared limit") : this.tr("Sibling • Shared limit", "Sibling • Shared limit"),
        );
      });
      if (paymentBankName) {
        const bank = this.acctByName[String(paymentBankName).toLowerCase()];
        pushLinkedCard(this.tr("Payment bank", "Payment bank"), "🏦", bank || paymentBankName, bank?.wiki_path || "accounts/banks/_INDEX", "", this.tr("Ngân hàng thanh toán", "Payment bank"));
        (this.snap.balances || [])
          .filter((candidate) => {
            if (candidate.type !== "credit_card" || candidate.account_id === this.acct.account_id) return false;
            const currentFamilyRoot = String(this.acct.parent_id || this.acct.account_id || "");
            const candidateFamilyRoot = String(candidate.parent_id || candidate.account_id || "");
            if (currentFamilyRoot === candidateFamilyRoot) return false;
            const candidateBanks = normalizedAccountNo
              ? (this.snap.balances || []).filter((b) =>
                  b.type !== "credit_card"
                    && String(b.account_number || "").trim() === String(candidate.account_number || "").trim()
                    && b.is_active !== false)
              : [];
            const candidateBankName = candidate.payment_bank_name || (candidateBanks.length === 1 ? candidateBanks[0].account_name : "");
            return candidateBankName && String(candidateBankName).toLowerCase() === String(paymentBankName).toLowerCase();
          })
          .forEach((candidate) => pushLinkedCard(
            this.tr("Cùng bank", "Same bank"),
            "💳",
            candidate,
            candidate.wiki_path,
            candidate.parent_id ? "child" : "independent",
            this.tr("Thẻ cùng bank thanh toán, hạn mức độc lập", "Same payment bank, independent limits"),
          ));
      }
      if (Array.isArray(this.acct.child_yield_pockets)) {
        this.acct.child_yield_pockets.forEach((yp) => pushLinkedCard(this.tr("Hũ Sinh Lời", "Yield Pocket"), "🌱", yp, "accounts/yield-pockets/" + yp));
      }
      const linkedCardsByName = Array.isArray(this.acct.linked_cards)
        ? this.acct.linked_cards.slice()
        : [];
      if (this.acct.type !== "credit_card" && normalizedAccountNo && linkedCardsByName.length === 0) {
        (this.snap.balances || []).forEach((candidate) => {
          if (candidate.type === "credit_card"
              && String(candidate.account_number || "").trim() === normalizedAccountNo
              && candidate.is_active !== false) {
            linkedCardsByName.push(candidate.account_name);
          }
        });
      }
      if (linkedCardsByName.length > 0) {
        linkedCardsByName.forEach((cn) => {
          const card = this.acctByName[String(cn).toLowerCase()];
          const independent = !card?.parent_id;
          pushLinkedCard(
            independent ? this.tr("Độc lập", "Independent") : this.tr("Child", "Child"),
            "💳",
            card || cn,
            "accounts/cards/_INDEX",
            independent ? "independent" : "child",
            independent ? this.tr("Thẻ độc lập", "Independent card") : this.tr("Thẻ dùng chung hạn mức", "Shared-limit card"),
          );
        });
      }
    }
    if (linkedCards.length > 0) {
      html += `<details class="ep-relationships" open>
        <summary>
          <span>🔗 ${this.tr("Liên kết tài khoản", "Account relationships")}</span>
          <span class="ep-relationships-count">${linkedCards.length} ${this.tr("liên kết", "links")}</span>
        </summary>
        <div class="ep-linked-cards">${linkedCards.join("")}</div>
      </details>`;
    }
    const linksParts = [];
    if (this.person) {
      if (this.person.repay_account_name) {
        const rbObj = this.acctByName[String(this.person.repay_account_name).toLowerCase()];
        const rbWiki = rbObj ? rbObj.wiki_path : "accounts/banks/_INDEX";
        linksParts.push(`<span>🏦 <b>TK Nhận Trả Nợ:</b> <a class="internal-link" data-href="${rbWiki}" href="${rbWiki}">${this.person.repay_account_name}</a></span>`);
      }
      if (this.person.sheet_url) {
        linksParts.push(`<span>📊 <a href="${this.person.sheet_url}" target="_blank"><b>Google Sheet Đối Soát</b></a></span>`);
      }
    }
    if (linksParts.length > 0) html += `<div class="ep-links-row">${linksParts.join(" &nbsp;•&nbsp; ")}</div>`;

    if (this.mode === "person") {
      const openDebts = (this.snap.debts || [])
        .filter((d) => String(d.person_name || "").toLowerCase() === this.resolvedPersonLower && Math.round(Number(d.net_debt || 0)) > 0)
        .sort((a, b) => String(b.debt_cycle_tag || "").localeCompare(String(a.debt_cycle_tag || "")));
      if (openDebts.length > 0) {
        const targetBank = (this.person && this.person.repay_account_name) || "VPBank";
        const pName = (this.person && this.person.person_name) || this.targetName;
        html += `<div class="ep-repay-strip"><span style="font-size:12px;font-weight:700;color:var(--text-muted);">💸 Repay Nhanh (${targetBank}):</span>`;
        for (const od of openDebts) {
          html += `<button type="button" class="ep-repay-btn" data-person="${pName}" data-cycle="${od.debt_cycle_tag}" data-amt="${Math.round(Number(od.net_debt))}" data-bank="${targetBank}">💸 Repay ${od.debt_cycle_tag}: ${fmtVND(od.net_debt)}</button>`;
        }
        html += `</div>`;
      }
    }

    if (this.mode !== "person" && (this.resolvedAcctLower === "vcb salad" || this.targetLower === "vcb salad")) {
      const latestSal = (this.baseTxns || [])
        .filter((t) => t.type === "income" && (String(t.category_name || "").toLowerCase() === "salary" || /salad\s*t\d+/i.test(String(t.notes || ""))))
        .sort((a, b) => String(b.ngay || "").localeCompare(String(a.ngay || "")))[0];
      const defaultSalAmt = latestSal ? Math.round(Number(latestSal.amount || 0)) : 28839750;
      const defaultYm = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
      html += `
        <div class="ep-repay-strip" id="ep-salad-strip">
          <span style="font-size:12px;font-weight:700;color:var(--text-muted);">💼 ${this.tr("Lương Vcb Salad:", "Salad Monthly:")}</span>
          <input type="number" id="ep-salad-amt" value="${defaultSalAmt}" step="1000" style="width:130px;height:28px;padding:0 8px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;" title="${this.tr("Số tiền lương cố định (có thể chỉnh nếu tháng này thay đổi)", "Fixed salary amount (adjustable if updated)")}" />
          <input type="month" id="ep-salad-month" value="${defaultYm}" style="height:28px;padding:0 7px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);font-size:12px;font-weight:600;" />
          <button type="button" id="ep-copy-salad-prompt" class="ep-repay-btn" style="background:#0284c7;height:28px;">📋 Copy Prompt Salad Monthly</button>
        </div>
      `;
    }

    sec.innerHTML = html;
    const relationshipDetails = sec.querySelector(".ep-relationships");
    if (relationshipDetails && window.innerWidth <= 640) {
      relationshipDetails.open = false;
    }
    sec.querySelectorAll(".ep-copy-amount").forEach((btn) => {
      btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.copyValue(btn.getAttribute("data-copy-amount"), btn.getAttribute("data-copy-label") || this.tr("Số tiền", "Amount"));
      };
      btn.onmousedown = (e) => e.stopPropagation();
    });
    this.bindFloatingTooltips(sec);
    const sumCycle = sec.querySelector("#ep-summary-cycle");
    if (sumCycle) {
      sumCycle.value = this.state.periodScope;
      sumCycle.onclick = (e) => e.stopPropagation();
      sumCycle.onmousedown = (e) => e.stopPropagation();
      sumCycle.onchange = (e) => {
        this.state.periodScope = e.target.value;
        this.state.page = 1;
        if (this.selScope) this.selScope.value = e.target.value;
        this.renderReportAndTxns();
      };
    }
    const sumEntire = sec.querySelector("#ep-summary-entire");
    if (sumEntire) {
      sumEntire.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.state.periodScope = this.state.periodScope === "ALL" ? "CURRENT_CYCLE" : "ALL";
        this.state.page = 1;
        if (this.selScope) this.selScope.value = this.state.periodScope;
        this.renderReportAndTxns();
      };
      sumEntire.onmousedown = (e) => e.stopPropagation();
    }
    const saladCopyBtn = sec.querySelector("#ep-copy-salad-prompt");
    if (saladCopyBtn) {
      const amtInput = sec.querySelector("#ep-salad-amt");
      const monthInput = sec.querySelector("#ep-salad-month");
      [amtInput, monthInput, saladCopyBtn].forEach((el) => {
        if (el) el.onmousedown = (e) => e.stopPropagation();
      });
      saladCopyBtn.onclick = async (e) => {
        e.stopPropagation();
        const rawAmt = Math.round(Number(amtInput?.value || 0));
        if (!rawAmt || rawAmt <= 0) {
          this.toast("⚠️ Nhập số tiền lương hợp lệ (> 0).");
          return;
        }
        const ym = (monthInput?.value || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7)).trim();
        const moNum = Number(ym.split("-")[1] || 1);
        const noteTag = `Salad T${moNum}`;
        const promptText = `Ghi nhận lương tháng ${ym} về tài khoản Vcb Salad theo skill \`skills/banking/salary-flow/SKILL.md\`: amount ${rawAmt} VND (${fmtVND(rawAmt)}), type income, category Salary, note "${noteTag}", sau đó in ra UUID id thật từ Live DB và cập nhật snapshot giúp mình.`;
        try {
          await navigator.clipboard.writeText(promptText);
          this.toast(`📋 Đã copy Prompt ${noteTag} (${fmtVND(rawAmt)})!`);
        } catch (err) { this.toast(promptText); }
      };
    }
    sec.querySelectorAll(".ep-repay-btn[data-person]").forEach((btn) => {
      btn.onclick = async () => {
        const p = btn.getAttribute("data-person");
        const c = btn.getAttribute("data-cycle");
        const b = btn.getAttribute("data-bank");
        const a = btn.getAttribute("data-amt");
        const promptText = `Ghi nhận trả nợ kỳ ${c}: ${p} đã trả ${fmtVND(a)} VND vào tài khoản ${b}, rồi sync Google Sheet cho ${p} kỳ ${c} giúp mình.`;
        try {
          await navigator.clipboard.writeText(promptText);
          this.toast(`📋 Đã copy Prompt Repay ${c} — dán vào Claude/Telegram!`);
        } catch (e) { this.toast(promptText); }
      };
    });
  }

  buildFilterAndTxnsSection() {
    const sec = document.createElement("details");
    sec.open = true;
    sec.className = "ep-sec";
    sec.innerHTML = `
      <summary class="ep-sec-title">
        <span id="ep-sec-txns-title">🧾 2-3. ${this.tr("Bộ Lọc & Danh Sách Giao Dịch", "Filters & Transactions")}</span>
        <span id="ep-txns-count"></span>
      </summary>
    `;
    this.txnsCountSpan = sec.querySelector("#ep-txns-count");
    this.txnsTitleSpan = sec.querySelector("#ep-sec-txns-title");

    const grid = document.createElement("div");
    grid.className = "ep-filter-grid";
    grid.style.marginBottom = "10px";

    const searchBox = document.createElement("div");
    searchBox.className = "ep-search-box";
    searchBox.innerHTML = `<span>🔍</span>`;
    this.searchInput = document.createElement("input");
    this.searchInput.type = "text";
    this.searchInput.value = this.state.search || "";
    this.searchInput.placeholder = this.tr("Tìm theo ID, ghi chú, shop, người nợ, số tiền...", "Search ID, notes, shop, person, amount...");
    this.clearSearchBtn = document.createElement("button");
    this.clearSearchBtn.type = "button";
    this.clearSearchBtn.className = "ep-clear-btn ep-tip";
    this.clearSearchBtn.setAttribute("data-tip", this.tr("Xoá từ khoá tìm kiếm", "Clear search"));
    this.clearSearchBtn.setAttribute("aria-label", this.tr("Xoá từ khoá tìm kiếm", "Clear search"));
    this.clearSearchBtn.innerHTML = `<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5"/></svg>`;
    this.searchInput.oninput = (e) => {
      this.state.search = e.target.value;
      this.state.page = 1;
      this.renderReportAndTxns();
    };
    this.clearSearchBtn.onclick = () => {
      this.searchInput.value = "";
      this.state.search = "";
      this.state.page = 1;
      this.renderReportAndTxns();
      this.searchInput.focus();
    };
    searchBox.appendChild(this.searchInput);
    searchBox.appendChild(this.clearSearchBtn);
    this.bindFloatingTooltips(searchBox);
    grid.appendChild(searchBox);

    const billingDay = this.acct ? this.acct.billing_day : null;
    this.selScope = document.createElement("select");
    this.selScope.className = "ep-select";
    this.selScope.innerHTML = `
      <option value="CURRENT_CYCLE" selected>📅 ${this.tr("Kỳ mới nhất", "Latest Cycle")} (${this.formatCycleRange(this.currentCycle, billingDay)})</option>
      <option value="ALL">♾️ ${this.tr("Thời gian: Toàn bộ", "Time: All")} (${this.baseTxns.length} ${this.tr("GD", "txns")})</option>
      ${this.allYears.map((y) => `<option value="YEAR_${y}">🗓️ ${this.tr("Cả năm", "Full Year")} ${y}</option>`).join("")}
      <optgroup label="${this.tr("Chọn từng kỳ", "Select Cycle")}">
        ${this.allCycles.map((c) => `<option value="CYCLE_${c}">${this.tr("Kỳ", "Cycle")} ${this.formatCycleRange(c, billingDay)}</option>`).join("")}
      </optgroup>
    `;
    this.selScope.value = this.state.periodScope;
    this.selScope.onchange = (e) => { this.state.periodScope = e.target.value; this.state.page = 1; this.renderReportAndTxns(); };

    if (this.ui && typeof this.ui.createAutocompleteSelect === "function") {
      this.selScope.style.display = "none";
      grid.appendChild(this.selScope);

      this.buildCycleOptionsForYear = (yr) => {
        const filteredCycles = yr === "ALL" ? this.allCycles : this.allCycles.filter((c) => c.startsWith(`${yr}-`));
        const opts = [
          { value: yr === "ALL" ? "ALL" : `YEAR_${yr}`, label: yr === "ALL" ? `♾️ ${this.tr("Tất cả kỳ", "All cycles")}` : `♾️ ${this.tr("Cả năm", "Full Year")} ${yr}` },
        ];
        if (yr === "ALL" || (this.currentCycle && this.currentCycle.startsWith(`${yr}-`))) {
          opts.push({ value: "CURRENT_CYCLE", label: `📅 ${this.tr("Kỳ mới nhất", "Latest")} (${this.formatCycleRange(this.currentCycle, billingDay)})` });
        }
        filteredCycles.forEach((c) => {
          opts.push({ value: `CYCLE_${c}`, label: `📅 ${this.tr("Kỳ", "Cycle")} ${this.formatCycleRange(c, billingDay)}` });
        });
        return opts;
      };

      const getDerivedYear = (scope) => {
        if (scope === "ALL") return "ALL";
        if (scope === "CURRENT_CYCLE") return (this.currentCycle || "").slice(0, 4) || "ALL";
        if (scope.startsWith("YEAR_")) return scope.slice(5);
        if (scope.startsWith("CYCLE_")) return scope.slice(6, 10);
        return "ALL";
      };
      this.getDerivedYear = getDerivedYear;

      const defaultYr = (this.currentCycle || "").slice(0, 4) || "ALL";
      const initYr = getDerivedYear(this.state.periodScope);
      this.yearPicker = this.ui.createAutocompleteSelect({
        options: [
          { value: "ALL", label: `♾️ ${this.tr("Tất cả năm", "All years")}` },
          ...this.allYears.map((y) => ({ value: y, label: `🗓️ ${this.tr("Năm", "Year")} ${y}` })),
        ],
        value: initYr,
        defaultValue: defaultYr,
        placeholder: this.tr("Chọn năm...", "Year..."),
        width: "130px",
        tooltipPrefix: this.tr("Năm", "Year"),
        onChange: (newYr) => {
          this.state.periodScope = newYr === "ALL" ? "ALL" : `YEAR_${newYr}`;
          this.state.page = 1;
          this.renderReportAndTxns();
        },
      });
      grid.appendChild(this.yearPicker.el);

      this.cyclePicker = this.ui.createAutocompleteSelect({
        options: this.buildCycleOptionsForYear(initYr),
        value: this.state.periodScope,
        defaultValue: "CURRENT_CYCLE",
        placeholder: this.tr("Chọn kỳ...", "Cycle..."),
        width: "195px",
        tooltipPrefix: this.tr("Kỳ", "Cycle"),
        onChange: (newScope) => {
          this.state.periodScope = newScope;
          this.state.page = 1;
          this.renderReportAndTxns();
        },
      });
      grid.appendChild(this.cyclePicker.el);
    } else {
      grid.appendChild(this.selScope);
    }

    this.entireCycleBtn = document.createElement("button");
    this.entireCycleBtn.type = "button";
    this.entireCycleBtn.className = `ep-quick-btn ${this.state.periodScope === "ALL" ? "active" : ""}`;
    this.entireCycleBtn.title = this.tr("Chuyển nhanh giữa Kỳ hiện tại và Toàn bộ các kỳ", "Toggle Entire cycle");
    this.entireCycleBtn.textContent = "♾️ Entire cycle";
    this.entireCycleBtn.onclick = () => {
      this.state.periodScope = this.state.periodScope === "ALL" ? "CURRENT_CYCLE" : "ALL";
      this.state.page = 1;
      this.renderReportAndTxns();
    };
    grid.appendChild(this.entireCycleBtn);

    const hasYieldTxns = this.baseTxns.some((t) => this.classifyTxn(t).code === "yield_interest") || Boolean(this.acct && (this.acct.is_yield_pocket || (this.acct.child_yield_pockets || []).length > 0));
    const isCard = Boolean(this.acct && this.acct.type === "credit_card");
    this.selColor = document.createElement("select");
    this.selColor.className = "ep-select";
    this.selColor.innerHTML = `
      <option value="ALL">🎨 ${this.tr("Loại: Tất cả", "Type: All")}</option>
      <option value="in_repay">🟢 ${this.tr("💵 Thu nợ / Thu vào", "💵 Repay / Income")}</option>
      <option value="out_debt">🟠 ${this.tr("🤝 Quẹt hộ", "🤝 Lent")}</option>
      <option value="out_personal">🔴 ${this.tr("💸 Chi tiêu", "💸 Spend")}</option>
      <option value="pocket_transfer">🔵 ${this.tr("🔄 Nội bộ", "🔄 Transfer")}</option>
      ${hasYieldTxns ? `<option value="yield_withdraw">🌱↙️ ${this.tr("Rút Yield", "Yield Out")}</option>` : ""}
      ${hasYieldTxns ? `<option value="yield_deposit">🌱↗️ ${this.tr("Nạp Yield", "Yield In")}</option>` : ""}
      ${hasYieldTxns ? `<option value="yield_interest">🌱 ${this.tr("Lãi sinh lời", "Yield Interest")}</option>` : ""}
      ${isCard ? `<option value="has_cashback">✨ ${this.tr("Có Cashback", "Has Cashback")}</option>` : ""}
      <option value="waiting_refund">${this.tr("⏳ Chờ hoàn", "⏳ Refunding")}</option>
    `;
    this.selColor.onchange = (e) => { this.state.color = e.target.value; this.state.page = 1; this.renderReportAndTxns(); };

    const attachAcProxy = (selectEl, defaultValue, placeholder, width, tooltipPrefix, onChangeFn) => {
      if (!this.ui || typeof this.ui.createAutocompleteSelect !== "function") {
        grid.appendChild(selectEl);
        return null;
      }
      selectEl.style.display = "none";
      grid.appendChild(selectEl);
      const opts = Array.from(selectEl.options).map((o) => ({ value: o.value, label: o.textContent.trim() }));
      const picker = this.ui.createAutocompleteSelect({
        options: opts,
        value: selectEl.value,
        defaultValue,
        placeholder,
        width,
        tooltipPrefix,
        onChange: (val) => {
          selectEl.value = val;
          onChangeFn(val);
        },
      });
      grid.appendChild(picker.el);
      return picker;
    };

    this.colorPicker = attachAcProxy(this.selColor, "ALL", this.tr("Lọc loại...", "Filter type..."), "155px", this.tr("Đang lọc loại", "Filtered by"), (v) => {
      this.state.color = v; this.state.page = 1; this.renderReportAndTxns();
    });

    this.selTopN = document.createElement("select");
    this.selTopN.className = "ep-select";
    this.selTopN.innerHTML = `
      <option value="3">📊 Report: Top 3</option>
      <option value="5" selected>📊 Report: Top 5</option>
      <option value="10">📊 Report: Top 10</option>
      <option value="ALL">📊 ${this.tr("Report: Tất cả", "Report: All")}</option>
    `;
    this.selTopN.onchange = (e) => { this.state.topN = e.target.value; this.renderReportAndTxns(); };
    this.topNPicker = attachAcProxy(this.selTopN, "5", "Top N...", "140px", "Report", (v) => {
      this.state.topN = v; this.renderReportAndTxns();
    });

    this.selSort = document.createElement("select");
    this.selSort.className = "ep-select";
    this.selSort.innerHTML = `
      <option value="DATE_DESC">↕️ ${this.tr("Mới nhất", "Newest")}</option>
      <option value="DATE_ASC">↕️ ${this.tr("Cũ nhất", "Oldest")}</option>
      <option value="AMT_DESC">↕️ ${this.tr("Số tiền ↓", "Amount ↓")}</option>
      <option value="AMT_ASC">↕️ ${this.tr("Số tiền ↑", "Amount ↑")}</option>
      <option value="BACK_DESC">↕️ Back ↓</option>
      <option value="BACK_ASC">↕️ Back ↑</option>
      <option value="TOTAL_BACK_DESC">↕️ Total Back ↓</option>
      <option value="TOTAL_BACK_ASC">↕️ Total Back ↑</option>
      <option value="PROFIT_DESC">↕️ Profit ↓</option>
      <option value="PROFIT_ASC">↕️ Profit ↑</option>
      <option value="FINAL_DESC">↕️ Final Price ↓</option>
      <option value="FINAL_ASC">↕️ Final Price ↑</option>
    `;
    this.selSort.onchange = (e) => { this.state.sort = e.target.value; this.state.page = 1; this.renderReportAndTxns(); };
    this.sortPicker = attachAcProxy(this.selSort, "DATE_DESC", this.tr("Sắp xếp...", "Sort..."), "150px", this.tr("Đang sắp xếp theo", "Sorted by"), (v) => {
      this.state.sort = v; this.state.page = 1; this.renderReportAndTxns();
    });

    this.resetBtn = document.createElement("button");
    this.resetBtn.type = "button";
    this.resetBtn.className = "ep-reset-btn";
    this.resetBtn.title = this.tr("Khôi phục bộ lọc về mặc định", "Reset filters to default");
    this.resetBtn.textContent = `↺ ${this.tr("Mặc định", "Reset")}`;
    this.resetBtn.onclick = () => {
      this.state = {
        periodScope: "CURRENT_CYCLE",
        color: "ALL",
        topN: "5",
        sort: "DATE_DESC",
        search: "",
        chartType: "bar",
        page: 1,
        pageSize: 50,
        colFilters: [],
      };
      ALL_COLS.forEach((c) => { this.colVis[c.key] = this.getColDefaultForMode(c); });
      this.saveColumnPrefs();
      this.colOrder = ALL_COLS.map((c) => c.key);
      this.saveColOrder();
      this.colWidths = {};
      this.saveColWidths();
      if (this.colPanel) {
        this.colPanel.querySelectorAll("input[type=checkbox]").forEach((cb) => {
          const k = cb.getAttribute("data-col");
          cb.checked = Boolean(this.colVis[k]);
        });
      }
      this.searchInput.value = "";
      this.selScope.value = "CURRENT_CYCLE";
      this.selColor.value = "ALL";
      this.selTopN.value = "5";
      this.selSort.value = "DATE_DESC";
      this.renderColFilterPanel();
      this.renderReportAndTxns();
    };
    grid.appendChild(this.resetBtn);

    this.btnColFilter = document.createElement("button");
    this.btnColFilter.type = "button";
    this.btnColFilter.className = "ep-btn-tool";
    this.btnColFilter.textContent = `🌪️ ${this.tr("Lọc cột", "Col Filter")}`;
    grid.appendChild(this.btnColFilter);

    const btnCols = document.createElement("button");
    btnCols.type = "button";
    btnCols.className = "ep-btn-tool";
    btnCols.textContent = `⚙️ ${this.tr("Cột", "Columns")}`;
    grid.appendChild(btnCols);

    this.colFilterPanel = document.createElement("div");
    this.colFilterPanel.className = "ep-colfilter-panel";
    this.btnColFilter.onclick = () => this.colFilterPanel.classList.toggle("open");
    this.renderColFilterPanel();

    this.colPanel = document.createElement("div");
    this.colPanel.className = "ep-col-panel";
    this.colPanel.innerHTML = this.getVisibleColsForMode().map((c) => `<label><input type="checkbox" data-col="${c.key}" ${this.colVis[c.key] ? "checked" : ""} /> ${this.colLabel(c)}</label>`).join("");
    btnCols.onclick = () => this.colPanel.classList.toggle("open");
    this.colPanel.querySelectorAll("input[type=checkbox]").forEach((cb) => {
      cb.onchange = (e) => {
        this.colVis[e.target.getAttribute("data-col")] = e.target.checked;
        this.saveColumnPrefs();
        this.renderReportAndTxns();
      };
    });

    this.txnsBody = document.createElement("div");
    sec.appendChild(grid);
    sec.appendChild(this.colFilterPanel);
    sec.appendChild(this.colPanel);
    sec.appendChild(this.txnsBody);
    return sec;
  }

  renderColFilterPanel() {
    if (!this.colFilterPanel) return;
    const filterableCols = ALL_COLS.filter((c) => !(this.mode === "person" && c.key === "person"));
    const filters = this.state.colFilters || [];
    const count = filters.length;
    const isEditing = this.editingFilterIdx !== null && this.editingFilterIdx !== undefined && filters[this.editingFilterIdx];
    const editObj = isEditing ? filters[this.editingFilterIdx] : null;

    if (this.btnColFilter) {
      this.btnColFilter.textContent = count > 0
        ? `🌪️ ${this.tr("Lọc cột", "Col Filter")} (${count})`
        : `🌪️ ${this.tr("Lọc cột", "Col Filter")}`;
    }
    this.colFilterPanel.innerHTML = `
      <div class="ep-cf-row">
        <select id="ep-cf-col" class="ep-select">
          ${filterableCols.map((c) => `<option value="${c.key}" data-type="${c.type}">${this.colLabel(c)}</option>`).join("")}
        </select>
        <select id="ep-cf-op" class="ep-select"></select>
        <span id="ep-cf-inputs" style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;"></span>
        <button type="button" id="ep-cf-add" class="ep-btn-tool" style="background:${isEditing ? "#15803d" : "#2563eb"};color:#fff;border-color:${isEditing ? "#15803d" : "#2563eb"};">${isEditing ? `💾 ${this.tr("Cập nhật", "Update")}` : `+ ${this.tr("Thêm lọc", "Add Filter")}`}</button>
        ${isEditing ? `<button type="button" id="ep-cf-cancel-edit" class="ep-btn-tool">${this.tr("Huỷ sửa", "Cancel")}</button>` : ""}
        ${count > 0 ? `<button type="button" id="ep-cf-clear" class="ep-btn-tool" style="color:#e11d48;">${this.tr("Xoá hết", "Clear All")}</button>` : ""}
        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:11.5px;font-weight:700;margin-left:auto;">
          <input type="checkbox" id="ep-cf-all-cycles" ${this.state.periodScope === "ALL" ? "checked" : ""} />
          <span>♾️ ${this.tr("Tìm toàn bộ các kỳ", "Entire Cycles (All)")}</span>
        </label>
      </div>
      <div class="ep-cf-chips" id="ep-cf-chips">
        ${filters.map((f, idx) => {
          const colMeta = ALL_COLS.find((c) => c.key === f.col) || { label: f.col, labelEn: f.col, type: "text" };
          let valStr = "";
          if (f.op === "blank") valStr = this.tr("Trống", "Blank");
          else if (f.op === "not_blank") valStr = this.tr("Không trống", "Not Blank");
          else if (f.op === "range") valStr = `${f.val} → ${f.val2}`;
          else if (colMeta.type === "number") valStr = `${f.op} ${fmtVND(f.val)}`;
          else if (Array.isArray(f.vals) && f.vals.length) valStr = `= [${f.vals.join(", ")}]`;
          else valStr = `${f.op} ${f.val}`;
          const fullTxt = `${this.colLabel(colMeta)}: ${valStr}`;
          const activeStyle = idx === this.editingFilterIdx ? "border-color:#15803d;background:rgba(22,163,74,0.18);" : "";
          return `<span class="ep-cf-chip ep-tip" data-tip="${escAttr(fullTxt)}" data-edit-idx="${idx}" style="cursor:pointer;${activeStyle}"><span class="ep-cf-chip-txt"><b>${this.colLabel(colMeta)}:</b> ${valStr}</span><button type="button" data-idx="${idx}" title="${this.tr("Xoá", "Remove")}">×</button></span>`;
        }).join("")}
      </div>
    `;

    const selCol = this.colFilterPanel.querySelector("#ep-cf-col");
    const selOp = this.colFilterPanel.querySelector("#ep-cf-op");
    const inputsSpan = this.colFilterPanel.querySelector("#ep-cf-inputs");
    let pickedMulti = new Set(editObj && Array.isArray(editObj.vals) ? editObj.vals : []);

    const syncOpAndInputs = (prefillObj = null) => {
      const colKey = selCol.value;
      const meta = ALL_COLS.find((c) => c.key === colKey) || { type: "text" };
      if (meta.type === "number") {
        selOp.innerHTML = `
          <option value="gt">&gt; ${this.tr("Lớn hơn", "Greater than")}</option>
          <option value="gte">&gt;= ${this.tr("Lớn/Bằng", "Greater or equal")}</option>
          <option value="lt">&lt; ${this.tr("Nhỏ hơn", "Less than")}</option>
          <option value="lte">&lt;= ${this.tr("Nhỏ/Bằng", "Less or equal")}</option>
          <option value="eq">= ${this.tr("Bằng", "Equals")}</option>
          <option value="blank">${this.tr("Trống (Blank)", "Blank")}</option>
          <option value="not_blank">${this.tr("Không trống", "Not Blank")}</option>
        `;
      } else if (meta.type === "date") {
        selOp.innerHTML = `
          <option value="single">${this.tr("Chọn 1 ngày", "Single Date")}</option>
          <option value="range">${this.tr("Khoảng ngày (Range)", "Date Range")}</option>
          <option value="blank">${this.tr("Trống (Blank)", "Blank")}</option>
          <option value="not_blank">${this.tr("Không trống", "Not Blank")}</option>
        `;
      } else {
        selOp.innerHTML = `
          <option value="contains">${this.tr("Chứa (Contains)", "Contains")}</option>
          <option value="eq">= ${this.tr("Chọn giá trị (Multi)", "Pick Values (Multi)")}</option>
          <option value="blank">${this.tr("Trống (Blank)", "Blank")}</option>
          <option value="not_blank">${this.tr("Không trống", "Not Blank")}</option>
        `;
      }
      if (prefillObj && prefillObj.op) selOp.value = prefillObj.op;
      renderInputs(prefillObj);
    };

    const renderInputs = (prefillObj = null) => {
      if (!prefillObj) pickedMulti = new Set();
      else pickedMulti = new Set(Array.isArray(prefillObj.vals) ? prefillObj.vals : []);
      const colKey = selCol.value;
      const meta = ALL_COLS.find((c) => c.key === colKey) || { type: "text" };
      const op = selOp.value;
      if (op === "blank" || op === "not_blank") {
        inputsSpan.innerHTML = "";
        return;
      }
      if (meta.type === "date") {
        if (op === "range") {
          inputsSpan.innerHTML = `<input type="date" id="ep-cf-v1" class="ep-select" /> <span>→</span> <input type="date" id="ep-cf-v2" class="ep-select" />`;
          const d1 = inputsSpan.querySelector("#ep-cf-v1");
          const d2 = inputsSpan.querySelector("#ep-cf-v2");
          if (prefillObj) {
            d1.value = prefillObj.val || "";
            d2.value = prefillObj.val2 || "";
            if (d1.value) d2.min = d1.value;
            if (d2.value) d1.max = d2.value;
          }
          d1.onchange = () => { if (d1.value) d2.min = d1.value; else d2.removeAttribute("min"); };
          d2.onchange = () => { if (d2.value) d1.max = d2.value; else d1.removeAttribute("max"); };
        } else {
          inputsSpan.innerHTML = `<input type="date" id="ep-cf-v1" class="ep-select" />`;
          if (prefillObj) inputsSpan.querySelector("#ep-cf-v1").value = prefillObj.val || "";
        }
      } else if (meta.type === "number") {
        inputsSpan.innerHTML = `<input type="text" inputmode="numeric" id="ep-cf-v1" class="ep-select" placeholder="1.000.000" style="width:140px;" />`;
        const numInp = inputsSpan.querySelector("#ep-cf-v1");
        if (prefillObj && prefillObj.val !== undefined && prefillObj.val !== "") {
          numInp.value = fmtVND(Number(prefillObj.val));
        }
        numInp.oninput = () => {
          const raw = numInp.value;
          const neg = raw.trim().startsWith("-") ? "-" : "";
          const digits = raw.replace(/[^\d]/g, "");
          numInp.value = digits ? neg + fmtVND(Number(digits)) : neg;
        };
      } else if (op === "eq") {
        const uniq = Array.from(new Set(
          this.baseTxns.map((t) => String(this.getColRawValue(t, colKey) || "").trim()).filter(Boolean)
        )).sort((a, b) => a.localeCompare(b));
        const syncTriggerTxt = () => {
          const trig = inputsSpan.querySelector("#ep-cf-multi-trig");
          if (!trig) return;
          const selArr = Array.from(pickedMulti);
          trig.textContent = selArr.length
            ? `▾ ${this.tr("Đã chọn", "Selected")} ${selArr.length}/${uniq.length}: ${selArr.slice(0, 2).join(", ")}${selArr.length > 2 ? "…" : ""}`
            : `▾ ${this.tr("Chọn giá trị", "Pick values")} (${uniq.length})`;
        };
        inputsSpan.innerHTML = `
          <div style="position:relative;display:inline-block;">
            <button type="button" id="ep-cf-multi-trig" class="ep-select" style="cursor:pointer;min-width:200px;text-align:left;"></button>
            <div id="ep-cf-multi-pop" style="display:${prefillObj ? "flex" : "none"};position:absolute;top:calc(100% + 4px);left:0;z-index:9999;min-width:260px;flex-direction:column;gap:6px;background:var(--background-primary);border:1.5px solid var(--interactive-accent);border-radius:8px;padding:8px 10px;box-shadow:0 12px 28px rgba(0,0,0,0.35);">
              <input type="text" id="ep-cf-multi-search" class="ep-select" placeholder="${this.tr("Tìm nhanh...", "Quick search...")}" style="padding:4px 8px;font-size:12px;" />
              <div style="display:flex;gap:8px;font-size:11px;">
                <button type="button" id="ep-cf-ms-all" class="ep-pager-btn" style="padding:2px 7px;font-size:11px;">${this.tr("Chọn tất cả", "Select All")}</button>
                <button type="button" id="ep-cf-ms-none" class="ep-pager-btn" style="padding:2px 7px;font-size:11px;">${this.tr("Bỏ chọn", "Clear")}</button>
              </div>
              <div id="ep-cf-multi-list" style="max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;font-size:12px;">
                ${uniq.map((v) => `<label style="display:flex;align-items:center;gap:6px;cursor:pointer;padding:2px 0;"><input type="checkbox" class="ep-cf-mcb" value="${escAttr(v)}" ${pickedMulti.has(v) ? "checked" : ""} /> <span>${v}</span></label>`).join("") || `<span style="color:var(--text-muted)">—</span>`}
              </div>
            </div>
          </div>
        `;
        syncTriggerTxt();
        const trig = inputsSpan.querySelector("#ep-cf-multi-trig");
        const pop = inputsSpan.querySelector("#ep-cf-multi-pop");
        const ms = inputsSpan.querySelector("#ep-cf-multi-search");
        const mList = inputsSpan.querySelector("#ep-cf-multi-list");
        trig.onclick = (e) => {
          e.stopPropagation();
          pop.style.display = pop.style.display === "none" ? "flex" : "none";
          if (pop.style.display === "flex") ms.focus();
        };
        ms.oninput = () => {
          const q = ms.value.toLowerCase().trim();
          mList.querySelectorAll("label").forEach((lbl) => {
            lbl.style.display = lbl.textContent.toLowerCase().includes(q) ? "flex" : "none";
          });
        };
        inputsSpan.querySelector("#ep-cf-ms-all").onclick = () => {
          mList.querySelectorAll("label").forEach((lbl) => {
            if (lbl.style.display !== "none") {
              const cb = lbl.querySelector(".ep-cf-mcb");
              cb.checked = true;
              pickedMulti.add(cb.value);
            }
          });
          syncTriggerTxt();
        };
        inputsSpan.querySelector("#ep-cf-ms-none").onclick = () => {
          mList.querySelectorAll(".ep-cf-mcb").forEach((cb) => { cb.checked = false; });
          pickedMulti.clear();
          syncTriggerTxt();
        };
        mList.querySelectorAll(".ep-cf-mcb").forEach((cb) => {
          cb.onchange = () => {
            if (cb.checked) pickedMulti.add(cb.value);
            else pickedMulti.delete(cb.value);
            syncTriggerTxt();
          };
        });
      } else {
        inputsSpan.innerHTML = `<input type="text" id="ep-cf-v1" class="ep-select" placeholder="${this.tr("Nhập từ khoá...", "Enter keyword...")}" style="width:160px;" />`;
        if (prefillObj) inputsSpan.querySelector("#ep-cf-v1").value = prefillObj.val || "";
      }
    };

    if (editObj) {
      selCol.value = editObj.col;
      syncOpAndInputs(editObj);
    } else {
      syncOpAndInputs();
    }

    selCol.onchange = () => syncOpAndInputs();
    selOp.onchange = () => renderInputs();

    const cancelEditBtn = this.colFilterPanel.querySelector("#ep-cf-cancel-edit");
    if (cancelEditBtn) {
      cancelEditBtn.onclick = () => {
        this.editingFilterIdx = null;
        this.renderColFilterPanel();
      };
    }

    const addBtn = this.colFilterPanel.querySelector("#ep-cf-add");
    if (addBtn) {
      addBtn.onclick = () => {
        const col = selCol.value;
        const meta = ALL_COLS.find((c) => c.key === col) || { type: "text" };
        const op = selOp.value;
        let newFilter = null;
        if (op === "blank" || op === "not_blank") {
          newFilter = { col, op, val: "", val2: "" };
        } else if (meta.type === "text" && op === "eq") {
          const vals = Array.from(pickedMulti);
          if (!vals.length) {
            this.toast(this.tr("⚠️ Vui lòng chọn ít nhất 1 giá trị!", "⚠️ Please select at least 1 value!"));
            return;
          }
          newFilter = { col, op: "eq", vals, val: vals.join(", ") };
        } else if (meta.type === "number") {
          const raw = this.colFilterPanel.querySelector("#ep-cf-v1")?.value?.trim() || "";
          const neg = raw.startsWith("-") ? "-" : "";
          const digits = raw.replace(/[^\d]/g, "");
          if (!digits) {
            this.toast(this.tr("⚠️ Vui lòng nhập số hợp lệ!", "⚠️ Please enter a valid number!"));
            return;
          }
          const numVal = Number(neg + digits);
          newFilter = { col, op, val: String(numVal), val2: "" };
        } else if (meta.type === "date" && op === "range") {
          const v1 = this.colFilterPanel.querySelector("#ep-cf-v1")?.value?.trim() || "";
          const v2 = this.colFilterPanel.querySelector("#ep-cf-v2")?.value?.trim() || "";
          if (!v1 || !v2) {
            this.toast(this.tr("⚠️ Vui lòng chọn đủ Từ ngày và Đến ngày!", "⚠️ Please select both From and To dates!"));
            return;
          }
          if (v1 > v2) {
            this.toast(this.tr("⚠️ Ngày bắt đầu phải <= Ngày kết thúc!", "⚠️ From date must be <= To date!"));
            return;
          }
          newFilter = { col, op, val: v1, val2: v2 };
        } else {
          const v1 = this.colFilterPanel.querySelector("#ep-cf-v1")?.value?.trim() || "";
          if (!v1) {
            this.toast(this.tr("⚠️ Vui lòng nhập giá trị lọc!", "⚠️ Please enter a filter value!"));
            return;
          }
          newFilter = { col, op, val: v1, val2: "" };
        }

        if (isEditing) {
          const next = [...(this.state.colFilters || [])];
          next[this.editingFilterIdx] = newFilter;
          this.state.colFilters = next;
          this.editingFilterIdx = null;
        } else {
          this.state.colFilters = [...(this.state.colFilters || []), newFilter];
        }
        this.state.page = 1;
        this.renderColFilterPanel();
        this.renderReportAndTxns();
      };
    }
    const clrBtn = this.colFilterPanel.querySelector("#ep-cf-clear");
    if (clrBtn) {
      clrBtn.onclick = () => {
        this.state.colFilters = [];
        this.editingFilterIdx = null;
        this.state.page = 1;
        this.renderColFilterPanel();
        this.renderReportAndTxns();
      };
    }
    this.colFilterPanel.querySelectorAll("#ep-cf-chips .ep-cf-chip").forEach((chip) => {
      chip.onclick = (e) => {
        if (e.target.tagName === "BUTTON") return;
        const idx = Number(chip.getAttribute("data-edit-idx"));
        this.editingFilterIdx = idx;
        this.renderColFilterPanel();
      };
    });
    this.colFilterPanel.querySelectorAll("#ep-cf-chips button").forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        const idx = Number(b.getAttribute("data-idx"));
        this.state.colFilters = (this.state.colFilters || []).filter((_, i) => i !== idx);
        if (this.editingFilterIdx === idx) this.editingFilterIdx = null;
        this.state.page = 1;
        this.renderColFilterPanel();
        this.renderReportAndTxns();
      };
    });
    const allCycCb = this.colFilterPanel.querySelector("#ep-cf-all-cycles");
    if (allCycCb) {
      allCycCb.onchange = () => {
        this.state.periodScope = allCycCb.checked ? "ALL" : "CURRENT_CYCLE";
        if (this.selScope) this.selScope.value = this.state.periodScope;
        this.state.page = 1;
        this.renderReportAndTxns();
      };
    }
    this.bindFloatingTooltips(this.colFilterPanel);
  }

  getColRawValue(t, col) {
    switch (col) {
      case "id": return t.id || "";
      case "time": return (t.ngay || "").slice(0, 10);
      case "cycle": return t.debt_cycle_tag || t.persisted_cycle_tag || "";
      case "type": return this.classifyTxn(t).badge;
      case "account": return t.account_name || "";
      case "person": return t.person_name || "";
      case "shop": return t.shop_name || "";
      case "category": return t.category_name || "";
      case "notes": return t.notes || "";
      case "amount": return t.amount;
      case "back_share": return t.computed_sum_back;
      case "total_back": return t.recon === "waiting_refund" ? 0 : t.total_back;
      case "profit": return t.recon === "waiting_refund" ? 0 : t.profit;
      case "final_price": return t.final_price;
      default: return "";
    }
  }

  matchesColFilter(t, f) {
    const raw = this.getColRawValue(t, f.col);
    const str = raw === null || raw === undefined ? "" : String(raw).trim();
    if (f.op === "blank") return str === "";
    if (f.op === "not_blank") return str !== "";
    const meta = ALL_COLS.find((c) => c.key === f.col) || { type: "text" };
    if (meta.type === "number") {
      const num = Number(raw);
      const target = Number(f.val);
      if (Number.isNaN(num) || Number.isNaN(target)) return false;
      if (f.op === "gt") return num > target;
      if (f.op === "gte") return num >= target;
      if (f.op === "lt") return num < target;
      if (f.op === "lte") return num <= target;
      if (f.op === "eq") return num === target;
      return true;
    }
    if (meta.type === "date") {
      if (!str) return false;
      if (f.op === "single") return str === f.val;
      if (f.op === "range") return str >= f.val && str <= f.val2;
      return true;
    }
    const low = str.toLowerCase();
    if (f.op === "eq") {
      if (Array.isArray(f.vals) && f.vals.length) {
        return f.vals.some((v) => String(v).toLowerCase() === low);
      }
      return low === String(f.val || "").toLowerCase();
    }
    const qRaw = String(f.val || "").toLowerCase();
    if (qRaw.includes(",")) {
      const parts = qRaw.split(",").map((x) => x.trim()).filter(Boolean);
      return parts.some((p) => low.includes(p));
    }
    return low.includes(qRaw);
  }

  getFilteredRows(ignorePeriod = false) {
    const filtersByCol = {};
    for (const f of (this.state.colFilters || [])) {
      if (!filtersByCol[f.col]) filtersByCol[f.col] = [];
      filtersByCol[f.col].push(f);
    }
    const colGroups = Object.values(filtersByCol);

    let rows = this.baseTxns.filter((t) => {
      if (!ignorePeriod && !this.matchesPeriodScope(t)) return false;
      const cls = this.classifyTxn(t);
      if (this.state.color === "has_cashback") {
        if (!(Number(t.total_back || 0) > 0 || Number(t.computed_sum_back || 0) > 0)) return false;
      } else if (this.state.color !== "ALL" && cls.code !== this.state.color) {
        return false;
      }
      if (this.state.search.trim() !== "") {
        const q = this.state.search.toLowerCase().trim();
        const hay = `${t.id || ""} ${t.notes || ""} ${t.shop_name || ""} ${t.category_name || ""} ${t.person_name || ""} ${t.account_name || ""} ${t.amount || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      for (const group of colGroups) {
        if (!group.some((f) => this.matchesColFilter(t, f))) return false;
      }
      return true;
    });

    return rows.slice().sort((a, b) => {
      switch (this.state.sort) {
        case "DATE_ASC": return String(a.ngay || "").localeCompare(String(b.ngay || ""));
        case "AMT_DESC": return Number(b.amount || 0) - Number(a.amount || 0);
        case "AMT_ASC": return Number(a.amount || 0) - Number(b.amount || 0);
        case "BACK_DESC": return Number(b.computed_sum_back || 0) - Number(a.computed_sum_back || 0);
        case "BACK_ASC": return Number(a.computed_sum_back || 0) - Number(b.computed_sum_back || 0);
        case "TOTAL_BACK_DESC": return Number(b.total_back || 0) - Number(a.total_back || 0);
        case "TOTAL_BACK_ASC": return Number(a.total_back || 0) - Number(b.total_back || 0);
        case "PROFIT_DESC": return Number(b.profit || 0) - Number(a.profit || 0);
        case "PROFIT_ASC": return Number(a.profit || 0) - Number(b.profit || 0);
        case "FINAL_DESC": return Number(b.final_price || 0) - Number(a.final_price || 0);
        case "FINAL_ASC": return Number(a.final_price || 0) - Number(b.final_price || 0);
        default: return String(b.ngay || "").localeCompare(String(a.ngay || ""));
      }
    });
  }

  renderCardCategoryBars(rows) {
    if (!this.acct || this.acct.type !== "credit_card") return "";
    const cardRules = (this.snap.cashback_rules || []).filter((r) => String(r.account_name || "").toLowerCase() === this.resolvedAcctLower);
    if (!cardRules.length) return "";

    const spendByCat = {};
    for (const r of rows) {
      if (r.type !== "expense") continue;
      const cname = String(r.category_name || "Lĩnh vực khác");
      spendByCat[cname] = (spendByCat[cname] || 0) + Math.abs(Number(r.amount || 0));
    }
    let activeCount = 0, fullCount = 0;
    const rowsHtml = cardRules.map((rule) => {
      const rate = Number(rule.rate || 0);
      const pctLabel = Math.round(rate * 1000) / 10;
      const catName = rule.category_name || "Lĩnh vực khác";
      const spent = spendByCat[catName] || 0;
      const earned = Math.round(spent * rate);
      let cap = Number(rule.max_budget || 0);
      if (Array.isArray(rule.sub_caps) && rule.sub_caps.length > 0) {
        const sub = rule.sub_caps.find((sc) => sc.category_id === rule.category_id);
        if (sub && sub.cap) cap = Number(sub.cap);
      }
      const remain = cap > 0 ? Math.max(0, cap - earned) : null;
      const isFull = cap > 0 && remain === 0;
      if (isFull) fullCount += 1; else activeCount += 1;
      const fillPct = cap > 0 ? Math.min(100, (earned / cap) * 100) : Math.min(100, earned > 0 ? 35 : 0);
      const needSpend = (remain !== null && remain > 0 && rate > 0) ? Math.ceil(remain / rate) : 0;
      const subText = cap > 0
        ? `${fmtVND(earned)} / ${fmtVND(cap)}${needSpend > 0 ? " · cần chi " + fmtVND(needSpend) : " · đã nhận đủ"}`
        : `Đã hoàn ${fmtVND(earned)}`;
      const rightBadge = isFull
        ? `<span class="ep-cb-quota-full">Hết quota</span>`
        : `<span class="ep-cb-quota-ok">${remain !== null ? "Còn " + fmtVND(remain) : "Không giới hạn"}</span>`;
      return `<div class="ep-cb-cat-row">
        <div>
          <div style="font-size:12.5px;font-weight:700;">${catName}<span class="ep-cb-pct">${pctLabel}%</span></div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${subText}</div>
        </div>
        <div class="ep-bar-bg" style="margin-top:0;"><div class="ep-bar-fg" style="width:${fillPct}%;background:${isFull ? "#d97706" : "#16a34a"};"></div></div>
        <div style="text-align:right;">${rightBadge}</div>
      </div>`;
    }).join("");

    return `<div class="ep-cb-cat-card">
      <div class="ep-cb-cat-hdr"><span>CASHBACK THEO DANH MỤC</span><span>${activeCount} còn · ${fullCount} hết</span></div>
      ${rowsHtml}
    </div>`;
  }

  updateFilterControlsUI() {
    if (this.selScope && this.selScope.value !== this.state.periodScope) {
      this.selScope.value = this.state.periodScope;
    }
    if (this.yearPicker && this.cyclePicker && this.getDerivedYear && this.buildCycleOptionsForYear) {
      const yr = this.getDerivedYear(this.state.periodScope);
      this.yearPicker.setValue(yr);
      this.cyclePicker.setOptions(this.buildCycleOptionsForYear(yr), this.state.periodScope);
    }
    if (this.colorPicker) this.colorPicker.setValue(this.state.color);
    if (this.topNPicker) this.topNPicker.setValue(this.state.topN);
    if (this.sortPicker) this.sortPicker.setValue(this.state.sort);
    if (this.entireCycleBtn) {
      this.entireCycleBtn.classList.toggle("active", this.state.periodScope === "ALL");
    }
    if (this.clearSearchBtn) {
      this.clearSearchBtn.classList.toggle("visible", this.state.search.trim() !== "");
    }
    if (this.resetBtn) {
      const colsDirty = this.getVisibleColsForMode().some((c) => Boolean(this.colVis[c.key]) !== Boolean(this.getColDefaultForMode(c)));
      const isDirty =
        colsDirty ||
        (this.state.colFilters || []).length > 0 ||
        this.state.periodScope !== "CURRENT_CYCLE" ||
        this.state.color !== "ALL" ||
        this.state.topN !== "5" ||
        this.state.sort !== "DATE_DESC" ||
        Number(this.state.pageSize || 50) !== 50 ||
        this.state.search.trim() !== "";
      this.resetBtn.disabled = !isDirty;
      this.resetBtn.classList.toggle("visible", isDirty);
    }
  }

  applyPendingGlobalNav() {
    try {
      const navRaw = window.__epGlobalNavTarget || JSON.parse(localStorage.getItem("ep_global_nav_target") || "null");
      if (navRaw && navRaw.query && (Date.now() - Number(navRaw.ts || 0)) < 30000) {
        const navTarget = String(navRaw.targetName || "").trim().toLowerCase();
        const navWiki = String(navRaw.wikiPath || "").trim().toLowerCase();
        const activePath = String(this.app?.workspace?.getActiveFile?.()?.path || "").replace(/\.md$/i, "").toLowerCase();
        const matches = !navTarget
          || !this.targetLower
          || navTarget === this.targetLower
          || this.targetLower.includes(navTarget)
          || navTarget.includes(this.targetLower)
          || (navWiki && activePath && (activePath === navWiki || activePath.endsWith(navWiki)));
        if (matches) {
          this.state.search = String(navRaw.query);
          this.state.periodScope = navRaw.cycle || "ALL";
          this.state.page = 1;
          if (this.searchInput) this.searchInput.value = this.state.search;
          window.__epGlobalNavTarget = null;
          localStorage.removeItem("ep_global_nav_target");
          return true;
        }
      }
    } catch (e) {}
    return false;
  }

  navigateWithGlobalPrefill(wikiPath, targetName, query) {
    if (!wikiPath) return;
    const payload = { query: String(query || ""), cycle: "ALL", targetName: String(targetName || ""), wikiPath: String(wikiPath), ts: Date.now() };
    window.__epGlobalNavTarget = payload;
    try { localStorage.setItem("ep_global_nav_target", JSON.stringify(payload)); } catch (e) {}
    if (this.app?.workspace?.openLinkText) {
      this.app.workspace.openLinkText(wikiPath, "", false);
    }
  }

  renderGlobalSearchSuggestions(localRowCount) {
    if (!this.globalSuggestBox) {
      this.globalSuggestBox = document.createElement("div");
      this.globalSuggestBox.style.cssText = "display:none;margin:0 0 10px 0;padding:10px 12px;border-radius:8px;border:1px solid var(--interactive-accent);background:var(--background-secondary);font-size:12px;";
      const filterEl = this.searchInput?.closest(".ep-filter-grid")?.parentElement;
      if (filterEl) filterEl.appendChild(this.globalSuggestBox);
    }
    const q = String(this.state.search || "").trim();
    const qLower = q.toLowerCase();
    const shouldShow = q.length >= 2 && (this.state.globalSearch || localRowCount === 0);
    if (!shouldShow || !this.snap) {
      this.globalSuggestBox.style.display = "none";
      this.globalSuggestBox.innerHTML = "";
      return;
    }

    const allTxns = this.snap.recent_txns || [];
    const matchedTxns = allTxns.filter((t) => {
      const hay = [t.id, t.account_name, t.person_name, t.shop_name, t.notes, t.category_name, String(Math.round(Math.abs(Number(t.amount || 0))))]
        .filter(Boolean).join(" ").toLowerCase();
      return hay.includes(qLower);
    }).slice(0, 6);

    const matchedEntities = [
      ...(this.snap.balances || []).filter((b) => String(b.account_name || "").toLowerCase().includes(qLower)).slice(0, 3).map((b) => ({
        icon: b.type === "credit_card" ? "💳" : "🏦",
        name: b.account_name,
        wiki: b.wiki_path,
        image: b.image_url,
        type: b.type === "credit_card" ? this.tr("Thẻ tín dụng", "Credit card") : (b.is_yield_pocket ? this.tr("Hũ sinh lời", "Yield pocket") : this.tr("Tài khoản ngân hàng", "Bank account")),
      })),
      ...(this.snap.people || []).filter((p) => String(p.person_name || "").toLowerCase().includes(qLower) || String(p.person_label || "").toLowerCase().includes(qLower)).slice(0, 2).map((p) => ({
        icon: "👤",
        name: p.person_name,
        wiki: p.wiki_path,
        image: p.image_url,
        type: this.tr("Người đối soát", "Person"),
      })),
    ];

    if (!matchedTxns.length && !matchedEntities.length) {
      this.globalSuggestBox.style.display = this.state.globalSearch ? "block" : "none";
      this.globalSuggestBox.innerHTML = `<div style="color:var(--text-muted);">🌐 Global Search: ${this.tr("Không tìm thấy giao dịch/trang nào khớp", "No global matches for")} <code>${escAttr(q)}</code>.</div>`;
      return;
    }

    const header = localRowCount === 0
      ? `🌐 <b>${this.tr("Không có trên trang này — Tìm thấy toàn cục (Global Search):", "Not on this page — Found globally:")}</b>`
      : `🌐 <b>${this.tr("Kết quả tìm kiếm toàn cục (Global Search):", "Global Search results:")}</b>`;

    const txnHtml = matchedTxns.map((t, idx) => {
      const accObj = this.acctByName[String(t.account_name || "").toLowerCase()];
      const accWiki = accObj?.wiki_path || "";
      const pObj = t.person_name ? this.personByName[String(t.person_name || "").toLowerCase()] : null;
      const pWiki = pObj?.wiki_path || "";
      const dt = String(t.ngay || t.occurred_at || "").slice(0, 10);
      const txnImage = accObj?.image_url || pObj?.image_url || "";
      const txnThumb = txnImage
        ? `<img src="${escAttr(txnImage)}" class="ep-global-thumb" alt="" />`
        : `<span class="ep-global-thumb" style="display:grid;place-items:center;font-size:18px;">${accObj?.type === "credit_card" ? "💳" : "🧾"}</span>`;
      return `<div class="ep-global-result">
        <div class="ep-global-entity">
          ${txnThumb}
          <div class="ep-global-copy">
            <span class="ep-global-title"><code>${escAttr(String(t.id || "").slice(0, 8))}</code> · ${escAttr(t.account_name || "-")} · ${fmtVND(t.amount)} ₫</span>
            <span class="ep-global-meta">${escAttr(dt)} · ${escAttr(t.notes || t.shop_name || "-")}</span>
          </div>
        </div>
        <div style="display:flex;gap:6px;">
          ${accWiki ? `<button type="button" class="ep-quick-btn ep-gnav-btn" data-wiki="${escAttr(accWiki)}" data-name="${escAttr(t.account_name)}" data-q="${escAttr(t.id)}">↗ ${this.tr("Mở", "Open")} ${escAttr(t.account_name)}</button>` : ""}
          ${pWiki ? `<button type="button" class="ep-quick-btn ep-gnav-btn" data-wiki="${escAttr(pWiki)}" data-name="${escAttr(t.person_name)}" data-q="${escAttr(t.id)}">👤 ${escAttr(t.person_name)}</button>` : ""}
        </div>
      </div>`;
    }).join("");

    const entHtml = matchedEntities.length
      ? `<div class="ep-global-results">${matchedEntities.map((e) => {
          if (!e.wiki) return "";
          const thumb = e.image
            ? `<img src="${escAttr(e.image)}" class="ep-global-thumb" alt="" />`
            : `<span class="ep-global-thumb" style="display:grid;place-items:center;font-size:18px;">${e.icon}</span>`;
          return `<div class="ep-global-result">
            <div class="ep-global-entity">
              ${thumb}
              <div class="ep-global-copy">
                <span class="ep-global-title">${escAttr(e.name)}</span>
                <span class="ep-global-meta">${escAttr(e.type)}</span>
              </div>
            </div>
            <button type="button" class="ep-quick-btn ep-gnav-btn" data-wiki="${escAttr(e.wiki)}" data-name="${escAttr(e.name)}" data-q="">↗ ${this.tr("Mở trang", "Open page")}</button>
          </div>`;
        }).join("")}</div>`
      : "";

    this.globalSuggestBox.style.display = "block";
    this.globalSuggestBox.innerHTML = `${header}${txnHtml ? `<div class="ep-global-results">${txnHtml}</div>` : ""}${entHtml}`;
    this.globalSuggestBox.querySelectorAll(".ep-gnav-btn").forEach((btn) => {
      btn.onclick = () => {
        this.navigateWithGlobalPrefill(
          btn.getAttribute("data-wiki"),
          btn.getAttribute("data-name"),
          btn.getAttribute("data-q"),
        );
      };
    });
  }

  renderReportAndTxns() {
    this.updateFilterControlsUI();
    this.renderSummarySection();
    const rows = this.getFilteredRows();
    this.renderGlobalSearchSuggestions(rows.length);
    let sumIn = 0, sumPersonalOut = 0, sumDebtOut = 0, sumCb = 0;
    const groupMap = {};

    // For Account/Card pages, group spending bars by Shop/Category (% spend in selected cycle or Total Year), NEVER by Person debt
    const yearBaseRows = this.state.periodScope === "ALL"
      ? rows.filter((r) => String(r.debt_cycle_tag || r.persisted_cycle_tag || (r.ngay || "").slice(0, 7)).startsWith(this.currentYear))
      : rows;

    for (const r of rows) {
      const cls = this.classifyTxn(r);
      const amt = Math.abs(Number(r.amount || 0));
      if (cls.isWaitingRefund) continue;
      if (cls.code === "in_repay") sumIn += amt;
      else if (cls.code === "out_debt") sumDebtOut += amt;
      else if (cls.code === "out_personal") sumPersonalOut += amt;
      sumCb += Number(r.computed_sum_back || 0);
    }

    for (const r of yearBaseRows) {
      const cls = this.classifyTxn(r);
      if (cls.code === "pocket_transfer" || cls.code === "yield_withdraw" || cls.code === "yield_deposit" || cls.code === "in_repay" || cls.code === "yield_interest") continue;
      const amt = Math.abs(Number(r.amount || 0));
      const grpKey = this.mode === "person"
        ? (r.shop_name || r.account_name || r.category_name || "Khác")
        : (r.shop_name || r.category_name || "Chi tiêu khác");
      if (!groupMap[grpKey]) groupMap[grpKey] = { name: grpKey, total: 0, count: 0, color: cls.bg };
      groupMap[grpKey].total += amt;
      groupMap[grpKey].count += 1;
    }

    const sortedGroups = Object.values(groupMap).sort((a, b) => b.total - a.total);
    const totalGroupVolume = sortedGroups.reduce((s, g) => s + g.total, 0);
    const topLimit = this.state.topN === "ALL" ? sortedGroups.length : parseInt(this.state.topN, 10);
    const visibleGroups = sortedGroups.slice(0, topLimit);
    const hiddenGroups = sortedGroups.slice(topLimit);
    const hiddenTotal = hiddenGroups.reduce((s, g) => s + g.total, 0);
    const hiddenCount = hiddenGroups.reduce((s, g) => s + g.count, 0);

    const chartPalette = ["#2563eb", "#16a34a", "#d97706", "#e11d48", "#7c3aed", "#0891b2", "#ea580c", "#4f46e5", "#059669", "#be185d"];
    const barsHtml = visibleGroups.map((g) => {
      const pct = totalGroupVolume > 0 ? ((g.total / totalGroupVolume) * 100).toFixed(1) : "0.0";
      return `<div class="ep-bar-row">
        <div style="display:flex;justify-content:space-between;font-size:12px;">
          <span><b>${g.name}</b> <span style="color:var(--text-muted)">(${g.count} GD)</span></span>
          <span><b>${fmtVND(g.total)}</b> <span style="color:var(--text-muted)">(${pct}%)</span></span>
        </div>
        <div class="ep-bar-bg"><div class="ep-bar-fg" style="width:${Math.min(100, Number(pct))}%;background:${g.color};"></div></div>
      </div>`;
    }).join("");

    let chartVisualHtml = barsHtml;
    if (visibleGroups.length > 0 && this.state.chartType === "column") {
      const maxVal = Math.max(...visibleGroups.map((g) => g.total), 1);
      const w = Math.max(360, visibleGroups.length * 72);
      const h = 190;
      const colsSvg = visibleGroups.map((g, i) => {
        const colH = Math.max(6, Math.round((g.total / maxVal) * 125));
        const x = 18 + i * 72;
        const y = 148 - colH;
        const color = chartPalette[i % chartPalette.length];
        const lbl = g.name.length > 9 ? g.name.slice(0, 8) + "…" : g.name;
        return `<g>
          <rect x="${x}" y="${y}" width="40" height="${colH}" rx="5" fill="${color}"></rect>
          <text x="${x + 20}" y="${y - 5}" text-anchor="middle" font-size="10" font-weight="700" fill="currentColor">${fmtVND(g.total)}</text>
          <text x="${x + 20}" y="168" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.8">${lbl}</text>
        </g>`;
      }).join("");
      chartVisualHtml = `<div style="overflow-x:auto;"><svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:${w}px;height:190px;display:block;">${colsSvg}</svg></div>`;
    } else if (visibleGroups.length > 0 && this.state.chartType === "donut") {
      const r = 64, cx = 86, cy = 86, circ = 2 * Math.PI * r;
      let offset = 0;
      const segs = visibleGroups.map((g, i) => {
        const frac = totalGroupVolume > 0 ? g.total / totalGroupVolume : 0;
        const dash = frac * circ;
        const color = chartPalette[i % chartPalette.length];
        const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="transparent" stroke="${color}" stroke-width="26" stroke-dasharray="${dash} ${circ - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"></circle>`;
        offset += dash;
        return seg;
      }).join("");
      const legend = visibleGroups.map((g, i) => {
        const pct = totalGroupVolume > 0 ? ((g.total / totalGroupVolume) * 100).toFixed(1) : "0.0";
        const color = chartPalette[i % chartPalette.length];
        return `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;gap:8px;padding:3px 0;">
          <span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:10px;height:10px;border-radius:3px;background:${color};display:inline-block;"></span><b>${g.name}</b></span>
          <span><b>${fmtVND(g.total)}</b> <span style="color:var(--text-muted)">(${pct}%)</span></span>
        </div>`;
      }).join("");
      chartVisualHtml = `<div class="ep-chart-grid">
        <svg viewBox="0 0 172 172" style="width:172px;height:172px;margin:0 auto;display:block;">
          ${segs}
          <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.7">Tổng</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="13" font-weight="800" fill="currentColor">${fmtVND(totalGroupVolume)}</text>
        </svg>
        <div>${legend}</div>
      </div>`;
    }

    const hiddenHtml = hiddenGroups.length > 0
      ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">➕ Đã ẩn <b>${hiddenGroups.length} nhóm nhỏ</b> (${hiddenCount} GD • ${fmtVND(hiddenTotal)})</div>`
      : "";

    const barScopeLabel = this.state.periodScope === "ALL" ? `Năm ${this.currentYear}` : this.selScope.options[this.selScope.selectedIndex].text;
    this.secReport.innerHTML = `
      <summary class="ep-sec-title">
        <span>📊 4. ${this.tr("Báo Cáo & Biểu Đồ", "Reports & Charts")} (${barScopeLabel})</span>
        <select id="ep-chart-type" class="ep-select" style="width:auto;padding:3px 8px;font-size:11.5px;">
          <option value="bar" ${this.state.chartType === "bar" ? "selected" : ""}>📊 ${this.tr("Thanh ngang", "Bar Chart")}</option>
          <option value="column" ${this.state.chartType === "column" ? "selected" : ""}>📶 ${this.tr("Biểu đồ cột", "Column Chart")}</option>
          <option value="donut" ${this.state.chartType === "donut" ? "selected" : ""}>🍩 ${this.tr("Biểu đồ bánh", "Donut Chart")}</option>
        </select>
      </summary>
      <div class="ep-report-totals">
        <div class="ep-kpi"><div class="lbl">🟢 ${this.tr("Tổng Thu (+In)", "Total In (+In)")}</div><div class="val" style="color:#16a34a">+${fmtVND(sumIn)}</div></div>
        ${this.mode === "person" ? "" : `<div class="ep-kpi"><div class="lbl">🔴 ${this.tr("Chi Tiêu (-Out)", "Personal Spend (-Out)")}</div><div class="val" style="color:#e11d48">-${fmtVND(sumPersonalOut)}</div></div>`}
        <div class="ep-kpi"><div class="lbl">🟠 ${this.tr("Quẹt Hộ (Nợ)", "Lent (Debt)")}</div><div class="val" style="color:#e11d48">-${fmtVND(sumDebtOut)}</div></div>
        <div class="ep-kpi"><div class="lbl">✨ Cashback Share</div><div class="val" style="color:#0284c7">${fmtVND(sumCb)}</div></div>
      </div>
      ${this.renderCardCategoryBars(rows)}
      ${chartVisualHtml || "<div style='font-size:12px;color:var(--text-muted);'>Không có dữ liệu chi tiêu cho bộ lọc này.</div>"}
      ${hiddenHtml}
    `;
    const chartSel = this.secReport.querySelector("#ep-chart-type");
    if (chartSel) {
      chartSel.onclick = (e) => e.stopPropagation();
      chartSel.onmousedown = (e) => e.stopPropagation();
      chartSel.onchange = (e) => {
        this.state.chartType = e.target.value;
        this.renderReportAndTxns();
      };
    }

    this.renderTransactionsSection(rows);
  }

  renderTransactionsSection(rows) {
    const selectedIds = this.selectedIds;
    const pageSize = Number(this.state.pageSize || 50);
    const totalRows = rows.length;
    const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(totalRows / pageSize)) : 1;
    if (this.state.page > totalPages) this.state.page = totalPages;
    if (this.state.page < 1) this.state.page = 1;
    const startIdx = pageSize > 0 ? (this.state.page - 1) * pageSize : 0;
    const pageRows = pageSize > 0 ? rows.slice(startIdx, startIdx + pageSize) : rows;
    const rowById = {};
    pageRows.forEach((r) => { if (r.id) rowById[r.id] = r; });

    const fmtBackShare = (t) => {
      const pct = Number(t.cashback_share_percent || 0);
      const fix = Number(t.cashback_share_fixed || 0);
      const sumBack = Number(t.computed_sum_back || 0);
      if (sumBack <= 0 && pct <= 0 && fix <= 0) return "—";
      const tags = [];
      if (pct > 0) tags.push(`${pct}%`);
      if (fix > 0) tags.push(`+${fmtVND(fix)}`);
      const tagStr = tags.length ? `<span style="color:var(--text-muted);font-size:11px;">(${tags.join(" ")})</span> ` : "";
      return `${tagStr}<span style="color:#16a34a;font-weight:700;">${fmtVND(sumBack)}</span>`;
    };

    const sortTh = (colKey, prefix, label, isNum = true, widthStyle = "") => {
      const desc = `${prefix}_DESC`;
      const asc = `${prefix}_ASC`;
      const isDesc = this.state.sort === desc;
      const isAsc = this.state.sort === asc;
      const isActive = isDesc || isAsc;
      const arrow = isDesc ? " ↓" : (isAsc ? " ↑" : " ⇅");
      const tipText = isDesc
        ? `Sort: ${label} (DESC) — Click để đổi sang ASC`
        : (isAsc ? `Sort: ${label} (ASC) — Click để đổi sang DESC` : `Click để sort theo ${label} (DESC / ASC)`);
      const activeStyle = isActive
        ? `background:color-mix(in srgb, var(--interactive-accent) 18%, transparent);color:var(--interactive-accent);`
        : "";
      const mergedStyle = widthStyle
        ? widthStyle.replace(/style="([^"]*)"/, `style="$1${activeStyle}"`)
        : (activeStyle ? ` style="${activeStyle}"` : "");
      return `<th class="${isNum ? "num " : ""}ep-th-sort ep-th-drag ep-tip" draggable="true" data-col-key="${colKey}" data-sort="${prefix}" data-tip="${escAttr(tipText)}"${mergedStyle}>${label}<span style="opacity:${isActive ? "1" : "0.65"};font-size:10px;">${arrow}</span><span class="ep-col-resizer" data-resize-col="${colKey}"></span></th>`;
    };

    if (this.txnsCountSpan) {
      this.txnsCountSpan.innerHTML = `${this.tr("Hiển thị", "Showing")} <b>${pageRows.length} / ${totalRows}</b> ${this.tr("GD", "txns")} (${this.tr("Trang", "Page")} ${this.state.page}/${totalPages})`;
    }
    if (this.txnsTitleSpan) {
      this.txnsTitleSpan.textContent = `🧾 2-3. ${this.tr("Bộ Lọc & Danh Sách Giao Dịch", "Filters & Transactions")}`;
    }

    const activeCols = (this.colOrder || ALL_COLS.map((c) => c.key))
      .map((k) => ALL_COLS.find((c) => c.key === k))
      .filter((c) => {
        if (!c) return false;
        if (this.mode === "person" && c.key === "person") return false;
        if (c.alwaysOn) return true;
        return Boolean(this.colVis[c.key]);
      });

    const sortMap = { time: "DATE", amount: "AMT", back_share: "BACK", total_back: "TOTAL_BACK", profit: "PROFIT", final_price: "FINAL" };
    const activeSortColKey = Object.entries(sortMap).find(([, prefix]) => this.state.sort === `${prefix}_DESC` || this.state.sort === `${prefix}_ASC`)?.[0] || null;
    const sortColBg = (colKey) => colKey === activeSortColKey ? "background:color-mix(in srgb, var(--interactive-accent) 9%, transparent);" : "";
    const thHtml = activeCols.map((c) => {
      const w = this.colWidths[c.key];
      const wStyle = w ? ` style="width:${w}px;min-width:${w}px;max-width:${w}px;"` : "";
      const sPrefix = sortMap[c.key];
      const lbl = this.colLabel(c);
      if (sPrefix) return sortTh(c.key, sPrefix, lbl, c.type === "number", wStyle);
      const numCls = c.type === "number" ? "num " : "";
      return `<th class="${numCls}ep-th-drag" draggable="true" data-col-key="${c.key}"${wStyle} title="${this.tr("Kéo để đổi vị trí cột", "Drag to reorder column")}">${lbl}<span class="ep-col-resizer" data-resize-col="${c.key}"></span></th>`;
    }).join("");

    let emptyHintHtml = "";
    if (totalRows === 0 && this.state.periodScope !== "ALL") {
      const allCyclesCount = this.getFilteredRows(true).length;
      if (allCyclesCount > 0) {
        emptyHintHtml = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:8px;background:rgba(37,99,235,0.1);border:1px solid rgba(37,99,235,0.35);font-size:12.5px;">
          <span>💡 ${this.tr(`Không thấy trong kỳ đang chọn, nhưng có <b>${allCyclesCount} giao dịch</b> khớp ở các kỳ khác.`, `No matches in selected cycle, but found <b>${allCyclesCount} txns</b> across all cycles.`)}</span>
          <button type="button" id="ep-switch-all-cycles" class="ep-btn-tool" style="background:#2563eb;color:#fff;border-color:#2563eb;">♾️ ${this.tr("Chuyển sang Toàn bộ các kỳ", "Switch to Entire Cycles (All)")}</button>
        </div>`;
      }
    }

    document.querySelectorAll("#ep-float-copy-wrap").forEach((el) => el.remove());

    this.txnsBody.innerHTML = `
      <div class="ep-bulk-bar" id="ep-bulk-bar" style="position:static;transform:none;width:auto;margin-bottom:10px;">
        <div class="ep-bulk-metrics" id="ep-bulk-metrics">✅ ${this.tr("Đã chọn 0 GD", "Selected 0 txns")}</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="ep-bulk-btn" id="ep-show-selected" style="background:#0ea5e9;color:#ffffff;">👁️ ${this.tr("Chỉ xem đã chọn", "Show Selected")}</button>
          <button type="button" class="ep-bulk-btn" id="ep-copy-refund" style="display:none;background:#7c3aed;color:#ffffff;">✅ ${this.tr("Copy Prompt Refund (Hôm nay)", "Copy Refund Prompt (Today)")}</button>
          <button type="button" class="ep-bulk-btn" id="ep-copy-ids" style="background:#2563eb;color:#ffffff;">📋 ${this.tr("Copy IDs (Gửi Agent)", "Copy IDs (For Agent)")}</button>
          <button type="button" class="ep-bulk-btn" id="ep-clear-ids" style="background:#475569;color:#ffffff;">✖️ ${this.tr("Bỏ chọn", "Clear")}</button>
        </div>
      </div>
      ${totalRows === 0 ? (emptyHintHtml || `<p style='font-size:12.5px;color:var(--text-muted);margin:0;'>${this.tr("Không có giao dịch khớp bộ lọc.", "No matching transactions.")}</p>`) : `
      <div style="overflow-x:auto;">
        <table class="ep-table">
          <thead>
            <tr>
              <th style="width:28px;text-align:center;"><input type="checkbox" id="ep-check-all" title="${this.tr("Chọn tất cả", "Select all")}" /></th>
              ${thHtml}
            </tr>
          </thead>
          <tbody>
            ${pageRows.map((t) => {
              const cls = this.classifyTxn(t);
              const pObj = t.person_name ? this.personByName[String(t.person_name).toLowerCase()] : null;
              const pWiki = pObj ? pObj.wiki_path : null;
              const pImg = pObj && pObj.image_url ? `<img src="${pObj.image_url}" class="ep-avatar" alt="" />` : "👤";
              const personCell = t.person_name
                ? `<a class="internal-link ep-person-link ep-tip" data-tip="${escAttr(t.person_name)}" data-href="${pWiki}" href="${pWiki}" style="white-space:nowrap;display:inline-flex;align-items:center;gap:5px;">${pImg}<b>${t.person_name}</b></a>`
                : "—";
              const aObj = t.account_name ? this.acctByName[String(t.account_name).toLowerCase()] : null;
              const aWiki = aObj ? aObj.wiki_path : null;
              const aImg = (aObj && aObj.image_url) || t.account_image_url;
              const aImgTag = aImg ? `<img src="${aImg}" class="ep-acct-ico" alt="" />` : "";
              const acctNameSafe = escAttr(t.account_name || "—");
              const acctCell = aWiki
                ? `<a class="internal-link ep-tip" data-tip="${acctNameSafe}" data-href="${aWiki}" href="${aWiki}" style="white-space:nowrap;display:inline-flex;align-items:center;">${aImgTag}<b class="ep-acct-txt">${t.account_name}</b></a>`
                : `<span class="ep-tip" data-tip="${acctNameSafe}" style="white-space:nowrap;display:inline-flex;align-items:center;">${aImgTag}<b class="ep-acct-txt">${t.account_name || "—"}</b></span>`;
              const shortId = t.id ? String(t.id).slice(0, 2) + "…" : "—";
              const ddmm = (t.ngay && t.ngay.length >= 10) ? `${t.ngay.slice(8, 10)}-${t.ngay.slice(5, 7)}` : (t.ngay || "—");
              const dateInfo = t.ngay ? `<span class="ep-date-info ep-tip" data-time="${t.ngay}" data-tip="${escAttr(t.ngay)}">🕒</span>` : "";
              const shopAcct = t.shop_name ? this.acctByName[String(t.shop_name).toLowerCase()] : null;
              const shopFallbackImg = (shopAcct && shopAcct.image_url) || (!t.shop_name ? aImg : null);
              const shopFullName = escAttr(t.shop_name || t.account_name || "");
              const shopCell = t.shop_image_url
                ? `<img src="${t.shop_image_url}" class="ep-shop-ico ep-tip" data-tip="${shopFullName}" alt="${shopFullName}" />`
                : (shopFallbackImg ? `<img src="${shopFallbackImg}" class="ep-shop-ico ep-tip" data-tip="${shopFullName}" alt="${shopFullName}" />` : `<span class="ep-tip" data-tip="${shopFullName}">${t.shop_name || "—"}</span>`);
              const catImgTag = t.category_image_url ? `<img src="${t.category_image_url}" class="ep-acct-ico" alt="" />` : "";
              const catCell = t.category_name ? `<span class="ep-tip" data-tip="${escAttr(t.category_name)}" style="white-space:nowrap;">${catImgTag}${t.category_name}</span>` : "—";
              const notesTxt = t.notes || "—";
              const notesWidth = Number(this.colWidths.notes || 240);
              const notesTextWidth = Math.max(70, notesWidth - 62);
              const notesCell = `<span class="ep-notes-txt ep-tip" data-tip="${escAttr(notesTxt)}" style="--ep-notes-max-width:${notesTextWidth}px;">${notesTxt}</span>`;
              const totalBack = cls.isWaitingRefund ? 0 : Number(t.total_back || 0);
              const profitVal = cls.isWaitingRefund ? 0 : Number(t.profit || 0);
              const rowCls = cls.isWaitingRefund ? ' class="ep-row-waiting"' : (cls.rowCls ? ` class="${cls.rowCls}"` : "");
              const cp = cls.cp || ((cls.code === "pocket_transfer" || cls.code === "yield_withdraw" || cls.code === "yield_deposit") ? this.resolveTransferCounterparty(t) : null);
              let xferBadge = "";
              if (cp && cp.name) {
                const isFrom = cls.sign === "+";
                const dirText = isFrom ? `⬅️ ${this.tr("Từ", "From")}` : `➡️ ${this.tr("Đến", "To")}`;
                const dCls = isFrom ? "ep-xfer-dir ep-xfer-from" : "ep-xfer-dir ep-xfer-to";
                const cpImg = cp.obj?.image_url ? `<img src="${cp.obj.image_url}" class="ep-acct-ico" style="margin-right:0;height:13px;max-width:18px;flex-shrink:0;" alt="" />` : "🏦";
                const cpWiki = cp.obj?.wiki_path;
                const cpSafe = escAttr(cp.name);
                const acctChip = cpWiki
                  ? `<a class="internal-link ep-xfer-acct ep-tip" data-tip="${cpSafe}" data-href="${cpWiki}" href="${cpWiki}">${cpImg}<span class="ep-xfer-acct-name">${cp.name}</span></a>`
                  : `<span class="ep-xfer-acct ep-tip" data-tip="${cpSafe}">${cpImg}<span class="ep-xfer-acct-name">${cp.name}</span></span>`;
                xferBadge = `<span class="${dCls}">${dirText}</span>${acctChip}`;
              }
              const confirmBtn = cls.isWaitingRefund && t.id
                ? `<button type="button" class="ep-confirm-refund-btn ep-ico-btn" data-id="${t.id}" title="Xác nhận đã hoàn tiền về thẻ (Click mở Modal)">✅</button>`
                : "";
              const isHiddenSheet = t.is_sync_sheet === false;
              const syncToggleBtn = (t.id && isHiddenSheet)
                ? `<button type="button" class="ep-sync-btn hidden-sheet ep-tip" data-id="${t.id}" data-tip="${escAttr(this.tr("Not Sync Sheet — Giao dịch đang ẨN khỏi Sheet (Click để bật lại)", "Not Sync Sheet — Hidden from Sheet (Click to re-enable)"))}">🚫</button>`
                : "";
              const checkpointAt = this.acct?.last_reconciliation?.checkpoint_at || null;
              const rawTxnAt = String(t.ngay || t.occurred_at || "");
              const normalizedTxnAt = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(rawTxnAt)
                ? `${rawTxnAt.replace(" ", "T")}:00+07:00`
                : rawTxnAt;
              const txnAfterCheckpoint = checkpointAt
                && !Number.isNaN(Date.parse(normalizedTxnAt))
                && Date.parse(normalizedTxnAt) > Date.parse(checkpointAt);
              const reconciliationMarker = t.recon_status === "locked"
                ? `<span class="ep-tip" data-tip="${escAttr(this.tr("Giao dịch đã khóa trong mốc đối soát", "Locked by reconciliation checkpoint"))}" style="margin-left:4px;">🔒</span>`
                : (txnAfterCheckpoint
                  ? `<span class="ep-tip" data-tip="${escAttr(this.tr("Giao dịch mới phát sinh sau mốc chốt", "New transaction after checkpoint"))}" style="margin-left:4px;">🆕</span>`
                  : (t.recon_status === "reconciled" ? `<span style="margin-left:4px;">✓</span>` : ""));

              const cellByCol = {
                id: `<td style="white-space:nowrap;">${t.id ? `<button type="button" class="ep-id-btn ep-tip" data-copy="${t.id}" data-tip="Copy: ${t.id}"><span>${shortId}</span></button>` : "—"}</td>`,
                time: `<td style="white-space:nowrap;font-size:12.5px;font-weight:600;color:var(--text-normal);font-variant-numeric:tabular-nums;${sortColBg("time")}">${ddmm}${dateInfo}</td>`,
                cycle: `<td><span style="font-family:var(--font-interface);font-weight:600;font-variant-numeric:tabular-nums;">${t.debt_cycle_tag || t.persisted_cycle_tag || "—"}</span></td>`,
                type: `<td style="white-space:nowrap;"><span class="ep-pill ep-type-pill" style="background:${cls.bg};">${cls.badge}</span>${confirmBtn}${reconciliationMarker}</td>`,
                account: `<td>${acctCell}</td>`,
                notes: `<td style="${this.colWidths.notes ? `width:${this.colWidths.notes}px;min-width:${this.colWidths.notes}px;max-width:${this.colWidths.notes}px;` : ""}"><div class="ep-notes-wrap">${notesCell}<span style="display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex-shrink:0;">${xferBadge}${syncToggleBtn}</span></div></td>`,
                person: `<td>${personCell}</td>`,
                shop: `<td style="text-align:center;">${shopCell}</td>`,
                amount: `<td class="num" style="color:${cls.amtColor};font-weight:700;${sortColBg("amount")}">${cls.sign}${fmtVND(t.amount)}</td>`,
                back_share: `<td class="num" style="white-space:nowrap;${sortColBg("back_share")}">${cls.isWaitingRefund ? "—" : fmtBackShare(t)}</td>`,
                total_back: `<td class="num" style="color:#0284c7;font-weight:700;${sortColBg("total_back")}">${totalBack > 0 ? fmtVND(totalBack) : "—"}</td>`,
                profit: `<td class="num" style="color:${profitVal >= 0 ? "#16a34a" : "#e11d48"};font-weight:700;${sortColBg("profit")}">${(!cls.isWaitingRefund && (totalBack > 0 || Number(t.computed_sum_back || 0) > 0)) ? fmtVND(profitVal) : "—"}</td>`,
                final_price: `<td class="num" style="font-weight:700;${sortColBg("final_price")}">${fmtVND(t.final_price)}</td>`,
                category: `<td>${catCell}</td>`,
              };

              const isSel = Boolean(t.id && selectedIds.has(t.id));
              const trCls = isSel ? (rowCls ? rowCls.replace('class="', 'class="ep-row-selected ') : ' class="ep-row-selected"') : rowCls;
              return `<tr${trCls}>
                <td style="text-align:center;"><input type="checkbox" class="ep-row-check" data-id="${t.id || ""}" ${isSel ? "checked" : ""} /></td>
                ${activeCols.map((c) => cellByCol[c.key] || "<td>—</td>").join("")}
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
      <div class="ep-pager">
        <span style="color:var(--text-muted);">${this.tr("Hiển thị", "Showing")} <b>${totalRows === 0 ? 0 : startIdx + 1}–${startIdx + pageRows.length}</b> / <b>${totalRows}</b> ${this.tr("giao dịch", "txns")}</span>
        <div class="ep-pager-btns">
          <select id="ep-page-size" class="ep-select" style="padding:3px 6px;">
            <option value="50" ${pageSize === 50 ? "selected" : ""}>50 / ${this.tr("trang", "page")}</option>
            <option value="100" ${pageSize === 100 ? "selected" : ""}>100 / ${this.tr("trang", "page")}</option>
            <option value="200" ${pageSize === 200 ? "selected" : ""}>200 / ${this.tr("trang", "page")}</option>
            <option value="0" ${pageSize === 0 ? "selected" : ""}>${this.tr("Tất cả", "All")}</option>
          </select>
          <button type="button" id="ep-page-prev" class="ep-pager-btn" ${this.state.page <= 1 ? "disabled" : ""}>« ${this.tr("Trước", "Prev")}</button>
          <span style="font-weight:700;">${this.tr("Trang", "Page")} ${this.state.page} / ${totalPages}</span>
          <button type="button" id="ep-page-next" class="ep-pager-btn" ${this.state.page >= totalPages ? "disabled" : ""}>${this.tr("Sau", "Next")} »</button>
          <button type="button" id="ep-scroll-top" class="ep-pager-btn" title="${this.tr("Cuộn lên đầu bảng", "Back to top of table")}">⬆️ ${this.tr("Đầu bảng", "Top")}</button>
        </div>
      </div>`}
    `;

    this.bindFloatingTooltips(this.txnsBody);
    const pSizeSel = this.txnsBody.querySelector("#ep-page-size");
    if (pSizeSel) pSizeSel.onchange = (e) => { this.state.pageSize = Number(e.target.value); this.state.page = 1; this.renderTransactionsSection(rows); };
    const pPrev = this.txnsBody.querySelector("#ep-page-prev");
    if (pPrev) pPrev.onclick = () => { if (this.state.page > 1) { this.state.page -= 1; this.renderTransactionsSection(rows); } };
    const pNext = this.txnsBody.querySelector("#ep-page-next");
    if (pNext) pNext.onclick = () => { if (this.state.page < totalPages) { this.state.page += 1; this.renderTransactionsSection(rows); } };
    const scrollTopBtn = this.txnsBody.querySelector("#ep-scroll-top");
    if (scrollTopBtn) {
      scrollTopBtn.onclick = () => {
        const target = this.txnsBody.querySelector(".ep-table") || this.secTxns;
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      };
    }

    const switchAllBtn = this.txnsBody.querySelector("#ep-switch-all-cycles");
    if (switchAllBtn) {
      switchAllBtn.onclick = () => {
        this.state.periodScope = "ALL";
        if (this.selScope) this.selScope.value = "ALL";
        this.state.page = 1;
        this.renderColFilterPanel();
        this.renderReportAndTxns();
      };
    }

    // Drag & Drop column reorder
    let dragColKey = null;
    this.txnsBody.querySelectorAll("th.ep-th-drag").forEach((th) => {
      th.addEventListener("dragstart", (e) => {
        if (e.target.classList && e.target.classList.contains("ep-col-resizer")) { e.preventDefault(); return; }
        dragColKey = th.getAttribute("data-col-key");
        e.dataTransfer.effectAllowed = "move";
      });
      th.addEventListener("dragover", (e) => {
        if (!dragColKey) return;
        e.preventDefault();
        th.classList.add("ep-th-over");
      });
      th.addEventListener("dragleave", () => th.classList.remove("ep-th-over"));
      th.addEventListener("drop", (e) => {
        e.preventDefault();
        th.classList.remove("ep-th-over");
        const targetKey = th.getAttribute("data-col-key");
        if (!dragColKey || !targetKey || dragColKey === targetKey) return;
        const order = [...(this.colOrder || ALL_COLS.map((c) => c.key))];
        const fromIdx = order.indexOf(dragColKey);
        const toIdx = order.indexOf(targetKey);
        if (fromIdx < 0 || toIdx < 0) return;
        order.splice(fromIdx, 1);
        order.splice(toIdx, 0, dragColKey);
        this.colOrder = order;
        this.saveColOrder();
        dragColKey = null;
        this.renderTransactionsSection(rows);
      });
    });

    // Column width resize handle
    this.txnsBody.querySelectorAll(".ep-col-resizer").forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const th = handle.closest("th");
        const colKey = handle.getAttribute("data-resize-col");
        if (!th || !colKey) return;
        const startX = e.clientX;
        const startW = th.getBoundingClientRect().width;
        const onMove = (mv) => {
          const nextW = Math.max(48, Math.round(startW + (mv.clientX - startX)));
          th.style.width = `${nextW}px`;
          th.style.minWidth = `${nextW}px`;
          th.style.maxWidth = `${nextW}px`;
          if (colKey === "notes") {
            this.txnsBody.querySelectorAll(".ep-notes-txt").forEach((el) => {
              el.style.setProperty("--ep-notes-max-width", `${Math.max(70, nextW - 62)}px`);
            });
            const index = Array.from(th.parentElement.children).indexOf(th);
            this.txnsBody.querySelectorAll("tbody tr").forEach((row) => {
              const cell = row.children[index];
              if (cell) {
                cell.style.width = `${nextW}px`;
                cell.style.minWidth = `${nextW}px`;
                cell.style.maxWidth = `${nextW}px`;
              }
            });
          }
          this.colWidths[colKey] = nextW;
        };
        const onUp = () => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          this.saveColWidths();
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
    });

    const bulkBar = this.txnsBody.querySelector("#ep-bulk-bar");
    const bulkMetrics = this.txnsBody.querySelector("#ep-bulk-metrics");
    const copyRefundBtn = this.txnsBody.querySelector("#ep-copy-refund");
    const showSelectedBtn = this.txnsBody.querySelector("#ep-show-selected");
    let showSelectedOnly = this.showSelectedOnly;

    const floatWrap = document.createElement("div");
    floatWrap.id = "ep-float-copy-wrap";
    floatWrap.style.cssText = "display:none;position:fixed;right:20px;bottom:44px;z-index:99999;gap:6px;align-items:center;";
    floatWrap.innerHTML = `
      <button type="button" id="ep-float-show-selected" style="padding:7px 12px;border-radius:9px;border:1.5px solid #0ea5e9;background:#0369a1;color:#ffffff;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,0.4);">👁️ Selected</button>
      <button type="button" id="ep-float-refund" style="display:none;padding:7px 12px;border-radius:9px;border:1.5px solid #a78bfa;background:#6d28d9;color:#ffffff;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,0.4);">✅ Refund</button>
      <button type="button" id="ep-float-copy" style="padding:7px 13px;border-radius:9px;border:1.5px solid #38bdf8;background:#0f172a;color:#ffffff;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,0.4);">📋 Copy IDs (0)</button>
    `;
    document.body.appendChild(floatWrap);
    const floatCopyBtn = floatWrap.querySelector("#ep-float-copy");
    const floatRefundBtn = floatWrap.querySelector("#ep-float-refund");
    const floatShowBtn = floatWrap.querySelector("#ep-float-show-selected");

    if (this.app?.workspace?.on) {
      const cleanupLeaf = () => {
        if (!this.secTxns.isConnected) {
          floatWrap.style.display = "none";
        } else if (this.applyPendingGlobalNav()) {
          this.renderReportAndTxns();
        }
      };
      this.app.workspace.on("active-leaf-change", cleanupLeaf);
    }

    const applyShowSelectedFilter = () => {
      this.txnsBody.querySelectorAll("tbody tr").forEach((tr) => {
        const cb = tr.querySelector(".ep-row-check");
        const isSel = Boolean(cb && cb.checked);
        tr.style.display = (showSelectedOnly && !isSel) ? "none" : "";
      });
      const labelTxt = showSelectedOnly
        ? `👁️ ${this.tr("Đang lọc đã chọn", "Showing Selected")} (${selectedIds.size})`
        : `👁️ ${this.tr("Chỉ xem đã chọn", "Show Selected")}`;
      if (showSelectedBtn) {
        showSelectedBtn.textContent = labelTxt;
        showSelectedBtn.style.background = showSelectedOnly ? "#0284c7" : "#0ea5e9";
        showSelectedBtn.style.boxShadow = showSelectedOnly ? "0 0 0 2px #bae6fd" : "none";
      }
      if (floatShowBtn) {
        floatShowBtn.textContent = showSelectedOnly ? `👁️ All Rows` : `👁️ Selected (${selectedIds.size})`;
        floatShowBtn.style.background = showSelectedOnly ? "#0284c7" : "#0369a1";
      }
    };

    const toggleShowSelected = () => {
      showSelectedOnly = !showSelectedOnly;
      this.showSelectedOnly = showSelectedOnly;
      applyShowSelectedFilter();
    };
    if (showSelectedBtn) showSelectedBtn.onclick = toggleShowSelected;
    if (floatShowBtn) floatShowBtn.onclick = toggleShowSelected;

    const updateBulkUI = () => {
      if (!bulkBar || !bulkMetrics) return;
      let sumAmt = 0, sumShare = 0, sumTotalCb = 0, sumProfit = 0, sumFinal = 0, skippedWait = 0;
      const waitingIds = [];
      selectedIds.forEach((id) => {
        const r = rowById[id];
        if (!r) return;
        if (r.recon === "waiting_refund") { skippedWait += 1; waitingIds.push(id); return; }
        sumAmt += Number(r.amount || 0);
        sumShare += Number(r.computed_sum_back || 0);
        sumTotalCb += Number(r.total_back || 0);
        sumProfit += Number(r.profit || 0);
        sumFinal += Number(r.final_price || 0);
      });
      if (selectedIds.size === 0 && showSelectedOnly) {
        showSelectedOnly = false;
        this.showSelectedOnly = false;
      }
      if (copyRefundBtn) copyRefundBtn.style.display = waitingIds.length > 0 ? "inline-flex" : "none";
      if (floatRefundBtn) floatRefundBtn.style.display = waitingIds.length > 0 ? "inline-flex" : "none";
      if (floatCopyBtn) floatCopyBtn.textContent = `📋 Copy IDs (${selectedIds.size})`;
      floatWrap.style.display = selectedIds.size > 0 ? "inline-flex" : "none";
      const makeChip = (lbl, val, valStyle = "") => {
        const raw = Math.round(Number(val || 0));
        return `<button type="button" class="ep-bulk-chip ep-chip-copy" data-lbl="${escAttr(lbl)}" data-val="${raw}" title="Bấm để copy ${escAttr(lbl)}: ${raw}" style="border:1px solid rgba(148,163,184,0.3);background:rgba(255,255,255,0.08);color:#f8fafc;cursor:pointer;padding:4px 9px;border-radius:999px;display:inline-flex;align-items:center;gap:5px;font-size:11.5px;transition:background .15s;"><span>${lbl}:</span><b style="${valStyle}">${fmtVND(val)}</b><span style="opacity:0.7;font-size:11px;">⧉</span></button>`;
      };
      bulkMetrics.innerHTML = `
        <span>✅ ${this.tr("Đã chọn", "Selected")} <b>${selectedIds.size}</b> ${this.tr("GD", "txns")}${skippedWait > 0 ? ` <span style="color:#c4b5fd">(${skippedWait} ${this.tr("chờ hoàn", "refunding")})</span>` : ""}</span>
        ${makeChip(this.tr("Gốc", "Amount"), sumAmt)}
        ${makeChip("Back", sumShare)}
        ${makeChip("Total Back", sumTotalCb)}
        ${makeChip("Profit", sumProfit, `color:${sumProfit >= 0 ? "#4ade80" : "#fb7185"}`)}
        ${makeChip("Final Price", sumFinal)}
      `;
      bulkMetrics.querySelectorAll(".ep-chip-copy").forEach((btn) => {
        btn.onclick = async () => {
          const v = btn.getAttribute("data-val") || "0";
          const lbl = btn.getAttribute("data-lbl") || "";
          try { await navigator.clipboard.writeText(v); this.toast(`📋 Đã copy ${lbl}: ${fmtVND(v)}`); }
          catch (e) { this.toast(`${lbl}: ${v}`); }
        };
      });
      bulkBar.classList.toggle("active", selectedIds.size > 0);
      applyShowSelectedFilter();
    };

    const doCopyRefund = async () => {
      const waitingIds = Array.from(selectedIds).filter((id) => rowById[id]?.recon === "waiting_refund");
      if (!waitingIds.length) return;
      const todayIso = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      const promptTxt = `Xác nhận đã nhận hoàn tiền về thẻ vào hôm nay (${todayIso}) cho các giao dịch chờ refund: ${waitingIds.join(", ")} theo skill \`refund-flow\`, sau đó chạy sync-sheet & sync-snapshot giúp mình.`;
      try {
        await navigator.clipboard.writeText(promptTxt);
        this.toast(this.tr(`✅ Đã copy Prompt Refund (${todayIso}) cho ${waitingIds.length} GD!`, `✅ Copied Refund prompt (${todayIso}) for ${waitingIds.length} txns!`));
      } catch (e) { this.toast(promptTxt); }
    };
    if (copyRefundBtn) copyRefundBtn.onclick = doCopyRefund;
    if (floatRefundBtn) floatRefundBtn.onclick = doCopyRefund;

    const checkAll = this.secTxns.querySelector("#ep-check-all");
    if (checkAll) {
      checkAll.addEventListener("change", (e) => {
        const checked = e.target.checked;
        this.secTxns.querySelectorAll(".ep-row-check").forEach((cb) => {
          cb.checked = checked;
          const tr = cb.closest("tr");
          if (tr) tr.classList.toggle("ep-row-selected", checked);
          const id = cb.getAttribute("data-id");
          if (id) { if (checked) selectedIds.add(id); else selectedIds.delete(id); }
        });
        updateBulkUI();
      });
    }

    this.secTxns.querySelectorAll(".ep-row-check").forEach((cb) => {
      cb.addEventListener("change", (e) => {
        const id = e.target.getAttribute("data-id");
        if (!id) return;
        const tr = cb.closest("tr");
        if (tr) tr.classList.toggle("ep-row-selected", e.target.checked);
        if (e.target.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        updateBulkUI();
      });
    });

    this.secTxns.querySelectorAll(".ep-confirm-refund-btn").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute("data-id");
        const r = id ? rowById[id] : null;
        if (!id || !r) return;
        const promptTxt = `Xác nhận đã hoàn tiền về thẻ (${r.target_account_name || r.account_name || ""}) cho giao dịch \`${id}\` (${fmtVND(r.amount)} VND, ghi chú: "${r.notes || ""}") theo skill \`refund-flow\`, sau đó chạy sync-sheet & sync-snapshot giúp mình.`;
        const backdrop = document.createElement("div");
        backdrop.className = "ep-modal-backdrop";
        backdrop.innerHTML = `
          <div class="ep-modal">
            <h4>✅ ${this.tr("Xác Nhận Hoàn Tiền Về Thẻ", "Confirm Card Refund")}</h4>
            <p style="margin:0 0 8px 0;"><b>${this.tr("Số tiền", "Amount")}:</b> ${fmtVND(r.amount)} • <b>${this.tr("Thẻ đích", "Target Card")}:</b> ${r.target_account_name || "—"}</p>
            <p style="margin:0 0 8px 0;color:var(--text-muted);">${r.notes || ""}</p>
            <pre style="white-space:pre-wrap;">${promptTxt}</pre>
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
              <button type="button" id="m-close" class="ep-bulk-btn" style="background:#475569;color:#fff;">${this.tr("Đóng", "Close")}</button>
              <button type="button" id="m-copy" class="ep-bulk-btn" style="background:#15803d;color:#fff;">📋 ${this.tr("Copy Prompt Confirm", "Copy Confirm Prompt")}</button>
            </div>
          </div>
        `;
        backdrop.querySelector("#m-close").onclick = () => backdrop.remove();
        backdrop.onclick = (ev) => { if (ev.target === backdrop) backdrop.remove(); };
        backdrop.querySelector("#m-copy").onclick = async () => {
          try { await navigator.clipboard.writeText(promptTxt); this.toast(this.tr("✅ Đã copy Prompt Confirm Hoàn tiền!", "✅ Copied Confirm Refund prompt!")); }
          catch (err) { this.toast(promptTxt); }
          backdrop.remove();
        };
        document.body.appendChild(backdrop);
      };
    });

    this.txnsBody.querySelectorAll(".ep-date-info").forEach((el) => {
      el.onclick = () => {
        const tm = el.getAttribute("data-time");
        if (tm) this.toast(`🕒 Thời gian giao dịch: ${tm}`);
      };
    });

    this.txnsBody.querySelectorAll(".ep-sync-btn").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute("data-id");
        const r = id ? rowById[id] : null;
        if (!id || !r) return;
        const nextVal = r.is_sync_sheet === false;
        const pName = r.person_name || (this.person && this.person.person_name) || "";
        const cTag = r.debt_cycle_tag || r.persisted_cycle_tag || this.currentCycle;
        const promptTxt = `${nextVal ? "Bật" : "Tắt"} sync Google Sheet (\`is_sync_sheet = ${nextVal}\`) cho giao dịch \`${id}\` (${fmtVND(r.amount)} VND, "${r.notes || ""}"${pName ? `, người: ${pName}, kỳ: ${cTag}` : ""}), sau đó chạy sync-sheet${pName ? ` cho ${pName} kỳ ${cTag}` : ""} và sync-snapshot giúp mình.`;
        const backdrop = document.createElement("div");
        backdrop.className = "ep-modal-backdrop";
        backdrop.innerHTML = `
          <div class="ep-modal">
            <h4>${nextVal ? "📄 Bật Sync Google Sheet" : "🚫 Ẩn Giao Dịch Khỏi Google Sheet"}</h4>
            <p style="margin:0 0 8px 0;"><b>Số tiền:</b> ${fmtVND(r.amount)} • <b>Person:</b> ${pName || "—"} • <b>Kỳ:</b> ${cTag}</p>
            <p style="margin:0 0 8px 0;color:var(--text-muted);">${r.notes || ""}</p>
            <pre style="white-space:pre-wrap;">${promptTxt}</pre>
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
              <button type="button" id="s-close" class="ep-bulk-btn" style="background:#475569;color:#fff;">${this.tr("Đóng", "Close")}</button>
              <button type="button" id="s-copy" class="ep-bulk-btn" style="background:${nextVal ? "#15803d" : "#d97706"};color:#fff;">📋 ${this.tr(`Copy Prompt ${nextVal ? "Bật Sync" : "Not Sync"}`, `Copy ${nextVal ? "Sync" : "Not Sync"} Prompt`)}</button>
            </div>
          </div>
        `;
        backdrop.querySelector("#s-close").onclick = () => backdrop.remove();
        backdrop.onclick = (ev) => { if (ev.target === backdrop) backdrop.remove(); };
        backdrop.querySelector("#s-copy").onclick = async () => {
          try { await navigator.clipboard.writeText(promptTxt); this.toast(this.tr(`📋 Đã copy Prompt ${nextVal ? "bật sync" : "ẩn khỏi"} Sheet!`, `📋 Copied ${nextVal ? "enable sync" : "hide from"} Sheet prompt!`)); }
          catch (err) { this.toast(promptTxt); }
          backdrop.remove();
        };
        document.body.appendChild(backdrop);
      };
    });

    this.txnsBody.querySelectorAll(".ep-id-btn").forEach((btn) => {
      btn.onclick = async () => {
        const fullId = btn.getAttribute("data-copy");
        if (!fullId) return;
        const origHtml = btn.innerHTML;
        try { await navigator.clipboard.writeText(fullId); this.toast(`✅ Đã copy ID: ${fullId}`); }
        catch (err) { this.toast(`ID: ${fullId}`); }
        btn.classList.add("copied");
        btn.innerHTML = `<span>✓ ${String(fullId).slice(0, 2)}…</span>`;
        setTimeout(() => { btn.classList.remove("copied"); btn.innerHTML = origHtml; }, 1400);
      };
    });

    const doCopyIds = async () => {
      const list = Array.from(selectedIds);
      if (!list.length) return;
      const payload = `Txn IDs (${list.length}):\n` + list.join("\n");
      try { await navigator.clipboard.writeText(payload); this.toast(`📋 Đã copy ${list.length} Txn IDs!`); }
      catch (err) { this.toast(payload); }
    };
    const copyIdsBtn = bulkBar.querySelector("#ep-copy-ids");
    if (copyIdsBtn) copyIdsBtn.onclick = doCopyIds;
    if (floatCopyBtn) floatCopyBtn.onclick = doCopyIds;

    const clearIdsBtn = bulkBar.querySelector("#ep-clear-ids");
    if (clearIdsBtn) {
      clearIdsBtn.onclick = () => {
        selectedIds.clear();
        if (checkAll) checkAll.checked = false;
        this.txnsBody.querySelectorAll(".ep-row-check").forEach((cb) => {
          cb.checked = false;
          const tr = cb.closest("tr");
          if (tr) tr.classList.remove("ep-row-selected");
        });
        updateBulkUI();
      };
    }

    this.txnsBody.querySelectorAll(".ep-th-sort").forEach((th) => {
      th.onclick = () => {
        const prefix = th.getAttribute("data-sort");
        const desc = `${prefix}_DESC`;
        const asc = `${prefix}_ASC`;
        this.state.sort = this.state.sort === desc ? asc : desc;
        if (this.selSort) this.selSort.value = this.state.sort;
        this.renderReportAndTxns();
      };
    });
    if (selectedIds.size > 0) updateBulkUI();
  }

  async mount() {
    try {
      if (await this.app.vault.adapter.exists("dashboards/_views/ui_components.js")) {
        const uiCode = await this.app.vault.adapter.read("dashboards/_views/ui_components.js");
        this.ui = new Function(uiCode)();
      }
    } catch (e) {}
    const root = this.dv.el("div", "", { cls: "ep-clean-root" });
    this.injectStyles(root);

    let liveSource = "snapshot";
    const savedBridgeTok = (() => { try { return localStorage.getItem("ep_bridge_token") || ""; } catch (e) { return ""; } })();
    let isWritingLocalSnap = false;
    let lastLiveErr = "";
    const appendObsLog = async (source, errMsg, tokLen = 0) => {
      try {
        if (typeof this.app?.vault?.adapter?.write !== "function") return;
        const logPath = "logs/obsidian-live.log";
        const line = `[${new Date().toISOString()}] [${source}] ${errMsg} (tok_len=${tokLen})\n`;
        let prev = "";
        try { if (await this.app.vault.adapter.exists(logPath)) prev = await this.app.vault.adapter.read(logPath); } catch (e) {}
        await this.app.vault.adapter.write(logPath, (prev + line).slice(-16000));
      } catch (e) {}
    };
    const fetchLiveSnapshot = async (tok) => {
      const url = `https://finance-manage-ag-bridge.namnt05.workers.dev/api/full-snapshot?_t=${Date.now()}`;
      let json = null;
      try {
        const r = await fetch(url, { headers: { "X-Bridge-Token": tok } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        json = await r.json();
      } catch (fetchErr) {
        try {
          const reqFn = (typeof window !== "undefined" && window.requestUrl) || (typeof require === "function" && require("obsidian")?.requestUrl);
          if (typeof reqFn === "function") {
            const resp = await reqFn({ url, method: "GET", headers: { "X-Bridge-Token": tok } });
            if (resp.status >= 400) throw new Error(`HTTP ${resp.status}`);
            json = resp.json || JSON.parse(resp.text);
          } else {
            throw fetchErr;
          }
        } catch (e2) {
          lastLiveErr = e2?.message || fetchErr?.message || "Fetch failed";
          if (/401/.test(lastLiveErr)) {
            try { localStorage.removeItem("ep_bridge_token"); } catch (e) {}
          }
          appendObsLog(`entity_txns:${this.targetName || this.mode}`, lastLiveErr, String(tok || "").length);
          throw new Error(lastLiveErr);
        }
      }
      lastLiveErr = "";
      if (typeof this.app?.vault?.adapter?.write === "function") {
        isWritingLocalSnap = true;
        this.app.vault.adapter.write(SNAPSHOT_REL_PATH, JSON.stringify(json))
          .catch(() => {})
          .finally(() => { setTimeout(() => { isWritingLocalSnap = false; }, 600); });
      }
      return json;
    };

    if (savedBridgeTok) {
      try {
        this.snap = await fetchLiveSnapshot(savedBridgeTok);
        liveSource = "live";
      } catch (e) {}
    }

    if (!this.snap) {
      try {
        if (await this.app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
          this.snap = JSON.parse(await this.app.vault.adapter.read(SNAPSHOT_REL_PATH));
        }
      } catch (e) {}
    }

    if (!this.snap) {
      root.innerHTML += "<p>⚠️ Chưa có Snapshot. Chạy <code>python3 scripts/neon_cli.py sync-snapshot</code>.</p>";
      return;
    }

    this.resolveEntity();

    const topBar = document.createElement("div");
    topBar.className = "ep-top-bar";
    const btnLiveDb = document.createElement("button");
    btnLiveDb.type = "button";
    btnLiveDb.className = "ep-toggle-all";
    btnLiveDb.style.borderColor = liveSource === "live" ? "#16a34a" : "var(--background-modifier-border)";
    btnLiveDb.style.color = liveSource === "live" ? "#16a34a" : "var(--text-normal)";
    btnLiveDb.textContent = liveSource === "live" ? "⚡ Live DB (ON)" : "🔄 Live DB";
    btnLiveDb.title = this.tr("Lấy số liệu trực tiếp từ Live DB qua Bridge", "Fetch live DB via Bridge");
    const promptBridgeTokenModal = () => new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "ep-modal-backdrop";
      backdrop.innerHTML = `
        <div class="ep-modal" style="max-width:420px;">
          <h4>⚡ Kết nối Live DB (Obsidian ↔ Telegram)</h4>
          <p style="font-size:12px;color:var(--text-muted);margin:0 0 8px;">Nhập <code>BRIDGE_API_TOKEN</code> 1 lần duy nhất (lưu cục bộ trong Obsidian):</p>
          <input type="password" id="ep-tok-input" placeholder="Dán BRIDGE_API_TOKEN..." style="width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);margin-bottom:10px;box-sizing:border-box;" />
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="ep-tok-cancel" class="ep-pager-btn">Huỷ</button>
            <button type="button" id="ep-tok-ok" class="ep-repay-btn" style="background:#16a34a;">Lưu & Kết nối</button>
          </div>
        </div>`;
      const close = (v) => { backdrop.remove(); resolve(v); };
      backdrop.querySelector("#ep-tok-cancel").onclick = () => close("");
      backdrop.querySelector("#ep-tok-ok").onclick = () => close((backdrop.querySelector("#ep-tok-input")?.value || "").trim());
      backdrop.querySelector("#ep-tok-input").onkeydown = (e) => { if (e.key === "Enter") close((e.target.value || "").trim()); };
      document.body.appendChild(backdrop);
      setTimeout(() => backdrop.querySelector("#ep-tok-input")?.focus(), 40);
    });

    btnLiveDb.onclick = async () => {
      let tok = "";
      try { tok = localStorage.getItem("ep_bridge_token") || ""; } catch (e) {}
      if (!tok) {
        tok = await promptBridgeTokenModal();
        if (!tok) return;
        try { localStorage.setItem("ep_bridge_token", tok); } catch (e) {}
      }
      btnLiveDb.textContent = "⏳ Đang tải...";
      try {
        this.snap = await fetchLiveSnapshot(tok);
        this.resolveEntity();
        this.renderReportAndTxns();
        btnLiveDb.style.borderColor = "#16a34a";
        btnLiveDb.style.color = "#16a34a";
        btnLiveDb.textContent = "⚡ Live DB (ON)";
        this.toast("⚡ Đã đồng bộ dữ liệu Live từ DB!");
      } catch (err) {
        if (/HTTP 401/i.test(err.message)) { try { localStorage.removeItem("ep_bridge_token"); } catch (e) {} }
        btnLiveDb.textContent = "🔄 Live DB";
        this.toast(`❌ Lỗi Live DB: ${err.message}`);
      }
    };
    topBar.appendChild(btnLiveDb);
    // Auto-polling disabled to preserve DB compute/egress quota; use 🔄 Refresh or 🔄 Live DB button on demand.
    const btnCollapse12 = document.createElement("button");
    btnCollapse12.type = "button";
    btnCollapse12.className = "ep-toggle-all";
    btnCollapse12.textContent = this.tr("⊟ Thu gọn Tổng quan (1 & 4)", "⊟ Collapse Summary & Charts");
    const btnCollapseAll = document.createElement("button");
    btnCollapseAll.type = "button";
    btnCollapseAll.className = "ep-toggle-all";
    btnCollapseAll.textContent = "⊟ Collapse All";
    const btnLang = document.createElement("button");
    btnLang.type = "button";
    btnLang.className = "ep-toggle-all";
    btnLang.textContent = this.lang === "en" ? "🇺🇸 EN → 🇻🇳 VI" : "🇻🇳 VI → 🇺🇸 EN";
    const btnRefresh = document.createElement("button");
    btnRefresh.type = "button";
    btnRefresh.className = "ep-toggle-all";
    btnRefresh.textContent = "🔄 Refresh";
    const btnResetAll = document.createElement("button");
    btnResetAll.type = "button";
    btnResetAll.className = "ep-toggle-all";
    btnResetAll.style.cssText = "border-color:#f59e0b;color:#d97706;";
    btnResetAll.textContent = this.tr("↺ Reset Tổng", "↺ Reset All");
    topBar.appendChild(btnCollapse12);
    topBar.appendChild(btnCollapseAll);
    topBar.appendChild(btnLang);
    topBar.appendChild(btnRefresh);
    topBar.appendChild(btnResetAll);
    root.appendChild(topBar);

    this.secSummary = document.createElement("details");
    this.secSummary.open = true;
    this.secSummary.className = "ep-sec";
    this.secReport = document.createElement("details");
    this.secReport.open = true;
    this.secReport.className = "ep-sec";
    this.secTxns = this.buildFilterAndTxnsSection();

    root.appendChild(this.secSummary);
    root.appendChild(this.secTxns);
    root.appendChild(this.secReport);

    const syncCollapseLabels = () => {
      const any12 = this.secSummary.open || this.secReport.open;
      btnCollapse12.textContent = any12
        ? this.tr("⊟ Thu gọn Tổng quan (1 & 4)", "⊟ Collapse Summary & Charts")
        : this.tr("⊞ Mở rộng Tổng quan (1 & 4)", "⊞ Expand Summary & Charts");
      const allDetails = Array.from(root.querySelectorAll("details"));
      const anyOpen = allDetails.some((d) => d.open);
      btnCollapseAll.textContent = anyOpen ? "⊟ Collapse All" : "⊞ Expand All";
      btnLang.textContent = this.lang === "en" ? "🇺🇸 EN → 🇻🇳 VI" : "🇻🇳 VI → 🇺🇸 EN";
      btnResetAll.textContent = this.tr("↺ Reset Tổng", "↺ Reset All");
    };

    btnResetAll.onclick = () => {
      if (this.resetBtn) this.resetBtn.click();
      this.secSummary.open = true;
      this.secTxns.open = true;
      this.secReport.open = true;
      if (this.colFilterPanel) this.colFilterPanel.classList.remove("open");
      if (this.colPanel) this.colPanel.classList.remove("open");
      syncCollapseLabels();
      this.toast(this.tr("↺ Đã reset toàn bộ về mặc định!", "↺ Reset all settings to default!"));
    };

    btnLang.onclick = () => {
      this.lang = this.lang === "en" ? "vi" : "en";
      try { localStorage.setItem(LANG_STORAGE_KEY, this.lang); } catch (e) {}
      const newTxnsSec = this.buildFilterAndTxnsSection();
      this.secTxns.replaceWith(newTxnsSec);
      this.secTxns = newTxnsSec;
      this.searchInput.value = this.state.search || "";
      this.selScope.value = this.state.periodScope;
      this.selColor.value = this.state.color;
      this.selTopN.value = this.state.topN;
      this.selSort.value = this.state.sort;
      syncCollapseLabels();
      this.renderReportAndTxns();
    };

    btnCollapse12.onclick = () => {
      const anyOpen = this.secSummary.open || this.secReport.open;
      const nextState = !anyOpen;
      this.secSummary.open = nextState;
      this.secReport.open = nextState;
      syncCollapseLabels();
    };

    btnCollapseAll.onclick = () => {
      const allDetails = Array.from(root.querySelectorAll("details"));
      const anyOpen = allDetails.some((d) => d.open);
      const nextState = !anyOpen;
      allDetails.forEach((d) => { d.open = nextState; });
      syncCollapseLabels();
    };

    const reloadSnapshot = async (silent = false) => {
      try {
        let fresh = null;
        const tok = (() => { try { return localStorage.getItem("ep_bridge_token") || ""; } catch (e) { return ""; } })();
        if (tok) {
          try {
            fresh = await fetchLiveSnapshot(tok);
            btnLiveDb.style.borderColor = "#16a34a";
            btnLiveDb.style.color = "#16a34a";
            btnLiveDb.textContent = "⚡ Live DB (ON)";
          } catch (e) {}
        }
        if (!fresh) {
          if (!(await this.app.vault.adapter.exists(SNAPSHOT_REL_PATH))) return;
          fresh = JSON.parse(await this.app.vault.adapter.read(SNAPSHOT_REL_PATH));
        }
        this.snap = fresh;
        this.acctByName = {};
        this.personByName = {};
        this.resolveEntity();
        this.renderReportAndTxns();
        if (!silent) {
          if (tok && lastLiveErr) this.toast(`⚠️ Live DB lỗi (${lastLiveErr}) — đang dùng Snapshot local!`);
          else this.toast(tok ? this.tr("⚡ Đã cập nhật Live DB!", "⚡ Live DB refreshed!") : this.tr("🔄 Đã cập nhật dữ liệu mới!", "🔄 Snapshot refreshed!"));
        }
      } catch (e) {}
    };

    btnRefresh.onclick = () => reloadSnapshot(false);

    if (this.app?.vault?.on) {
      let timer = null;
      const onModify = (file) => {
        if (!root.isConnected) {
          try { this.app.vault.off("modify", onModify); } catch (e) {}
          return;
        }
        if (file && file.path === SNAPSHOT_REL_PATH && !isWritingLocalSnap) {
          clearTimeout(timer);
          timer = setTimeout(() => reloadSnapshot(true), 350);
        }
      };
      this.app.vault.on("modify", onModify);
    }

    this.applyPendingGlobalNav();
    this.renderReportAndTxns();
  }
}

await new EntityPageView(dv, app, Notice, cfg).mount();
