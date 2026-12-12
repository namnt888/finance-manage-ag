import test from "node:test";
import assert from "node:assert/strict";

import { DISCORD_COLORS } from "../src/discord/embeds.mjs";
import { DISCORD_BUTTON_STYLES } from "../src/discord/client.mjs";
import {
  buildBatchTransferDiscordEmbed,
  buildRecurringReminderComponents,
  buildRecurringReminderEmbed,
  sendDiscordBatchTransferNotice,
  sendDiscordRecurringReminder,
} from "../src/discord/recurring.mjs";

const testConfig = {
  discordBotToken: (env) => String(env?.DISCORD_BOT_TOKEN || "").trim(),
  discordChannelRecurringId: (env) => String(env?.DISCORD_CHANNEL_RECURRING_ID || "").trim(),
  discordChannelAlertsId: (env) => String(env?.DISCORD_CHANNEL_ALERTS_ID || "").trim(),
  discordChannelBatchId: (env) => String(env?.DISCORD_CHANNEL_BATCH_ID || "").trim(),
  discordChannelTasksId: (env) => String(env?.DISCORD_CHANNEL_TASKS_ID || "").trim(),
};

test("buildRecurringReminderEmbed renders T-1 amber Salary reminder for Vcb Salad", () => {
  const embed = buildRecurringReminderEmbed({
    kind: "salary",
    title: "Nhận lương tháng 12",
    amount: 35000000,
    accountName: "Vcb Salad",
    accountImageUrl: "https://cdn.example.com/banks/vcb.png",
    dueDate: "2026-12-25",
    stage: "T-1",
    items: [
      { name: "Lương về Vcb Salad", amount: 35000000 },
      { name: "Trả thẻ VCB Visa Signature", amount: 8500000, note: "Auto-transfer" },
    ],
  });

  assert.equal(embed.color, DISCORD_COLORS.warning);
  assert.match(embed.title, /Nhận lương tháng 12/);
  assert.match(embed.title, /T-1/);
  assert.equal(embed.author.icon_url, "https://cdn.example.com/banks/vcb.png");
  assert.match(embed.author.name, /Vcb Salad/);
  assert.match(embed.footer.text, /#auto-recurring/);
  assert.match(embed.footer.text, /T-1/);

  const dueField = embed.fields.find((f) => f.name.includes("Ngày dự kiến"));
  assert.match(dueField.value, /2026-12-25/);

  const amountField = embed.fields.find((f) => f.name.includes("Số tiền"));
  assert.match(amountField.value, /35\.000\.000 ₫/);

  const accountField = embed.fields.find((f) => f.name.includes("Tài khoản"));
  assert.match(accountField.value, /Vcb Salad/);

  const itemsField = embed.fields.find((f) => f.name.includes("Chi tiết"));
  assert.match(itemsField.value, /Lương về Vcb Salad/);
  assert.match(itemsField.value, /8\.500\.000 ₫/);
});

test("buildRecurringReminderEmbed renders T-0 blue Services reminder and sums items", () => {
  const embed = buildRecurringReminderEmbed({
    kind: "services",
    accountName: "Vcb Digi",
    accountImageUrl: "http://insecure.example.com/vcb.png",
    dueDate: "2026-12-01",
    stage: "T-0",
    items: [
      { name: "YouTube Premium", amount: 149000 },
      { name: "Google One 2TB", amount: 225000 },
      { name: "iCloud+", amount: 59000 },
    ],
  });

  assert.equal(embed.color, DISCORD_COLORS.info);
  assert.match(embed.title, /YouTube \/ Google One \/ iCloud/);
  assert.match(embed.title, /T-0/);
  assert.equal(embed.author.icon_url, undefined);

  const amountField = embed.fields.find((f) => f.name.includes("Số tiền"));
  assert.match(amountField.value, /433\.000 ₫/);

  const itemsField = embed.fields.find((f) => f.name.includes("Chi tiết (3)"));
  assert.match(itemsField.value, /YouTube Premium/);
  assert.match(itemsField.value, /Google One 2TB/);
  assert.match(itemsField.value, /iCloud\+/);
});

test("buildRecurringReminderComponents builds Row 1 Run and Skip buttons", () => {
  const rows = buildRecurringReminderComponents("salary", "2026-12");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, 1);
  assert.equal(rows[0].components.length, 2);

  const [runBtn, skipBtn] = rows[0].components;
  assert.equal(runBtn.custom_id, "discord_rec_run:salary:2026-12");
  assert.equal(runBtn.label, "Tạo ngay");
  assert.deepEqual(runBtn.emoji, { name: "✅" });
  assert.equal(runBtn.style, DISCORD_BUTTON_STYLES.success);

  assert.equal(skipBtn.custom_id, "discord_rec_skip:salary:2026-12");
  assert.equal(skipBtn.label, "Bỏ qua");
  assert.deepEqual(skipBtn.emoji, { name: "⏭️" });
  assert.equal(skipBtn.style, DISCORD_BUTTON_STYLES.secondary);

  assert.deepEqual(buildRecurringReminderComponents("services", ""), []);
});

