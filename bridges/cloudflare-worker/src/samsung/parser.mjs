/**
 * Purpose: Parse notification, receipt and transfer-slip text/images from any bank or wallet through the capability-aware Vision Router.
 * Owns: Dynamic catalog prompting and structured draft classification.
 * Dependencies: Injected Vision Router, read-only finance catalog loader, and public error type.
 * Invariants: The parsed payload is not authorization; signed ledger preview remains mandatory; provider calls are bounded.
 */
import { PublicError } from "../core/errors.mjs";

function parseJsonDraft(content) {
  const text = String(content || "").trim();
  const candidates = [text];
  const fencedMatches = text.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi);
  for (const match of fencedMatches) {
    if (match?.[1]) candidates.unshift(match[1].trim());
  }
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, index + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
        } catch {}
        break;
      }
    }
  }
  throw new PublicError("Provider returned an invalid draft");
}

function normalizePositiveAmount(value) {
  if (typeof value === "number") return Number.isFinite(value) && value !== 0 ? Math.abs(Math.round(value)) : null;
  if (typeof value === "string") {
    const cleaned = value.replace(/[^0-9.,-]/g, "").trim();
    if (!cleaned) return null;
    // Handle VND formatting like "-401,672" or "401.672"
    const digitsOnly = cleaned.replace(/[.,-]/g, "");
    const num = Number(digitsOnly);
    return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
  }
  return null;
}

export function normalizeParsedDraft(parsed) {
  if (!parsed || typeof parsed !== "object") return parsed;
  const rawList = Array.isArray(parsed.transactions) ? parsed.transactions : null;
  if (!rawList || !rawList.length) {
    if ("transactions" in parsed) delete parsed.transactions;
    if (parsed.amount != null) {
      const amt = normalizePositiveAmount(parsed.amount);
      if (amt !== null) parsed.amount = amt;
    }
    return parsed;
  }

  const normalizedItems = rawList
    .filter((item) => item && typeof item === "object")
    .map((item) => {
      const amount = normalizePositiveAmount(item.amount);
      return {
        ...item,
        ...(amount !== null ? { amount } : {}),
        type: item.type || parsed.type || null,
        account_name: item.account_name || parsed.account_name || null,
        account_number: item.account_number || parsed.account_number || null,
        matched_account_id: item.matched_account_id || parsed.matched_account_id || null,
        person_name: item.person_name || parsed.person_name || null,
        cashback_share_percent: item.cashback_share_percent ?? parsed.cashback_share_percent ?? 0,
        subtype: item.subtype || parsed.subtype || null,
      };
    })
    .filter((item) => Number.isFinite(Number(item.amount)) && Number(item.amount) > 0);

  if (normalizedItems.length === 1) {
    const single = normalizedItems[0];
    const { transactions: _drop, ...rest } = parsed;
    return {
      ...rest,
      ...single,
      kind: parsed.kind || "transaction",
    };
  }

  if (normalizedItems.length > 1) {
    return {
      ...parsed,
      kind: parsed.kind || "transaction",
      amount: parsed.amount != null ? normalizePositiveAmount(parsed.amount) : normalizedItems[0].amount,
      type: parsed.type || normalizedItems[0].type || null,
      transactions: normalizedItems,
    };
  }

  return parsed;
}

