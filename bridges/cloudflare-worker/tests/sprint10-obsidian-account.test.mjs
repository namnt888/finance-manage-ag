import assert from "node:assert/strict";
import { test } from "node:test";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";
import { callTool, loadWorker, TEST_TOKEN } from "./helpers/worker.mjs";
import { createFinanceCreateTools } from "../src/finance_create.mjs";
import { createFinanceAdmin } from "../src/finance/admin.mjs";
import { queryPrimary, executeSqlTransaction } from "../src/infrastructure/database/repository.mjs";

function fixture(t) {
  const db = createSchemaDatabase([`
    INSERT INTO accounts (id, name, type, account_number, receiver_name, is_active)
    VALUES ('bank-id', 'HDBank', 'bank', '0123 456', 'Nguyễn Văn A', 1),
           ('card-id', 'HDBank EzCard #Rei', 'credit_card', '0123-456', 'Nguyễn Văn A', 1),
           ('other-id', 'Other bank', 'bank', '0987-654', 'Trần Văn B', 1);
    INSERT INTO agent_aliases (alias, target_type, target_name)
    VALUES ('  the rei  ', 'account', 'HDBank EzCard #Rei');
  `]);
  t.after(() => db.close());
  return { db, env: { DB: createD1Binding(db), DB_BACKEND: "d1", BRIDGE_API_TOKEN: TEST_TOKEN } };
}

test("filtered snapshot resolves exact identities and rejects ambiguous selectors", async (t) => {
  const { db, env } = fixture(t);
  const worker = await loadWorker();
  const before = stateFingerprint(db);
  for (const [selector, expected] of [
    [" hdbank ", "bank-id"],
    ["HDBANK EZCARD #REI", "card-id"],
    ["card-id", "card-id"],
    ["THẺ REI", "card-id"],
    ["0987 654", "other-id"],
    ["tran van b", "other-id"],
  ]) {
    const snapshot = await callTool(worker, env, "get_finance_snapshot", { account_name: selector });
    assert.deepEqual(snapshot.balances.map((row) => row.account_id), [expected]);
    assert.ok(snapshot.cashback.every((row) => row.account_name === (expected === "card-id" ? "HDBank EzCard #Rei" : "Other bank")));
    if (expected === "bank-id") assert.equal(snapshot.cashback_status.length, 0);
  }
  for (const selector of ["0123 456", "nguyen van a", "hdb"]) {
    await assert.rejects(() => callTool(worker, env, "get_finance_snapshot", { account_name: selector }), /ambiguous/i);
  }
  const byId = await callTool(worker, env, "get_finance_snapshot", { account_id: "bank-id" });
  assert.deepEqual(byId.balances.map((row) => row.account_id), ["bank-id"]);
  await assert.rejects(() => callTool(worker, env, "get_finance_snapshot", {
    account_id: "bank-id", account_name: "HDBank EzCard #Rei",
  }), /do not identify the same account/);
  assert.equal(stateFingerprint(db), before);
});

test("account creation rejects duplicate names but allows account numbers reused by another bank", async (t) => {
  const { db, env } = fixture(t);
  const worker = await loadWorker();
  const preview = (args) => callTool(worker, env, "create_finance_account", args);
  await assert.rejects(() => preview({ name: "  HDBANK   EZCARD #REI ", type: "bank" }), /DUPLICATE_RESOURCE/);
  db.prepare("INSERT INTO accounts (id, name, type, account_number, receiver_name) VALUES (?, ?, ?, ?, ?)")
    .run("msb-mom", "MSB Mom", "bank", "0362790199", "NGUYEN THI THAO TRANG");
  const vpbankPreview = await preview({
    name: "Vpbank mom",
    type: "bank",
    account_number: "0362790199",
    receiver_name: "NGUYEN THI THAO TRANG",
  });
  assert.equal(vpbankPreview.status, "confirmation_required");
  const vpbank = await preview({
    name: "Vpbank mom",
    type: "bank",
    account_number: "0362790199",
    receiver_name: "NGUYEN THI THAO TRANG",
    confirm: true,
  });
  assert.equal(vpbank.status, "created");
  assert.equal(vpbank.record.name, "Vpbank mom");
  assert.equal(vpbank.record.account_number, "0362790199");
  await assert.rejects(() => preview({ name: " VPBANK MOM ", type: "bank", account_number: "another" }), /DUPLICATE_RESOURCE/);
  const result = await preview({
    name: "New card", type: "credit_card", account_number: "another-number",
    parent_name: "  HDBANK ", credit_limit: 100, billing_day: 1, payment_due_day: 2,
  });
  assert.equal(result.resolved.parent_id, "bank-id");
});

