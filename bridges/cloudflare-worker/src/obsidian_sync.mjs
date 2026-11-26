/** Purpose: Build and synchronize Obsidian resource notes; Owns: GitHub note create/delete outcomes.
 * Dependencies: Injected credentials and fetch; Invariants: no ledger SQL or raw upstream error bodies.
 */
const DEFAULT_GITHUB_BRANCH = "main";
const ALLOWED_GITHUB_REPO = "namnt888/finance-manage-ag";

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

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function yamlStr(value) {
  return JSON.stringify(String(value ?? ""));
}

function yamlNullableStr(value) {
  if (value === null || value === undefined || value === "") return "null";
  return JSON.stringify(String(value));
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
          "```dataviewjs",
          `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
          `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
          `await render(dv, app, Notice, { mode: "yield_pocket", name: ${JSON.stringify(record.name)} });`,
          "```",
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
            "```dataviewjs",
            `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
            `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
            `await render(dv, app, Notice, { mode: "card", name: ${JSON.stringify(record.name)} });`,
            "```",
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
          "```dataviewjs",
          `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
          `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
          `await render(dv, app, Notice, { mode: "card", name: ${JSON.stringify(record.name)} });`,
          "```",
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
        "```dataviewjs",
        `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
        `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
        `await render(dv, app, Notice, { mode: "bank", name: ${JSON.stringify(record.name)} });`,
        "```",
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
        "```dataviewjs",
        `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
        `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
        `await render(dv, app, Notice, { mode: "person", name: ${JSON.stringify(record.name)} });`,
        "```",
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
        "```dataviewjs",
        `const code = await app.vault.adapter.read("dashboards/_views/entity_txns.js");`,
        `const render = new (Object.getPrototypeOf(async function(){}).constructor)("dv", "app", "Notice", "cfg", code);`,
        `await render(dv, app, Notice, { mode: "shop", name: ${JSON.stringify(record.name)} });`,
        "```",
        "",
      ].join("\n"),
    };
  }

  return null;
}

