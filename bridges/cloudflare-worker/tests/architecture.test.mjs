/**
 * Architecture guard for the Worker's module layout (PLAN §3 dependency direction, Phase 1 README dependency rules).
 * Static analysis of `import`/`export ... from` statements under src/: no cycles, layer allow-lists, nothing imports the
 * composition root, injected-dependency modules do not reach into infrastructure, and every extracted module carries the
 * Purpose/Owns/Dependencies/Invariants header.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

function listSources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return /\.(?:mjs|js)$/.test(entry.name) ? [full] : [];
  });
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function specifiersOf(source) {
  const text = stripComments(source);
  const found = new Set();
  for (const pattern of [
    /\b(?:import|export)\b[^;'"`]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  ]) {
    for (const match of text.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

const files = listSources(srcDir);
const rel = (file) => path.relative(srcDir, file).split(path.sep).join("/");
const graph = new Map();
const external = new Map();
for (const file of files) {
  const edges = [];
  const packages = [];
  for (const specifier of specifiersOf(fs.readFileSync(file, "utf8"))) {
    if (specifier.startsWith(".")) edges.push(rel(path.resolve(path.dirname(file), specifier)));
    else packages.push(specifier);
  }
  graph.set(rel(file), edges);
  external.set(rel(file), packages);
}

const inDir = (file, dir) => file.startsWith(`${dir}/`);

test("every relative import resolves to a source file", () => {
  const known = new Set(graph.keys());
  for (const [file, edges] of graph) {
    for (const edge of edges) assert.ok(known.has(edge), `${file} imports missing module ${edge}`);
  }
});

test("the import graph has no cycles", () => {
  const state = new Map();
  const stack = [];
  const visit = (node) => {
    if (state.get(node) === "done") return;
    if (state.get(node) === "visiting") assert.fail(`import cycle: ${[...stack.slice(stack.indexOf(node)), node].join(" -> ")}`);
    state.set(node, "visiting");
    stack.push(node);
    for (const next of graph.get(node) ?? []) visit(next);
    stack.pop();
    state.set(node, "done");
  };
  for (const node of graph.keys()) visit(node);
});

test("nothing imports the composition root", () => {
  for (const [file, edges] of graph) assert.ok(!edges.includes("index.js"), `${file} must not import index.js`);
});

test("core/* depends on nothing outside core/* and on no packages", () => {
  for (const [file, edges] of graph) {
    if (!inDir(file, "core")) continue;
    for (const edge of edges) assert.ok(inDir(edge, "core"), `${file} -> ${edge} violates the core dependency rule`);
    assert.deepEqual(external.get(file), [], `${file} must not import packages`);
  }
});

test("infrastructure/database/* may use core/*, sql_compat and sibling adapters only", () => {
  const allowedShared = new Set(["sql_compat.mjs"]);
  for (const [file, edges] of graph) {
    if (!inDir(file, "infrastructure/database")) continue;
    for (const edge of edges) {
      const ok = inDir(edge, "core") || inDir(edge, "infrastructure/database") || allowedShared.has(edge);
      assert.ok(ok, `${file} -> ${edge} violates the infrastructure dependency rule`);
    }
    const packages = external.get(file);
    if (file === "infrastructure/database/turso.mjs") assert.deepEqual(packages, ["@libsql/client/web"]);
    else assert.deepEqual(packages, [], `${file} must not import packages`);
  }
});

test("mcp/protocol.mjs depends only on core/* and the pure registry contract", () => {
  const edges = graph.get("mcp/protocol.mjs");
  assert.ok(edges, "mcp/protocol.mjs must exist");
  for (const edge of edges) assert.ok(inDir(edge, "core") || edge === "mcp_contract.mjs", `mcp/protocol.mjs -> ${edge}`);
  assert.deepEqual(external.get("mcp/protocol.mjs"), []);
  assert.deepEqual(graph.get("mcp_contract.mjs"), [], "mcp_contract.mjs must stay dependency-free");
});

test("dependency-injected feature modules never import infrastructure directly", () => {
  const injected = ["finance_create.mjs", "system_automation.mjs", "submission_pipeline.mjs", "telegram_balance.mjs",
    ...[...graph.keys()].filter((file) => inDir(file, "autopay") || inDir(file, "analytics"))];
  for (const file of injected) {
    for (const edge of graph.get(file) ?? []) assert.ok(!inDir(edge, "infrastructure"), `${file} must receive database access by injection, not import ${edge}`);
  }
});

test("transport modules use injected services, not ledger or infrastructure internals", () => {
  for (const [file, edges] of graph) {
    if (!inDir(file, "telegram") && !inDir(file, "http/routes")) continue;
    for (const edge of edges) {
      assert.ok(!inDir(edge, "ledger") && !inDir(edge, "infrastructure"), `${file} -> ${edge} must be injected`);
    }
  }
});

test("Auto-Pay modules depend only on core primitives, zod and Auto-Pay siblings", () => {
  const modules = [...graph.keys()].filter((file) => inDir(file, "autopay"));
  assert.deepEqual(modules.sort(), ["autopay/cron.mjs", "autopay/cycle_resolver.mjs", "autopay/cycle_service.mjs", "autopay/index.mjs",
    "autopay/payment_service.mjs", "autopay/schemas.mjs", "autopay/telegram.mjs"]);
  for (const file of modules) {
    for (const edge of graph.get(file)) assert.ok(inDir(edge, "core") || inDir(edge, "autopay"), `${file} -> ${edge}`);
    assert.deepEqual(external.get(file), file === "autopay/schemas.mjs" ? ["zod"] : [], `${file} packages`);
  }
  assert.ok(!fs.existsSync(path.join(srcDir, "autopay_cycle.mjs")) && !fs.existsSync(path.join(srcDir, "autopay_payment.mjs")));
});

test("analytics modules depend only on core primitives and analytics siblings, and read handlers never write", () => {
  const modules = [...graph.keys()].filter((file) => inDir(file, "analytics"));
  assert.deepEqual(modules.sort(), ["accounts", "audit", "cashback", "catalog", "categories", "common", "debts", "idempotency", "index",
    "monthly", "reconciliation", "statistics", "trends", "validation", "volunteer_cashback"].map((name) => `analytics/${name}.mjs`));
  for (const file of modules) {
    for (const edge of graph.get(file)) assert.ok(inDir(edge, "core") || inDir(edge, "analytics"), `${file} -> ${edge}`);
    assert.deepEqual(external.get(file), [], `${file} packages`);
    if (file === "analytics/idempotency.mjs") continue;
    const source = stripComments(fs.readFileSync(path.join(srcDir, file), "utf8"));
    assert.ok(!/\b(?:insert\s+(?:or\s+\w+\s+)?into|update\s+\S+\s+set|delete\s+from|replace\s+into|create\s+table|drop\s+table)\b/i.test(source),
      `${file} must stay read-only`);
  }
  assert.ok(!fs.existsSync(path.join(srcDir, "fullpower.mjs")));
});

test("transport and protocol modules do not own finance SQL", () => {
  const table = String.raw`(?:public\.)?["\x60\[]?(?:transactions|accounts|account_relationships|people|categories|shops|cashback_entries|cashback_rules|cashback_cycles|batch_items|batches|services|subscriptions|card_autopay_cycles|card_autopay_items|finance_idempotency|transaction_audit_log|admin_audit_log|reconciliation_checkpoints|deploy_configs|agent_aliases|v_(?:account|person|card|transactions)_[a-z_]*)\b`;
  const financeSql = new RegExp(String.raw`\b(?:(?:select|with)\b[\s\S]*?\b(?:from|join)\s+${table}|insert\b[\s\S]*?\binto\s+${table}|delete\s+from\s+${table}|update\s+${table}[\s\S]*?\bset\b)`, "i");
  const hasFinancialSql = (source) => [...source.matchAll(/(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1/g)]
    .some((match) => financeSql.test(match[0]));
  for (const file of files.map(rel)) {
    const autopayPresentation = ["autopay/telegram.mjs", "autopay/cron.mjs"].includes(file);
    if (!autopayPresentation && !["telegram", "http/routes", "mcp", "samsung"].some((dir) => inDir(file, dir))) continue;
    const source = stripComments(fs.readFileSync(path.join(srcDir, file), "utf8"));
    assert.ok(!hasFinancialSql(source), `${file} contains financial SQL`);
  }
  assert.ok(hasFinancialSql('const sql = `SELECT * FROM public.accounts`;'));
  assert.ok(hasFinancialSql('const sql = "UPDATE transactions SET amount=1";'));
  assert.ok(!hasFinancialSql('const description = "category name from public.categories";'));
});

test("all modules carry the Purpose/Owns/Dependencies/Invariants header", () => {
  for (const file of files.map(rel)) {
    const header = fs.readFileSync(path.join(srcDir, file), "utf8").slice(0, 2500);
    for (const label of ["Purpose:", "Owns:", "Dependencies:", "Invariants:"]) assert.ok(header.includes(label), `${file} header is missing "${label}"`);
  }
});

test("ledger modules may only import core primitives or ledger siblings", () => {
  assert.ok(graph.has("ledger/service.mjs"));
  for (const [file, edges] of graph) {
    if (!inDir(file, "ledger")) continue;
    for (const edge of edges) assert.ok(inDir(edge, "core") || inDir(edge, "ledger"), `${file} -> ${edge}`);
    assert.deepEqual(external.get(file), []);
  }
});

test("finance modules cannot import transport, ledger or infrastructure internals", () => {
  for (const [file, edges] of graph) {
    if (!inDir(file, "finance")) continue;
    for (const edge of edges) {
      assert.ok(!["http", "telegram", "ledger", "infrastructure"].some((dir) => inDir(edge, dir)),
        `${file} -> ${edge} must be injected`);
    }
  }
});

const directBindingRead = /\benv\s*(?:\?\.|\.)\s*[A-Za-z_$]|\benv\s*(?:\?\.)?\s*\[|\b(?:process|globalThis)\.env\b|\b(?:const|let|var)\s*\{[^}]*\}\s*=\s*env\b|\.\.\.\s*env\b/;

test("Worker bindings are read only in composition or infrastructure", () => {
  for (const file of files.map(rel)) {
    if (file === "index.js" || inDir(file, "infrastructure")) continue;
    const source = stripComments(fs.readFileSync(path.join(srcDir, file), "utf8"));
    assert.ok(!directBindingRead.test(source), `${file} reads Worker bindings directly`);
    assert.ok(!(graph.get(file) ?? []).includes("infrastructure/config.mjs"), `${file} must receive configuration by injection`);
  }
  for (const source of ["env.TOKEN", "env?.TOKEN", "env['TOKEN']", "env?.['TOKEN']", "process.env.TOKEN",
    "const { TOKEN } = env", "{ ...env }"]) assert.match(source, directBindingRead);
});

test("route and finance modules expose one public entry point", () => {
  for (const file of files.map(rel)) {
    if (!inDir(file, "http/routes") && !inDir(file, "finance")) continue;
    const source = stripComments(fs.readFileSync(path.join(srcDir, file), "utf8"));
    const exports = [...source.matchAll(/^\s*export\s+(?:async\s+)?(?:function|class|const|let|var|default)\b/gm)];
    assert.equal(exports.length, 1, `${file} must expose one public route/service entry`);
  }
});

test("module line budgets prevent new or growing oversized files", () => {
  // Finance Bridge owns this legacy exception: split finance reads.
  const legacyBudgets = new Map([
    ["finance/reads.mjs", 827],
  ]);
  for (const file of files.map(rel)) {
    const source = fs.readFileSync(path.join(srcDir, file), "utf8");
    const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
    const limit = legacyBudgets.get(file) ?? (file === "index.js" ? 299
      : ["telegram", "http", "mcp"].some((dir) => inDir(file, dir)) ? 600 : 800);
    assert.ok(lines <= limit, `${file} has ${lines} lines (limit ${limit})`);
  }
});
