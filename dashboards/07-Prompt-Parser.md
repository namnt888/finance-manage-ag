---
title: "07 — AI Prompt Parser (Raw Notes → Clean Agent Prompt)"
tags: [dashboard, prompt-parser, ai, mobile]
---

# 🪄 AI Prompt Parser (Ghi Chú Thô → Prompt Chuẩn Cho Agent)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/01-Cards-Cashback-Cap|💳 Cards & Cashback Cap]] • [[dashboards/02-People-Debt-Matrix|🤝 People Debt]] • [[dashboards/06-Accounts-Card-Grid|🗂️ Accounts Card Grid]]

```dataviewjs
const SNAPSHOT_REL_PATH = "dashboards/_data/neon_snapshot.json";
const BRIDGE_URL_KEY = "fp_bridge_url_v1";
const BRIDGE_TOKEN_KEY = "fp_bridge_token_v1";
const DEFAULT_BRIDGE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev";

const root = dv.el("div", "", { cls: "pp-root" });
const style = document.createElement("style");
style.textContent = `
  .pp-root { font-family: var(--font-interface); display: flex; flex-direction: column; gap: 12px; }
  .pp-card { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 10px; padding: 12px 14px; }
  .pp-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .pp-input, .pp-select, .pp-textarea {
    background: var(--background-primary); border: 1px solid var(--background-modifier-border);
    color: var(--text-normal); border-radius: 8px; padding: 7px 10px; font-size: 12.5px; box-sizing: border-box;
  }
  .pp-textarea { width: 100%; min-height: 155px; font-family: var(--font-monospace); line-height: 1.45; resize: vertical; }
  .pp-btn { padding: 7px 13px; border-radius: 8px; border: none; cursor: pointer; font-size: 12.5px; font-weight: 700; color: #fff; display: inline-flex; align-items: center; gap: 5px; }
  .pp-btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .pp-status { font-size: 12px; color: var(--text-muted); }
`;
root.appendChild(style);

let snap = null;
try {
  if (await app.vault.adapter.exists(SNAPSHOT_REL_PATH)) {
    snap = JSON.parse(await app.vault.adapter.read(SNAPSHOT_REL_PATH));
  }
} catch (e) {}

const accounts = (snap?.balances || []).map(b => b.account_name).filter(Boolean);
const people = (snap?.people || []).map(p => p.person_name).filter(Boolean);

const savedUrl = localStorage.getItem(BRIDGE_URL_KEY) || DEFAULT_BRIDGE_URL;
let savedToken = localStorage.getItem(BRIDGE_TOKEN_KEY) || "";
if (!savedToken) {
  try {
    if (await app.vault.adapter.exists("config/neon-connection.local.md")) {
      const cfgTxt = await app.vault.adapter.read("config/neon-connection.local.md");
      const m = cfgTxt.match(/BRIDGE_API_TOKEN\s*=\s*["']?([^"'\n\r]+)["']?/);
      if (m && m[1]) savedToken = m[1].trim();
    }
  } catch (e) {}
}

const card = document.createElement("div");
card.className = "pp-card";
card.innerHTML = `
  <div class="pp-row" style="margin-bottom:10px;">
    <input type="text" id="pp-url" class="pp-input" value="${savedUrl}" placeholder="Worker URL" style="flex:2;min-width:200px;" />
    <div style="flex:1.3;min-width:190px;display:flex;gap:4px;align-items:center;">
      <input type="password" id="pp-token" class="pp-input" value="${savedToken}" placeholder="BRIDGE_API_TOKEN (***)" style="width:100%;" />
      <button type="button" id="pp-eye" class="pp-btn" style="background:#475569;padding:6px 9px;" title="Hiện/Ẩn token">👁️</button>
    </div>
    <select id="pp-target" class="pp-select">
      <option value="hermes">🤖 Hermes / Claude Local</option>
      <option value="claude">☁️ Claude Web (MCP)</option>
      <option value="telegram">💬 Telegram Bot</option>
    </select>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
    <span style="font-size:12px;font-weight:700;">1️⃣ Dán ghi chú thô ("mớ bòng bong"):</span>
    <button type="button" id="pp-paste" class="pp-btn" style="background:#0369a1;padding:4px 10px;font-size:11.5px;">📋 Paste từ Clipboard</button>
  </div>
  <textarea id="pp-raw" class="pp-textarea" placeholder="Ví dụ:\n3.11 rút 270tr từ pre > shopcash\n5.11 c 15,762,000 từ vp vào pre\n4ca4a53e-... đơn này đã hủy today chờ refund..."></textarea>
  <div class="pp-row" style="margin-top:10px;">
    <button type="button" id="pp-run" class="pp-btn" style="background:#2563eb;">✨ Parse thành Prompt chuẩn (Free AI)</button>
    <button type="button" id="pp-meta" class="pp-btn" style="background:#7c3aed;">📋 Copy Meta-Prompt (cho Gemini Canvas / Claude)</button>
    <button type="button" id="pp-clear" class="pp-btn" style="background:#475569;">🧹 Xoá</button>
    <span id="pp-status" class="pp-status"></span>
  </div>
  <div style="font-size:12px;font-weight:700;margin:14px 0 5px;">2️⃣ Prompt đã chuẩn hoá (Sẵn sàng dán cho Agent):</div>
  <textarea id="pp-out" class="pp-textarea" placeholder="Kết quả prompt chuẩn sẽ hiện ở đây..."></textarea>
  <div class="pp-row" style="margin-top:8px;">
    <button type="button" id="pp-copy" class="pp-btn" style="background:#15803d;">📋 Copy Prompt Chuẩn</button>
  </div>
`;
root.appendChild(card);

const urlInp = card.querySelector("#pp-url");
const tokInp = card.querySelector("#pp-token");
const tgtSel = card.querySelector("#pp-target");
const rawTa = card.querySelector("#pp-raw");
const outTa = card.querySelector("#pp-out");
const statusEl = card.querySelector("#pp-status");
const runBtn = card.querySelector("#pp-run");

urlInp.onchange = () => localStorage.setItem(BRIDGE_URL_KEY, urlInp.value.trim());
tokInp.onchange = () => localStorage.setItem(BRIDGE_TOKEN_KEY, tokInp.value.trim());
card.querySelector("#pp-eye").onclick = () => {
  tokInp.type = tokInp.type === "password" ? "text" : "password";
};
card.querySelector("#pp-paste").onclick = async () => {
  try {
    const clip = await navigator.clipboard.readText();
    if (!clip) { new Notice("⚠️ Clipboard đang trống!"); return; }
    rawTa.value = clip;
    new Notice("📋 Đã dán nội dung từ Clipboard!");
  } catch (e) {
    new Notice("⚠️ Không đọc được Clipboard, hãy dán bằng Ctrl/Cmd+V.");
  }
};

runBtn.onclick = async () => {
  const raw = rawTa.value.trim();
  if (!raw) { new Notice("⚠️ Hãy nhập ghi chú thô trước!"); return; }
  const baseUrl = (urlInp.value.trim() || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const token = tokInp.value.trim();
  localStorage.setItem(BRIDGE_URL_KEY, baseUrl);
  localStorage.setItem(BRIDGE_TOKEN_KEY, token);

  runBtn.disabled = true;
  statusEl.textContent = "⏳ Đang gọi Free AI Router (OpenRouter / GitHub / Groq / Mistral)...";
  try {
    const res = await fetch(`${baseUrl}/api/parse-prompt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-Bridge-Token": token } : {}),
      },
      body: JSON.stringify({
        raw_text: raw,
        target: tgtSel.value,
        accounts,
        people,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    outTa.value = data.parsed_prompt;
    statusEl.textContent = `✅ Xong! ⚡ ${data.provider}`;
    new Notice("✨ Đã parse Prompt chuẩn!");
  } catch (err) {
    statusEl.textContent = `❌ ${err.message}`;
    new Notice(`❌ Lỗi: ${err.message}`);
  } finally {
    runBtn.disabled = false;
  }
};

