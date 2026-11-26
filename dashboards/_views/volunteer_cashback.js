/**
 * VolunteerCashbackView — Modular OOP DataviewJS Controller for Obsidian
 * Tracks Volunteer Cashback (installment/lent shared cashback vs real cashback),
 * VIB-only installment real-cashback policy, Phase 5D data-completeness guardrails,
 * and interactive Break-even Savings Calculator.
 *
 * Compatible with macOS & iPadOS Obsidian (no node, no require).
 * Data sources:
 *   1. Live Turso via Cloudflare Worker Bridge (`/mcp/read` -> `get_finance_cashback_summary`)
 *   2. Local snapshot fallback (`dashboards/_data/neon_snapshot.json`)
 *
 * Invariant (Phase 5D): NEVER coerce `null` (unknown/unallocated) to `0`.
 */
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const BRIDGE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev";
const VIB_INSTALLMENT_CARDS = new Set([
  "vib max",
  "vib online 2in1",
  "vib online 2in1 - mom",
  "vib super card",
  "vib travel elite",
]);

const fmtVND = (n) => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return new Intl.NumberFormat("vi-VN").format(Math.round(Number(n))) + " ₫";
};

const fmtNullableVND = (n, unknownLabel = "Chưa xác minh (null)") => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return unknownLabel;
  return new Intl.NumberFormat("vi-VN").format(Math.round(Number(n))) + " ₫";
};

const fmtPct = (n) => {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  return Number(n).toFixed(2) + "%";
};

