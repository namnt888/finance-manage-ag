/**
 * VolunteerCashbackView — Modular OOP DataviewJS Controller for Obsidian
 * Displays Volunteer Cashback & Savings Offset Tracker as responsive cards.
 * Zero hardcoding: 100% driven by `dashboards/_data/neon_snapshot.json`
 * Computes volunteer cashback from recent_txns (installment subtype) using VIB-only real-cashback policy.
 */
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";

const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0)));

const VIB_INSTALLMENT_CARD_NAMES = [
  "Vib Max",
  "VIB Online 2in1",
  "VIB Online 2in1 - Mom",
  "VIB Super Card",
  "VIB Travel Elite",
];

function isInstallmentTransaction(row) {
  const subtype = String(row?.subtype || "").trim().toLowerCase();
  const notes = String(row?.notes || "").toLowerCase();
  return subtype === "installment"
    || subtype === "lent"
    || /(góp|trả góp|installment)/i.test(notes);
}

function deriveVolunteerCashback(row) {
  const amount = Number(row?.amount || 0);
  const shared = Number(row?.shared_cashback || 0);
  const isVib = VIB_INSTALLMENT_CARD_NAMES.some((name) => name.toLowerCase() === String(row?.account_name || "").trim().toLowerCase());
  const installment = isInstallmentTransaction(row);
  const suppliedReal = row?.real_cashback_earned ?? row?.real_awarded;
  const real = installment && !isVib ? 0 : suppliedReal == null ? null : Number(suppliedReal);
  const volunteerCost = real == null ? null : Math.max(0, shared - real);
  const savingsOffset = row?.savings_interest_offset == null ? null : Number(row.savings_interest_offset);
  return {
    principal_installment: installment && String(row?.subtype || "").trim().toLowerCase() === "lent" ? amount : 0,
    real_cashback_earned: real,
    volunteer_cashback_cost: volunteerCost,
    savings_interest_offset: savingsOffset,
    net_volunteer_balance: real == null || savingsOffset == null ? null : real - shared + savingsOffset,
    is_volunteer_cashback: real == null ? null : shared > real,
  };
}

class VolunteerCashbackView {
  constructor(dv, app, Notice) {
    this.dv = dv;
    this.app = app;
    this.Notice = Notice;
    this.snap = null;
  }

  injectStyles(root) {
    const style = document.createElement("style");
    style.textContent = `
      .vcb-root { font-family: var(--font-interface); color: var(--text-normal); margin-top: 6px; }
      .vcb-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 20px; }
      .vcb-kpi { padding: 12px; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; }
      .vcb-kpi .lbl { font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; }
      .vcb-kpi .val { font-size: 16px; font-weight: 800; margin-top: 4px; font-variant-numeric: tabular-nums; }
      .vcb-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .vcb-table th { background: var(--background-secondary); padding: 8px; text-align: left; border: 1px solid var(--background-modifier-border); }
      .vcb-table td { padding: 8px; border: 1px solid var(--background-modifier-border); }
      .vcb-badge { padding: 2px 6px; border-radius: 999px; font-size: 10px; font-weight: 700; }
      .vcb-badge.warning { background: rgba(225,29,72,0.15); color: #e11d48; }
      .vcb-badge.success { background: rgba(22,163,74,0.12); color: #16a34a; }
      .vcb-badge.unknown { background: rgba(107,114,128,0.15); color: #6b7280; }
    `;
    root.appendChild(style);
  }

