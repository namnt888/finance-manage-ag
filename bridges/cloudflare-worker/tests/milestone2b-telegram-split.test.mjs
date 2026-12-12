/**
 * Purpose: Verify Milestone 2B Telegram 3-DM-Bot token routing, /api/notify/local-task route and CLI notifier.
 * Owns: Unit tests for botRole fallback, handleNotifyLocalTask auth/delivery/redaction, and notify_task_done.py CLI.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runtimeConfig as config } from "../src/infrastructure/config.mjs";
import { createTelegramClient } from "../src/telegram/client.mjs";
import { createSettingsRoutes } from "../src/http/routes/settings.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("client.mjs: tgApi/sendTgText/editTgText default to TELEGRAM_BOT_TOKEN and route alerts/tasks roles", async () => {
  const urls = [];
  const client = createTelegramClient({
    fetch: async (url) => {
      urls.push(String(url));
      return { json: async () => ({ ok: true, result: { message_id: 42 } }) };
    },
    config,
  });

  const env = {
    TELEGRAM_BOT_TOKEN: "111:TXN_TOKEN",
    TELEGRAM_ALERTS_BOT_TOKEN: "222:ALERTS_TOKEN",
    TELEGRAM_TASKS_BOT_TOKEN: "333:TASKS_TOKEN",
  };

  await client.tgApi(env, "getMe", {});
  await client.sendTgText(env, "999", "txn hello");
  await client.sendTgText(env, "999", "alert hello", null, { botRole: "alerts" });
  await client.sendTgText(env, "999", "task hello", null, "tasks");
  await client.editTgText(env, "999", 42, "alert edited", null, { botRole: "alerts" });

  assert.equal(urls[0], "https://api.telegram.org/bot111:TXN_TOKEN/getMe");
  assert.equal(urls[1], "https://api.telegram.org/bot111:TXN_TOKEN/sendMessage");
  assert.equal(urls[2], "https://api.telegram.org/bot222:ALERTS_TOKEN/sendMessage");
  assert.equal(urls[3], "https://api.telegram.org/bot333:TASKS_TOKEN/sendMessage");
  assert.equal(urls[4], "https://api.telegram.org/bot222:ALERTS_TOKEN/editMessageText");
});

test("client.mjs: alerts/tasks roles automatically fall back to TELEGRAM_BOT_TOKEN when unset", async () => {
  const urls = [];
  const client = createTelegramClient({
    fetch: async (url) => {
      urls.push(String(url));
      return { json: async () => ({ ok: true, result: { message_id: 7 } }) };
    },
    config,
  });

  const env = { TELEGRAM_BOT_TOKEN: "111:FALLBACK_TXN_TOKEN" };

  assert.equal(await client.sendTgText(env, "999", "alert fallback", null, { botRole: "alerts" }), 7);
  assert.equal(await client.sendTgText(env, "999", "task fallback", null, { botRole: "tasks" }), 7);
  assert.equal(await client.editTgText(env, "999", null, "edit-as-send", null, { botRole: "tasks" }), 7);

  assert.deepEqual(urls, [
    "https://api.telegram.org/bot111:FALLBACK_TXN_TOKEN/sendMessage",
    "https://api.telegram.org/bot111:FALLBACK_TXN_TOKEN/sendMessage",
    "https://api.telegram.org/bot111:FALLBACK_TXN_TOKEN/sendMessage",
  ]);
});

test("client.mjs: editTgText fallback to sendMessage preserves botRole on edit failure", async () => {
  const calls = [];
  const client = createTelegramClient({
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).includes("/editMessageText")) {
        return { json: async () => ({ ok: false }) };
      }
      return { json: async () => ({ ok: true, result: { message_id: 88 } }) };
    },
    config,
  });

  const env = {
    TELEGRAM_BOT_TOKEN: "111:TXN_TOKEN",
    TELEGRAM_ALERTS_BOT_TOKEN: "222:ALERTS_TOKEN",
  };

  const msgId = await client.editTgText(env, "999", 10, "updated", null, { botRole: "alerts" });
  assert.equal(msgId, 88);
  assert.ok(calls.length >= 2);
  assert.ok(calls.every((u) => u.startsWith("https://api.telegram.org/bot222:ALERTS_TOKEN/")));
});

test("config.mjs: sensitiveValues redacts role bot tokens and Discord webhook URLs", () => {
  const env = {
    TELEGRAM_BOT_TOKEN: "111:TXN",
    TELEGRAM_ALERTS_BOT_TOKEN: "222:ALERTS",
    TELEGRAM_TASKS_BOT_TOKEN: "333:TASKS",
    DISCORD_TASKS_WEBHOOK_URL: "https://discord.com/api/webhooks/123/secret-hook",
  };
  const redacted = config.sensitiveValues(env);
  assert.ok(redacted.includes(env.TELEGRAM_ALERTS_BOT_TOKEN));
  assert.ok(redacted.includes(env.TELEGRAM_TASKS_BOT_TOKEN));
  assert.ok(redacted.includes(env.DISCORD_TASKS_WEBHOOK_URL));
});

test("handleNotifyLocalTask: enforces X-Bridge-Token and validates required title", async () => {
  const { handleNotifyLocalTask } = createSettingsRoutes({
    SYSTEM_AUTO: {},
    getRecentChatRows: async () => [],
    sendTgText: async () => 1,
    tgApi: async () => ({ ok: true }),
    config,
    fetch: async () => ({ ok: true, status: 204 }),
  });

  const env = { BRIDGE_API_TOKEN: "secret-bridge-token" };
  const cors = { "Access-Control-Allow-Origin": "*" };
  const url = new URL("https://example.workers.dev/api/notify/local-task");

  const unauthRes = await handleNotifyLocalTask(
    new Request(url, { method: "POST", body: JSON.stringify({ title: "Hi" }) }),
    env,
    url,
    cors,
  );
  assert.equal(unauthRes.status, 401);

  const missingTitleRes = await handleNotifyLocalTask(
    new Request(url, {
      method: "POST",
      headers: { "X-Bridge-Token": "secret-bridge-token", "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "Hermes" }),
    }),
    env,
    url,
    cors,
  );
  assert.equal(missingTitleRes.status, 400);
});

test("handleNotifyLocalTask: sends to Telegram Tasks Bot and Discord webhook without leaking secrets", async () => {
  const tgCalls = [];
  const discordCalls = [];

  const tgClient = createTelegramClient({
    fetch: async (url, init) => {
      tgCalls.push({ url: String(url), body: JSON.parse(init.body) });
      return { json: async () => ({ ok: true, result: { message_id: 505 } }) };
    },
    config,
  });

  const { handleNotifyLocalTask } = createSettingsRoutes({
    SYSTEM_AUTO: {},
    getRecentChatRows: async () => [],
    sendTgText: tgClient.sendTgText,
    tgApi: tgClient.tgApi,
    config,
    fetch: async (url, init) => {
      discordCalls.push({ url: String(url), body: JSON.parse(init.body) });
      return { ok: true, status: 204 };
    },
  });

  const webhookUrl = "https://discord.com/api/webhooks/999999/SUPER_SECRET_WEBHOOK_TOKEN";
  const env = {
    BRIDGE_API_TOKEN: "bridge-tok-123",
    TELEGRAM_CHAT_ID: "123456",
    TELEGRAM_BOT_TOKEN: "111:TXN_TOKEN",
    TELEGRAM_TASKS_BOT_TOKEN: "333:TASKS_TOKEN",
    DISCORD_TASKS_WEBHOOK_URL: webhookUrl,
  };
  const url = new URL("https://example.workers.dev/api/notify/local-task");
  const req = new Request(url, {
    method: "POST",
    headers: { "X-Bridge-Token": "bridge-tok-123", "Content-Type": "application/json" },
    body: JSON.stringify({
      agent: "Hermes",
      title: "Nightly VIB statement reconcile",
      status: "done",
      duration: "18s",
      detail: "Commit abc1234 · 0 diff",
    }),
  });

  const res = await handleNotifyLocalTask(req, env, url, {});
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes("SUPER_SECRET_WEBHOOK_TOKEN"), "response must never leak webhook secret");
  assert.ok(!text.includes("333:TASKS_TOKEN"), "response must never leak Telegram token");

  const json = JSON.parse(text);
  assert.equal(json.status, "sent");
  assert.equal(json.telegram.status, "sent");
  assert.equal(json.telegram.bot_role, "tasks");
  assert.equal(json.telegram.message_id, 505);
  assert.equal(json.discord.status, "sent");
  assert.equal(json.discord.http_status, 204);

  assert.equal(tgCalls.length, 1);
  assert.equal(tgCalls[0].url, "https://api.telegram.org/bot333:TASKS_TOKEN/sendMessage");
  assert.match(tgCalls[0].body.text, /\[Hermes\]/);
  assert.match(tgCalls[0].body.text, /Nightly VIB statement reconcile/);

  assert.equal(discordCalls.length, 1);
  assert.equal(discordCalls[0].url, webhookUrl);
  assert.equal(discordCalls[0].body.embeds[0].title, "✅ [Hermes] Nightly VIB statement reconcile");
  assert.equal(discordCalls[0].body.embeds[0].description, "Commit abc1234 · 0 diff");
});

test("handleNotifyLocalTask: skips unconfigured channels cleanly and respects channel filter", async () => {
  const { handleNotifyLocalTask } = createSettingsRoutes({
    SYSTEM_AUTO: {},
    getRecentChatRows: async () => [],
    sendTgText: async () => 1,
    tgApi: async () => ({ ok: true }),
    config,
    fetch: async () => ({ ok: true, status: 204 }),
  });

  const env = { BRIDGE_API_TOKEN: "tok" };
  const url = new URL("https://example.workers.dev/api/notify/local-task");
  const res = await handleNotifyLocalTask(
    new Request(url, {
      method: "POST",
      headers: { "X-Bridge-Token": "tok", "Content-Type": "application/json" },
      body: JSON.stringify({ title: "No channels configured", channels: ["discord"] }),
    }),
    env,
    url,
    {},
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "skipped");
  assert.equal(body.telegram.status, "skipped");
  assert.equal(body.discord.status, "skipped");
});

test("scripts/notify_task_done.py: CLI --help and --dry-run work without printing secrets", () => {
  const scriptPath = path.join(REPO_ROOT, "scripts", "notify_task_done.py");
  const helpOut = execFileSync("python3", [scriptPath, "--help"], { encoding: "utf8" });
  for (const flag of ["--agent", "--title", "--status", "--duration", "--detail"]) {
    assert.ok(helpOut.includes(flag), `missing CLI flag ${flag}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-task-test-"));
  const envFile = path.join(tmpDir, ".env.local");
  const fakeWebhook = "https://discord.com/api/webhooks/123456/DO_NOT_LEAK_THIS_SECRET";
  const fakeBridgeTok = "DO_NOT_LEAK_BRIDGE_TOKEN";
  fs.writeFileSync(
    envFile,
    `DISCORD_TASKS_WEBHOOK_URL="${fakeWebhook}"\nBRIDGE_API_TOKEN=${fakeBridgeTok}\n`,
    "utf8",
  );

  try {
    const out = execFileSync(
      "python3",
      [
        scriptPath,
        "--agent", "OpenCode",
        "--title", "Milestone 2B tests",
        "--status", "done",
        "--duration", "12s",
        "--detail", "All green",
        "--env-file", envFile,
        "--dry-run",
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH || "" } },
    );
    assert.ok(!out.includes("DO_NOT_LEAK_THIS_SECRET"), "dry-run output leaked webhook secret");
    assert.ok(!out.includes("DO_NOT_LEAK_BRIDGE_TOKEN"), "dry-run output leaked bridge token");
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dry_run, true);
    assert.equal(parsed.configured.discord_webhook, true);
    assert.equal(parsed.configured.bridge_token, true);
    assert.equal(parsed.discord_payload.embeds[0].title, "✅ [OpenCode] Milestone 2B tests");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