card.querySelector("#pp-meta").onclick = async () => {
  const raw = rawTa.value.trim() || "[Dán ghi chú thô của bạn vào đây]";
  const today = new Date().toISOString().slice(0, 10);
  const meta = `Bạn là bộ chuẩn hoá Prompt Tài Chính cho repo \`finance-manage-ag\` (hôm nay ${today}).
Hãy chuyển ghi chú thô dưới đây thành 1 Prompt hoàn chỉnh, rõ ràng, không mơ hồ cho ${tgtSel.options[tgtSel.selectedIndex].text} thực thi:
- Accounts hợp lệ: ${accounts.join(", ")}
- People hợp lệ: ${people.join(", ")}
- Quy ước: c=chuyển, pre=Vpbank Premier, vp=VPBank, 15tr=15,000,000. Mọi txn phải có category_id hợp lệ, xong chạy sync-snapshot & sync-sheet.

Ghi chú thô:
${raw}`;
  await navigator.clipboard.writeText(meta);
  new Notice("📋 Đã copy Meta-Prompt — dán vào Gemini Canvas hoặc Claude!");
};

card.querySelector("#pp-copy").onclick = async () => {
  if (!outTa.value.trim()) { new Notice("⚠️ Chưa có kết quả để copy!"); return; }
  await navigator.clipboard.writeText(outTa.value);
  new Notice("📋 Đã copy Prompt chuẩn!");
};

card.querySelector("#pp-clear").onclick = () => {
  rawTa.value = "";
  outTa.value = "";
  statusEl.textContent = "";
};
```
