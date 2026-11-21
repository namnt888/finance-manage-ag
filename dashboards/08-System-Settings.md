---
doc_type: dashboard
title: System Settings & Automation Control Center
---

# ⚙️ Trung Tâm Cài Đặt & Tự Động Hoá (`08-System-Settings`)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/05-Services-Subscriptions|🔁 Dịch Vụ & Subscriptions]] • [[skills/banking/card-autopay-cycle|💳 Skill Card Auto-Pay]] • [[skills/banking/services-cron|🔁 Skill Vcb Digi Cron]]

```dataviewjs
const BRIDGE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev";
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const uiCode = await app.vault.adapter.read("dashboards/_views/ui_components.js");
const ui = new Function(uiCode)();

const root = dv.el("div", "");
root.style.cssText = "font-family:var(--font-interface);max-width:880px;display:flex;flex-direction:column;gap:14px;";

const getToken = () => {
  try { return localStorage.getItem("ep_bridge_token") || ""; } catch { return ""; }
};
const setToken = (t) => {
  try { localStorage.setItem("ep_bridge_token", String(t || "").trim()); } catch {}
};

const cardStyle = "padding:14px 16px;border-radius:10px;border:1px solid var(--background-modifier-border);background:var(--background-secondary);";
const inputStyle = "padding:6px 8px;border-radius:6px;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);font-size:13px;";
const btnStyle = "padding:7px 14px;border-radius:7px;border:1px solid var(--interactive-accent);background:var(--interactive-accent);color:var(--text-on-accent);font-weight:600;cursor:pointer;";

let state = null;
let bankOptions = [];
try {
  if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
    const snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
    bankOptions = (snap.balances || [])
      .filter((b) => b.is_active && b.type !== "credit_card")
      .map((b) => ({
        value: b.account_name,
        label: b.account_name,
        sublabel: b.account_number || b.type,
        img: b.image_url || "",
      }));
  }
} catch {}

async function fetchSettings() {
  const tok = getToken();
  if (!tok) {
    renderTokenPrompt("Nhập `BRIDGE_API_TOKEN` (dùng chung với nút Live DB của các trang tài khoản) để tải & lưu Settings từ Turso Live DB.");
    return;
  }
  root.innerHTML = `<div style="${cardStyle}">⏳ Đang tải System Settings từ Turso Live DB...</div>`;
  try {
    const res = await fetch(`${BRIDGE_URL}/api/settings`, {
      headers: { "X-Bridge-Token": tok },
    });
    if (res.status === 401) {
      renderTokenPrompt("⚠️ Token không hợp lệ (401). Vui lòng nhập lại `BRIDGE_API_TOKEN`.");
      return;
    }
    const data = await res.json();
    state = data.settings;
    renderUI();
  } catch (err) {
    renderTokenPrompt(`⚠️ Không kết nối được Bridge: ${err.message}`);
  }
}

function renderTokenPrompt(msg) {
  root.innerHTML = `
    <div style="${cardStyle}">
      <div style="margin-bottom:8px;">${msg}</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <input id="sys-tok-in" type="password" placeholder="BRIDGE_API_TOKEN..." style="${inputStyle}flex:1;" value="${getToken()}" />
        <button id="sys-tok-btn" style="${btnStyle}">🔑 Kết nối</button>
      </div>
    </div>
  `;
  root.querySelector("#sys-tok-btn").onclick = () => {
    setToken(root.querySelector("#sys-tok-in").value);
    fetchSettings();
  };
}

function renderUI() {
  if (!state) return;
  const ap = state.autopay || {};
  const sal = state.salary || {};
  const svc = state.services_digi || {};
  const items = svc.items || [];
  const totalOn = items.filter((i) => i.enabled).reduce((s, i) => s + Number(i.amount || 0), 0);

  root.innerHTML = `
    <div style="${cardStyle}">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;">💳 1. Lịch Nhắc & Auto-Pay Cụm Thẻ Tín Dụng</h3>
        <span style="font-size:12px;color:var(--text-muted);">Cron giờ VN (Đọc trực tiếp từ Live DB)</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Giờ nhắc sáng (VN)
          <input id="ap-morning" type="number" min="0" max="23" value="${ap.morning_hour_vn ?? 8}" style="${inputStyle}" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Giờ hỏi Auto-Pay chiều (VN)
          <input id="ap-evening" type="number" min="0" max="23" value="${ap.evening_hour_vn ?? 17}" style="${inputStyle}" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Số ngày nhắc tạo Batch (T-N)
          <input id="ap-pre" type="number" min="1" max="25" value="${ap.precondition_days ?? 10}" style="${inputStyle}" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Làm tròn lớn (&ge;100k)
          <input id="ap-round" type="number" step="10000" value="${ap.rounding_step_large ?? 100000}" style="${inputStyle}" />
        </label>
      </div>
    </div>

    <div style="${cardStyle}">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;">💰 2. Lịch Hỏi Nhận Lương (Telegram Interactive)</h3>
        <label style="display:flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;">
          <input id="sal-en" type="checkbox" ${sal.enabled ? "checked" : ""} /> Bật hỏi nhận lương
        </label>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Ngày hỏi hàng tháng
          <input id="sal-day" type="number" min="1" max="31" value="${sal.day_of_month ?? 30}" style="${inputStyle}" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Giờ hỏi (VN)
          <input id="sal-hour" type="number" min="0" max="23" value="${sal.hour_vn ?? 18}" style="${inputStyle}" />
        </label>
        <div style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          <span>Tài khoản nhận lương (Search & Select)</span>
          <div id="sal-acct-slot"></div>
        </div>
      </div>
    </div>

    <div style="${cardStyle}">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <h3 style="margin:0;">🔁 3. Dịch Vụ Vcb Digi (Auto-Transfer Mùng 1 & Hỏi Paid Từng Gói)</h3>
        <span style="font-weight:700;color:var(--interactive-accent);">Tổng gánh đang BẬT: ${totalOn.toLocaleString("vi-VN")} ₫ / tháng</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:12px;font-size:12px;">
        <div style="display:flex;flex-direction:column;gap:4px;">
          <span>TK Nguồn Auto-Transfer (Mùng 1)</span>
          <div id="svc-src-slot"></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          <span>TK Đích Giữ Tiền Dịch Vụ</span>
          <div id="svc-tgt-slot"></div>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:14px;margin-bottom:12px;font-size:12.5px;">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input id="svc-autoxfer" type="checkbox" ${svc.auto_transfer_enabled ? "checked" : ""} />
          Tự động chuyển mùng
          <input id="svc-xferday" type="number" min="1" max="28" value="${svc.auto_transfer_day ?? 1}" style="${inputStyle}width:56px;" />
        </label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input id="svc-precheck" type="checkbox" ${svc.pre_check_enabled ? "checked" : ""} />
          Check số dư trước 1 ngày (chỉ báo khi thiếu)
        </label>
      </div>
      <div id="svc-items-list" style="display:flex;flex-direction:column;gap:8px;">
        ${items.map((it, idx) => `
          <div style="display:grid;grid-template-columns:40px 1fr 130px 95px;gap:8px;align-items:center;padding:8px;border-radius:8px;background:var(--background-primary);border:1px solid var(--background-modifier-border);">
            <input type="checkbox" class="svc-en" data-idx="${idx}" ${it.enabled ? "checked" : ""} title="Bật/Tắt dịch vụ này" />
            <input type="text" class="svc-name" data-idx="${idx}" value="${it.name}" style="${inputStyle}" />
            <input type="number" class="svc-amt" data-idx="${idx}" value="${it.amount}" style="${inputStyle}" />
            <div style="display:flex;align-items:center;gap:4px;font-size:12px;">
              Ngày <input type="number" min="1" max="31" class="svc-day" data-idx="${idx}" value="${it.pay_day}" style="${inputStyle}width:52px;" />
            </div>
          </div>
        `).join("")}
      </div>
    </div>

    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
      <button id="sys-save-btn" style="${btnStyle}">💾 Lưu Settings lên Live DB</button>
      <button id="sys-discard-btn" style="${inputStyle}cursor:pointer;">↩️ Huỷ thay đổi</button>
      <span id="sys-status" style="font-size:12.5px;color:var(--text-muted);"></span>
    </div>
  `;

  const markDirty = () => {
    const el = root.querySelector("#sys-status");
    if (el) { el.style.color = "#d97706"; el.textContent = "⚠️ Có thay đổi chưa lưu — bấm '💾 Lưu Settings' để áp dụng (hoặc '↩️ Huỷ thay đổi')."; }
  };

  const salAcctPicker = ui.createAutocompleteSelect({
    options: bankOptions,
    value: sal.account_name || "Vcb Salad",
    defaultValue: sal.account_name || "Vcb Salad",
    placeholder: "Chọn tài khoản nhận lương...",
    width: "100%",
    showAvatar: true,
    onChange: markDirty,
  });
  root.querySelector("#sal-acct-slot").appendChild(salAcctPicker.el);

  const svcSrcPicker = ui.createAutocompleteSelect({
    options: bankOptions,
    value: svc.source_account || "Vcb Salad",
    defaultValue: svc.source_account || "Vcb Salad",
    placeholder: "Chọn TK nguồn...",
    width: "100%",
    showAvatar: true,
    onChange: markDirty,
  });
  root.querySelector("#svc-src-slot").appendChild(svcSrcPicker.el);

  const svcTgtPicker = ui.createAutocompleteSelect({
    options: bankOptions,
    value: svc.target_account || "Vcb Digi",
    defaultValue: svc.target_account || "Vcb Digi",
    placeholder: "Chọn TK đích...",
    width: "100%",
    showAvatar: true,
    onChange: markDirty,
  });
  root.querySelector("#svc-tgt-slot").appendChild(svcTgtPicker.el);

  root.querySelectorAll("input").forEach((inp) => inp.addEventListener("change", markDirty));
  root.querySelector("#sys-discard-btn").onclick = () => { renderUI(); new Notice("↩️ Đã hoàn tác các thay đổi chưa lưu."); };
  root.querySelector("#sys-save-btn").onclick = async () => {
    const statusEl = root.querySelector("#sys-status");
    statusEl.textContent = "⏳ Đang lưu lên Turso Live DB...";
    const nextItems = items.map((it, idx) => ({
      key: it.key,
      enabled: root.querySelector(`.svc-en[data-idx="${idx}"]`).checked,
      name: root.querySelector(`.svc-name[data-idx="${idx}"]`).value.trim() || it.name,
      amount: Math.max(0, Number(root.querySelector(`.svc-amt[data-idx="${idx}"]`).value || 0)),
      pay_day: Math.min(31, Math.max(1, Number(root.querySelector(`.svc-day[data-idx="${idx}"]`).value || 1))),
    }));
    const payload = {
      autopay: {
        morning_hour_vn: Number(root.querySelector("#ap-morning").value || 8),
        evening_hour_vn: Number(root.querySelector("#ap-evening").value || 17),
        precondition_days: Number(root.querySelector("#ap-pre").value || 10),
        rounding_step_small: 10000,
        rounding_step_large: Number(root.querySelector("#ap-round").value || 100000),
      },
      salary: {
        enabled: root.querySelector("#sal-en").checked,
        day_of_month: Number(root.querySelector("#sal-day").value || 30),
        hour_vn: Number(root.querySelector("#sal-hour").value || 18),
        account_name: salAcctPicker.getValue() || "Vcb Salad",
        default_amount: sal.default_amount || 0,
      },
      services_digi: {
        source_account: svcSrcPicker.getValue() || "Vcb Salad",
        target_account: svcTgtPicker.getValue() || "Vcb Digi",
        auto_transfer_enabled: root.querySelector("#svc-autoxfer").checked,
        auto_transfer_day: Number(root.querySelector("#svc-xferday").value || 1),
        pre_check_enabled: root.querySelector("#svc-precheck").checked,
        items: nextItems,
      },
    };
    try {
      const res = await fetch(`${BRIDGE_URL}/api/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bridge-Token": getToken() },
        body: JSON.stringify({ settings: payload }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      state = out.settings;
      renderUI();
      new Notice("✅ Đã lưu System Settings lên Turso Live DB!");
    } catch (err) {
      statusEl.textContent = `⚠️ Lỗi: ${err.message}`;
    }
  };
}

await fetchSettings();
```
