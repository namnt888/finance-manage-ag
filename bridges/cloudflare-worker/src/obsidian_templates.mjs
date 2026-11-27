/**
 * Purpose: Build Obsidian Markdown note paths and frontmatter/DataviewJS templates for accounts, people and shops.
 * Owns: slugify, buildObsidianNote.
 * Dependencies: None (pure string/YAML formatting).
 * Invariants: Output Markdown/frontmatter stays byte-identical to existing vault templates; never performs I/O.
 */
export function slugify(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function yamlStr(value) {
  return JSON.stringify(String(value ?? ""));
}

function yamlNullableStr(value) {
  if (value === null || value === undefined || value === "") return "null";
  return JSON.stringify(String(value));
}

function entityDataviewBlock(mode, name) {
  return [
    "```dataviewjs",
    `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
    `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
    `await render(dv, app, Notice, { mode: "${mode}", name: ${JSON.stringify(name)} });`,
    "```",
  ];
}

export function buildObsidianNote({ resource, record, parentAccountName = null, repayAccountName = null }) {
  if (resource !== "account" && resource !== "person" && resource !== "shop") {
    return null;
  }
  const slug = slugify(record.name);
  if (!slug) {
    throw new Error(`Cannot derive Obsidian file slug from name: ${record.name}`);
  }

  if (resource === "account") {
    const isYieldPocket = record.type === "bank" && Boolean(record.parent_id);
    if (isYieldPocket) {
      const parentName = parentAccountName || "Bank";
      const parentSlug = slugify(parentName);
      return {
        path: `accounts/yield-pockets/${slug}.md`,
        content: [
          "---",
          `account_id: ${yamlStr(record.id)}`,
          `account_name: ${yamlStr(record.name)}`,
          `type: "yield_pocket"`,
          `parent_bank: ${yamlStr(parentName)}`,
          `direct_external_transfer_allowed: false`,
          "---",
          "",
          `# 🌱 Hũ Sinh Lời: ${record.name}`,
          "",
          `> 🔗 **Tài khoản Ngân hàng Gốc (Parent Bank):** [[accounts/banks/${parentSlug}|🏦 ${parentName}]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank]] • [[dashboards/00-Command-Center|🏠 Command Center]]`,
          "",
          ...entityDataviewBlock("yield_pocket", record.name),
          "",
        ].join("\n"),
      };
    }

    if (record.type === "credit_card") {
      const limit = Number(record.credit_limit || 0);
      if (/^Tpbank Jcb Cashback$/i.test(record.name)) {
        const annualFee = Number(record.annual_fee ?? 0);
        const billingDay = record.billing_day ?? "null";
        const paymentDueDay = record.payment_due_day ?? "null";
        return {
          path: `accounts/cards/${slug}.md`,
          content: [
            "---",
            `account_id: ${yamlStr(record.id)}`,
            `name: ${yamlStr(record.name)}`,
            `type: "credit_card"`,
            `is_active: ${Boolean(record.is_active ?? true)}`,
            `credit_limit: ${limit}`,
            `effective_shared_limit: ${limit}`,
            `family_parent_id: ${yamlNullableStr(record.parent_id)}`,
            `family_parent_name: ${yamlNullableStr(parentAccountName)}`,
            `billing_day: ${record.billing_day ?? 1}`,
            `payment_due_day: ${record.payment_due_day ?? 15}`,
            `account_number: ${yamlStr(record.account_number || "")}`,
            `receiver_name: ${yamlStr(record.receiver_name || "")}`,
            `linked_bank_name: "TPBank"`,
            `batch_transfer_mode: "DIRECT_CARD_PAY"`,
            `cashback_engine_type: ${yamlStr(record.cashback_type || "tiered")}`,
            `annual_fee: ${annualFee}`,
            `min_cycle_spend: 0`,
            `global_cap: null`,
            `rule_status: "verified_rcgv_2026"`,
            "---",
            "",
            `# 💳 ${record.name}`,
            "",
            `> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/cards/_INDEX|💳 Danh Sách Thẻ]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]`,
            "",
            ...entityDataviewBlock("card", record.name),
            "",
            "## 1. Thông Tin Hạn Mức & Phí",
            "",
            `- **Hạn mức:** \`${new Intl.NumberFormat("vi-VN").format(limit)} đ\``,
            "- **Ngân hàng liên kết:** TPBank",
            `- **Phí thường niên:** \`${new Intl.NumberFormat("vi-VN").format(annualFee)} đ/năm\``,
            `- **Kỳ sao kê:** Ngày \`${billingDay}\` hàng tháng`,
            `- **Hạn thanh toán:** Ngày \`${paymentDueDay}\` hàng tháng`,
            "",
            "## 2. Cashback Rules",
            "",
            "- Trạng thái đối chiếu: `pending_verify`.",
            "- Chưa có đủ bằng chứng để xác nhận toàn bộ 8 rule; không dùng tỷ lệ cashback từ trang này làm số liệu.",
            "",
            "## 3. Installment Cashback Policy",
            "",
            "- Giao dịch trả góp được đánh dấu bằng `subtype=installment` hoặc notes chứa `góp/trả góp/installment`.",
            "- TPBank không thuộc cụm VIB nên real cashback khi trả góp = `0 ₫`.",
            "",
          ].join("\n"),
        };
      }
      return {
        path: `accounts/cards/${slug}.md`,
        content: [
          "---",
          `account_id: ${yamlStr(record.id)}`,
          `name: ${yamlStr(record.name)}`,
          `type: "credit_card"`,
          `is_active: ${Boolean(record.is_active ?? true)}`,
          `credit_limit: ${limit}`,
          `effective_shared_limit: ${limit}`,
          `family_parent_id: ${yamlNullableStr(record.parent_id)}`,
          `family_parent_name: ${yamlNullableStr(parentAccountName)}`,
          `billing_day: ${record.billing_day ?? "null"}`,
          `payment_due_day: ${record.payment_due_day ?? "null"}`,
          `account_number: ${yamlStr(record.account_number || "")}`,
          `receiver_name: ${yamlStr(record.receiver_name || "")}`,
          `linked_bank_name: null`,
          `batch_transfer_mode: "DIRECT_CARD_PAY"`,
          `cashback_engine_type: ${yamlStr(record.cashback_type || "standard")}`,
          `min_cycle_spend: 0`,
          `global_cap: null`,
          `fx_fee_rate: ${record.fx_fee_rate ?? "null"}`,
          `fx_fee_on_refund: ${Boolean(record.fx_fee_on_refund)}`,
          `rule_status: "pending_verify"`,
          "---",
          "",
          `# 💳 ${record.name}`,
          "",
          `> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/cards/_INDEX|💳 Danh Sách Thẻ]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]`,
          "",
          ...entityDataviewBlock("card", record.name),
          "",
        ].join("\n"),
      };
    }

    const accountNumber = record.account_number || "—";
    return {
      path: `accounts/banks/${slug}.md`,
      content: [
        "---",
        `account_id: ${yamlStr(record.id)}`,
        `account_name: ${yamlStr(record.name)}`,
        `type: ${yamlStr(record.type)}`,
        `account_number: ${yamlStr(accountNumber)}`,
        `image_url: ${yamlStr(record.image_url || "")}`,
        `batch_routing_mode: "STANDARD_BANK"`,
        `child_yield_pockets: []`,
        `linked_credit_cards: []`,
        "---",
        "",
        `# 🏦 ${record.name} (\`${accountNumber}\`)`,
        "",
        `> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Tổng Bank & Batch]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu Cá Nhân]]`,
        "",
        ...entityDataviewBlock("bank", record.name),
        "",
      ].join("\n"),
    };
  }

  if (resource === "person") {
    const label = record.label || record.name;
    const sheetLink = record.sheet_url ? ` • [📊 Sheet](${record.sheet_url})` : "";
    return {
      path: `people/${slug}.md`,
      content: [
        "---",
        `person_id: ${yamlStr(record.id)}`,
        `person_name: ${yamlStr(record.name)}`,
        `person_label: ${yamlStr(label)}`,
        `image_url: ${yamlStr(record.image_url || "")}`,
        `sheet_url: ${yamlStr(record.sheet_url || "")}`,
        `repay_account_name: ${yamlStr(repayAccountName || "")}`,
        "---",
        "",
        `# 👤 Hồ Sơ Công Nợ & Sổ Cái Giao Dịch: ${record.name} (\`${label}\`)`,
        "",
        `> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]${sheetLink}`,
        "",
        ...entityDataviewBlock("person", record.name),
        "",
      ].join("\n"),
    };
  }

  if (resource === "shop") {
    return {
      path: `shops/${slug}.md`,
      content: [
        "---",
        `shop_id: ${yamlStr(record.id)}`,
        `shop_name: ${yamlStr(record.name)}`,
        `is_active: ${Boolean(record.is_active ?? true)}`,
        `image_url: ${yamlStr(record.image_url || "")}`,
        "---",
        "",
        `# 🏪 ${record.name}`,
        "",
        `> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[dashboards/04-Personal-Spending-Analytics|🍕 Phân Tích Chi Tiêu]]`,
        "",
        ...entityDataviewBlock("shop", record.name),
        "",
      ].join("\n"),
    };
  }

  return null;
}