export async function syncObsidianNoteToGitHub(settings, note, { fetchImpl = fetch } = {}) {
  if (!note) return { status: "skipped", reason: "not_applicable" };
  const token = settings?.token;
  if (!token) {
    return { status: "skipped", path: note.path, reason: "FINANCE_GITHUB_TOKEN not configured" };
  }
  const repo = String(settings?.repo || "").trim();
  if (repo !== ALLOWED_GITHUB_REPO) throw new Error(repo ? "GITHUB_REPO is not the allowed Finance OS repository" : "GITHUB_REPO not configured");
  const branch = settings?.branch || DEFAULT_GITHUB_BRANCH;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${note.path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "finance-manage-ag-bridge",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  try {
    let existingSha;
    const getResp = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (getResp.status === 200) {
      const existing = await getResp.json();
      if (Number(existing?.size || 0) > 0) {
        return { status: "skipped", path: note.path, reason: "file_already_exists", html_url: existing?.html_url || null };
      }
      existingSha = existing?.sha;
    } else if (getResp.status !== 404) {
      return { status: "error", path: note.path, error: `GitHub GET ${getResp.status}` };
    }
    const putResp = await fetchImpl(apiUrl, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `chore(obsidian): add ${note.path} via Finance MCP`,
        content: encodeBase64Utf8(note.content),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!putResp.ok) return { status: "error", path: note.path, error: `GitHub PUT ${putResp.status}` };
    const created = await putResp.json();
    return {
      status: "committed",
      path: note.path,
      branch,
      commit_sha: created?.commit?.sha || null,
      html_url: created?.content?.html_url || null,
    };
  } catch (error) {
    return {
      status: "error",
      path: note.path,
      error: error?.name === "TimeoutError" || error?.name === "AbortError" ? "GitHub request timed out" : "GitHub request failed",
    };
  }
}

export function previewObsidianMarkdownUpsert({ filePath, content, commitMessage, existingSha = null, existingContent = null }) {
    const path = validateObsidianMarkdownPath(filePath);
    const nextContent = String(content ?? "");
    if (!nextContent.trim()) throw new Error("Markdown content is required");
    const message = String(commitMessage || `docs(obsidian): upsert ${path} via MCP`).trim()
      || `docs(obsidian): upsert ${path} via MCP`;
    return {
      status: "confirmation_required",
      file_path: path,
      commit_message: message,
      action: existingSha ? "update" : "create",
      preview: {
        existing_sha: existingSha,
        existing_content: existingContent,
        next_content: nextContent,
      },
    };
  }

export function validateObsidianMarkdownPath(filePath) {
    const path = String(filePath || "").trim();
    const segments = path.split("/");
    if (!path || path.startsWith("/") || /[\\\u0000-\u001f\u007f%?#]/.test(path)
      || segments.some((segment) => !segment || segment === "." || segment === "..")) {
      throw new Error("file_path must be a relative vault Markdown path");
    }
    if (!/\.md$/i.test(path)) throw new Error("file_path must end with .md");
    if (!/^(?:accounts\/(?:cards|banks|yield-pockets)|people|shops|dashboards)\/.+\.md$/i.test(path)) {
      throw new Error("file_path is outside the allowed Obsidian vault directories");
    }
    return path;
  }

export async function upsertObsidianMarkdownPage(settings, input, { fetchImpl = fetch } = {}) {
    const filePath = validateObsidianMarkdownPath(input?.file_path);
    const token = settings?.token;
    if (!token) throw new Error("FINANCE_GITHUB_TOKEN not configured");
    const repo = String(settings?.repo || "").trim();
    if (repo !== ALLOWED_GITHUB_REPO) throw new Error(repo ? "GITHUB_REPO is not the allowed Finance OS repository" : "GITHUB_REPO not configured");
    const branch = settings?.branch || DEFAULT_GITHUB_BRANCH;
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "finance-manage-ag-bridge",
      "X-GitHub-Data-Version": "2022-11-28",
    };
    const getResp = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    let existingSha = null;
    let existingContent = null;
    if (getResp.status === 200) {
      const existing = await getResp.json();
      existingSha = existing?.sha || null;
      if (typeof existing?.content === "string") {
        try {
          const bytes = atob(existing.content.replace(/\n/g, ""));
          existingContent = new TextDecoder().decode(Uint8Array.from(bytes, (char) => char.charCodeAt(0)));
        } catch { existingContent = null; }
      }
    } else if (getResp.status !== 404) {
      throw new Error(`GitHub GET ${getResp.status}`);
    }
    const preview = previewObsidianMarkdownUpsert({
      filePath,
      content: input?.content,
      commitMessage: input?.commit_message,
      existingSha,
      existingContent,
    });
    const nextContentHash = await sha256Hex(preview.preview.next_content);
    const binding = {
      existing_sha: existingSha,
      next_content_sha256: nextContentHash,
      commit_message: preview.commit_message,
    };
    if (input?.confirm !== true) return { ...preview, preview_binding: binding };
    if (input.preview_existing_sha !== existingSha
      || input.preview_content_sha256 !== nextContentHash
      || input.preview_commit_message !== preview.commit_message) {
      throw new Error("Obsidian preview changed; review a new preview before confirm");
    }
    const putBody = {
      message: preview.commit_message,
      content: encodeBase64Utf8(preview.preview.next_content),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    };
    const putResp = await fetchImpl(apiUrl, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(putBody),
      signal: AbortSignal.timeout(10000),
    });
    if (!putResp.ok) throw new Error(`GitHub PUT ${putResp.status}`);
    const created = await putResp.json();
    return {
      status: "committed",
      file_path: filePath,
      branch,
      commit_sha: created?.commit?.sha || null,
      html_url: created?.content?.html_url || null,
    };
}

export async function deleteObsidianNoteFromGitHub(settings, path, { fetchImpl = fetch } = {}) {
  if (!path) return { status: "skipped", reason: "not_applicable" };
  const token = settings?.token;
  if (!token) {
    return { status: "skipped", path, reason: "FINANCE_GITHUB_TOKEN not configured" };
  }
  const repo = String(settings?.repo || "").trim();
  if (repo !== ALLOWED_GITHUB_REPO) return { status: "error", path, error: repo ? "GITHUB_REPO is not the allowed Finance OS repository" : "GITHUB_REPO not configured" };
  const branch = settings?.branch || DEFAULT_GITHUB_BRANCH;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "finance-manage-ag-bridge",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  try {
    const getResp = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (getResp.status === 404) {
      return { status: "skipped", path, reason: "file_not_found" };
    }
    if (!getResp.ok) {
      return { status: "error", path, error: `GitHub GET ${getResp.status}` };
    }
    const existing = await getResp.json();
    const delResp = await fetchImpl(apiUrl, {
      method: "DELETE",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `chore(obsidian): remove ${path} via Finance MCP`,
        sha: existing.sha,
        branch,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!delResp.ok) {
      return { status: "error", path, error: `GitHub DELETE ${delResp.status}` };
    }
    const deleted = await delResp.json();
    return {
      status: "deleted",
      path,
      branch,
      commit_sha: deleted?.commit?.sha || null,
    };
  } catch (error) {
    return {
      status: "error",
      path,
      error: error?.name === "TimeoutError" || error?.name === "AbortError" ? "GitHub request timed out" : "GitHub request failed",
    };
  }
}
