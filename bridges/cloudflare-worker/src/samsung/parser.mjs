/**
 * Purpose: Parse Samsung webhook text and images with Mistral.
 * Owns: The existing prompt and structured provider request.
 * Dependencies: Injected fetch and the configured Mistral key.
 * Invariants: The parsed payload is not authorization; signed ledger preview remains mandatory; AI calls time out.
 */
export function createSamsungParser({ fetch: fetchApi, config }) {
  /** Sends input to Mistral with a 10-second limit; callers must authenticate and validate the resulting draft. */
  return async function parseWithMistral(env, { text, imageBase64, imageUrl }) {
    const systemPrompt = `Bạn là trợ lý tài chính cho hệ thống finance-manage-ag.
Hãy bóc tách giao dịch từ tin nhắn hoặc ảnh chụp màn hình ngân hàng thành JSON duy nhất theo cấu trúc:
{
  "amount": <số tiền VND nguyên dương, ví dụ 30000000>,
  "type": "<expense | income | transfer>",
  "subtype": "<repayment | lent | null>",
  "account_name": "<tên thẻ, tài khoản hoặc hũ sinh lời, ví dụ: Vpbank Premier, VPBank, MSB Saving, MSB, Shinhan Premier, Shinhan, Shinhan Supreme, Shinhan Cashback 365, Vib Max, VPBank Diamond World, Vpbank Lady, MBB Bank, VIB>",
  "person_name": "<tên người nợ nếu có, ví dụ: Tuấn, Mom, Thái, Lâm, hoặc null>",
  "notes": "<nội dung giao dịch ngắn gọn>",
  "shop_source": "<tên merchant hoặc ngân hàng nếu có hoặc null>",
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

    let res;
    try {
      res = await fetchApi("https://api.mistral.ai/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.mistralApiKey(env)}`,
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
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new Error("Mistral request timed out after 10 seconds");
      }
      throw new Error("Mistral request failed");
    }
    if (!res.ok) throw new Error(`Mistral HTTP ${res.status}`);
    let data;
    try {
      data = await res.json();
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new Error("Mistral request timed out after 10 seconds");
      }
      throw new Error("Mistral returned invalid JSON");
    }
    try {
      return JSON.parse(data?.choices?.[0]?.message?.content);
    } catch {
      throw new Error("Mistral returned an invalid draft");
    }
  };
}
