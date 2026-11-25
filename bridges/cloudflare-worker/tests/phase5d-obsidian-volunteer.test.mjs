import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildObsidianNote,
  validateObsidianMarkdownPath,
  previewObsidianMarkdownUpsert,
  upsertObsidianMarkdownPage,
} from "../src/obsidian_sync.mjs";
import {
  deriveVolunteerCashback,
  isInstallmentTransaction,
  summarizeVolunteerCashback,
  VIB_INSTALLMENT_CARD_NAMES,
} from "../src/analytics/volunteer_cashback.mjs";
import { registryFingerprint, validateMcpToolRegistry } from "../src/mcp_contract.mjs";
import { createBaseBridgeTools } from "../src/mcp/registry.mjs";

test("Obsidian upsert validates allowlisted Markdown paths and preview is side-effect free", () => {
  assert.equal(validateObsidianMarkdownPath("accounts/cards/tpbank-jcb-cashback.md"), "accounts/cards/tpbank-jcb-cashback.md");
  for (const invalid of ["../secret.md", "/tmp/a.md", "README.md", "accounts/cards/a.txt"]) {
    assert.throws(() => validateObsidianMarkdownPath(invalid));
  }
  const preview = previewObsidianMarkdownUpsert({
    filePath: "dashboards/volunteer-cashback.md",
    content: "# Volunteer\n",
  });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.action, "create");
  assert.match(preview.commit_message, /dashboards\/volunteer-cashback\.md/);
});

test("Obsidian GitHub upsert previews existing SHA and commits only with confirm=true", async () => {
  let puts = 0;
  const fetchImpl = async (url, init = {}) => {
    if (init.method === "GET") {
      return Response.json({
        sha: "existing-sha",
        content: btoa("# Existing\n"),
      }, { status: 200 });
    }
    if (init.method === "PUT") {
      puts += 1;
      const body = JSON.parse(init.body);
      assert.equal(body.sha, "existing-sha");
      return Response.json({
        commit: { sha: "commit-sha" },
        content: { html_url: "https://github.com/namnt888/finance-manage-ag/blob/main/dashboards/volunteer-cashback.md" },
      }, { status: 200 });
    }
    throw new Error(`Unexpected GitHub request: ${url}`);
  };
  const settings = { token: "fixture", repo: "namnt888/finance-manage-ag", branch: "main" };
  const preview = await upsertObsidianMarkdownPage(settings, {
    file_path: "dashboards/volunteer-cashback.md",
    content: "# Updated\n",
  }, { fetchImpl });
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.action, "update");
  assert.equal(preview.preview.existing_sha, "existing-sha");
  assert.equal(preview.preview_binding.next_content_sha256.length, 64);
  assert.equal(puts, 0);
  const committed = await upsertObsidianMarkdownPage(settings, {
    file_path: "dashboards/volunteer-cashback.md",
    content: "# Updated\n",
    confirm: true,
    preview_existing_sha: preview.preview_binding.existing_sha,
    preview_content_sha256: preview.preview_binding.next_content_sha256,
    preview_commit_message: preview.preview_binding.commit_message,
  }, { fetchImpl });
  assert.equal(committed.status, "committed");
  assert.equal(committed.commit_sha, "commit-sha");
  assert.equal(puts, 1);
  await assert.rejects(() => upsertObsidianMarkdownPage(settings, {
    file_path: "dashboards/volunteer-cashback.md",
    content: "# Changed concurrently\n",
    confirm: true,
    preview_existing_sha: "existing-sha",
    preview_content_sha256: "wrong-binding",
    preview_commit_message: "wrong-message",
  }, { fetchImpl }), /preview changed/i);
  await assert.rejects(() => upsertObsidianMarkdownPage({
    token: "fixture",
    repo: "someone/other-repo",
    branch: "main",
  }, {
    file_path: "dashboards/volunteer-cashback.md",
    content: "# Test\n",
  }, { fetchImpl }), /allowed Finance OS repository/i);
});

