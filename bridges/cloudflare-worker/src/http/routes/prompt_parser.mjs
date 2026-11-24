/**
 * Purpose: Serve the existing structured finance prompt parser.
 * Owns: HTTP auth, prompt construction, provider fallback and response serialization.
 * Dependencies: Injected finance catalog, provider discovery and fetch.
 * Invariants: No financial SQL or ledger writes; provider attempts retain their existing time budgets.
 */
export function createPromptParserRoute({ httpReads, buildTelegramProviderList, fetch: fetchApi, config }) {
  /** Enforces the configured token when present and nonempty text; reads data and gives each AI attempt 10s. */
  return async function handlePromptParser(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const body = await request.json();
    const rawText = String(body.raw_text || "").trim();
    const target = String(body.target || "hermes").toLowerCase();
    if (!rawText) {
      return new Response(JSON.stringify({ error: "Missing raw_text" }), { status: 400, headers: cors });
    }

    const { accounts, people, categories } = await httpReads.getPromptEntities(env, body);

    const todayIso = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const targetGuide = target === "telegram"
      ? "Đích: Telegram Bot (ngắn gọn từng dòng lệnh rõ ràng để bot gọi tool trực tiếp)."
      : (target === "claude"
        ? "Đích: Claude Web/App (kết nối MCP Bridge `submit_finance_transaction` / `update_finance_transaction` / `sync_person_sheet`)."
        : "Đích: Agent Hermes / Claude Local tại `/Users/rei/Github/finance-manage-ag` (đọc `AGENTS.md` + skills `submit-txn`, `refund-flow`, `yield-interest`, dùng `scripts/neon_cli.py`).");

    const parserSys = `Bạn là bộ chuẩn hoá Prompt Tài Chính cho hệ thống finance-manage-ag.
Nhiệm vụ: Chuyển đoạn ghi chú thô, viết tắt, lộn xộn của người dùng thành **1 Prompt hoàn chỉnh, rõ ràng, không mơ hồ** để copy dán cho AI Agent thực thi chính xác 100%.
Hôm nay (UTC+7): ${todayIso}.
${targetGuide}

Danh sách thực thể thật trong DB (BẮT BUỘC map về đúng tên chuẩn nếu khớp):
- Accounts: ${accounts.join(", ")}
- People: ${people.join(", ")}
- Categories: ${categories.join(", ")}

Quy tắc chuẩn hoá:
1. Giải mã viết tắt: "c" = "chuyển", "pre"/"vp pre" = "Vpbank Premier", "vp"/"vpb" = "VPBank", "15tr" = "15,000,000", "1tr1" = "1,100,000", "today" = "${todayIso}", ngày dạng "3.11" = "2026-11-03" (suy năm từ ${todayIso.slice(0, 4)}).
2. Phân nhóm rõ ràng: (1) Refund / Cập nhật txn cũ nếu có UUID, (2) Tạo tài khoản mới nếu ghi rõ STK/clone, (3) Ghi nhận lãi sinh lời (income), (4) Rút hũ / Chuyển khoản nội bộ (Internal Transfer), (5) Chi tiêu / Quẹt hộ / Trả nợ thẻ.
3. Nhắc rõ ràng buộc: Mọi giao dịch PHẢI có category_id hợp lệ (không NULL), không tự nhẩm số dư, xong việc chạy sync-snapshot & sync-sheet cho người liên quan, và kiểm tra xác nhận nếu là thao tác nhạy cảm.
4. CHỈ xuất ra nội dung Prompt sẵn sàng copy-paste (không giải thích lan man bên ngoài).`;

    const providers = (await buildTelegramProviderList(env, false)).slice(0, 3);
    let parsedPrompt = null;
    let usedProvider = null;
    const errors = [];
    for (const p of providers) {
      try {
        const res = await fetchApi(p.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "finance-manage-ag-bridge",
            Authorization: `Bearer ${p.key}`,
          },
          body: JSON.stringify({
            model: p.model,
            messages: [
              { role: "system", content: parserSys },
              { role: "user", content: rawText },
            ],
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          errors.push(`${p.name}: HTTP ${res.status}`);
          continue;
        }
        const data = await res.json();
        const content = data.choices?.[0]?.message?.content?.trim();
        if (!content) throw new Error("Empty response");
        parsedPrompt = content;
        usedProvider = `${p.name} (${p.model})`;
        break;
      } catch (err) {
        const reason = err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : "request failed";
        errors.push(`${p.name}: ${reason}`);
      }
    }
    if (!parsedPrompt) {
      // Deterministic fallback so Obsidian Prompt Parser never fails even when free AI APIs rate-limit
      const normalized = rawText
        .replace(/\btoday\b/gi, todayIso)
        .replace(/\b(\d+)\s*tr\s*(\d+)\b/gi, (_, a, b) => (Number(a) * 1000000 + Number(b.padEnd(3, "0")) * 1000).toLocaleString("en-US"))
        .replace(/\b(\d+(?:[.,]\d+)?)\s*tr(?![a-zA-ZÀ-ỹ\u00C0-\u024F])/gi, (_, a) => Math.round(Number(a.replace(",", ".")) * 1000000).toLocaleString("en-US"))
        .replace(/(^|\s|-)c(?=\s+\d)/gi, "$1chuyển")
        .replace(/\bvpb?\s*pre\b|\bpre\b/gi, "Vpbank Premier")
        .replace(/\bvp\b|\bvpb\b/gi, "VPBank");
      const header = target === "telegram"
        ? `Thực hiện các giao dịch sau (hôm nay ${todayIso}):`
        : `Làm việc trong repo \`/Users/rei/Github/finance-manage-ag\` (hôm nay ${todayIso}).\nHãy đọc \`AGENTS.md\` và các skill \`submit-txn\`, \`refund-flow\`, \`yield-interest\`.\nLưu ý: Mọi giao dịch PHẢI có \`category_id\` hợp lệ (không NULL); xong việc chạy \`python3 scripts/neon_cli.py sync-snapshot\` và \`sync-sheet\` cho người liên quan.\n\nDanh sách yêu cầu đã chuẩn hoá sơ bộ:`;
      parsedPrompt = `${header}\n\n${normalized}`;
      usedProvider = `rule-fallback (AI busy: ${errors.join(", ")})`;
    }
    return new Response(JSON.stringify({ ok: true, parsed_prompt: parsedPrompt, provider: usedProvider }), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  };
}
