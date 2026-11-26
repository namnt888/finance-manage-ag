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
import { createCashbackSummary } from "../src/analytics/cashback.mjs";
import { createHttpReads } from "../src/finance/http_reads.mjs";
import { queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { createD1Binding, createSchemaDatabase } from "./helpers/d1.mjs";

test("Obsidian upsert validates allowlisted Markdown paths and preview is side-effect free", () => {
  assert.equal(validateObsidianMarkdownPath("accounts/cards/tpbank-jcb-cashback.md"), "accounts/cards/tpbank-jcb-cashback.md");
  for (const invalid of [
    "../secret.md",
    "/tmp/a.md",
    "README.md",
    "accounts/cards/a.txt",
    "accounts/cards/./nested.md",
    "accounts//nested.md",
    "accounts/cards/%2e%2e/secret.md",
    "accounts/cards/a.md?ref=main",
    "accounts/cards/a.md#fragment",
    "accounts\\cards\\a.md",
  ]) {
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
  assert.match(note.content, /pending_verify/);
  assert.match(note.content, /chưa có đủ bằng chứng/i);
  assert.doesNotMatch(note.content, /\b(?:6|0\.1)%/);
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
    { account_name: "Vib Max", amount: 1000000, subtype: "INSTALLMENT", notes: null, cycle_tag: "2026-10", shared_cashback: 200, real_cashback_earned: 100, savings_interest_offset: 50 },
    { account_name: "VIB Online 2in1", amount: 2000000, subtype: "installment", notes: null, cycle_tag: "2026-11", shared_cashback: 300, real_cashback_earned: 150, savings_interest_offset: 25 },
    { account_name: "TPBank JCB", amount: 3000000, subtype: "installment", notes: null, cycle_tag: "2026-11", shared_cashback: 400, real_cashback_earned: 999, savings_interest_offset: 0 },
  ]);
  assert.equal(summary.total_principal_installment, 31290000);
  assert.equal(summary.total_shared_cashback, 626700);
  assert.equal(summary.total_real_cashback, 250);
  assert.equal(summary.total_volunteer_cashback_cost, 626450);
  assert.equal(summary.total_savings_interest_offset, 100075);
  assert.equal(summary.net_volunteer_balance, -526375);
  assert.equal(summary.detail[1].real_cashback_earned, 100);
  assert.equal(summary.detail[2].real_cashback_earned, 150);
  assert.equal(summary.detail[3].real_cashback_earned, 0);
  assert.equal(summary.detail[3].volunteer_cashback_cost, 400);
  const vib = deriveVolunteerCashback({
    account_name: "Vib Max", subtype: "lent", notes: "góp 9m",
    amount: 1000, shared_cashback: 200, real_cashback_earned: 100, savings_interest_offset: 50,
  });
  assert.equal(vib.volunteer_cashback_cost, 100);
  assert.equal(vib.net_volunteer_balance, -50);
  const surplus = deriveVolunteerCashback({
    account_name: "Vib Max", subtype: "lent", notes: "góp 9m",
    amount: 1000, shared_cashback: 200, real_cashback_earned: 300, savings_interest_offset: 50,
  });
  assert.equal(surplus.volunteer_cashback_cost, 0);
  assert.equal(surplus.net_volunteer_balance, 150);
  assert.equal(deriveVolunteerCashback({
    account_name: "Shinhan Supreme", subtype: "lent", notes: "regular expense",
    amount: 1000, shared_cashback: 200, real_cashback_earned: 100, savings_interest_offset: 0,
  }).real_cashback_earned, 100);
});