  async mount() {
    const root = this.dv.el("div", "", { cls: "vcb-root" });
    this.injectStyles(root);

    try {
      if (await this.app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
        this.snap = JSON.parse(await this.app.vault.adapter.read(SNAPSHOT_REL_PATH));
      }
    } catch (e) {
      root.innerHTML = `<p>⚠️ Không đọc được snapshot live.</p>`;
      return;
    }

    if (!this.snap || !this.snap.recent_txns) {
      root.innerHTML = `<p>⚠️ Không tìm thấy giao dịch trong snapshot.</p>`;
      return;
    }

    // Filter installment transactions and derive volunteer cashback
    const installmentTxns = this.snap.recent_txns.filter((row) => isInstallmentTransaction(row));
    if (installmentTxns.length === 0) {
      root.innerHTML = `<p>⚠️ Không có giao dịch trả góp (installment/lent) trong snapshot.</p>`;
      return;
    }

    const cards = installmentTxns.map((row) => {
      const derived = deriveVolunteerCashback(row);
      return {
        ...row,
        ...derived,
        cycle_tag: row.persisted_cycle_tag || row.debt_cycle_tag || "—",
      };
    });

    const volunteerPrincipal = cards.reduce((sum, row) => sum + Number(row.principal_installment || 0), 0);
    const shared = cards.reduce((sum, row) => sum + Number(row.shared_cashback || 0), 0);
    const vibReal = cards
      .filter((row) => /^(Vib |VIB )/i.test(row.account_name || ""))
      .reduce((sum, row) => sum + Number(row.real_cashback_earned || row.real_awarded || 0), 0);
    const nonVibReal = cards
      .filter((row) => !/^(Vib |VIB )/i.test(row.account_name || ""))
      .reduce((sum, row) => sum + Number(row.real_cashback_earned || 0), 0);
    const volunteerCost = cards.reduce((sum, row) => sum + Number(row.volunteer_cashback_cost || 0), 0);
    const savingsOffset = cards.reduce((sum, row) => sum + Number(row.savings_interest_offset || 0), 0);
    const netProfit = vibReal + nonVibReal - shared + savingsOffset;

    root.innerHTML += `
      <h2>KPI Tổng Quan</h2>
      <div class="vcb-summary">
        <div class="vcb-kpi"><div class="lbl">Gốc trả góp</div><div class="val">${fmtVND(volunteerPrincipal)}</div></div>
        <div class="vcb-kpi"><div class="lbl">Shared Cashback</div><div class="val">${fmtVND(shared)}</div></div>
        <div class="vcb-kpi"><div class="lbl">Real Cashback (VIB)</div><div class="val">${fmtVND(vibReal)}</div></div>
        <div class="vcb-kpi"><div class="lbl">Real Cashback (Non-VIB)</div><div class="val">${fmtVND(nonVibReal)}</div></div>
        <div class="vcb-kpi"><div class="lbl">Chi phí bù</div><div class="val">${fmtVND(volunteerCost)}</div></div>
        <div class="vcb-kpi"><div class="lbl">Lãi tiết kiệm offset</div><div class="val">${fmtVND(savingsOffset)}</div></div>
        <div class="vcb-kpi"><div class="lbl">Lãi/Lỗ ròng</div><div class="val" style="color:${netProfit >= 0 ? '#16a34a' : '#e11d48'}">${fmtVND(netProfit)}</div></div>
      </div>
      <h2>Chi Tiết (${cards.length} giao dịch)</h2>
      <table class="vcb-table">
        <thead>
          <tr>
            <th>Thẻ</th><th>Người</th><th>Kỳ</th><th>Gốc</th><th>Shared CB</th><th>Real CB</th><th>Chi phí</th><th>Trạng thái</th>
          </tr>
        </thead>
        <tbody>
          ${cards.map(row => {
            let badgeClass = "unknown";
            let badgeText = "❓ Chưa có Real CB";
            if (row.is_volunteer_cashback === true) { badgeClass = "warning"; badgeText = "⚠️ Cần bù"; }
            else if (row.is_volunteer_cashback === false) { badgeClass = "success"; badgeText = "✅ Ghép đủ"; }
            return `
            <tr>
              <td>${row.account_name || "—"}</td>
              <td>${row.person_name || "—"}</td>
              <td>${row.cycle_tag || "—"}</td>
              <td>${fmtVND(row.principal_installment)}</td>
              <td>${fmtVND(row.shared_cashback)}</td>
              <td>${row.real_cashback_earned != null ? fmtVND(row.real_cashback_earned) : "—"}</td>
              <td>${row.volunteer_cashback_cost != null ? fmtVND(row.volunteer_cashback_cost) : "—"}</td>
              <td><span class="vcb-badge ${badgeClass}">${badgeText}</span></td>
            </tr>
          `}).join('')}
        </tbody>
      </table>
    `;
  }
}

await new VolunteerCashbackView(dv, app, Notice).mount();
