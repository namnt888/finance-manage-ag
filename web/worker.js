function parseCookie(header, name) {
  const m = String(header || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}

function loginPageHtml(errMsg = "") {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Finance OS — Login</title>
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0f172a; color:#f1f5f9; display:flex; min-height:100vh; align-items:center; justify-content:center; }
    .card { width:min(380px,90vw); background:#1e293b; border:1px solid #334155; border-radius:12px; padding:24px; box-shadow:0 20px 50px rgba(0,0,0,0.45); }
    h2 { margin:0 0 8px; font-size:18px; }
    p { margin:0 0 14px; font-size:13px; color:#94a3b8; }
    input { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #475569; background:#0f172a; color:#f8fafc; font-size:14px; margin-bottom:12px; }
    button { width:100%; padding:10px; border-radius:8px; border:none; background:#2563eb; color:#fff; font-weight:700; font-size:14px; cursor:pointer; }
    button:hover { background:#1d4ed8; }
    .err { color:#fb7185; font-size:12.5px; margin-bottom:10px; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/_auth/login">
    <h2>🔐 Finance OS — Private</h2>
    <p>Nhập <code>BRIDGE_API_TOKEN</code> để truy cập Obsidian Online & Live DB:</p>
    ${errMsg ? `<div class="err">${errMsg}</div>` : ""}
    <input type="password" name="token" placeholder="BRIDGE_API_TOKEN" autofocus required />
    <button type="submit">Đăng nhập</button>
  </form>
  <script>
    const f = document.querySelector("form");
    f.addEventListener("submit", () => {
      const v = (f.querySelector("input[name=token]").value || "").trim();
      if (v) try { localStorage.setItem("ep_bridge_token", v); } catch (e) {}
    });
  </script>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const expected = (env.BRIDGE_API_TOKEN || "").trim();
    if (!expected) {
      return new Response("Auth not configured: set BRIDGE_API_TOKEN secret.", { status: 503 });
    }

    if (url.pathname === "/_auth/login" && request.method === "POST") {
      const form = await request.formData().catch(() => null);
      const tok = String(form?.get("token") || "").trim();
      if (tok !== expected) {
        return new Response(loginPageHtml("Token không đúng."), { status: 401, headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/",
          "Set-Cookie": `finance_auth=${encodeURIComponent(tok)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`,
        },
      });
    }

    if (url.pathname === "/_auth/logout") {
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/",
          "Set-Cookie": "finance_auth=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
        },
      });
    }

    const cookieTok = parseCookie(request.headers.get("Cookie"), "finance_auth");
    const hdrTok = request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const qTok = url.searchParams.get("token") || "";
    const authed = cookieTok === expected || hdrTok === expected || qTok === expected;

    if (!authed) {
      return new Response(loginPageHtml(), {
        status: 401,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