test("cashback summary attributes explicit real entries per transaction, card, and cycle", async () => {
  const db = createSchemaDatabase([`
    INSERT INTO accounts (id, name, type, is_active) VALUES
      ('vib', 'Vib Max', 'credit_card', 1),
      ('vib-2', 'VIB Online 2in1', 'credit_card', 1),
      ('shin', 'Shinhan Supreme', 'credit_card', 1);
    INSERT INTO cashback_cycles (id, account_id, cycle_tag, real_awarded) VALUES
      ('vib-cycle', 'vib', '2026-11', 100),
      ('vib-cycle-oct', 'vib', '2026-10', 50),
      ('vib-2-cycle-oct', 'vib-2', '2026-10', 25),
      ('shin-cycle', 'shin', '2026-11', 0);
    INSERT INTO transactions (id, account_id, amount, type, status, subtype, notes, occurred_at,
      persisted_cycle_tag, cashback_share_fixed)
    VALUES
      ('vib-1', 'vib', 1000, 'expense', 'posted', 'lent', 'góp 9m', '2026-11-02', '2026-11', 200),
      ('vib-2', 'vib', 2000, 'expense', 'posted', 'lent', 'góp 9m', '2026-11-03', '2026-11', 400),
      ('vib-oct-awarded', 'vib', 1500, 'expense', 'posted', 'installment', NULL, '2026-10-02', '2026-10', 100),
      ('vib-oct-unknown', 'vib', 500, 'expense', 'posted', 'installment', NULL, '2026-10-03', '2026-10', 20),
      ('vib-2-oct', 'vib-2', 2500, 'expense', 'posted', 'lent', 'góp 9m', '2026-10-04', '2026-10', 100),
      ('shin-1', 'shin', 1000, 'expense', 'posted', 'lent', 'góp 9m', '2026-11-04', '2026-11', 200),
      ('shin-2', 'shin', 500, 'expense', 'posted', 'installment', NULL, '2026-11-05', '2026-11', 50);
    INSERT INTO cashback_entries (id, transaction_id, account_id, mode, amount) VALUES
      ('entry-vib-1', 'vib-1', 'vib', 'real', 100),
      ('entry-vib-2', 'vib-2', 'vib', 'real', 200),
      ('entry-vib-oct', 'vib-oct-awarded', 'vib', 'real', 50),
      ('entry-vib-2-oct', 'vib-2-oct', 'vib-2', 'real', 25),
      ('entry-shin-1', 'shin-1', 'shin', 'real', 999);
  `]);
  const env = { DB_BACKEND: "d1", DB: createD1Binding(db) };
  const cashbackSummary = createCashbackSummary({
    queryNeon: queryPrimary,
    runtime: { activeDatabase: "d1" },
  });
  const summary = await cashbackSummary(env, { cycle_tag: "2026-11" });
  assert.equal(summary.data_completeness.status, "partial");
  assert.equal(summary.volunteer_detail.length, 4);
  assert.equal(summary.real_cashback_earned, 300);
  assert.equal(summary.volunteer_cashback_cost, 550);
  assert.equal(summary.total_real_awarded, 100);
  const shin = summary.volunteer_detail.find((row) => row.id === "shin-1");
  assert.equal(shin.real_cashback_earned, 0);
  assert.equal(shin.volunteer_cashback_cost, 200);
  assert.equal(summary.volunteer_detail.find((row) => row.id === "shin-2").real_cashback_earned, 0);
  assert.equal(summary.savings_interest_offset, null);
  assert.equal(summary.net_volunteer_balance, null);
  const filtered = await cashbackSummary(env, { cycle_tag: "2026-11", account_name: "Shinhan" });
  assert.deepEqual(filtered.volunteer_detail.map((row) => row.id), ["shin-2", "shin-1"]);
  assert.equal(filtered.volunteer_cashback_cost, 250);
  const secondCycle = await cashbackSummary(env, { cycle_tag: "2026-10", account_name: "VIB Online 2in1" });
  assert.deepEqual(secondCycle.volunteer_detail.map((row) => row.id), ["vib-2-oct"]);
  assert.equal(secondCycle.real_cashback_earned, 25);
  assert.equal(secondCycle.volunteer_cashback_cost, 75);
  const unknownAward = await cashbackSummary(env, { cycle_tag: "2026-10", account_name: "Vib Max" });
  assert.equal(unknownAward.real_cashback_earned, null);
  assert.equal(unknownAward.volunteer_cashback_cost, null);
});

