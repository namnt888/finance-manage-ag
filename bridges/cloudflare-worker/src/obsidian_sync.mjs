/** Purpose: Build and synchronize Obsidian resource notes; Owns: GitHub note create/delete outcomes.
 * Dependencies: Injected credentials and fetch; Invariants: no ledger SQL or raw upstream error bodies.
 */
const DEFAULT_GITHUB_REPO = "namnt888/finance-manage-ag";
const DEFAULT_GITHUB_BRANCH = "main";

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

function yamlStr(value) {
  return JSON.stringify(String(value ?? ""));
}

function yamlNullableStr(value) {
  if (value === null || value === undefined || value === "") return "null";
  return JSON.stringify(String(value));
}

export function buildObsidianNote({ resource, record, parentAccountName = null, repayAccountName = null }) {
  if (resource !== "account" && resource !== "person") {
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

  return null;
}

export async function syncObsidianNoteToGitHub(settings, note, { fetchImpl = fetch } = {}) {
  if (!note) return { status: "skipped", reason: "not_applicable" };
  const token = settings?.token;
  if (!token) {
    return { status: "skipped", path: note.path, reason: "FINANCE_GITHUB_TOKEN not configured" };
  }
  const repo = settings?.repo || DEFAULT_GITHUB_REPO;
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
        return {
          status: "skipped",
          path: note.path,
          reason: "file_already_exists",
          html_url: existing?.html_url || null,
        };
      }
      existingSha = existing?.sha;
    } else if (getResp.status !== 404) {
      return { status: "error", path: note.path, error: `GitHub GET ${getResp.status}` };
    }

    const putBody = {
      message: `chore(obsidian): add ${note.path} via Finance MCP`,
      content: encodeBase64Utf8(note.content),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    };
    const putResp = await fetchImpl(apiUrl, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(putBody),
      signal: AbortSignal.timeout(10000),
    });
    if (!putResp.ok) {
      return { status: "error", path: note.path, error: `GitHub PUT ${putResp.status}` };
    }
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

export async function deleteObsidianNoteFromGitHub(settings, path, { fetchImpl = fetch } = {}) {
  if (!path) return { status: "skipped", reason: "not_applicable" };
  const token = settings?.token;
  if (!token) {
    return { status: "skipped", path, reason: "FINANCE_GITHUB_TOKEN not configured" };
  }
  const repo = settings?.repo || DEFAULT_GITHUB_REPO;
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
