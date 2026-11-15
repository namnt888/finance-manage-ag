/**
 * Zero-VPS Online Bridge & Mobile/iPad PWA UI (`bridges/cloudflare-worker/src/index.js`)
 * =======================================================================================
 * Endpoints:
 * 1. GET  /ui                -> Mobile & iPadOS Web Dashboard (Alternate UI, zero .env.local needed on iOS!)
 * 2. GET  /api/snapshot      -> Live JSON snapshot of 5 Neon Views (requires ?token=<BRIDGE_API_TOKEN> or Header)
 * 3. POST /webhook/telegram  -> Telegram Bot (Text + Banking Screenshot Photo -> Mistral/Pixtral -> Neon RPC)
 * 4. POST /webhook/samsung   -> Samsung Modes & Routines Webhook (Image base64/URL or Notification text -> Neon RPC)
 */

async function queryNeon(env, sql, params = []) {
  const dbUrl = (env.NEON_DATABASE_URL || "").trim();
  const match = dbUrl.match(/@([^:/?]+)/);
  if (!match) throw new Error("Missing or invalid NEON_DATABASE_URL secret");
  const endpoint = `https://${match[1]}/sql`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": dbUrl,
    },
    body: JSON.stringify({ query: sql, params }),
  });
  if (!res.ok) {
    throw new Error(`Neon HTTP ${res.status}: ${await res.text()}`);
  }
  const data = await res.json();
  return data.rows || [];
}