test("account creation atomically rejects a changed catalog including Unicode-equivalent concurrent creates", async (t) => {
    const { db, env } = fixture(t);
    let race = true;
    const service = createFinanceCreateTools({
      queryPrimary,
      assertPrimaryWritable: async () => {},
      config: { github: () => ({}) },
      executeSqlTransaction: async (targetEnv, statements) => {
        if (race) {
          race = false;
          db.prepare("INSERT INTO accounts (id, name, type) VALUES (?, ?, ?)")
            .run("concurrent-id", "Ngân Hàng Mới", "bank");
        }
        return executeSqlTransaction(targetEnv, statements);
      },
    });
    const args = { name: "Ngan Hang Moi", type: "bank", confirm: true };
    await assert.rejects(() => service.handlers.create_finance_account(env, args), /catalog changed/i);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE name = ?").get(args.name).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log").get().n, 0);
    await assert.rejects(() => service.handlers.create_finance_account(env, args), /DUPLICATE_RESOURCE/);
    const created = await service.handlers.create_finance_account(env, { name: "Unrelated bank", type: "bank", confirm: true });
    assert.equal(created.status, "created");
    assert.equal(db.prepare("SELECT name FROM accounts WHERE id = ?").get(created.id).name, "Unrelated bank");
});

test("account creation rejects same-count account-number changes before insert", async (t) => {
  const { db, env } = fixture(t);
  let race = true;
  const service = createFinanceCreateTools({
    queryPrimary,
    assertPrimaryWritable: async () => {},
    config: { github: () => ({}) },
    executeSqlTransaction: async (targetEnv, statements) => {
      if (race) {
        race = false;
        db.prepare("UPDATE accounts SET account_number = ? WHERE id = ?").run("777888", "bank-id");
      }
      return executeSqlTransaction(targetEnv, statements);
    },
  });
  const args = { name: "Separate bank", type: "bank", account_number: "７７７ ８８８", confirm: true };
  await assert.rejects(() => service.handlers.create_finance_account(env, args), /catalog changed/i);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE name = ?").get(args.name).n, 0);
  const created = await service.handlers.create_finance_account(env, args);
  assert.equal(created.status, "created");
  assert.equal(db.prepare("SELECT account_number FROM accounts WHERE id = ?").get(created.id).account_number, "７７７ ８８８");
});