test("buildBatchTransferDiscordEmbed formats MBB/VIB/VPB summary, Sheet link, and status colors", () => {
  const mbb = buildBatchTransferDiscordEmbed({
    bank: "mbb",
    cycleMonth: "2026-12",
    totalAmount: 18450000,
    rowCount: 7,
    spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
    status: "synced",
  });

  assert.equal(mbb.color, DISCORD_COLORS.success);
  assert.match(mbb.title, /Batch Transfer MBB/);
  assert.match(mbb.title, /2026-12/);
  assert.equal(mbb.url, "https://docs.google.com/spreadsheets/d/abc123/edit");
  assert.match(mbb.footer.text, /#batch-transfer/);

  const amountField = mbb.fields.find((f) => f.name.includes("Tổng tiền"));
  assert.match(amountField.value, /18\.450\.000 ₫/);

  const rowField = mbb.fields.find((f) => f.name.includes("Số dòng"));
  assert.match(rowField.value, /7/);

  const sheetField = mbb.fields.find((f) => f.name.includes("Google Sheet"));
  assert.match(sheetField.value, /\[📄 Mở Google Sheet Batch\]\(https:\/\/docs\.google\.com\/spreadsheets\/d\/abc123\/edit\)/);

  const vibPending = buildBatchTransferDiscordEmbed({
    bank: "VIB",
    cycleMonth: "2026-12",
    totalAmount: 5000000,
    rowCount: 2,
    spreadsheetUrl: "https://script.google.com/macros/s/secret/exec",
    status: "pending",
  });
  assert.equal(vibPending.color, DISCORD_COLORS.warning);
  assert.equal(vibPending.url, undefined);
  assert.equal(vibPending.fields.find((f) => f.name.includes("Google Sheet")), undefined);

  const vpbFailed = buildBatchTransferDiscordEmbed({
    bank: "VPB",
    cycleMonth: "2026-12",
    totalAmount: 0,
    rowCount: 0,
    status: "failed",
  });
  assert.equal(vpbFailed.color, DISCORD_COLORS.danger);
  assert.match(vpbFailed.title, /VPB/);
});

test("sendDiscordRecurringReminder uses recurring channel, falls back to alerts, skips or swallows errors", async () => {
  const calls = [];
  const mockClient = {
    async sendChannelMessage(_env, channelId, body) {
      calls.push({ channelId, body });
      return { id: `msg-${calls.length}` };
    },
  };

  const primaryRes = await sendDiscordRecurringReminder(
    {
      DISCORD_BOT_TOKEN: "bot-tok",
      DISCORD_CHANNEL_RECURRING_ID: "chan-rec-1",
      DISCORD_CHANNEL_ALERTS_ID: "chan-alerts-1",
    },
    { discordClient: mockClient, config: testConfig },
    { kind: "salary", cycleKey: "2026-12", amount: 30000000, dueDate: "2026-12-25", stage: "T-1" },
  );
  assert.equal(primaryRes.status, "sent");
  assert.equal(primaryRes.channel_id, "chan-rec-1");
  assert.equal(primaryRes.fallback_used, false);
  assert.equal(calls[0].body.embeds.length, 1);
  assert.equal(calls[0].body.components[0].components[0].custom_id, "discord_rec_run:salary:2026-12");

  const fallbackRes = await sendDiscordRecurringReminder(
    {
      DISCORD_BOT_TOKEN: "bot-tok",
      DISCORD_CHANNEL_ALERTS_ID: "chan-alerts-1",
    },
    { discordClient: mockClient, config: testConfig },
    { kind: "services", cycleKey: "2026-12", dueDate: "2026-12-01", stage: "T-0", items: [{ name: "iCloud+", amount: 59000 }] },
  );
  assert.equal(fallbackRes.status, "sent");
  assert.equal(fallbackRes.channel_id, "chan-alerts-1");
  assert.equal(fallbackRes.fallback_used, true);

  const skippedNoChannel = await sendDiscordRecurringReminder(
    { DISCORD_BOT_TOKEN: "bot-tok" },
    { discordClient: mockClient, config: testConfig },
    { kind: "salary", cycleKey: "2026-12" },
  );
  assert.equal(skippedNoChannel.status, "skipped");

  const skippedNoToken = await sendDiscordRecurringReminder(
    { DISCORD_CHANNEL_RECURRING_ID: "chan-rec-1" },
    { discordClient: mockClient, config: testConfig },
    { kind: "salary", cycleKey: "2026-12" },
  );
  assert.equal(skippedNoToken.status, "skipped");

  const failingClient = {
    async sendChannelMessage() {
      throw new Error("Discord 503");
    },
  };
  const failedRes = await sendDiscordRecurringReminder(
    { DISCORD_BOT_TOKEN: "bot-tok", DISCORD_CHANNEL_RECURRING_ID: "chan-rec-1" },
    { discordClient: failingClient, config: testConfig },
    { kind: "salary", cycleKey: "2026-12" },
  );
  assert.equal(failedRes.status, "failed");
  assert.match(failedRes.error, /Discord 503/);
});

test("sendDiscordBatchTransferNotice uses batch channel, falls back to tasks, skips or swallows errors", async () => {
  const calls = [];
  const mockClient = {
    async sendChannelMessage(_env, channelId, body) {
      calls.push({ channelId, body });
      return { id: `batch-msg-${calls.length}` };
    },
  };

  const primaryRes = await sendDiscordBatchTransferNotice(
    {
      DISCORD_BOT_TOKEN: "bot-tok",
      DISCORD_CHANNEL_BATCH_ID: "chan-batch-1",
      DISCORD_CHANNEL_TASKS_ID: "chan-tasks-1",
    },
    { discordClient: mockClient, config: testConfig },
    {
      bank: "MBB",
      cycleMonth: "2026-12",
      totalAmount: 12000000,
      rowCount: 4,
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/mbb123/edit",
      status: "synced",
    },
  );
  assert.equal(primaryRes.status, "sent");
  assert.equal(primaryRes.channel_id, "chan-batch-1");
  assert.equal(primaryRes.fallback_used, false);
  assert.equal(calls[0].body.embeds.length, 1);

  const fallbackRes = await sendDiscordBatchTransferNotice(
    {
      DISCORD_BOT_TOKEN: "bot-tok",
      DISCORD_CHANNEL_TASKS_ID: "chan-tasks-1",
    },
    { discordClient: mockClient, config: testConfig },
    { bank: "VIB", cycleMonth: "2026-12", totalAmount: 9000000, rowCount: 3, status: "ready" },
  );
  assert.equal(fallbackRes.status, "sent");
  assert.equal(fallbackRes.channel_id, "chan-tasks-1");
  assert.equal(fallbackRes.fallback_used, true);

  const skippedNoChannel = await sendDiscordBatchTransferNotice(
    { DISCORD_BOT_TOKEN: "bot-tok" },
    { discordClient: mockClient, config: testConfig },
    { bank: "VPB", cycleMonth: "2026-12", totalAmount: 3000000, rowCount: 1 },
  );
  assert.equal(skippedNoChannel.status, "skipped");

  const failingClient = {
    async sendChannelMessage() {
      throw new Error("Discord timeout");
    },
  };
  const failedRes = await sendDiscordBatchTransferNotice(
    { DISCORD_BOT_TOKEN: "bot-tok", DISCORD_CHANNEL_BATCH_ID: "chan-batch-1" },
    { discordClient: failingClient, config: testConfig },
    { bank: "MBB", cycleMonth: "2026-12", totalAmount: 1000000, rowCount: 1 },
  );
  assert.equal(failedRes.status, "failed");
  assert.match(failedRes.error, /Discord timeout/);
});
