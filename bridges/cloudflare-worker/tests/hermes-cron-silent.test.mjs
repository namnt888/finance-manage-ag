/**
 * Purpose: Guard the Hermes hand-over switch. AUTOPAY_CRON_TELEGRAM=off must silence scheduled
 * Telegram notifications without blocking cron execution, the webhook bot or the Bridge MCP.
 * Owns: config.telegramCronSendsEnabled parsing and the TELEGRAM_CRON_SILENT send gate.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";
import { createTelegramClient } from "../src/telegram/client.mjs";

test("telegramCronSendsEnabled: default on, accepts off/0/false/no", () => {
  assert.equal(config.telegramCronSendsEnabled({}), true);
  assert.equal(config.telegramCronSendsEnabled({ AUTOPAY_CRON_TELEGRAM: "on" }), true);
  assert.equal(config.telegramCronSendsEnabled({ AUTOPAY_CRON_TELEGRAM: "true" }), true);
  for (const value of ["off", "OFF", "0", "false", "no", " off "]) {
    assert.equal(config.telegramCronSendsEnabled({ AUTOPAY_CRON_TELEGRAM: value }), false, value);
  }
});

test("sendTgText: silent cron env skips the Telegram API entirely", async () => {
  let calls = 0;
  const client = createTelegramClient({
    fetch: async () => { calls += 1; return { json: async () => ({ ok: true }) }; },
    config: { ...config, telegramBotToken: () => "TEST_TOKEN" },
  });
  const env = { TELEGRAM_CRON_SILENT: "1" };
  assert.equal(await client.sendTgText(env, "123", "*hello*"), null);
  assert.equal(calls, 0);
});

test("sendTgText: webhook env still sends", async () => {
  let calls = 0;
  const client = createTelegramClient({
    fetch: async () => { calls += 1; return { json: async () => ({ ok: true, result: { message_id: 7 } }) }; },
    config: { ...config, telegramBotToken: () => "TEST_TOKEN" },
  });
  assert.equal(await client.sendTgText({}, "123", "hello"), 7);
  assert.equal(calls, 1);
});
