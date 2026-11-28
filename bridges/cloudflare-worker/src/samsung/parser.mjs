/**
 * Purpose: Parse Samsung webhook text and images through the capability-aware Vision Router.
 * Owns: Dynamic catalog prompting and structured draft classification.
 * Dependencies: Injected Vision Router, read-only finance catalog loader, and public error type.
 * Invariants: The parsed payload is not authorization; signed ledger preview remains mandatory; provider calls are bounded.
 */
import { PublicError } from "../core/errors.mjs";

function parseJsonDraft(content) {
  const text = String(content || "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1];
  const candidates = [text];
  if (fenced) candidates.unshift(fenced.trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  throw new PublicError("Provider returned an invalid draft");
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
Chỉ bóc tách từ bằng chứng trong tin nhắn hoặc ảnh, không bịa và chỉ trả JSON hợp lệ.
Cấu trúc:
{
  "kind": "transaction | balance_snapshot",
  "amount": <số tiền giao dịch VND nguyên dương, giá trị tuyệt đối>,
  "type": "expense | income | transfer | null",
  "subtype": "repayment | lent | null",
  "account_name": "tên tài khoản chính xác trong catalog hoặc null",
  "matched_account_id": "id tài khoản trong catalog hoặc null",
  "category_name": "một category trong danh sách bên dưới hoặc null",
  "person_name": "tên người nợ hiển thị trong ảnh hoặc null",
  "notes": "nội dung giao dịch ngắn gọn hoặc null",
  "shop_source": "merchant/ngân hàng hoặc null",
  "cashback_share_percent": <phần trăm, mặc định 0>,
  "occurred_at": "timestamp trong ảnh định dạng ISO hoặc null",
  "balance_before": <số dư TRƯỚC giao dịch nếu ảnh có ghi, hoặc null>,
  "balance_after": <số dư hoặc hạn mức còn lại SAU giao dịch hiển thị trong ảnh, hoặc null>,
  "confidence": <0 đến 1>
}

Tài khoản active (chỉ chọn trong danh sách này):
${JSON.stringify(accounts)}
Alias tài khoản đã học:
${aliasLines.length ? aliasLines.join("\n") : "(không có)"}
Category hợp lệ: ${categoryNames.length ? categoryNames.join(", ") : "(không có)"}

Quy tắc chiều tiền (chỉ đọc dấu và từ khóa, KHÔNG tự cộng trừ số dư):
- expense (ghi nợ, tiền ra): dấu "-" trước số tiền (PS: -18,000), "GD:-", "TK ... -", "Giao dich tai", "Thanh toan", "Chi tieu", "Rut tien", "Chuyen tien di", "So du giam", "Debit".
- income (ghi có, tiền vào): dấu "+" (PS: +1,000,000, "TK ... +1,000"), "Nhan tien", "Chuyen den", "Cong tien", "Hoan tien", "Lai", "So du tang", "Credit".
- Nếu ảnh chỉ có số dư trước và sau mà không có số tiền giao dịch: điền balance_before, balance_after, để amount=null và type=null; hệ thống tự tính chênh lệch, đừng tự cộng trừ.
- Không chắc chiều tiền thì type=null và confidence thấp; đừng đoán.
- Chỉ đặt person_name khi tên người xuất hiện trong ảnh hoặc ghi chú.

Ảnh chỉ có số dư và không có giao dịch cụ thể dùng kind="balance_snapshot". Thông báo biến động có số tiền giao dịch là kind="transaction": "Số dư", "SD", "HM CON LAI", "Avail Bal" là số dư sau giao dịch (balance_after), KHÔNG phải amount. Không sinh Balance Adjustment. Không có STK/số thẻ trong context.`;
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
      perProviderTimeoutMs: 10000,
      totalBudgetMs: 20000,
    });
    return parseJsonDraft(result?.data?.choices?.[0]?.message?.content);
  };
}