export function createSamsungParser({ visionRouter, loadContext }) {
  if (!visionRouter || typeof loadContext !== "function") {
    throw new Error("Samsung parser requires Vision Router and catalog loader");
  }

  return async function parseSamsungDraft(env, { text, imageBase64, imageUrl, catalog: suppliedCatalog = null }) {
    const catalog = suppliedCatalog || await loadContext(env);
    const accounts = (catalog?.accounts || []).map((account) => ({
      id: account.id,
      name: account.name,
      type: account.type,
    }));
    const aliases = (catalog?.aliases || [])
      .filter((alias) => alias.target_type === "account")
      .map((alias) => ({ alias: alias.alias, account_name: alias.target_name }));
    const aliasLines = aliases.map((entry) => `"${entry.alias}" -> "${entry.account_name}"`);
    const categoryNames = (catalog?.categories || []).map((category) => category.name).filter(Boolean);
    const systemPrompt = `Bạn là trợ lý tài chính cho finance-manage-ag.
Ảnh/tin nhắn có thể đến từ BẤT KỲ ngân hàng, ví hoặc ứng dụng nào (thông báo biến động, SMS, biên lai/phiếu chuyển khoản, bill, sao kê), bố cục và ngôn ngữ (Việt/Anh) khác nhau: hãy đọc theo nhãn và ý nghĩa, không giả định một mẫu cố định.
Chỉ bóc tách từ bằng chứng trong tin nhắn hoặc ảnh, không bịa và chỉ trả JSON hợp lệ.
Cấu trúc:
{
  "kind": "transaction | balance_snapshot",
  "amount": <số tiền giao dịch VND nguyên dương, giá trị tuyệt đối>,
  "type": "expense | income | transfer | null",
  "account_number": "số tài khoản/thẻ chính xuất hiện trong ảnh (chỉ gồm chữ số) hoặc null",
  "source_account_number": "số tài khoản/thẻ NGUỒN (Tài khoản nguồn, Debit Account, From) chỉ gồm chữ số, hoặc null",
  "target_account_number": "số tài khoản NHẬN (Tài khoản người hưởng, Credit Account, To) chỉ gồm chữ số, hoặc null",
  "target_account_name": "tên tài khoản nhận chính xác trong catalog hoặc null",
  "subtype": "repayment | lent | null",
  "account_name": "tên tài khoản chính xác trong catalog hoặc null (KHÔNG điền nội dung giao dịch hay tên gói lãi)",
  "matched_account_id": "id tài khoản trong catalog hoặc null",
  "category_name": "một category trong danh sách bên dưới hoặc null",
  "person_name": "tên người nợ hiển thị trong ảnh hoặc null",
  "notes": "nội dung giao dịch ngắn gọn hoặc null",
  "shop_source": "merchant/ngân hàng hoặc null",
  "cashback_share_percent": <phần trăm, mặc định 0>,
  "occurred_at": "timestamp trong ảnh định dạng ISO hoặc null",
  "balance_before": <số dư TRƯỚC giao dịch nếu ảnh có ghi, hoặc null>,
  "balance_after": <số dư hoặc hạn mức còn lại SAU giao dịch hiển thị trong ảnh, hoặc null>,
  "confidence": <0 đến 1>,
  "transactions": [
    {
      "amount": <số tiền VND nguyên dương>,
      "type": "expense | income | transfer | null",
      "notes": "nội dung / merchant ngắn gọn",
      "shop_source": "merchant/ứng dụng hoặc null",
      "occurred_at": "timestamp ISO hoặc giờ HH:MM hiển thị trong dòng (vd '07:47') hoặc null",
      "category_name": "một category hợp lệ hoặc null",
      "person_name": "tên người hoặc null",
      "cashback_share_percent": <phần trăm hoặc 0>,
      "subtype": "repayment | lent | null"
    }
  ]
}

Quy tắc NHIỀU giao dịch trong cùng 1 ảnh (QUAN TRỌNG):
- Nếu ảnh là danh sách / lịch sử giao dịch có từ 2 dòng giao dịch trở lên (ví dụ 5 dòng Shopee trong app ngân hàng/thẻ): BẮT BUỘC trả về đầy đủ TẤT CẢ các dòng trong mảng "transactions" theo đúng thứ tự từ trên xuống dưới. KHÔNG gộp dòng, KHÔNG bỏ sót dòng nào dù cùng merchant hay cùng giờ.
- Nếu ảnh chỉ có 1 giao dịch duy nhất: điền các trường ở cấp ngoài cùng như trên và bỏ qua hoặc để rỗng mảng "transactions".

Tài khoản active (chỉ chọn trong danh sách này):
${JSON.stringify(accounts)}
Alias tài khoản đã học:
${aliasLines.length ? aliasLines.join("\n") : "(không có)"}
Category hợp lệ: ${categoryNames.length ? categoryNames.join(", ") : "(không có)"}

Quy tắc chiều tiền (chỉ đọc dấu và từ khóa, KHÔNG tự cộng trừ số dư):
- expense (ghi nợ, tiền ra): dấu "-" trước số tiền (PS: -18,000), "GD:-", "TK ... -", "Giao dich tai", "Thanh toan", "Chi tieu", "Rut tien", "Chuyen tien di", "So du giam", "Debit".
- income (ghi có, tiền vào): dấu "+" (PS: +1,000,000, "TK ... +1,000"), "Nhan tien", "Chuyen den", "Cong tien", "Hoan tien", "Lai", "So du tang", "Credit".
- transfer: phiếu/biên lai chuyển tiền có tài khoản nguồn và tài khoản nhận, nhất là khi người chuyển và người hưởng cùng tên (chuyển giữa tài khoản của chính chủ). Điền source_account_number, target_account_number; KHÔNG tự đoán tài khoản nào trong catalog từ số, hệ thống sẽ tự đối chiếu. Phí chuyển (Charge Amount, VAT) không phải số tiền chuyển.
- Nếu ảnh chỉ có số dư trước và sau mà không có số tiền giao dịch: điền balance_before, balance_after, để amount=null và type=null; hệ thống tự tính chênh lệch, đừng tự cộng trừ.
- Không chắc chiều tiền thì type=null và confidence thấp; đừng đoán.
- Chỉ đặt person_name khi tên người xuất hiện trong ảnh hoặc ghi chú.

Ảnh chỉ có số dư và không có giao dịch cụ thể dùng kind="balance_snapshot". Thông báo biến động có số tiền giao dịch là kind="transaction": "Số dư", "SD", "HM CON LAI", "Avail Bal" là số dư sau giao dịch (balance_after), KHÔNG phải amount. Không sinh Balance Adjustment. Số tài khoản không có trong danh sách trên; chỉ chép các chữ số nhìn thấy trong ảnh.`;
    const userContent = [];
    if (text) userContent.push({ type: "text", text });
    if (imageUrl) userContent.push({ type: "image_url", image_url: { url: imageUrl } });
    if (imageBase64) {
      const dataUri = imageBase64.startsWith("data:") ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`;
      userContent.push({ type: "image_url", image_url: { url: dataUri } });
    }

    const result = await visionRouter.callWithFallback(env, {
      hasImage: Boolean(imageBase64 || imageUrl),
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      responseFormat: { type: "json_object" },
      perProviderTimeoutMs: 22000,
      totalBudgetMs: 28000,
      hedgeAfterMs: 2500,
    });
    const parsed = normalizeParsedDraft(parseJsonDraft(result?.data?.choices?.[0]?.message?.content));
    Object.defineProperty(parsed, "_vision", {
      value: {
        provider: result?.provider?.name || null,
        model: result?.provider?.model || null,
        latencyMs: Number.isFinite(result?.latencyMs) ? result.latencyMs : null,
        attempts: Array.isArray(result?.attempts) ? result.attempts : undefined,
      },
      enumerable: false,
      configurable: true,
    });
    return parsed;
  };
}