test("Tpbank JCB card template is live-account shaped and has required limits", () => {
  const note = buildObsidianNote({
    resource: "account",
    parentAccountName: "TPBank",
    record: {
      id: "ddd67737-e332-4bec-8ed8-367ffc4c9299",
      name: "Tpbank Jcb Cashback",
      type: "credit_card",
      is_active: true,
      credit_limit: 30000000,
      annual_fee: 825000,
      billing_day: 1,
      payment_due_day: 15,
      cashback_type: "tiered",
      parent_id: "e3000000-0000-4000-a000-000000000003",
    },
  });
  assert.equal(note.path, "accounts/cards/tpbank-jcb-cashback.md");
  assert.match(note.content, /30\.000\.000 đ/);
  assert.match(note.content, /825\.000 đ\/năm/);
  assert.match(note.content, /6%/);
  assert.match(note.content, /0\.1%/);
  assert.match(note.content, /real cashback khi trả góp = `0 ₫`/);
});

test("only VIB installment cards earn real cashback; lent/share remains independent", () => {
  assert.deepEqual(VIB_INSTALLMENT_CARD_NAMES, [
    "Vib Max", "VIB Online 2in1", "VIB Online 2in1 - Mom", "VIB Super Card", "VIB Travel Elite",
  ]);
  for (const accountName of VIB_INSTALLMENT_CARD_NAMES) {
    const derived = deriveVolunteerCashback({
      account_name: accountName,
      subtype: "lent",
      notes: "góp 9m",
      amount: 31290000,
      shared_cashback: 625800,
      real_cashback_earned: 625800,
    });
    assert.equal(derived.real_cashback_earned, 625800);
  }
  const shinhan = deriveVolunteerCashback({
    account_name: "Shinhan Supreme",
    subtype: "lent",
    notes: "17 PM 256 blue acc Thảo, góp 9m shin",
    amount: 31290000,
    shared_cashback: 625800,
    real_cashback_earned: 625800,
  });
  assert.equal(isInstallmentTransaction({
    subtype: "lent",
    notes: "góp 9m",
  }), true);
  assert.equal(shinhan.real_cashback_earned, 0);
  assert.equal(shinhan.volunteer_cashback_cost, 625800);
  assert.equal(shinhan.is_volunteer_cashback, true);
  const vibNoAwardSupplied = deriveVolunteerCashback({
    account_name: "Vib Max",
    subtype: "lent",
    notes: "góp 12m",
    amount: 1000000,
    shared_cashback: 50000,
    real_cashback_earned: 0,
  });
  assert.equal(vibNoAwardSupplied.real_cashback_earned, 0);
  assert.equal(vibNoAwardSupplied.volunteer_cashback_cost, 50000);
});

test("Volunteer summary returns additive live-field names without mental arithmetic", () => {
  const summary = summarizeVolunteerCashback([
    { account_name: "Shinhan Supreme", amount: 31290000, subtype: "lent", notes: "góp 9m", shared_cashback: 625800, real_cashback_earned: 625800, savings_interest_offset: 100000 },
  ]);
  assert.equal(summary.total_principal_installment, 31290000);
  assert.equal(summary.total_shared_cashback, 625800);
  assert.equal(summary.total_real_cashback, 0);
  assert.equal(summary.total_volunteer_cashback_cost, 625800);
  assert.equal(summary.total_savings_interest_offset, 100000);
  assert.equal(summary.net_volunteer_balance, -525800);
});

test("MCP legacy registry gains one explicitly approved Obsidian tool", () => {
  const tools = createBaseBridgeTools();
  const report = validateMcpToolRegistry(tools);
  assert.equal(report.tool_count, 25);
  assert.equal(tools.length, 25);
  assert.equal(tools.find((tool) => tool.name === "upsert_obsidian_markdown_page")?.name, "upsert_obsidian_markdown_page");
  assert.match(registryFingerprint(tools), /^fnv1a-[0-9a-f]{8}$/);
});
