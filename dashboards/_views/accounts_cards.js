/**
 * AccountsCardGridView — Modular OOP DataviewJS Controller for Obsidian
 * Displays Accounts & Credit Cards as responsive cards grouped by Family,
 * showing Balance/Limit, Payment Deadline countdown, and Cashback Remain.
 * Zero hardcoding: 100% driven by `dashboards/_data/neon_snapshot.json`
 */
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";

const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0)));
const fmtShort = (n) => {
  const val = Number(n || 0);
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + " tỷ";
  if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1) + " tr";
  if (abs >= 1e3) return sign + Math.round(abs / 1e3) + "K";
  return sign + Math.round(abs);
};

class AccountsCardGridView {
  constructor(dv, app, Notice) {
    this.dv = dv;
    this.app = app;
    this.Notice = Notice;
    this.snap = null;
    this.cbByAcct = {};
    this.acctByName = {};
    this.state = {
      search: "",
      typeFilter: "ALL",
      sort: "FAMILY_NAME",
      onlyDueSoon: false,
    };
  }

  daysUntilDue(dueDay) {
    const d = Number(dueDay || 0);
    if (!d || d < 1 || d > 31) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let target = new Date(now.getFullYear(), now.getMonth(), Math.min(d, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()));
    if (target < today) {
      const nextMo = now.getMonth() + 1;
      const maxD = new Date(now.getFullYear(), nextMo + 1, 0).getDate();
      target = new Date(now.getFullYear(), nextMo, Math.min(d, maxD));
    }
    return Math.round((target - today) / 86400000);
  }