async function parseWithMistral(env, { text, imageBase64, imageUrl }) {
  const systemPrompt = `Bạn là trợ lý tài chính cho hệ thống finance-manage-ag.
Hãy bóc tách giao dịch từ tin nhắn hoặc ảnh chụp màn hình ngân hàng thành JSON duy nhất theo cấu trúc:
{
  "amount": <số tiền VND nguyên dương, ví dụ 30000000>,
  "type": "<expense | income | transfer>",
  "subtype": "<repayment | null>",
  "account_name": "<tên thẻ hoặc tài khoản, ví dụ: Shinhan Supreme, Shinhan Cashback 365, Vib Max, VPBank Diamond World, Vpbank Lady, MBB Bank, VIB, VPBank, MSB>",
  "person_name": "<tên người nợ nếu có, ví dụ: Tuấn, Mom, Thái, hoặc null>",
  "notes": "<nội dung giao dịch ngắn gọn>",
  "shop_source": "<tên merchant nếu có hoặc null>",
  "cashback_share_percent": <phần trăm chia cashback nếu có, mặc định 0>
}
Chỉ trả về JSON hợp lệ.`;

  const hasImage = Boolean(imageBase64 || imageUrl);
  const model = hasImage ? "pixtral-12b-2409" : "mistral-small-latest";
  const userContent = [];
  if (text) userContent.push({ type: "text", text });
  if (imageUrl) userContent.push({ type: "image_url", image_url: imageUrl });
  if (imageBase64) {
    const dataUri = imageBase64.startsWith("data:") ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`;
    userContent.push({ type: "image_url", image_url: dataUri });
  }

  const res = await fetch("https://api.mistral.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.MISTRAL_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Mistral HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return JSON.parse(data.choices[0].message.content);
}

async function submitParsedTxnToNeon(env, parsed) {
  const rows = await queryNeon(
    env,
    `SELECT public.submit_agent_txn(
      $1::numeric, $2::text, $3::text, $4::text, $5::text,
      now(), $6::text, $7::text, $8::numeric, 0, NULL, NULL
    ) AS result`,
    [
      Number(parsed.amount),
      parsed.type || "expense",
      parsed.account_name,
      parsed.person_name || null,
      parsed.notes || "Auto-submitted via Online Bridge",
      parsed.subtype || null,
      parsed.shop_source || null,
      Number(parsed.cashback_share_percent || 0),
    ]
  );
  return rows[0]?.result || rows[0];
}

function renderMobileWebUI() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>Finance OS — iPad & Mobile Dashboard</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --text: #f8fafc; --muted: #94a3b8; --accent: #38bdf8; --ok: #4ade80; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); margin: 0; padding: 16px; }
    h1 { font-size: 20px; margin: 0 0 12px; display: flex; justify-content: space-between; align-items: center; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .kpi { background: var(--card); border-radius: 12px; padding: 14px; border: 1px solid #334155; }
    .kpi .label { color: var(--muted); font-size: 12px; }
    .kpi .val { font-size: 20px; font-weight: 700; color: var(--ok); margin-top: 4px; }
    .section { background: var(--card); border-radius: 12px; padding: 14px; margin-bottom: 16px; border: 1px solid #334155; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #334155; }
    th { color: var(--muted); font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    button { background: var(--accent); color: #0f172a; border: none; padding: 8px 14px; border-radius: 8px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <h1>⚡ Finance OS (Mac / iPad / iOS) <button onclick="loadAll()">🔄 Làm mới</button></h1>
  <div class="grid" id="kpis"></div>
  <div class="section"><h3>💳 Thẻ Tín Dụng & Hạn Mức Cashback</h3><table id="tbl-cards"></table></div>
  <div class="section"><h3>🤝 Công Nợ Cá Nhân Theo Kỳ</h3><table id="tbl-debts"></table></div>
  <div class="section"><h3>🏦 Số Dư Ngân Hàng & Sinh Lời</h3><table id="tbl-banks"></table></div>
  <script>
    const fmt = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n || 0))) + ' đ';
    async function loadAll() {
      let token = localStorage.getItem('BRIDGE_API_TOKEN');
      if (!token) {
        token = prompt('Nhập mã PIN / BRIDGE_API_TOKEN (lưu 1 lần trên iPad):') || '';
        localStorage.setItem('BRIDGE_API_TOKEN', token);
      }
      const res = await fetch('/api/snapshot?token=' + encodeURIComponent(token));
      if (!res.ok) { localStorage.removeItem('BRIDGE_API_TOKEN'); alert('Sai token hoặc lỗi kết nối'); return; }
      const d = await res.json();
      const banks = d.balances.filter(b => ['bank','savings','ewallet'].includes(b.type));
      const totalLiquid = banks.reduce((s, r) => s + Number(r.available_balance || 0), 0);
      const totalDebt = d.debts.reduce((s, r) => s + Number(r.net_debt || 0), 0);
      document.getElementById('kpis').innerHTML =
        '<div class="kpi"><div class="label">Tổng Thanh Khoản (Bank + Sinh lời)</div><div class="val">' + fmt(totalLiquid) + '</div></div>' +
        '<div class="kpi"><div class="label">Tổng Nợ Cần Thu (People Debt)</div><div class="val">' + fmt(totalDebt) + '</div></div>';
      document.getElementById('tbl-cards').innerHTML =
        '<tr><th>Thẻ</th><th>Kỳ SK</th><th class="num">Đã chi</th><th class="num">Cap còn lại</th><th class="num">Lời ròng</th></tr>' +
        d.cashback.slice(0, 20).map(c => '<tr><td>' + c.account_name + '</td><td>' + c.cycle_tag + '</td><td class="num">' + fmt(c.spent_amount) + '</td><td class="num">' + (c.remaining_cb_cap !== null ? fmt(c.remaining_cb_cap) : '∞') + '</td><td class="num">' + fmt(c.net_vol_profit) + '</td></tr>').join('');
      document.getElementById('tbl-debts').innerHTML =
        '<tr><th>Người nợ</th><th>Kỳ</th><th class="num">Phải trả</th><th class="num">Đã trả</th><th class="num">Còn nợ</th></tr>' +
        d.debts.slice(0, 20).map(r => '<tr><td>' + r.person_name + '</td><td>' + r.debt_cycle_tag + '</td><td class="num">' + fmt(r.total_final_price) + '</td><td class="num">' + fmt(r.total_repaid) + '</td><td class="num"><b>' + fmt(r.net_debt) + '</b></td></tr>').join('');
      document.getElementById('tbl-banks').innerHTML =
        '<tr><th>Tài khoản</th><th>Loại</th><th class="num">Khả dụng</th></tr>' +
        banks.map(b => '<tr><td>' + b.account_name + '</td><td>' + b.type + '</td><td class="num"><b>' + fmt(b.available_balance) + '</b></td></tr>').join('');
    }
    loadAll();
  </script>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Bridge-Token",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    try {
      // 1. Standalone Mobile / iPad Web UI
      if (url.pathname === "/ui") {
        return new Response(renderMobileWebUI(), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      // 2. Authenticated Live Snapshot API (for iPad Web UI & Obsidian Remote Fetch)
      if (url.pathname === "/api/snapshot") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const [balances, cashback, debts] = await Promise.all([
          queryNeon(env, "SELECT account_name, type, account_number, own_balance, available_balance, effective_credit_limit FROM public.v_account_available_balance WHERE is_active = true ORDER BY available_balance DESC"),
          queryNeon(env, "SELECT account_name, cycle_tag, spent_amount, min_spend_required, is_min_spend_met, remaining_cb_cap, net_vol_profit FROM public.v_card_cycle_cashback WHERE cycle_tag IS NOT NULL ORDER BY cycle_tag DESC, spent_amount DESC LIMIT 30"),
          queryNeon(env, "SELECT person_name, debt_cycle_tag, total_final_price, total_repaid, net_debt FROM public.v_person_cycle_debt WHERE net_debt <> 0 ORDER BY debt_cycle_tag DESC, net_debt DESC"),
        ]);
        return new Response(JSON.stringify({ balances, cashback, debts }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 3. Samsung Modes & Routines / Mobile Shortcut Webhook
      if (url.pathname === "/webhook/samsung" && request.method === "POST") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const body = await request.json();
        const parsed = await parseWithMistral(env, {
          text: body.text || body.notification_text,
          imageBase64: body.image_base64,
          imageUrl: body.image_url,
        });
        const inserted = await submitParsedTxnToNeon(env, parsed);
        return new Response(JSON.stringify({ status: "ok", parsed, inserted }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 4. Telegram Bot Webhook
      if (url.pathname === "/webhook/telegram" && request.method === "POST") {
        const update = await request.json();
        const msg = update.message;
        if (!msg) return new Response("OK");
        const chatId = msg.chat.id;
        const text = msg.text || msg.caption || "";
        let imageUrl = null;

        if (msg.photo && msg.photo.length > 0) {
          const fileId = msg.photo[msg.photo.length - 1].file_id;
          const fRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
          const fData = await fRes.json();
          if (fData.ok) {
            imageUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fData.result.file_path}`;
          }
        }

        const parsed = await parseWithMistral(env, { text, imageUrl });
        const inserted = await submitParsedTxnToNeon(env, parsed);

        const replyText = `✅ Đã ghi nhận giao dịch:\n• Thẻ/TK: ${parsed.account_name}\n• Số tiền: ${new Intl.NumberFormat("vi-VN").format(parsed.amount)} đ\n• Người nợ: ${parsed.person_name || "Cá nhân"}\n• Kỳ SK: ${inserted.persisted_cycle_tag || "—"}`;
        await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: replyText }),
        });
        return new Response("OK");
      }

      return new Response(JSON.stringify({ service: "finance-manage-ag-bridge", ui: "/ui" }), {
        headers: { ...cors, "Content-Type": "application/json" },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
  },
};
