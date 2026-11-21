---
title: "05 — Services, Shared Slots & Monthly Cron"
tags: [dashboard, services, subscriptions, cron]
---

# 🔁 Quản Lý Dịch Vụ Dùng Chung & Cron Hàng Tháng

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/02-People-Debt-Matrix|🤝 Ma Trận Công Nợ]] • [[people/_INDEX|👤 Danh Bạ Công Nợ]]
>
> **Cơ chế Cron tự động hàng tháng:** Mỗi ngày `01` hàng tháng, lệnh `python3 scripts/neon_cli.py run-services-cron --execute` tự động kiểm tra các slot có `next_due <= today` (bỏ qua slot `prepaid_until > today`), tạo giao dịch chia đều cho từng thành viên, cộng `next_due + 1 month`, đồng bộ Google Sheet và làm mới Snapshot.

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) ;

const root = dv.el("div", "", { cls: "srv-root" });
const style = document.createElement("style");
style.textContent = `
  .srv-root { font-family: var(--font-interface); display: flex; flex-direction: column; gap: 14px; }
  .srv-sec { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 12px; padding: 14px 16px; }
  .srv-hdr { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--background-modifier-border); }
  .srv-title { font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; margin: 0; }
  .srv-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
  .srv-kpi { padding: 10px 12px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 9px; }
  .srv-kpi .lbl { font-size: 10.5px; color: var(--text-muted); text-transform: uppercase; font-weight: 600; }
  .srv-kpi .val { font-size: 16.5px; font-weight: 800; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .srv-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 12px; }
  .srv-card { background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; }
  .srv-slots { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; margin-top: 10px; }
  .srv-slot { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--background-modifier-border); background: var(--background-secondary); font-size: 12px; }
  .srv-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 700; color: #ffffff !important; }
  .srv-btn { padding: 6px 11px; border-radius: 7px; border: none; cursor: pointer; font-size: 12px; font-weight: 700; color: #ffffff; }
`;
root.appendChild(style);

const BRIDGE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev";
const DEFAULT_PAY_SCHEDULE = {
  google_one: { pay_day: 1, amount: 145456, enabled: true },
  icloud: { pay_day: 18, amount: 308900, enabled: true },
  youtube: { pay_day: 20, amount: 175456, enabled: true },
};
let payScheduleMap = { ...DEFAULT_PAY_SCHEDULE };
let snap = null;
async function loadSnapFromDiskOrLive(forceLive = false) {
  const tok = (() => { try { return localStorage.getItem("ep_bridge_token") || ""; } catch { return ""; } })();
  if (!forceLive) {
    try {
      if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
        snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
      }
    } catch (e) {}
  }
  if ((forceLive || !snap || !(snap.services && snap.services.length)) && tok) {
    try {
      const res = await fetch(`${BRIDGE_URL}/api/full-snapshot?_t=${Date.now()}`, {
        headers: { "X-Bridge-Token": tok },
      });
      if (res.ok) {
        const fresh = await res.json();
        if (Array.isArray(fresh.services)) {
          snap = fresh;
          try { await app.vault.adapter.write(SNAPSHOT_REL_PATH, JSON.stringify(fresh)); } catch {}
        }
      }
    } catch (e) {}
  }
  if (tok) {
    try {
      const sRes = await fetch(`${BRIDGE_URL}/api/settings?_t=${Date.now()}`, {
        headers: { "X-Bridge-Token": tok },
      });
      if (sRes.ok) {
        const sJson = await sRes.json();
        const items = sJson?.settings?.services_digi?.items;
        if (items && typeof items === "object") {
          payScheduleMap = { ...DEFAULT_PAY_SCHEDULE, ...items };
        }
      }
    } catch (e) {}
  }
}
function resolveServicePayInfo(srv) {
  const code = String(srv.code || "").toLowerCase().trim();
  const name = String(srv.name || "").toLowerCase().trim();
  if (code === "go" || code === "google_one" || name.includes("google")) return payScheduleMap.google_one || DEFAULT_PAY_SCHEDULE.google_one;
  if (code === "ic" || code === "icloud" || name.includes("icloud")) return payScheduleMap.icloud || DEFAULT_PAY_SCHEDULE.icloud;
  if (code === "yt" || code === "youtube" || name.includes("youtube")) return payScheduleMap.youtube || DEFAULT_PAY_SCHEDULE.youtube;
  return null;
}
await loadSnapFromDiskOrLive(false);