test("non-VIB installment subtype without notes makes only its card-cycle estimate and cap unknown", async () => {
  const db = createSchemaDatabase([`
    INSERT INTO accounts (id, name, type, is_active) VALUES
      ('vib', 'VIB Online 2in1', 'credit_card', 1),
      ('shin', 'Shinhan Supreme', 'credit_card', 1);
    INSERT INTO cashback_cycles (id, account_id, cycle_tag, virtual_profit, cb_min_spend, cb_max_budget) VALUES
      ('vib-nov', 'vib', '2026-11', 500, 1000, 1000),
      ('vib-dec', 'vib', '2026-12', 550, 1000, 1100),
      ('shin-nov', 'shin', '2026-11', 600, 1000, 1200),
      ('shin-dec', 'shin', '2026-12', 700, 1000, 1300);
    INSERT INTO transactions (id, account_id, amount, type, status, subtype, notes, occurred_at, persisted_cycle_tag)
    VALUES
      ('vib-installment', 'vib', 1000, 'expense', 'posted', 'installment', NULL, '2026-11-02', '2026-11'),
      ('vib-installment-dec', 'vib', 1000, 'expense', 'posted', 'installment', NULL, '2026-12-02', '2026-12'),
      ('shin-installment-nov', 'shin', 1000, 'expense', 'posted', 'installment', NULL, '2026-11-03', '2026-11'),
      ('shin-installment-dec', 'shin', 1000, 'expense', 'posted', 'installment', NULL, '2026-12-03', '2026-12');
  `]);
  const env = { DB_BACKEND: "d1", DB: createD1Binding(db) };
  const cashbackSummary = createCashbackSummary({
    queryNeon: queryPrimary,
    runtime: { activeDatabase: "d1" },
  });
  for (const cycle of ["2026-11", "2026-12"]) {
    const summary = await cashbackSummary(env, { cycle_tag: cycle });
    const byKey = new Map(summary.breakdown.map((row) => [`${row.account_id}:${row.cycle_tag}`, row]));
    const vib = byKey.get(`vib:${cycle}`);
    assert.equal(vib.cashback_estimate_status, undefined);
    assert.equal(vib.remaining_cb_cap, cycle === "2026-11" ? 500 : 550);

    const shin = byKey.get(`shin:${cycle}`);
    assert.equal(shin.est_cashback, null);
    assert.equal(shin.remaining_cb_cap, null);
    assert.equal(shin.is_min_spend_met, null);
    assert.equal(shin.cashback_estimate_status, "unknown_ineligible_installments");
    assert.equal(shin.ineligible_installment_count, 1);
    assert.equal(summary.total_est_cashback, null);
    assert.equal(summary.by_cycle[0].est_cashback, null);
  }
});

test("Postgres cashback uses real entries and keeps query parameters aligned", async () => {
  const calls = [];
  const summary = await createCashbackSummary({
    queryNeon: async (_env, sql, params) => {
      calls.push({ sql, params });
      if (calls.length === 1) return [];
      return [{ id: "vib-1", account_name: "Vib Max", amount: 1000, subtype: "lent",
        notes: "góp 9m", shared_cashback: 200, real_awarded: 100 }];
    },
    getDbBackend: () => "postgres",
    runtime: { activeDatabase: "postgres" },
  })({}, { cycle_tag: "2026-11", account_name: "Vib" });
  assert.deepEqual(calls.map((call) => call.params), [
    ["2026-11", "%Vib%"], ["2026-11", "%Vib%"],
  ]);
  assert.match(calls[1].sql, /LOWER\(COALESCE\(mode,'virtual'\)\)='real'/);
  assert.equal(summary.volunteer_detail[0].real_cashback_earned, 100);
  assert.equal(summary.volunteer_cashback_cost, 100);
  assert.equal(summary.net_volunteer_balance, null);
});

test("HTTP snapshots do not attribute a cycle award to each transaction", async () => {
  const recent = ["first", "second"].map((id) => ({
    id, account_name: "Vib Max", amount: 1000, type: "expense", subtype: "lent",
    notes: "góp 9m", persisted_cycle_tag: "2026-11", cashback_share_fixed: 200,
  }));
  const reads = createHttpReads({
    queryNeon: async (_env, sql) => {
      if (sql.includes("WITH cb_entry")) return structuredClone(recent);
      if (sql.includes("v_card_cycle_cashback")) {
        return [{ account_name: "Vib Max", cycle_tag: "2026-11", real_awarded: 100 }];
      }
      if (sql.includes("FROM public.transactions t LEFT JOIN")) return structuredClone(recent);
      return [];
    },
    getDbBackend: () => "turso",
  });
  const full = await reads.getFullSnapshot({});
  assert.equal(full.volunteer.data_completeness, "partial");
  assert.equal(full.volunteer.total_real_cashback, null);
  assert.equal(full.volunteer.net_volunteer_balance, null);
  assert.equal(full.recent_txns[0].real_cashback_earned, null);
  const compact = await reads.getSnapshot({});
  assert.equal(compact.volunteer.data_completeness, "partial");
  assert.equal(compact.volunteer.total_real_cashback, null);
  assert.equal(compact.volunteer.net_volunteer_balance, null);
});

test("MCP legacy registry gains one explicitly approved Obsidian tool", () => {
  const tools = createBaseBridgeTools();
  const report = validateMcpToolRegistry(tools);
  assert.equal(report.tool_count, 25);
  assert.equal(tools.length, 25);
  assert.equal(tools.find((tool) => tool.name === "upsert_obsidian_markdown_page")?.name, "upsert_obsidian_markdown_page");
  assert.match(registryFingerprint(tools), /^fnv1a-[0-9a-f]{8}$/);
});