  formatCheckpointAt(value) {
    const parsed = new Date(value || "");
    if (Number.isNaN(parsed.getTime())) return "—";
    try {
      return new Intl.DateTimeFormat("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(parsed);
    } catch (e) {
      return parsed.toISOString().replace("T", " ").slice(0, 16);
    }
  }

  amountCopyButton(value, label = "Số tiền") {
    return `<button type="button" class="acg-copy-amount" data-copy-amount="${Math.round(Number(value || 0))}" data-copy-label="${label}" title="Sao chép số tiền">⧉</button>`;
  }

  async copyValue(value, label) {
    const text = String(value ?? "");
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (e) {}
    if (!copied) {
      const el = document.createElement("textarea");
      el.value = text;
      el.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(el);
      el.select();
      try { copied = document.execCommand("copy"); } catch (e) {}
      el.remove();
    }
    if (typeof this.Notice === "function") new this.Notice(copied ? `📋 ${label}: ${text}` : "Không thể sao chép");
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
      .acg-root { font-family: var(--font-interface); color: var(--text-normal); margin-top: 6px; }
      .acg-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 10px 12px; margin-bottom: 12px; }
      .acg-search-box { flex: 1; min-width: 210px; display: flex; align-items: center; gap: 6px; background: var(--background-primary); border: 1.5px solid var(--interactive-accent); border-radius: 8px; padding: 4px 10px; }
      .acg-search-box input { border: none !important; background: transparent !important; width: 100%; font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; }
      .acg-clear-btn { display: none; border: none; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 12px; padding: 0 3px; }
      .acg-clear-btn.visible { display: inline-flex; }
      .acg-clear-btn:hover { color: #e11d48; }
      .acg-select, .acg-btn { padding: 5px 9px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; cursor: pointer; }
      .acg-btn.active { background: rgba(217,119,6,0.16); border-color: #d97706; color: #d97706; }
      .acg-summary-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; margin-bottom: 12px; }
      .acg-kpi { padding: 8px 11px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 9px; }
      .acg-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; }
      .acg-kpi .val { font-size: 15px; font-weight: 800; margin-top: 2px; font-variant-numeric: tabular-nums; }
      .acg-group { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 10px 12px; margin-bottom: 12px; }
      .acg-group > summary { cursor: pointer; list-style: none; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; font-size: 13px; font-weight: 800; }
      .acg-group[open] > summary { padding-bottom: 9px; margin-bottom: 10px; border-bottom: 1px dashed var(--background-modifier-border); }
      .acg-group > summary::before { content: "▸ "; font-size: 11px; margin-right: 4px; color: var(--text-muted); }
      .acg-group[open] > summary::before { content: "▾ "; }
      .acg-group-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 11.5px; font-weight: 700; font-variant-numeric: tabular-nums; }
      .acg-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(285px, 1fr)); gap: 10px; }
      .acg-card { background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 11px 12px; display: flex; flex-direction: column; gap: 8px; transition: border-color 0.15s ease; }
      .acg-card:hover { border-color: var(--interactive-accent); }
      .acg-card-hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .acg-card-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .acg-card-logo { height: 28px; width: auto; max-width: 48px; object-fit: contain; display: block; flex-shrink: 0; }
      .acg-card-name { font-size: 13.5px; font-weight: 800; text-decoration: none !important; color: var(--text-normal); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .acg-card-name:hover { color: var(--interactive-accent); }
      .acg-pill { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 700; white-space: nowrap; }
      .acg-card-badges { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px; }
      .acg-role { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; background: rgba(100,116,139,0.14); color: var(--text-muted); font-size: 9.5px; font-weight: 800; text-transform: uppercase; }
      .acg-role.parent { background: rgba(124,58,237,0.14); color: #7c3aed; }
      .acg-role.child { background: rgba(2,132,199,0.14); color: #0284c7; }
      .acg-role.bank { background: rgba(3,105,161,0.14); color: #0369a1; }
      .acg-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; font-size: 12px; font-variant-numeric: tabular-nums; }
      .acg-m-box { background: var(--background-secondary); border-radius: 7px; padding: 6px 8px; }
      .acg-m-lbl { font-size: 10px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; }
      .acg-m-val { display: flex; align-items: center; gap: 4px; font-size: 13.5px; font-weight: 800; margin-top: 1px; }
      .acg-copy-amount { width: 21px; height: 19px; padding: 0; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--text-muted); cursor: pointer; line-height: 1; opacity: 0.65; }
      .acg-copy-amount:hover { opacity: 1; border-color: var(--background-modifier-border); color: var(--interactive-accent); background: var(--background-primary); }
      .acg-bar-bg { width: 100%; height: 6px; background: rgba(148,163,184,0.22); border-radius: 999px; overflow: hidden; }
      .acg-bar-fg { height: 100%; border-radius: 999px; }
      .acg-row-info { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
      .acg-cb-box { border-top: 1px dashed var(--background-modifier-border); padding-top: 7px; display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; font-variant-numeric: tabular-nums; }
      .acg-payment-link { display: flex; align-items: center; gap: 7px; padding: 6px 8px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-secondary); text-decoration: none !important; color: var(--text-normal); }
      .acg-payment-link:hover { border-color: var(--interactive-accent); }
      .acg-payment-thumb { width: 24px; height: 24px; object-fit: contain; border-radius: 5px; flex-shrink: 0; }
      .acg-recon { display: flex; align-items: center; gap: 5px; padding-top: 7px; border-top: 1px dashed var(--background-modifier-border); color: #7c3aed; font-size: 10.5px; font-weight: 700; }
    `;
    root.appendChild(style);
  }

  buildLatestCashbackIndex() {
    this.cbByAcct = {};
    this.acctByName = {};
    for (const account of (this.snap.balances || [])) {
      if (account.account_name) this.acctByName[String(account.account_name).toLowerCase()] = account;
      if (account.account_id) this.acctByName[String(account.account_id).toLowerCase()] = account;
    }
    for (const c of (this.snap.cashback || [])) {
      const k = String(c.account_name || "").toLowerCase();
      if (!k) continue;
      if (!this.cbByAcct[k] || String(c.cycle_tag || "") > String(this.cbByAcct[k].cycle_tag || "")) {
        this.cbByAcct[k] = c;
      }
    }
  }

  renderCardHtml(a) {
    const isCC = a.type === "credit_card";
    const cb = this.cbByAcct[String(a.account_name || "").toLowerCase()] || null;
    const dueDays = isCC ? this.daysUntilDue(a.payment_due_day) : null;
    const hasChildren = isCC && (this.snap.balances || []).some((candidate) =>
      candidate.type === "credit_card" && String(candidate.parent_id || "") === String(a.account_id || ""));
    const roleBadge = isCC
      ? (a.parent_id
        ? `<span class="acg-role child">🔗 Child • Hạn mức gộp</span>`
        : (hasChildren
          ? `<span class="acg-role parent">🔗 Parent • Hạn mức gộp</span>`
          : `<span class="acg-role">Thẻ độc lập</span>`))
      : (a.is_yield_pocket ? `<span class="acg-role child">🌱 Hũ con</span>` : "");
    const reconHtml = a.last_reconciliation
      ? `<div class="acg-recon">🔒 Chốt ${this.formatCheckpointAt(a.last_reconciliation.checkpoint_at)} ICT • ${a.last_reconciliation.reconciled_by || "manual"}</div>`
      : "";
    const accountNo = String(a.account_number || "").trim();
    const inferredBanks = isCC && accountNo
      ? (this.snap.balances || []).filter((candidate) =>
          candidate.type !== "credit_card"
            && String(candidate.account_number || "").trim() === accountNo
            && candidate.is_active !== false)
      : [];
    const paymentBankName = a.payment_bank_name || (inferredBanks.length === 1 ? inferredBanks[0].account_name : "");
    const paymentBank = paymentBankName
      ? (this.acctByName[String(paymentBankName).toLowerCase()] || null)
      : null;
    const paymentLinkHtml = paymentBankName
      ? (() => {
          const wiki = paymentBank?.wiki_path || "accounts/banks/_INDEX";
          const thumb = paymentBank?.image_url
            ? `<img src="${paymentBank.image_url}" class="acg-payment-thumb" alt="" />`
            : `<span class="acg-payment-thumb" style="display:grid;place-items:center;">🏦</span>`;
          return `<a class="internal-link acg-payment-link" data-href="${wiki}" href="${wiki}">${thumb}<span style="min-width:0;"><span class="acg-role bank">Payment bank</span> <b>${paymentBankName}</b></span><span style="margin-left:auto;">↗</span></a>`;
        })()
      : "";

    const logoHtml = a.image_url
      ? `<img src="${a.image_url}" class="acg-card-logo" alt="" />`
      : `<span style="font-size:18px;">${isCC ? "💳" : "🏦"}</span>`;

    const nameHtml = a.wiki_path
      ? `<a class="internal-link acg-card-name" data-href="${a.wiki_path}" href="${a.wiki_path}" title="${a.account_name}">${a.account_name}</a>`
      : `<span class="acg-card-name" title="${a.account_name}">${a.account_name}</span>`;

    const acctNoBadge = a.account_number
      ? `<span class="acg-pill" style="background:rgba(148,163,184,0.18);color:var(--text-muted);font-family:var(--font-monospace);">••${String(a.account_number).slice(-4)}</span>`
      : "";

    let dueBadge = "";
    if (dueDays !== null) {
      const bg = dueDays <= 3 ? "rgba(225,29,72,0.15)" : (dueDays <= 7 ? "rgba(217,119,6,0.16)" : "rgba(22,163,74,0.12)");
      const fg = dueDays <= 3 ? "#e11d48" : (dueDays <= 7 ? "#d97706" : "#16a34a");
      const txt = dueDays === 0 ? "Hôm nay!" : `Còn ${dueDays} ngày`;
      dueBadge = `<span class="acg-pill" style="background:${bg};color:${fg};">${txt}</span>`;
    }

    if (!isCC) {
      const pocketTag = a.is_yield_pocket
        ? `<span class="acg-pill" style="background:rgba(3,105,161,0.15);color:#0284c7;">Hũ (${a.parent_account_name || "—"})</span>`
        : `<span class="acg-pill" style="background:rgba(148,163,184,0.15);color:var(--text-muted);">${a.type}</span>`;
      const avail = Number(a.available_balance || 0);
      return `
        <div class="acg-card">
          <div class="acg-card-hdr">
            <div class="acg-card-title">${logoHtml}${nameHtml}</div>
            <div class="acg-card-badges">${roleBadge}${acctNoBadge || pocketTag}</div>
          </div>
          <div class="acg-metrics" style="grid-template-columns:1fr;">
            <div class="acg-m-box" style="background:${avail >= 0 ? "rgba(22,163,74,0.09)" : "rgba(225,29,72,0.09)"};border-color:${avail >= 0 ? "rgba(22,163,74,0.38)" : "rgba(225,29,72,0.38)"};">
              <div class="acg-m-lbl">Số dư khả dụng</div>
              <div class="acg-m-val" style="color:${avail >= 0 ? "#16a34a" : "#e11d48"};font-size:15px;"><span>${fmtVND(avail)}</span>${this.amountCopyButton(avail, "Số dư khả dụng")}</div>
            </div>
          </div>
          ${a.is_yield_pocket || (a.child_yield_pockets && a.child_yield_pockets.length) ? `<div class="acg-row-info"><span>${pocketTag}</span><span>${a.child_yield_pockets && a.child_yield_pockets.length ? `${a.child_yield_pockets.length} hũ con` : ""}</span></div>` : ""}
          ${reconHtml}
        </div>
      `;
    }

    const limit = Number(a.effective_credit_limit || 0);
    const avail = Number(a.available_balance || 0);
    const debt = Number(a.utilized_debt || 0);
    const utilPct = limit > 0 ? Math.min(100, Math.max(0, Math.round((debt / limit) * 100))) : 0;
    const utilColor = utilPct >= 80 ? "#e11d48" : (utilPct >= 50 ? "#d97706" : "#0284c7");

    let cbHtml = "";
    if (cb) {
      const cap = Number(cb.max_cashback_cap || 0);
      const est = Number(cb.est_cashback || 0);
      const rem = Number(cb.remaining_cb_cap || 0);
      const minReq = Number(cb.min_spend_required || 0);
      const minNeed = Number(cb.min_spend_needed || 0);
      const cbPct = cap > 0 ? Math.min(100, Math.round((est / cap) * 100)) : 0;
      const cycleDisp = this.formatCycleRange(cb.cycle_tag, a.billing_day);
      const minBadge = minReq > 0
        ? (cb.is_min_spend_met
          ? `<span style="color:#16a34a;font-weight:700;">✅ Đạt min</span>`
          : `<span style="color:#d97706;font-weight:700;">⚠️ Thiếu ${fmtShort(minNeed)}</span>`)
        : "";
      const remTxt = cap > 0
        ? (rem > 0 ? `<b style="color:#16a34a;">Còn ${fmtVND(rem)}</b>` : `<b style="color:#d97706;">Hết cap</b>`)
        : `<b style="color:#0284c7;">Không giới hạn</b>`;
      cbHtml = `
        <div class="acg-cb-box">
          <div class="acg-row-info">
            <span>✨ CB ${cycleDisp}</span>
            ${minBadge}
          </div>
          <div class="acg-row-info">
            <span>Đã hoàn: <b style="color:var(--text-normal);">${fmtVND(est)}</b>${cap > 0 ? ` / ${fmtShort(cap)}` : ""}</span>
            <span>${remTxt}</span>
          </div>
          ${cap > 0 ? `<div class="acg-bar-bg"><div class="acg-bar-fg" style="width:${cbPct}%;background:${rem > 0 ? "#16a34a" : "#d97706"};"></div></div>` : ""}
        </div>
      `;
    } else {
      cbHtml = `<div class="acg-cb-box"><div class="acg-row-info"><span>✨ Cashback</span><span>Chưa có dữ liệu kỳ này</span></div></div>`;
    }

    return `
      <div class="acg-card">
        <div class="acg-card-hdr">
          <div class="acg-card-title">${logoHtml}${nameHtml}</div>
          <div class="acg-card-badges">${roleBadge}${acctNoBadge}</div>
        </div>
        <div class="acg-metrics">
          <div class="acg-m-box" style="background:${avail >= 0 ? "rgba(22,163,74,0.09)" : "rgba(225,29,72,0.09)"};border-color:${avail >= 0 ? "rgba(22,163,74,0.38)" : "rgba(225,29,72,0.38)"};">
            <div class="acg-m-lbl">Khả dụng</div>
            <div class="acg-m-val" style="color:${avail >= 0 ? "#16a34a" : "#e11d48"};"><span>${fmtVND(avail)}</span>${this.amountCopyButton(avail, "Khả dụng")}</div>
          </div>
          <div class="acg-m-box">
            <div class="acg-m-lbl">Dư nợ (${utilPct}%)</div>
            <div class="acg-m-val" style="color:${debt > 0 ? "#e11d48" : "var(--text-muted)"};"><span>${fmtVND(debt)}</span>${this.amountCopyButton(debt, "Dư nợ")}</div>
          </div>
        </div>
        <div class="acg-bar-bg" title="Sử dụng ${fmtVND(debt)} / ${fmtVND(limit)}"><div class="acg-bar-fg" style="width:${utilPct}%;background:${utilColor};"></div></div>
        <div class="acg-row-info">
          <span>Hạn mức: <b style="color:var(--text-normal);">${fmtShort(limit)}</b></span>
          <span>SK ${a.billing_day || "—"} • TT ${a.payment_due_day || "—"} ${dueBadge}</span>
        </div>
        ${paymentLinkHtml}
        ${cbHtml}
        ${reconHtml}
      </div>
    `;
  }

  sortAccounts(list) {
    return list.slice().sort((a, b) => {
      if (this.state.sort === "DEBT_DESC") return Number(b.utilized_debt || 0) - Number(a.utilized_debt || 0);
      if (this.state.sort === "DUE_ASC") {
        const da = this.daysUntilDue(a.payment_due_day);
        const db = this.daysUntilDue(b.payment_due_day);
        return (da === null ? 999 : da) - (db === null ? 999 : db);
      }
      if (this.state.sort === "CB_REM_DESC") {
        const ca = Number((this.cbByAcct[String(a.account_name || "").toLowerCase()] || {}).remaining_cb_cap || 0);
        const cb = Number((this.cbByAcct[String(b.account_name || "").toLowerCase()] || {}).remaining_cb_cap || 0);
        return cb - ca;
      }
      return String(a.account_name || "").localeCompare(String(b.account_name || ""));
    });
  }

  render() {
    const allAccts = (this.snap.balances || []).filter((a) => a.is_active !== false);
    const q = this.state.search.trim().toLowerCase();

    const filtered = allAccts.filter((a) => {
      if (this.state.typeFilter === "CC" && a.type !== "credit_card") return false;
      if (this.state.typeFilter === "BANK" && a.type === "credit_card") return false;
      if (this.state.onlyDueSoon) {
        const d = this.daysUntilDue(a.payment_due_day);
        if (d === null || d > 7) return false;
      }
      if (q) {
        const hay = `${a.account_name || ""} ${a.family_root_name || ""} ${a.account_number || ""} ${a.type || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Top KPI summary (deduplicate family limit)
    const ccAll = filtered.filter((a) => a.type === "credit_card");
    const seenFamily = new Set();
    let totalLimit = 0, totalDebt = 0, totalAvailCC = 0;
    for (const c of ccAll) {
      totalDebt += Number(c.utilized_debt || 0);
      const famKey = c.is_family ? (c.family_root_name || c.account_name) : c.account_id;
      if (!seenFamily.has(famKey)) {
        seenFamily.add(famKey);
        totalLimit += Number(c.effective_credit_limit || 0);
        totalAvailCC += Number(c.available_balance || 0);
      }
    }
    const totalBankBal = filtered.filter((a) => a.type !== "credit_card" && !a.is_yield_pocket).reduce((s, a) => s + Number(a.available_balance || 0), 0);
    const totalCbRem = ccAll.reduce((s, c) => {
      const cb = this.cbByAcct[String(c.account_name || "").toLowerCase()];
      return s + Math.max(0, Number((cb && cb.remaining_cb_cap) || 0));
    }, 0);

    this.summaryEl.innerHTML = `
      <div class="acg-kpi"><div class="lbl">💳 Số Thẻ / TK</div><div class="val">${ccAll.length} thẻ • ${filtered.length - ccAll.length} TK</div></div>
      <div class="acg-kpi"><div class="lbl">🔴 Tổng Dư Nợ Thẻ</div><div class="val" style="color:#e11d48;">${fmtVND(totalDebt)}</div></div>
      <div class="acg-kpi"><div class="lbl">🟢 Khả Dụng Thẻ / HM</div><div class="val" style="color:#16a34a;">${fmtShort(totalAvailCC)} / ${fmtShort(totalLimit)}</div></div>
      <div class="acg-kpi"><div class="lbl">🏦 Tổng Tiền Bank/Ví</div><div class="val" style="color:#0284c7;">${fmtVND(totalBankBal)}</div></div>
      <div class="acg-kpi"><div class="lbl">✨ Tổng CB Remain</div><div class="val" style="color:#16a34a;">${fmtVND(totalCbRem)}</div></div>
    `;

    // Build Groups: Family cards grouped by family_root_name, Independent cards together, Non-CC together
    const familyMap = {};
    const indepCC = [];
    const nonCC = [];

    for (const a of filtered) {
      if (a.type !== "credit_card") {
        nonCC.push(a);
      } else if (a.is_family && a.family_root_name) {
        if (!familyMap[a.family_root_name]) familyMap[a.family_root_name] = [];
        familyMap[a.family_root_name].push(a);
      } else {
        indepCC.push(a);
      }
    }

    const groups = [];
    Object.keys(familyMap).sort().forEach((famName) => {
      const items = this.sortAccounts(familyMap[famName]);
      const famLimit = Number(items[0].effective_credit_limit || 0);
      const famAvail = Number(items[0].available_balance || 0);
      const famDebt = items.reduce((s, x) => s + Number(x.utilized_debt || 0), 0);
      groups.push({
        title: `🔗 Family: ${famName} (${items.length} thẻ)`,
        metaHtml: `
          <span class="acg-pill" style="background:rgba(2,132,199,0.12);color:#0284c7;">HM: ${fmtShort(famLimit)}</span>
          <span class="acg-pill" style="background:rgba(225,29,72,0.12);color:#e11d48;">Nợ: ${fmtVND(famDebt)}</span>
          <span class="acg-pill" style="background:rgba(22,163,74,0.12);color:#16a34a;">Khả dụng: ${fmtVND(famAvail)}</span>
        `,
        items,
      });
    });

    if (indepCC.length) {
      const items = this.sortAccounts(indepCC);
      const totDebt = items.reduce((s, x) => s + Number(x.utilized_debt || 0), 0);
      groups.push({
        title: `💳 Thẻ Tín Dụng Độc Lập (${items.length} thẻ)`,
        metaHtml: `<span class="acg-pill" style="background:rgba(225,29,72,0.12);color:#e11d48;">Tổng nợ: ${fmtVND(totDebt)}</span>`,
        items,
      });
    }

    if (nonCC.length) {
      const items = this.sortAccounts(nonCC);
      const totBal = items.filter((x) => !x.is_yield_pocket).reduce((s, x) => s + Number(x.available_balance || 0), 0);
      groups.push({
        title: `🏦 Ngân Hàng, Hũ Sinh Lời & Ví (${items.length} TK)`,
        metaHtml: `<span class="acg-pill" style="background:rgba(22,163,74,0.12);color:#16a34a;">Tổng dư: ${fmtVND(totBal)}</span>`,
        items,
      });
    }

    if (!groups.length) {
      this.groupsEl.innerHTML = `<div class="acg-group"><p style="margin:0;color:var(--text-muted);font-size:13px;">Không có tài khoản/thẻ nào khớp bộ lọc.</p></div>`;
      return;
    }

    this.groupsEl.innerHTML = groups.map((g) => `
      <details open class="acg-group">
        <summary>
          <span>${g.title}</span>
          <span class="acg-group-meta">${g.metaHtml}</span>
        </summary>
        <div class="acg-grid">
          ${g.items.map((a) => this.renderCardHtml(a)).join("")}
        </div>
      </details>
    `).join("");

    this.groupsEl.querySelectorAll(".acg-copy-amount").forEach((btn) => {
      btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.copyValue(btn.getAttribute("data-copy-amount"), btn.getAttribute("data-copy-label") || "Số tiền");
      };
    });

    if (this.clearBtn) this.clearBtn.classList.toggle("visible", this.state.search.trim() !== "");
  }

  async mount() {
    const root = this.dv.el("div", "", { cls: "acg-root" });
    this.injectStyles(root);

    let isLive = false;
    const savedTok = (() => { try { return localStorage.getItem("ep_bridge_token") || ""; } catch (e) { return ""; } })();
    const fetchLive = async (tok) => {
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
          const msg = e2?.message || fetchErr?.message || "Fetch failed";
          if (/401/.test(msg)) { try { localStorage.removeItem("ep_bridge_token"); } catch (e) {} }
          try {
            if (typeof this.app?.vault?.adapter?.write === "function") {
              const lp = "logs/obsidian-live.log";
              let prev = "";
              try { if (await this.app.vault.adapter.exists(lp)) prev = await this.app.vault.adapter.read(lp); } catch (e) {}
              await this.app.vault.adapter.write(lp, (prev + `[${new Date().toISOString()}] [accounts_cards] ${msg} (tok_len=${String(tok || "").length})\n`).slice(-16000));
            }
          } catch (e) {}
          throw new Error(msg);
        }
      }
      if (typeof this.app?.vault?.adapter?.write === "function") {
        this.app.vault.adapter.write(SNAPSHOT_REL_PATH, JSON.stringify(json)).catch(() => {});
      }
      return json;
    };
    if (savedTok) {
      try {
        this.snap = await fetchLive(savedTok);
        isLive = true;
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

    this.buildLatestCashbackIndex();

    const toolbar = document.createElement("div");
    toolbar.className = "acg-toolbar";

    const btnLive = document.createElement("button");
    btnLive.type = "button";
    btnLive.className = "acg-btn";
    btnLive.style.borderColor = isLive ? "#16a34a" : "var(--background-modifier-border)";
    btnLive.style.color = isLive ? "#16a34a" : "var(--text-normal)";
    btnLive.textContent = isLive ? "⚡ Live DB (ON)" : "🔄 Live DB";
    const promptTokModal = () => new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;";
      bd.innerHTML = `
        <div style="background:var(--background-primary);border:1px solid var(--background-modifier-border);border-radius:10px;padding:16px;width:min(400px,90vw);color:var(--text-normal);">
          <h4 style="margin:0 0 8px;">⚡ Kết nối Live DB</h4>
          <p style="font-size:12px;color:var(--text-muted);margin:0 0 10px;">Nhập <code>BRIDGE_API_TOKEN</code> 1 lần duy nhất:</p>
          <input type="password" id="acg-tok-in" placeholder="Dán BRIDGE_API_TOKEN..." style="width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-secondary);color:var(--text-normal);margin-bottom:10px;box-sizing:border-box;" />
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="acg-tok-no" class="acg-btn">Huỷ</button>
            <button type="button" id="acg-tok-ok" class="acg-btn active">Lưu & Kết nối</button>
          </div>
        </div>`;
      const done = (v) => { bd.remove(); resolve(v); };
      bd.querySelector("#acg-tok-no").onclick = () => done("");
      bd.querySelector("#acg-tok-ok").onclick = () => done((bd.querySelector("#acg-tok-in")?.value || "").trim());
      bd.querySelector("#acg-tok-in").onkeydown = (e) => { if (e.key === "Enter") done((e.target.value || "").trim()); };
      document.body.appendChild(bd);
      setTimeout(() => bd.querySelector("#acg-tok-in")?.focus(), 40);
    });

    btnLive.onclick = async () => {
      let tok = "";
      try { tok = localStorage.getItem("ep_bridge_token") || ""; } catch (e) {}
      if (!tok) {
        tok = await promptTokModal();
        if (!tok) return;
        try { localStorage.setItem("ep_bridge_token", tok); } catch (e) {}
      }
      btnLive.textContent = "⏳...";
      try {
        this.snap = await fetchLive(tok);
        this.buildLatestCashbackIndex();
        this.render();
        btnLive.style.borderColor = "#16a34a";
        btnLive.style.color = "#16a34a";
        btnLive.textContent = "⚡ Live DB (ON)";
      } catch (err) {
        if (/HTTP 401/i.test(err.message)) { try { localStorage.removeItem("ep_bridge_token"); } catch (e) {} }
        btnLive.textContent = "🔄 Live DB";
        if (typeof this.Notice === "function") new this.Notice(`Lỗi Live DB: ${err.message}`);
      }
    };
    toolbar.appendChild(btnLive);

    if (savedTok) {
      const iv = setInterval(async () => {
        if (!root.isConnected) { clearInterval(iv); return; }
        try {
          this.snap = await fetchLive(savedTok);
          this.buildLatestCashbackIndex();
          this.render();
        } catch (e) {}
      }, 300000);
    }

    const searchBox = document.createElement("div");
    searchBox.className = "acg-search-box";
    searchBox.innerHTML = `<span>🔍</span>`;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.placeholder = "Tìm thẻ, family, 4 số cuối...";
    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "acg-clear-btn";
    this.clearBtn.textContent = "✖";
    this.clearBtn.title = "Xoá tìm kiếm";
    inp.oninput = (e) => { this.state.search = e.target.value; this.render(); };
    this.clearBtn.onclick = () => { inp.value = ""; this.state.search = ""; this.render(); inp.focus(); };
    searchBox.appendChild(inp);
    searchBox.appendChild(this.clearBtn);
    toolbar.appendChild(searchBox);

    const selType = document.createElement("select");
    selType.className = "acg-select";
    selType.innerHTML = `
      <option value="ALL">🗂️ Tất cả TK</option>
      <option value="CC">💳 Chỉ Thẻ tín dụng</option>
      <option value="BANK">🏦 Chỉ Bank / Ví</option>
    `;
    selType.onchange = (e) => { this.state.typeFilter = e.target.value; this.render(); };
    toolbar.appendChild(selType);

    const selSort = document.createElement("select");
    selSort.className = "acg-select";
    selSort.innerHTML = `
      <option value="FAMILY_NAME">↕️ Tên A-Z</option>
      <option value="DEBT_DESC">↕️ Dư nợ ↓</option>
      <option value="DUE_ASC">↕️ Hạn TT gần nhất</option>
      <option value="CB_REM_DESC">↕️ Cashback Remain ↓</option>
    `;
    selSort.onchange = (e) => { this.state.sort = e.target.value; this.render(); };
    toolbar.appendChild(selSort);

    const btnDue = document.createElement("button");
    btnDue.type = "button";
    btnDue.className = "acg-btn";
    btnDue.textContent = "⏰ Sắp đến hạn (≤7d)";
    btnDue.onclick = () => {
      this.state.onlyDueSoon = !this.state.onlyDueSoon;
      btnDue.classList.toggle("active", this.state.onlyDueSoon);
      this.render();
    };
    toolbar.appendChild(btnDue);

    const btnCollapseAll = document.createElement("button");
    btnCollapseAll.type = "button";
    btnCollapseAll.className = "acg-btn";
    btnCollapseAll.textContent = "⊟ Collapse All";
    btnCollapseAll.onclick = () => {
      const details = Array.from(this.groupsEl.querySelectorAll("details"));
      const anyOpen = details.some((d) => d.open);
      details.forEach((d) => { d.open = !anyOpen; });
      btnCollapseAll.textContent = !anyOpen ? "⊟ Collapse All" : "⊞ Expand All";
    };
    toolbar.appendChild(btnCollapseAll);

    this.summaryEl = document.createElement("div");
    this.summaryEl.className = "acg-summary-strip";
    this.groupsEl = document.createElement("div");

    root.appendChild(toolbar);
    root.appendChild(this.summaryEl);
    root.appendChild(this.groupsEl);

    this.render();
  }
}

await new AccountsCardGridView(dv, app, Notice).mount();