if (!snap) {
  root.innerHTML += "<div class='srv-sec'>⚠️ Chưa có Snapshot.</div>";
} else {
  const services = snap.services || [];
  const subs = snap.subscriptions || [];
  const personByName = {};
  (snap.people || []).forEach(p => {
    if (p.person_name) personByName[String(p.person_name).toLowerCase()] = p;
    if (p.person_label) personByName[String(p.person_label).toLowerCase()] = p;
  });

  const activeServices = services.filter(s => s.is_active);
  const totalMonthly = activeServices.reduce((s, x) => s + Number(x.price_per_cycle || 0), 0);
  const prepaidSubs = subs.filter(x => x.prepaid_until && x.prepaid_until > new Date().toISOString().slice(0, 10));
  const monthlySubs = subs.filter(x => x.is_active && !prepaidSubs.includes(x));
  const nextDueDates = Array.from(new Set(monthlySubs.map(x => x.next_due).filter(Boolean))).sort();

  const secSum = document.createElement("div");
  secSum.className = "srv-sec";
  secSum.innerHTML = `
    <div class="srv-hdr">
      <h4 class="srv-title">📌 1. Tổng Quan Dịch Vụ & Lịch Chạy Cron</h4>
      <span style="font-size:11.5px;color:var(--text-muted);">Kỳ kế tiếp: <b>${nextDueDates[0] || "—"}</b></span>
    </div>
    <div class="srv-kpis">
      <div class="srv-kpi"><div class="lbl">🔁 Dịch Vụ Active</div><div class="val">${activeServices.length} gói</div></div>
      <div class="srv-kpi"><div class="lbl">💸 Tổng Chi Phí / Tháng</div><div class="val" style="color:#e11d48">${fmtVND(totalMonthly)}</div></div>
      <div class="srv-kpi"><div class="lbl">📅 Slot Thu Hàng Tháng</div><div class="val" style="color:#2563eb">${monthlySubs.length} / ${subs.length} slots</div></div>
      <div class="srv-kpi"><div class="lbl">🛡️ Slot Đã Đóng Trước (Prepaid)</div><div class="val" style="color:#16a34a">${prepaidSubs.length} slots</div></div>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;align-items:center;">
      <button type="button" class="srv-btn" id="btn-srv-refresh" style="background:#0f766e;">🔄 Refresh Live DB</button>
      <button type="button" class="srv-btn" id="btn-cron-dry" style="background:#0369a1;">🔍 Copy Prompt Preview Cron</button>
      <button type="button" class="srv-btn" id="btn-cron-exec" style="background:#15803d;">⚡ Copy Prompt Chạy Cron Tháng Mới</button>
    </div>
  `;
  root.appendChild(secSum);

  secSum.querySelector("#btn-srv-refresh").onclick = async () => {
    const btn = secSum.querySelector("#btn-srv-refresh");
    btn.textContent = "⏳ Đang tải Live DB...";
    await loadSnapFromDiskOrLive(true);
    new Notice("✅ Đã đồng bộ Services & Subscriptions từ Live DB! Đang tải lại trang...");
    if (app?.workspace?.activeLeaf?.rebuildView) app.workspace.activeLeaf.rebuildView();
    else location.reload();
  };

  secSum.querySelector("#btn-cron-dry").onclick = async () => {
    const promptTxt = "Chạy preview (dry-run) cron dịch vụ tháng mới theo skill `services-cron` (`run-services-cron` không execute) để kiểm tra danh sách slot sẽ tạo.";
    await navigator.clipboard.writeText(promptTxt);
    new Notice("📋 Đã copy Prompt Preview Cron — dán vào Claude/Hermes!");
  };
  secSum.querySelector("#btn-cron-exec").onclick = async () => {
    const promptTxt = "Thực thi cron dịch vụ tháng mới (`run-services-cron --execute`) theo skill `services-cron`, sau đó đồng bộ Google Sheet và `sync-snapshot` giúp mình.";
    await navigator.clipboard.writeText(promptTxt);
    new Notice("⚡ Đã copy Prompt Execute Cron — dán vào Claude/Hermes!");
  };

  const secMatrix = document.createElement("div");
  secMatrix.className = "srv-sec";
  secMatrix.innerHTML = `
    <div class="srv-hdr">
      <h4 class="srv-title">🧩 2. Ma Trận Slot Từng Dịch Vụ (Visual Slots)</h4>
      <span style="font-size:11.5px;color:var(--text-muted);">Tự động chia đều theo <code>price_per_cycle / total_slots</code></span>
    </div>
    <div class="srv-cards">
      ${services.map(srv => {
        const srvSubs = subs.filter(s => s.service_id === srv.id).sort((a, b) => Number(a.slot_number) - Number(b.slot_number));
        const perSlot = Math.round(Number(srv.price_per_cycle || 0) / Math.max(1, Number(srv.total_slots || 1)));
        const payInfo = resolveServicePayInfo(srv);
        const payDayStr = payInfo?.pay_day ? `Ngày ${String(payInfo.pay_day).padStart(2, "0")} hàng tháng` : "Chưa cấu hình";
        const billedAmt = payInfo?.amount ? Number(payInfo.amount) : Number(srv.price_per_cycle || 0);
        const autoPayOn = payInfo ? payInfo.enabled !== false : Boolean(srv.is_active);
        return `<div class="srv-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <b style="font-size:14.5px;">🔁 ${srv.name} <code style="font-size:11px;">${srv.code || ""}</code></b>
            <div style="display:inline-flex;align-items:center;gap:5px;">
              <span class="srv-pill" style="background:${autoPayOn ? '#0369a1' : '#64748b'};" title="Ngày trừ tiền dịch vụ hàng tháng">📅 Paid: ${payDayStr}</span>
              <span class="srv-pill" style="background:${srv.is_active ? '#15803d' : '#475569'};">${srv.is_active ? 'ACTIVE' : 'PAUSED'}</span>
            </div>
          </div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:5px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <span>Tổng gói: <b>${fmtVND(srv.price_per_cycle)}/tháng</b></span>
            <span>•</span>
            <span>Mỗi slot: <b style="color:#d97706;">${fmtVND(perSlot)}</b> (${srv.total_slots} slots)</span>
            ${billedAmt && billedAmt !== Number(srv.price_per_cycle || 0) ? `<span>•</span><span>Thực trả VCB Digi: <b style="color:#e11d48;">${fmtVND(billedAmt)} ₫</b></span>` : ""}
            <span>•</span>
            <span style="color:${autoPayOn ? '#16a34a' : '#94a3b8'};font-weight:700;">${autoPayOn ? "🔔 Auto-pay ON" : "🔕 Auto-pay OFF"}</span>
          </div>
          <div class="srv-slots">
            ${srvSubs.map(slot => {
              const isPrepaid = slot.prepaid_until && slot.prepaid_until > new Date().toISOString().slice(0, 10);
              const badgeBg = isPrepaid ? "#15803d" : "#4338ca";
              const badgeTxt = isPrepaid ? `🛡️ Prepaid -> ${slot.prepaid_until}` : `📅 Due: ${slot.next_due || "—"}`;
              return `<div class="srv-slot">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                  <b>Slot #${slot.slot_number}</b>
                  <span class="srv-pill" style="background:${badgeBg};">${badgeTxt}</span>
                </div>
                <div>${(() => {
                  const pDisplay = slot.person_label || slot.person_name;
                  if (!pDisplay) return "👤 <b>Trống</b>";
                  const pObj = personByName[String(slot.person_name || pDisplay).toLowerCase()];
                  const pWiki = pObj?.wiki_path;
                  return pWiki
                    ? `<a class="internal-link" data-href="${pWiki}" href="${pWiki}" style="text-decoration:none;font-weight:700;">👤 ${pDisplay} ↗</a>`
                    : `👤 <b>${pDisplay}</b>`;
                })()}</div>
                <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">🏦 ${slot.account_name || "—"}</div>
              </div>`;
            }).join("")}
          </div>
        </div>`;
      }).join("")}
    </div>
  `;
  root.appendChild(secMatrix);
}
```