const escHtml = (s) => String(s ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

function isVibCard(accountName) {
  const norm = String(accountName || "").trim().toLowerCase();
  return VIB_INSTALLMENT_CARDS.has(norm) || /\bvib\b/i.test(norm);
}

function isInstallmentRow(row) {
  const subtype = String(row?.subtype || "").trim().toLowerCase();
  const notes = String(row?.notes || "").toLowerCase();
  return subtype === "installment" || /(góp|trả góp|installment)/i.test(notes);
}

class VolunteerCashbackView {
  constructor(dv, app, Notice) {
    this.dv = dv;
    this.app = app;
    this.Notice = Notice;
    this.snap = null;
    this.livePayload = null;
    this.isLive = false;
    this.acctWikiMap = {};
    this.personWikiMap = {};
    this.personNameById = {};
    this.state = {
      months: 6,
      search: "",
      cycle: "ALL",
      group: "ALL",
      sort: "CYCLE_DESC",
    };
    this.calc = {
      principal: 0,
      volunteerCost: 0,
      months: 12,
      expectedApr: 5.5,
      mode: "amortizing", // amortizing (rút gốc đều) | lump_sum (gửi nguyên cục)
      userEdited: false,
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
    if (typeof this.Notice === "function") {
      new this.Notice(copied ? `📋 Đã sao chép ${label}: ${text}` : "Không thể sao chép");
    }
  }

  openWiki(path) {
    if (!path) return;
    try { this.app.workspace.openLinkText(path, "", false); } catch (e) {}
  }

  buildEntityMaps() {
    this.acctWikiMap = {};
    this.personWikiMap = {};
    this.personNameById = {};
    for (const b of (this.snap?.balances || [])) {
      if (b.account_name && b.wiki_path) {
        this.acctWikiMap[String(b.account_name).toLowerCase()] = b.wiki_path;
      }
    }
    for (const p of (this.snap?.people || [])) {
      if (p.person_id && p.person_name) this.personNameById[String(p.person_id)] = p.person_name;
      if (p.person_name && p.wiki_path) {
        this.personWikiMap[String(p.person_name).toLowerCase()] = p.wiki_path;
      }
    }
  }

  async loadLocalSnapshot() {
    try {
      if (await this.app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
        this.snap = JSON.parse(await this.app.vault.adapter.read(SNAPSHOT_REL_PATH));
        this.buildEntityMaps();
      }
    } catch (e) {
      this.snap = null;
    }
  }

  async fetchLiveCashbackSummary(tok, months) {
    const body = {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: {
        name: "finance_read",
        arguments: {
          operations: [
            {
              name: "get_finance_cashback_summary",
              arguments: { months: Number(months || 6) },
            },
          ],
        },
      },
    };
    const res = await fetch(`${BRIDGE_URL}/mcp/read`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "X-Bridge-Token": tok,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get("content-type") || "";
    let rpc;
    if (ct.includes("text/event-stream")) {
      const text = await res.text();
      const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
      if (!dataLine) throw new Error("Empty SSE payload");
      rpc = JSON.parse(dataLine.slice(5).trim());
    } else {
      rpc = await res.json();
    }
    if (rpc.error) throw new Error(rpc.error.message || "MCP error");
    const contentText = rpc?.result?.content?.[0]?.text;
    const envelope = contentText ? JSON.parse(contentText) : (rpc?.result?.structuredContent || rpc?.result);
    const op = envelope?.results?.[0];
    if (!op || op.ok === false) {
      throw new Error(op?.error?.message || "get_finance_cashback_summary failed");
    }
    return op.result;
  }

  promptTokenModal() {
    return new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;";
      bd.innerHTML = `
        <div style="background:var(--background-primary);border:1px solid var(--background-modifier-border);border-radius:10px;padding:16px;width:min(400px,90vw);color:var(--text-normal);">
          <h4 style="margin:0 0 8px;">⚡ Kết nối Live DB (Turso MCP)</h4>
          <p style="font-size:12px;color:var(--text-muted);margin:0 0 10px;">Nhập <code>BRIDGE_API_TOKEN</code> 1 lần duy nhất (dùng chung toàn Vault):</p>
          <input type="password" id="vc-tok-in" placeholder="Dán BRIDGE_API_TOKEN..." style="width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--background-modifier-border);background:var(--background-secondary);color:var(--text-normal);margin-bottom:10px;box-sizing:border-box;" />
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="vc-tok-no" class="vc-btn">Huỷ</button>
            <button type="button" id="vc-tok-ok" class="vc-btn active">Lưu & Kết nối</button>
          </div>
        </div>`;
      const done = (v) => { bd.remove(); resolve(v); };
      bd.querySelector("#vc-tok-no").onclick = () => done("");
      bd.querySelector("#vc-tok-ok").onclick = () => done((bd.querySelector("#vc-tok-in")?.value || "").trim());
      bd.querySelector("#vc-tok-in").onkeydown = (e) => { if (e.key === "Enter") done((e.target.value || "").trim()); };
      document.body.appendChild(bd);
      setTimeout(() => bd.querySelector("#vc-tok-in")?.focus(), 40);
    });
  }

  resolveDataset() {
    // Priority 1: Live Turso response from get_finance_cashback_summary
    if (this.livePayload) {
      const rawDetail = Array.isArray(this.livePayload.volunteer_detail) ? this.livePayload.volunteer_detail : [];
      const rows = rawDetail.map((r) => {
        const vib = isVibCard(r.account_name);
        const installment = isInstallmentRow(r);
        return {
          id: r.id || "",
          cycle_tag: r.cycle_tag || "—",
          account_name: r.account_name || "—",
          person_name: r.person_name || (r.person_id ? this.personNameById[String(r.person_id)] : "") || "—",
          subtype: r.subtype || "expense",
          notes: r.notes || "",
          amount: Number(r.amount || 0),
          principal_installment: r.principal_installment == null ? 0 : Number(r.principal_installment),
          shared_cashback: r.shared_cashback == null ? 0 : Number(r.shared_cashback),
          real_cashback_earned: r.real_cashback_earned === null || r.real_cashback_earned === undefined ? null : Number(r.real_cashback_earned),
          volunteer_cashback_cost: r.volunteer_cashback_cost === null || r.volunteer_cashback_cost === undefined ? null : Number(r.volunteer_cashback_cost),
          savings_interest_offset: r.savings_interest_offset === null || r.savings_interest_offset === undefined ? null : Number(r.savings_interest_offset),
          net_volunteer_balance: r.net_volunteer_balance === null || r.net_volunteer_balance === undefined ? null : Number(r.net_volunteer_balance),
          is_volunteer_cashback: r.is_volunteer_cashback,
          is_vib: vib,
          is_installment: installment,
        };
      });
      const completeness = this.livePayload.data_completeness || { status: "partial", limitations: [] };
      const breakdown = Array.isArray(this.livePayload.breakdown) ? this.livePayload.breakdown : [];
      return {
        sourceLabel: `⚡ Live Turso MCP (${this.livePayload?.data_completeness?.served_by || "turso"}, ${this.state.months} tháng)`,
        completenessStatus: completeness.status || "partial",
        limitations: Array.isArray(completeness.limitations) ? completeness.limitations : [],
        savingsOffsetTop: this.livePayload.savings_interest_offset ?? null,
        netVolunteerTop: this.livePayload.net_volunteer_balance ?? null,
        rows,
        breakdown,
      };
    }

    // Priority 2: Local snapshot (`snap.volunteer.detail` or derived preview from `snap.recent_txns`)
    const vol = this.snap?.volunteer || {};
    let rawRows = Array.isArray(vol.detail) && vol.detail.length > 0 ? vol.detail : [];
    let derivedFromRecent = false;
    if (!rawRows.length && Array.isArray(this.snap?.recent_txns)) {
      derivedFromRecent = true;
      rawRows = this.snap.recent_txns.filter((t) => {
        if (t.type !== "expense") return false;
        const st = String(t.subtype || "").toLowerCase();
        return st === "installment" || st === "lent" || isInstallmentRow(t);
      });
    }

    const rows = rawRows.map((r) => {
      const vib = isVibCard(r.account_name);
      const installment = isInstallmentRow(r);
      const shared = r.shared_cashback != null
        ? Number(r.shared_cashback)
        : (Math.round(Number(r.amount || 0) * Number(r.cashback_share_percent || 0) / 100) + Number(r.cashback_share_fixed || 0));
      // Phase 5D invariant: non-VIB installment => real = 0; otherwise unknown (null) unless explicitly supplied
      let real = r.real_cashback_earned ?? r.real_awarded ?? null;
      if (real !== null && real !== undefined) real = Number(real);
      else real = (installment && !vib) ? 0 : null;
      const volCost = real === null ? null : Math.max(0, shared - real);
      const subtype = String(r.subtype || "").toLowerCase();
      const principal = r.principal_installment != null
        ? Number(r.principal_installment)
        : (installment && subtype === "lent" ? Number(r.amount || 0) : 0);
      const cycle = r.cycle_tag || r.persisted_cycle_tag || r.debt_cycle_tag || String(r.ngay || "").slice(0, 7) || "—";
      return {
        id: r.id || "",
        cycle_tag: cycle,
        account_name: r.account_name || "—",
        person_name: r.person_name || (r.person_id ? this.personNameById[String(r.person_id)] : "") || "—",
        subtype: r.subtype || "expense",
        notes: r.notes || "",
        amount: Number(r.amount || 0),
        principal_installment: principal,
        shared_cashback: shared,
        real_cashback_earned: real,
        volunteer_cashback_cost: volCost,
        savings_interest_offset: r.savings_interest_offset ?? null,
        net_volunteer_balance: null,
        is_volunteer_cashback: real === null ? null : shared > real,
        is_vib: vib,
        is_installment: installment,
      };
    });

    const limitations = Array.isArray(vol.limitations) && vol.limitations.length
      ? [...vol.limitations]
      : ["Snapshot cục bộ chưa có real cashback cấp giao dịch và lãi tiết kiệm ghép nguồn (giữ null, không ép về 0)."];
    if (derivedFromRecent) {
      limitations.unshift("Đang hiển thị xem trước từ recent_txns trong snapshot cục bộ — bấm '🔄 Live DB' để nạp dữ liệu thực từ Turso MCP.");
    }

    return {
      sourceLabel: `📦 Local Snapshot (${String(this.snap?.generated_at || "offline").slice(0, 16).replace("T", " ")})`,
      completenessStatus: vol.data_completeness || "partial",
      limitations,
      savingsOffsetTop: vol.savings_interest_offset ?? null,
      netVolunteerTop: vol.net_volunteer_balance ?? null,
      rows,
      breakdown: Array.isArray(this.snap?.cashback) ? this.snap.cashback : [],
    };
  }

  injectStyles(root) {
    const style = document.createElement("style");
    style.textContent = `
      .vc-root { font-family: var(--font-interface); color: var(--text-normal); margin-top: 6px; display: flex; flex-direction: column; gap: 12px; }
      .vc-banner { border-radius: 10px; padding: 10px 14px; font-size: 12px; line-height: 1.45; border: 1px solid rgba(217,119,6,0.45); background: rgba(217,119,6,0.10); }
      .vc-banner.complete { border-color: rgba(22,163,74,0.45); background: rgba(22,163,74,0.10); }
      .vc-banner-hdr { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px; font-weight: 700; margin-bottom: 4px; }
      .vc-banner ul { margin: 4px 0 0 18px; padding: 0; color: var(--text-muted); }
      .vc-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 10px 12px; }
      .vc-search-box { flex: 1; min-width: 200px; display: flex; align-items: center; gap: 6px; background: var(--background-primary); border: 1.5px solid var(--interactive-accent); border-radius: 8px; padding: 4px 10px; }
      .vc-search-box input { border: none !important; background: transparent !important; width: 100%; font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; }
      .vc-clear-btn { display: none; border: none; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 12px; padding: 0 3px; }
      .vc-clear-btn.visible { display: inline-flex; }
      .vc-clear-btn:hover { color: #e11d48; }
      .vc-select, .vc-btn { padding: 5px 9px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12px; font-weight: 600; cursor: pointer; }
      .vc-btn.active { background: rgba(217,119,6,0.16); border-color: #d97706; color: #d97706; }
      .vc-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 9px; }
      .vc-kpi { padding: 10px 12px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 9px; }
      .vc-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; }
      .vc-kpi .val { font-size: 15.5px; font-weight: 800; margin-top: 3px; font-variant-numeric: tabular-nums; }
      .vc-kpi .sub { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
      .vc-sec { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; }
      .vc-sec-hdr { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
      .vc-sec-title { font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; margin: 0; }
      .vc-table-wrap { overflow-x: auto; }
      .vc-table { width: 100%; border-collapse: collapse; font-size: 12px; }
      .vc-table th, .vc-table td { padding: 7px 8px; border-bottom: 1px solid var(--background-modifier-border); text-align: left; vertical-align: middle; }
      .vc-table th { font-size: 11px; text-transform: uppercase; color: var(--text-muted); font-weight: 700; white-space: nowrap; }
      .vc-table td.num, .vc-table th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .vc-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 700; white-space: nowrap; }
      .vc-pill.vib { background: rgba(37,99,235,0.16); color: #3b82f6; }
      .vc-pill.nonvib { background: rgba(225,29,72,0.14); color: #f43f5e; }
      .vc-pill.warn { background: rgba(217,119,6,0.18); color: #f59e0b; }
      .vc-pill.ok { background: rgba(22,163,74,0.18); color: #22c55e; }
      .vc-pill.unk { background: rgba(148,163,184,0.20); color: var(--text-muted); }
      .vc-link { color: var(--text-accent); cursor: pointer; text-decoration: none; font-weight: 600; }
      .vc-link:hover { text-decoration: underline; }
      .vc-calc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin-bottom: 10px; }
      .vc-field { display: flex; flex-direction: column; gap: 4px; }
      .vc-field label { font-size: 11px; font-weight: 700; color: var(--text-muted); }
      .vc-field input, .vc-field select { padding: 6px 8px; border-radius: 7px; border: 1px solid var(--background-modifier-border); background: var(--background-primary); color: var(--text-normal); font-size: 12.5px; }
      .vc-calc-out { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 8px; padding-top: 8px; border-top: 1px dashed var(--background-modifier-border); }
      .vc-muted { color: var(--text-muted); font-size: 11.5px; }
    `;
    root.appendChild(style);
  }

  renderCalculator(defaultPrincipal, defaultCost) {
    if (!this.calc.userEdited) {
      this.calc.principal = Math.round(defaultPrincipal || 0);
      this.calc.volunteerCost = Math.round(defaultCost || 0);
    }

    const p = Math.max(0, Number(this.calc.principal || 0));
    const cost = Math.max(0, Number(this.calc.volunteerCost || 0));
    const m = Math.max(1, Number(this.calc.months || 12));
    const apr = Math.max(0, Number(this.calc.expectedApr || 0));
    const years = m / 12;

    // Average capital deployed:
    // - amortizing (bạn trả gốc đều mỗi tháng): P * (m + 1) / (2 * m)
    // - lump_sum (gửi nguyên cục suốt kỳ): P
    const avgCapital = this.calc.mode === "amortizing" ? p * ((m + 1) / (2 * m)) : p;
    const breakevenApr = avgCapital > 0 && years > 0 ? (cost / (avgCapital * years)) * 100 : null;
    const expectedInterest = avgCapital * (apr / 100) * years;
    const projectedNet = expectedInterest - cost;

    this.calcEl.innerHTML = `
      <div class="vc-sec-hdr">
        <h3 class="vc-sec-title">🧮 Break-even Savings Calculator (Mô phỏng bù chi phí Volunteer)</h3>
        <button type="button" class="vc-btn" id="vc-calc-sync">↺ Lấy từ bộ lọc hiện tại</button>
      </div>
      <div class="vc-calc-grid">
        <div class="vc-field">
          <label>Vốn gốc gửi tiết kiệm (₫)</label>
          <input type="number" id="vc-c-p" min="0" step="100000" value="${Math.round(p)}" />
        </div>
        <div class="vc-field">
          <label>Chi phí Volunteer cần bù (₫)</label>
          <input type="number" id="vc-c-cost" min="0" step="10000" value="${Math.round(cost)}" />
        </div>
        <div class="vc-field">
          <label>Số tháng trả góp (N)</label>
          <input type="number" id="vc-c-m" min="1" max="60" step="1" value="${m}" />
        </div>
        <div class="vc-field">
          <label>Lãi suất tiết kiệm kỳ vọng (%/năm)</label>
          <input type="number" id="vc-c-apr" min="0" max="30" step="0.1" value="${apr}" />
        </div>
        <div class="vc-field">
          <label>Chế độ dòng tiền gốc</label>
          <select id="vc-c-mode">
            <option value="amortizing" ${this.calc.mode === "amortizing" ? "selected" : ""}>Rút gốc đều hàng tháng</option>
            <option value="lump_sum" ${this.calc.mode === "lump_sum" ? "selected" : ""}>Gửi nguyên cục đến cuối kỳ</option>
          </select>
        </div>
      </div>
      <div class="vc-calc-out">
        <div class="vc-kpi" style="background:var(--background-primary);">
          <div class="lbl">Vốn bình quân sinh lời</div>
          <div class="val">${fmtVND(avgCapital)}</div>
          <div class="sub">${this.calc.mode === "amortizing" ? `Hệ số (${m}+1)/(2×${m})` : "100% vốn gốc"}</div>
        </div>
        <div class="vc-kpi" style="background:var(--background-primary);">
          <div class="lbl">Lãi suất hòa vốn (Break-even APR)</div>
          <div class="val" style="color:#f59e0b;">${breakevenApr == null ? "—" : fmtPct(breakevenApr)} / năm</div>
          <div class="sub">Mức tối thiểu để lãi bù đủ chi phí</div>
        </div>
        <div class="vc-kpi" style="background:var(--background-primary);">
          <div class="lbl">Lãi dự kiến (${apr}%/năm × ${m}T)</div>
          <div class="val" style="color:#22c55e;">${fmtVND(expectedInterest)}</div>
          <div class="sub">Chỉ là ước tính mô phỏng client</div>
        </div>
        <div class="vc-kpi" style="background:var(--background-primary);">
          <div class="lbl">Chênh lệch mô phỏng (Lãi − Chi phí)</div>
          <div class="val" style="color:${projectedNet >= 0 ? "#22c55e" : "#f43f5e"};">${projectedNet >= 0 ? "+" : ""}${fmtVND(projectedNet)}</div>
          <div class="sub">Luôn đối chiếu với <code>savings_interest_offset</code> từ DB</div>
        </div>
      </div>
      <p class="vc-muted" style="margin:8px 0 0;">ℹ️ Công cụ tính hoàn toàn phía client, không ghi vào ledger. Lãi thực tế chỉ được công nhận khi đã allocation trên Turso.</p>
    `;

    const bind = (id, key, isNum = true) => {
      const el = this.calcEl.querySelector(id);
      if (!el) return;
      el.onchange = (e) => {
        this.calc.userEdited = true;
        this.calc[key] = isNum ? Number(e.target.value || 0) : e.target.value;
        this.renderCalculator(defaultPrincipal, defaultCost);
      };
    };
    bind("#vc-c-p", "principal", true);
    bind("#vc-c-cost", "volunteerCost", true);
    bind("#vc-c-m", "months", true);
    bind("#vc-c-apr", "expectedApr", true);
    bind("#vc-c-mode", "mode", false);

    const syncBtn = this.calcEl.querySelector("#vc-calc-sync");
    if (syncBtn) {
      syncBtn.onclick = () => {
        this.calc.userEdited = false;
        this.renderCalculator(defaultPrincipal, defaultCost);
      };
    }
  }

  render() {
    const data = this.resolveDataset();

    // Update cycle dropdown options dynamically
    const cycles = Array.from(new Set(data.rows.map((r) => r.cycle_tag).filter((c) => c && c !== "—"))).sort().reverse();
    const prevCycle = this.state.cycle;
    this.cycleSelect.innerHTML = `<option value="ALL">📅 Tất cả kỳ (${cycles.length})</option>` +
      cycles.map((c) => `<option value="${escHtml(c)}" ${c === prevCycle ? "selected" : ""}>📅 Kỳ ${escHtml(c)}</option>`).join("");
    if (prevCycle !== "ALL" && !cycles.includes(prevCycle)) this.state.cycle = "ALL";

    // Filter rows
    const q = this.state.search.trim().toLowerCase();
    this.clearBtn.classList.toggle("visible", q.length > 0);

    let filtered = data.rows.filter((r) => {
      if (this.state.cycle !== "ALL" && r.cycle_tag !== this.state.cycle) return false;
      if (this.state.group === "VIB" && !r.is_vib) return false;
      if (this.state.group === "NON_VIB" && r.is_vib) return false;
      if (this.state.group === "NEED_OFFSET" && r.is_volunteer_cashback !== true) return false;
      if (this.state.group === "UNKNOWN_REAL" && r.real_cashback_earned !== null) return false;
      if (q) {
        const hay = `${r.account_name} ${r.person_name} ${r.cycle_tag} ${r.notes} ${r.subtype}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Sort rows
    filtered.sort((a, b) => {
      if (this.state.sort === "PRINCIPAL_DESC") return b.principal_installment - a.principal_installment || b.amount - a.amount;
      if (this.state.sort === "SHARED_DESC") return b.shared_cashback - a.shared_cashback;
      if (this.state.sort === "COST_DESC") return (b.volunteer_cashback_cost ?? -1) - (a.volunteer_cashback_cost ?? -1);
      return String(b.cycle_tag).localeCompare(String(a.cycle_tag)) || b.shared_cashback - a.shared_cashback;
    });

    // Compute KPIs without EVER coercing null to 0
    const totalPrincipal = filtered.reduce((s, r) => s + Number(r.principal_installment || 0), 0);
    const totalShared = filtered.reduce((s, r) => s + Number(r.shared_cashback || 0), 0);
    const unknownRealRows = filtered.filter((r) => r.real_cashback_earned === null);
    const knownRealRows = filtered.filter((r) => r.real_cashback_earned !== null);
    const totalRealKnown = knownRealRows.reduce((s, r) => s + Number(r.real_cashback_earned), 0);
    const totalRealExact = unknownRealRows.length === 0 ? totalRealKnown : null;

    const knownCostRows = filtered.filter((r) => r.volunteer_cashback_cost !== null);
    const totalCostKnown = knownCostRows.reduce((s, r) => s + Number(r.volunteer_cashback_cost), 0);
    const totalCostExact = unknownRealRows.length === 0 ? totalCostKnown : null;

    const isComplete = data.completenessStatus === "complete" && unknownRealRows.length === 0 && data.savingsOffsetTop !== null;

    // Banner
    this.bannerEl.className = "vc-banner" + (isComplete ? " complete" : "");
    this.bannerEl.innerHTML = `
      <div class="vc-banner-hdr">
        <span>${isComplete ? "✅ Dữ liệu Volunteer Cashback đã xác minh đầy đủ" : "⚠️ Phase 5D Guardrail — Dữ liệu Volunteer ở trạng thái Partial (KHÔNG ép null thành 0)"}</span>
        <span class="vc-muted">${escHtml(data.sourceLabel)}</span>
      </div>
      ${data.limitations.length ? `<ul>${data.limitations.map((l) => `<li>${escHtml(l)}</li>`).join("")}</ul>` : ""}
    `;

    // KPI Strip
    this.kpiEl.innerHTML = `
      <div class="vc-kpi">
        <div class="lbl">Gốc chi hộ trả góp</div>
        <div class="val">${fmtVND(totalPrincipal)}</div>
        <div class="sub">${filtered.length} giao dịch đang lọc</div>
      </div>
      <div class="vc-kpi">
        <div class="lbl">Cashback đã share bạn bè</div>
        <div class="val" style="color:#f59e0b;">${fmtVND(totalShared)}</div>
        <div class="sub">Tổng giảm giá / share CB</div>
      </div>
      <div class="vc-kpi">
        <div class="lbl">Real Cashback (Evidenced)</div>
        <div class="val" style="color:${totalRealExact === null ? "var(--text-muted)" : "#22c55e"};">${totalRealExact === null ? "Chưa đủ dữ liệu" : fmtVND(totalRealExact)}</div>
        <div class="sub">${knownRealRows.length}/${filtered.length} dòng có căn cứ (${unknownRealRows.length} dòng null)</div>
      </div>
      <div class="vc-kpi">
        <div class="lbl">Chi phí Volunteer cần bù</div>
        <div class="val" style="color:#f43f5e;">${totalCostExact === null ? (knownCostRows.length ? `≥ ${fmtVND(totalCostKnown)}` : "Chưa đủ dữ liệu") : fmtVND(totalCostExact)}</div>
        <div class="sub">${totalCostExact === null ? `Tối thiểu từ ${knownCostRows.length} dòng đã biết` : "Đã xác minh 100% dòng lọc"}</div>
      </div>
      <div class="vc-kpi">
        <div class="lbl">Lãi tiết kiệm / Yield bù đắp</div>
        <div class="val" style="color:var(--text-muted);">${fmtNullableVND(data.savingsOffsetTop, "Chưa allocation")}</div>
        <div class="sub"><code>savings_interest_offset</code></div>
      </div>
      <div class="vc-kpi">
        <div class="lbl">Lãi / Lỗ ròng sau bù đắp</div>
        <div class="val" style="color:var(--text-muted);">${fmtNullableVND(data.netVolunteerTop, "Chưa đủ dữ liệu")}</div>
        <div class="sub">Chỉ tính khi đủ Real CB & Offset</div>
      </div>
    `;

    // Table 1: Detail rows
    if (!filtered.length) {
      this.detailEl.innerHTML = `
        <div class="vc-sec-hdr"><h3 class="vc-sec-title">📋 Chi Tiết Giao Dịch Volunteer Cashback & Trả Góp</h3></div>
        <p class="vc-muted">Không có giao dịch trả góp / chi hộ nào khớp bộ lọc hiện tại. Thử đổi khoảng tháng hoặc bấm <strong>🔄 Live DB</strong>.</p>
      `;
    } else {
      const rowsHtml = filtered.map((r) => {
        const acctPath = this.acctWikiMap[String(r.account_name || "").toLowerCase()] || "";
        const personPath = this.personWikiMap[String(r.person_name || "").toLowerCase()] || "";
        const acctCell = acctPath
          ? `<span class="vc-link" data-wiki="${escHtml(acctPath)}">${escHtml(r.account_name)}</span>`
          : escHtml(r.account_name);
        const personCell = personPath
          ? `<span class="vc-link" data-wiki="${escHtml(personPath)}">${escHtml(r.person_name)}</span>`
          : escHtml(r.person_name);
        const cardBadge = r.is_vib
          ? `<span class="vc-pill vib">VIB</span>`
          : `<span class="vc-pill nonvib">Non-VIB</span>`;
        let statusBadge = `<span class="vc-pill unk">❓ Thiếu evidence</span>`;
        if (r.is_volunteer_cashback === true) statusBadge = `<span class="vc-pill warn">⚠️ Cần bù</span>`;
        else if (r.is_volunteer_cashback === false) statusBadge = `<span class="vc-pill ok">✅ Ghép đủ</span>`;

        return `
          <tr>
            <td><code>${escHtml(r.cycle_tag)}</code></td>
            <td>${acctCell} ${cardBadge}</td>
            <td>${personCell}</td>
            <td><span class="vc-muted">${escHtml(r.subtype)}</span>${r.notes ? `<br/>${escHtml(r.notes)}` : ""}</td>
            <td class="num">${fmtVND(r.principal_installment || r.amount)}</td>
            <td class="num" style="color:#f59e0b;font-weight:700;">${fmtVND(r.shared_cashback)}</td>
            <td class="num">${r.real_cashback_earned === null ? `<span class="vc-muted">null</span>` : fmtVND(r.real_cashback_earned)}</td>
            <td class="num" style="color:${r.volunteer_cashback_cost > 0 ? "#f43f5e" : "inherit"};font-weight:700;">${r.volunteer_cashback_cost === null ? `<span class="vc-muted">null</span>` : fmtVND(r.volunteer_cashback_cost)}</td>
            <td>${statusBadge}</td>
          </tr>`;
      }).join("");

      this.detailEl.innerHTML = `
        <div class="vc-sec-hdr">
          <h3 class="vc-sec-title">📋 Chi Tiết Giao Dịch Volunteer Cashback & Trả Góp (${filtered.length} dòng)</h3>
          <span class="vc-muted">Policy: Chỉ thẻ VIB mới tính Real CB trả góp; non-VIB trả góp = 0 ₫; thiếu evidence giữ <code>null</code></span>
        </div>
        <div class="vc-table-wrap">
          <table class="vc-table">
            <thead>
              <tr>
                <th>Kỳ</th>
                <th>Thẻ</th>
                <th>Người</th>
                <th>Loại / Ghi chú</th>
                <th class="num">Gốc</th>
                <th class="num">CB Share</th>
                <th class="num">Real CB</th>
                <th class="num">Chi phí bù</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
      this.detailEl.querySelectorAll("[data-wiki]").forEach((el) => {
        el.onclick = () => this.openWiki(el.getAttribute("data-wiki"));
      });
    }

    // Table 2: Affected non-VIB installment cycles (if any from Live DB breakdown)
    const affectedCycles = (data.breakdown || []).filter((c) => Number(c.ineligible_installment_count || 0) > 0);
    if (affectedCycles.length) {
      this.cyclesEl.style.display = "block";
      this.cyclesEl.innerHTML = `
        <div class="vc-sec-hdr">
          <h3 class="vc-sec-title">🚧 Kỳ Thẻ Có Trả Góp Non-VIB (Estimate/Cap giữ null)</h3>
          <span class="vc-muted">${affectedCycles.length} kỳ thẻ bị ảnh hưởng</span>
        </div>
        <div class="vc-table-wrap">
          <table class="vc-table">
            <thead>
              <tr>
                <th>Kỳ</th>
                <th>Thẻ</th>
                <th class="num">Số GD góp non-VIB</th>
                <th class="num">Tổng chi tiêu</th>
                <th class="num">CB Share</th>
                <th class="num">Real Awarded</th>
                <th>Estimate / Cap</th>
              </tr>
            </thead>
            <tbody>
              ${affectedCycles.map((c) => `
                <tr>
                  <td><code>${escHtml(c.cycle_tag)}</code></td>
                  <td>${escHtml(c.account_name)}</td>
                  <td class="num"><span class="vc-pill warn">${c.ineligible_installment_count}</span></td>
                  <td class="num">${fmtVND(c.spent_amount)}</td>
                  <td class="num">${fmtVND(c.shared_cashback)}</td>
                  <td class="num">${fmtVND(c.real_awarded)}</td>
                  <td><span class="vc-pill unk">null (${escHtml(c.cashback_estimate_status || "unknown")})</span></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      `;
    } else {
      this.cyclesEl.style.display = "none";
    }

    // Calculator
    this.renderCalculator(totalPrincipal, totalCostExact ?? totalCostKnown);
  }

  async mount() {
    const root = this.dv.el("div", "", { cls: "vc-root" });
    this.injectStyles(root);

    await this.loadLocalSnapshot();

    // Auto-fetch live if token is already saved in localStorage
    const savedTok = this.getToken();
    if (savedTok) {
      try {
        this.livePayload = await this.fetchLiveCashbackSummary(savedTok, this.state.months);
        this.isLive = true;
      } catch (e) {
        this.isLive = false;
      }
    }

    // Build toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "vc-toolbar";

    const btnLive = document.createElement("button");
    btnLive.type = "button";
    btnLive.className = "vc-btn";
    const syncLiveBtnStyle = () => {
      btnLive.style.borderColor = this.isLive ? "#16a34a" : "var(--background-modifier-border)";
      btnLive.style.color = this.isLive ? "#16a34a" : "var(--text-normal)";
      btnLive.textContent = this.isLive ? "⚡ Live DB (ON)" : "🔄 Live DB";
    };
    syncLiveBtnStyle();

    const triggerLiveFetch = async (promptIfMissing = true) => {
      let tok = this.getToken();
      if (!tok && promptIfMissing) {
        tok = await this.promptTokenModal();
        if (!tok) return;
        this.setToken(tok);
      }
      if (!tok) return;
      btnLive.textContent = "⏳...";
      try {
        this.livePayload = await this.fetchLiveCashbackSummary(tok, this.state.months);
        this.isLive = true;
        syncLiveBtnStyle();
        this.render();
      } catch (err) {
        if (/HTTP 401/i.test(err.message)) this.setToken("");
        this.isLive = false;
        syncLiveBtnStyle();
        if (typeof this.Notice === "function") new this.Notice(`Lỗi Live DB: ${err.message}`);
      }
    };
    btnLive.onclick = () => triggerLiveFetch(true);
    toolbar.appendChild(btnLive);

    const selMonths = document.createElement("select");
    selMonths.className = "vc-select";
    selMonths.innerHTML = `
      <option value="3">🕒 3 tháng</option>
      <option value="6" selected>🕒 6 tháng</option>
      <option value="12">🕒 12 tháng</option>
      <option value="24">🕒 24 tháng</option>
    `;
    selMonths.onchange = async (e) => {
      this.state.months = Number(e.target.value || 6);
      if (this.getToken()) await triggerLiveFetch(false);
      else this.render();
    };
    toolbar.appendChild(selMonths);

    const searchBox = document.createElement("div");
    searchBox.className = "vc-search-box";
    searchBox.innerHTML = `<span>🔍</span>`;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.placeholder = "Tìm thẻ, người, ghi chú, kỳ...";
    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "vc-clear-btn";
    this.clearBtn.textContent = "✖";
    this.clearBtn.title = "Xoá tìm kiếm";
    inp.oninput = (e) => { this.state.search = e.target.value; this.render(); };
    this.clearBtn.onclick = () => { inp.value = ""; this.state.search = ""; this.render(); inp.focus(); };
    searchBox.appendChild(inp);
    searchBox.appendChild(this.clearBtn);
    toolbar.appendChild(searchBox);

    this.cycleSelect = document.createElement("select");
    this.cycleSelect.className = "vc-select";
    this.cycleSelect.onchange = (e) => { this.state.cycle = e.target.value; this.render(); };
    toolbar.appendChild(this.cycleSelect);

    const selGroup = document.createElement("select");
    selGroup.className = "vc-select";
    selGroup.innerHTML = `
      <option value="ALL">🗂️ Tất cả nhóm</option>
      <option value="VIB">💳 Chỉ VIB (được Real CB góp)</option>
      <option value="NON_VIB">🚫 Chỉ Non-VIB (0% Real CB góp)</option>
      <option value="NEED_OFFSET">⚠️ Chỉ dòng Cần bù</option>
      <option value="UNKNOWN_REAL">❓ Chỉ dòng Thiếu evidence (null)</option>
    `;
    selGroup.onchange = (e) => { this.state.group = e.target.value; this.render(); };
    toolbar.appendChild(selGroup);

    const selSort = document.createElement("select");
    selSort.className = "vc-select";
    selSort.innerHTML = `
      <option value="CYCLE_DESC">↕️ Kỳ mới nhất</option>
      <option value="PRINCIPAL_DESC">↕️ Gốc trả góp ↓</option>
      <option value="SHARED_DESC">↕️ CB Share ↓</option>
      <option value="COST_DESC">↕️ Chi phí bù ↓</option>
    `;
    selSort.onchange = (e) => { this.state.sort = e.target.value; this.render(); };
    toolbar.appendChild(selSort);

    this.bannerEl = document.createElement("div");
    this.kpiEl = document.createElement("div");
    this.kpiEl.className = "vc-kpis";
    this.detailEl = document.createElement("div");
    this.detailEl.className = "vc-sec";
    this.cyclesEl = document.createElement("div");
    this.cyclesEl.className = "vc-sec";
    this.calcEl = document.createElement("div");
    this.calcEl.className = "vc-sec";

    root.appendChild(this.bannerEl);
    root.appendChild(toolbar);
    root.appendChild(this.kpiEl);
    root.appendChild(this.detailEl);
    root.appendChild(this.cyclesEl);
    root.appendChild(this.calcEl);

    this.render();
  }
}

await new VolunteerCashbackView(dv, app, Notice).mount();