test("account updates can link VPBank debit and card accounts to the VPBank bank account", async (t) => {
  const { db, env } = fixture(t);
  const worker = await loadWorker();
  const bank = await callTool(worker, env, "create_finance_account", {
    name: "Vpbank mom",
    type: "bank",
    account_number: "0362790199",
    receiver_name: "NGUYEN THI THAO TRANG",
    confirm: true,
  });
  db.exec(`
    INSERT INTO accounts (id, name, type) VALUES ('vpbank-debit-mom', 'Vpbank Debit Mom', 'bank');
    INSERT INTO accounts (id, name, type, credit_limit, billing_day, payment_due_day)
    VALUES ('vpbank-lady-mom', 'Vpbank Lady Mom', 'credit_card', 10000000, 1, 15);
  `);
  const admin = createFinanceAdmin({
    queryNeon: queryPrimary,
    clampLimit: (value, fallback) => value ?? fallback,
  });

  for (const accountId of ["vpbank-debit-mom", "vpbank-lady-mom"]) {
    const updated = await admin.updateAdminRecord(env, "account", {
      account_id: accountId,
      changes: { parent_id: bank.id },
      confirm: true,
      reason: "Link account to VPBank mom",
    });
    assert.equal(updated.status, "updated");
    assert.equal(updated.after.parent_id, bank.id);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE resource = 'account' AND action = 'update'").get().n, 2);
});

test("Obsidian MCP preview and confirm keep bindings and expose safe upstream failures", async (t) => {
  const { env } = fixture(t);
  const worker = await loadWorker();
  Object.assign(env, { FINANCE_GITHUB_TOKEN: "test-secret", GITHUB_REPO: "namnt888/finance-manage-ag", GITHUB_BRANCH: "fixture" });
  let puts = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init.headers["X-GitHub-Api-Version"], "2022-11-28");
    if (init.method === "GET") return Response.json({ sha: "old-sha", content: btoa("old") });
    puts++;
    return Response.json({ commit: { sha: "new-sha" } });
  });
  const call = (args) => callTool(worker, env, "finance_write", {
    operation: "upsert_obsidian_markdown_page", ...args,
  }, { path: "/mcp/write" });
  const input = { file_path: "dashboards/example.md", content: "# New" };
  const preview = await call({ confirm: false, arguments: input });
  assert.equal(preview.result.status, "confirmation_required");
  assert.equal(puts, 0);
  const binding = preview.result.preview_binding;
  const nested = await call({ arguments: { ...input, confirm: true, preview_existing_sha: binding.existing_sha,
    preview_content_sha256: binding.next_content_sha256, preview_commit_message: binding.commit_message } });
  assert.equal(nested.result.status, "confirmation_required");
  assert.equal(puts, 0);
  await assert.rejects(() => call({ confirm: true, arguments: { ...input, preview_existing_sha: "wrong",
    preview_content_sha256: binding.next_content_sha256, preview_commit_message: binding.commit_message } }), /preview changed/i);
  assert.equal(puts, 0);
  const committed = await call({ confirm: true, arguments: { ...input, preview_existing_sha: binding.existing_sha,
    preview_content_sha256: binding.next_content_sha256, preview_commit_message: binding.commit_message } });
  assert.equal(committed.result.commit_sha, "new-sha");
  assert.equal(puts, 1);
  await assert.rejects(() => call({ confirm: false, arguments: { ...input, file_path: "../secret.md" } }), /relative vault Markdown path/);
  delete env.FINANCE_GITHUB_TOKEN;
  await assert.rejects(() => call({ confirm: false, arguments: input }), /FINANCE_GITHUB_TOKEN not configured/);
});

test("Obsidian GitHub errors are actionable without leaking provider details", async (t) => {
  const { env } = fixture(t);
  const worker = await loadWorker();
  Object.assign(env, { FINANCE_GITHUB_TOKEN: "test-secret", GITHUB_REPO: "namnt888/finance-manage-ag" });
  t.mock.method(globalThis, "fetch", async () => new Response("test-secret", { status: 403 }));
  await assert.rejects(() => callTool(worker, env, "finance_write", {
    operation: "upsert_obsidian_markdown_page", confirm: false,
    arguments: { file_path: "dashboards/example.md", content: "# New" },
  }, { path: "/mcp/write" }), (error) => {
    assert.match(error.message, /GitHub GET 403/);
    assert.doesNotMatch(error.message, /test-secret|Internal server error/);
    return true;
  });
});

test("Obsidian new-file confirmation requires the preview's null SHA", async (t) => {
    const { env } = fixture(t);
    const worker = await loadWorker();
    Object.assign(env, { FINANCE_GITHUB_TOKEN: "test-secret", GITHUB_REPO: "namnt888/finance-manage-ag" });
    let puts = 0;
    t.mock.method(globalThis, "fetch", async (_url, init) => {
      if (init.method === "GET") return new Response(null, { status: 404 });
      puts++;
      assert.equal(Object.hasOwn(JSON.parse(init.body), "sha"), false);
      return Response.json({ commit: { sha: "new-sha" } });
    });
    const call = (confirm, args) => callTool(worker, env, "finance_write", {
      operation: "upsert_obsidian_markdown_page", confirm, arguments: args,
    }, { path: "/mcp/write" });
    const input = { file_path: "dashboards/new.md", content: "# New" };
    const preview = (await call(false, input)).result;
    assert.equal(preview.action, "create");
    assert.equal(preview.preview_binding.existing_sha, null);
    const binding = { preview_content_sha256: preview.preview_binding.next_content_sha256,
      preview_commit_message: preview.preview_binding.commit_message };
    await assert.rejects(() => call(true, { ...input, ...binding }), /preview changed/i);
    const confirmed = await call(true, { ...input, ...binding, preview_existing_sha: null });
    assert.equal(confirmed.result.status, "committed");
    assert.equal(puts, 1);
});
