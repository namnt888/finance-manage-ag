import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildAutopayAlertEmbed, sendDiscordAutopayAlert } from "../src/discord/alerts.mjs";
import { ASK_SLASH_COMMAND, handleDiscordAsk } from "../src/discord/ask.mjs";
import { DISCORD_SLASH_COMMANDS } from "../src/discord/client.mjs";
import { createDiscordInteractions } from "../src/discord/interactions.mjs";
import { DISCORD_COLORS } from "../src/discord/embeds.mjs";
import { createAutopayCron } from "../src/autopay/cron.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const NOTIFY_SCRIPT = path.join(REPO_ROOT, "scripts", "notify_task_done.py");

test("buildAutopayAlertEmbed renders author.icon_url, balances, shortfall, Batch Sheet link and status color", () => {
  const cycle = {
    cycle_id: "cyc-vib-2026-12",
    cycle_month: "2026-12",
    cluster_name: "VIB Cluster",
    due_date: "2026-12-05",
    status: "batch_ready",
    stage: "T-0",
    total_amount: 15000000,
    bank_own_balance: 10000000,
    bank_yield_balance: 6000000,
    bank_available_balance: 16000000,
    exact_shortfall: 5000000,
    rounded_shortfall: 5500000,
    bank_logo_url: "https://cdn.example.com/banks/vib.png",
    batch_sheet_url: "https://docs.google.com/spreadsheets/d/123456/edit",
    source_bank_name: "VIB Bank",
    cards: [
      { card_name: "Vib Max", has_statement: true, statement_amount: 10000000 },
      { card_name: "VIB Super Card", has_statement: true, statement_amount: 5000000 },
    ],
  };

  const embed = buildAutopayAlertEmbed(cycle, null);

  assert.equal(embed.color, DISCORD_COLORS.danger);
  assert.equal(embed.author.icon_url, "https://cdn.example.com/banks/vib.png");
  assert.match(embed.author.name, /VIB Bank/);
  assert.match(embed.title, /VIB Cluster/);
  assert.match(embed.title, /T-0/);
  assert.equal(embed.url, "https://docs.google.com/spreadsheets/d/123456/edit");

  const dueField = embed.fields.find((f) => f.name.includes("Hạn thanh toán"));
  assert.match(dueField.value, /2026-12-05/);

  const totalField = embed.fields.find((f) => f.name.includes("Tổng Batch"));
  assert.match(totalField.value, /15\.000\.000 ₫/);

  const bankField = embed.fields.find((f) => f.name.includes("VIB Bank"));
  assert.match(bankField.value, /10\.000\.000 ₫/);
  assert.match(bankField.value, /6\.000\.000 ₫/);

  const shortfallField = embed.fields.find((f) => f.name.includes("Cần bổ sung"));
  assert.match(shortfallField.value, /5\.000\.000 ₫/);
  assert.match(shortfallField.value, /5\.500\.000 ₫/);
  assert.match(shortfallField.value, /rút từ Hũ/i);

  const sheetField = embed.fields.find((f) => f.name.includes("Batch Sheet"));
  assert.match(sheetField.value, /\[📊 Mở Batch Sheet\]\(https:\/\/docs\.google\.com\/spreadsheets\/d\/123456\/edit\)/);
});

test("buildAutopayAlertEmbed uses warning color for T-1, success for funded_ready, and rejects unsafe URLs", () => {
  const t1Embed = buildAutopayAlertEmbed(
    {
      cluster_name: "VCB Cluster",
      due_date: "2026-12-15",
      status: "batch_ready",
      stage: "T-1",
      total_amount: 4000000,
      bank_logo_url: "http://insecure.example.com/logo.png",
      batch_sheet_url: "https://script.google.com/macros/s/abc/exec",
    },
    { account_name: "Vcb Salad", own_balance: 2000000, available_balance: 2000000 },
  );
  assert.equal(t1Embed.color, DISCORD_COLORS.warning);
  assert.equal(t1Embed.author.icon_url, undefined);
  assert.equal(t1Embed.url, undefined);
  assert.equal(t1Embed.fields.find((f) => f.name.includes("Batch Sheet")), undefined);

  const fundedEmbed = buildAutopayAlertEmbed(
    {
      cluster_name: "VPBank Cluster",
      due_date: "2026-12-20",
      status: "funded_ready",
      stage: "T-3",
      total_amount: 3000000,
    },
    5000000,
  );
  assert.equal(fundedEmbed.color, DISCORD_COLORS.success);
});

test("sendDiscordAutopayAlert skips when env missing, sends via discordClient, and swallows errors", async () => {
  const embed = buildAutopayAlertEmbed({ cluster_name: "VIB", due_date: "2026-12-05", total_amount: 1000000 }, 2000000);
  const testConfig = {
    discordBotToken: (env) => String(env?.DISCORD_BOT_TOKEN || "").trim(),
    discordChannelAlertsId: (env) => String(env?.DISCORD_CHANNEL_ALERTS_ID || "").trim(),
  };

  const skipNoChannel = await sendDiscordAutopayAlert({ DISCORD_BOT_TOKEN: "tok" }, null, embed, { config: testConfig });
  assert.equal(skipNoChannel.status, "skipped");

  const skipNoToken = await sendDiscordAutopayAlert({ DISCORD_CHANNEL_ALERTS_ID: "12345" }, null, embed, { config: testConfig });
  assert.equal(skipNoToken.status, "skipped");

  const sentCalls = [];
  const mockClient = {
    async sendChannelMessage(env, channelId, payload) {
      sentCalls.push({ channelId, payload });
      return { id: "msg-999" };
    },
  };
  const okRes = await sendDiscordAutopayAlert(
    { DISCORD_CHANNEL_ALERTS_ID: "987654", DISCORD_BOT_TOKEN: "bot-tok" },
    mockClient,
    embed,
    { config: testConfig },
  );
  assert.equal(okRes.status, "sent");
  assert.equal(okRes.message_id, "msg-999");
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].channelId, "987654");
  assert.equal(sentCalls[0].payload.embeds.length, 1);

  const failingClient = {
    async sendChannelMessage() {
      throw new Error("Discord 500 Internal Server Error");
    },
  };
  const failRes = await sendDiscordAutopayAlert(
    { DISCORD_CHANNEL_ALERTS_ID: "987654", DISCORD_BOT_TOKEN: "bot-tok" },
    failingClient,
    embed,
    { config: testConfig },
  );
  assert.equal(failRes.status, "failed");
  assert.match(failRes.error, /500/);
});

test("createAutopayCron mirrors T-3, T-1, T-0 to Discord without blocking Telegram and stays silent when unconfigured", async () => {
  const clustersByMonth = {
    "2026-12": [
      {
        cycle_id: "c-t3",
        cycle_month: "2026-12",
        cluster_name: "VPBank T3",
        due_date: "2026-12-08",
        status: "batch_ready",
        total_amount: 2000000,
        source_bank_name: "VPBank",
        bank_own_balance: 1500000,
        bank_yield_balance: 0,
        bank_available_balance: 1500000,
        exact_shortfall: 500000,
        rounded_shortfall: 1000000,
        cards: [{ card_name: "VPBank Diamond", has_statement: true, statement_amount: 2000000 }],
      },
      {
        cycle_id: "c-t1",
        cycle_month: "2026-12",
        cluster_name: "VIB T1",
        due_date: "2026-12-06",
        status: "batch_ready",
        total_amount: 5000000,
        source_bank_name: "VIB Bank",
        bank_own_balance: 5000000,
        bank_yield_balance: 0,
        bank_available_balance: 5000000,
        exact_shortfall: 0,
        rounded_shortfall: 0,
        cards: [{ card_name: "Vib Max", has_statement: true, statement_amount: 5000000 }],
      },
      {
        cycle_id: "c-t0",
        cycle_month: "2026-12",
        cluster_name: "VCB T0",
        due_date: "2026-12-05",
        status: "batch_ready",
        total_amount: 8000000,
        source_bank_name: "Vcb Salad",
        bank_own_balance: 3000000,
        bank_yield_balance: 0,
        bank_available_balance: 3000000,
        exact_shortfall: 5000000,
        rounded_shortfall: 5500000,
        cards: [{ card_name: "VCB Visa Signature", has_statement: true, statement_amount: 8000000 }],
      },
    ],
  };

  const makeHarness = ({ discordClient }) => {
    const tgSent = [];
    const stages = [];
    const cron = createAutopayCron({
      config: {
        telegramBotToken: (env) => env.TELEGRAM_BOT_TOKEN,
        telegramChatId: (env) => env.TELEGRAM_CHAT_ID,
        discordBotToken: (env) => String(env?.DISCORD_BOT_TOKEN || "").trim(),
        discordChannelAlertsId: (env) => String(env?.DISCORD_CHANNEL_ALERTS_ID || "").trim(),
      },
      queryPrimary: async () => [],
      assertPrimaryWritable: async () => {},
      sendTgText: async (_env, chatId, text) => {
        tgSent.push({ chatId, text });
      },
      resolver: {
        discoverCardClusters: async (_env, month) => clustersByMonth[month] || [],
      },
      cycles: {
        ensureAutopayTables: async () => {},
        ensureCycleRow: async () => {},
        recordNotifiedStage: async (_env, cycleId, stage) => {
          stages.push({ cycleId, stage });
        },
      },
      syncBatchSheet: async () => ({ status: "ok" }),
      notifyDiscordAlert: (env, cluster, sourceBalance, opts) =>
        sendDiscordAutopayAlert(env, discordClient, buildAutopayAlertEmbed(cluster, sourceBalance, opts), {
          config: {
            discordBotToken: (e) => String(e?.DISCORD_BOT_TOKEN || "").trim(),
            discordChannelAlertsId: (e) => String(e?.DISCORD_CHANNEL_ALERTS_ID || "").trim(),
          },
        }),
    });
    return { cron, tgSent, stages };
  };

  // 1) Configured Discord mirror: T-3, T-1, T-0 mirrored at 08h; T-0_17H at 17h
  const discordMessages = [];
  const h1 = makeHarness({
    discordClient: {
      async sendChannelMessage(_env, channelId, payload) {
        discordMessages.push({ channelId, embed: payload.embeds[0] });
        return { id: `m-${discordMessages.length}` };
      },
    },
  });
  const envWithDiscord = {
    TELEGRAM_BOT_TOKEN: "tg-tok",
    TELEGRAM_CHAT_ID: "111",
    DISCORD_CHANNEL_ALERTS_ID: "alerts-chan",
    DISCORD_BOT_TOKEN: "discord-tok",
  };
  const res08 = await h1.cron.runAutopayCron(envWithDiscord, { stage: "08h", now: new Date("2026-12-05T01:00:00Z") });
  assert.equal(res08.sent_count, 2); // Telegram: T-1 and T-0
  assert.equal(res08.discord_sent_count, 3); // Discord: T-3, T-1, T-0
  assert.deepEqual(res08.discord_alerts.map((a) => a.stage), ["T-3", "T-1", "T-0"]);
  assert.equal(discordMessages.length, 3);

  const res17 = await h1.cron.runAutopayCron(envWithDiscord, { stage: "17h", now: new Date("2026-12-05T10:00:00Z") });
  assert.equal(res17.sent_count, 1);
  assert.equal(res17.discord_sent_count, 1);
  assert.equal(res17.discord_alerts[0].stage, "T-0_17H");

  // 2) Discord error never blocks Telegram
  const h2 = makeHarness({
    discordClient: {
      async sendChannelMessage() {
        throw new Error("Discord outage");
      },
    },
  });
  const resFail = await h2.cron.runAutopayCron(envWithDiscord, { stage: "08h", now: new Date("2026-12-05T01:00:00Z") });
  assert.equal(resFail.status, "ok");
  assert.equal(resFail.sent_count, 2);
  assert.equal(h2.tgSent.length, 2);
  assert.equal(h2.stages.length, 2);
  assert.equal(resFail.discord_sent_count, 0);
  assert.equal(resFail.discord_alerts.every((a) => a.status === "failed"), true);

  // 3) Unconfigured Discord: exact legacy return shape, no discord_alerts key
  const h3 = makeHarness({ discordClient: null });
  const resLegacy = await h3.cron.runAutopayCron(
    { TELEGRAM_BOT_TOKEN: "tg-tok", TELEGRAM_CHAT_ID: "111" },
    { stage: "08h", now: new Date("2026-12-05T01:00:00Z") },
  );
  assert.deepEqual(Object.keys(resLegacy).sort(), ["sent", "sent_count", "stage", "status", "today"]);
  assert.equal(resLegacy.sent_count, 2);
});

test("ASK_SLASH_COMMAND exports valid schema", () => {
  assert.equal(ASK_SLASH_COMMAND.name, "ask");
  assert.match(ASK_SLASH_COMMAND.description, /Memory Turso/i);
  assert.equal(ASK_SLASH_COMMAND.options.length, 1);
  assert.equal(ASK_SLASH_COMMAND.options[0].name, "question");
  assert.equal(ASK_SLASH_COMMAND.options[0].type, 3);
  assert.equal(ASK_SLASH_COMMAND.options[0].required, true);
});

test("handleDiscordAsk loads Turso agent_memories + Live DB balances/debts and calls visionRouter text fallback", async () => {
  const capturedRouterCalls = [];
  const embed = await handleDiscordAsk(
    {
      queryPrimary: async (_env, sql) => {
        assert.match(sql, /FROM agent_memories/i);
        return [
          { scope: "global", key: "salary_day", content: "Lương về ngày 25 hàng tháng vào Vcb Salad", confidence: 1.0, updated_at: "2026-12-10T00:00:00Z" },
        ];
      },
      reads: {
        listAccountBalances: async () => [
          { account_name: "Vcb Salad", type: "bank", available_balance: 25000000 },
          { account_name: "Vib Max", type: "credit_card", available_balance: 80000000, utilized_debt: 12000000 },
        ],
        getOpenDebts: async () => [
          { person_name: "Lam", debt_cycle_tag: "2026-12", net_debt: 1500000 },
        ],
      },
      visionRouter: {
        callWithFallback: async (_env, req) => {
          capturedRouterCalls.push(req);
          return {
            provider: { name: "groq", model: "llama-3.3-70b" },
            latencyMs: 640,
            data: {
              choices: [
                { message: { content: "Số dư **Vcb Salad** hiện là **25.000.000 ₫**. Lương thường về ngày 25 hàng tháng." } },
              ],
            },
          };
        },
      },
      config: { sensitiveValues: () => [] },
    },
    {},
    "Số dư Vcb Salad và ngày nhận lương?",
  );

  assert.equal(capturedRouterCalls.length, 1);
  assert.equal(capturedRouterCalls[0].hasImage, false);
  const userMsg = capturedRouterCalls[0].messages.find((m) => m.role === "user").content;
  assert.match(userMsg, /Lương về ngày 25/);
  assert.match(userMsg, /Vcb Salad/);
  assert.match(userMsg, /Lam/);

  assert.equal(embed.color, DISCORD_COLORS.info);
  assert.match(embed.title, /Số dư Vcb Salad/);
  assert.match(embed.description, /25\.000\.000 ₫/);
  assert.match(embed.footer.text, /groq\/llama-3\.3-70b/);
  assert.match(embed.footer.text, /0\.6s/);
  assert.match(embed.footer.text, /Turso Memory: 1/);
});

test("handleDiscordAsk degrades gracefully on empty question, memory query error, and AI failure with secret redaction", async () => {
  const emptyEmbed = await handleDiscordAsk({}, {}, "   ");
  assert.equal(emptyEmbed.color, DISCORD_COLORS.warning);
  assert.match(emptyEmbed.description, /\/ask/);

  const errEmbed = await handleDiscordAsk(
    {
      queryPrimary: async () => {
        throw new Error("no such table: agent_memories");
      },
      reads: {
        listAccountBalances: async () => [],
        getOpenDebts: async () => [],
      },
      visionRouter: {
        callWithFallback: async () => {
          throw new Error("Upstream failed with key SECRET_TOKEN_123");
        },
      },
      config: {
        sensitiveValues: () => ["SECRET_TOKEN_123"],
      },
    },
    {},
    "Tình hình nợ tháng này?",
  );
  assert.equal(errEmbed.color, DISCORD_COLORS.danger);
  assert.doesNotMatch(errEmbed.description, /SECRET_TOKEN_123/);
  assert.match(errEmbed.footer.text, /Turso Memory: 0/);
});

test("scripts/notify_task_done.py supports status colors, --commit-url, and --channel-tag", () => {
  const runDry = (extraArgs) => {
    const out = execFileSync(
      "python3",
      [NOTIFY_SCRIPT, "--agent", "discord-alerts-agent", "--title", "Milestone 2D Pro", "--dry-run", ...extraArgs],
      { cwd: REPO_ROOT, encoding: "utf-8" },
    );
    return JSON.parse(out);
  };

  const okOut = runDry([
    "--status", "ok",
    "--commit-url", "https://github.com/owner/repo/commit/1a2b3c4d5e",
    "--channel-tag", "local-tasks",
  ]);
  const okEmbed = okOut.discord_payload.embeds[0];
  assert.equal(okEmbed.color, 0x22c55e);
  assert.equal(okEmbed.url, "https://github.com/owner/repo/commit/1a2b3c4d5e");
  assert.equal(okEmbed.footer.text, "#local-tasks");
  const commitField = okEmbed.fields.find((f) => f.name === "Commit");
  assert.match(commitField.value, /1a2b3c4/);
  assert.match(commitField.value, /https:\/\/github\.com\/owner\/repo\/commit\/1a2b3c4d5e/);
  const chanField = okEmbed.fields.find((f) => f.name === "Channel");
  assert.equal(chanField.value, "`#local-tasks`");
  assert.equal(okOut.bridge_payload.commit_url, "https://github.com/owner/repo/commit/1a2b3c4d5e");
  assert.equal(okOut.bridge_payload.channel_tag, "local-tasks");

  const successOut = runDry(["--status", "success"]);
  assert.equal(successOut.discord_payload.embeds[0].color, 0x22c55e);

  const failOut = runDry(["--status", "fail", "--channel-tag", "ci"]);
  assert.equal(failOut.discord_payload.embeds[0].color, 0xef4444);
  assert.equal(failOut.discord_payload.embeds[0].footer.text, "#ci");

  const errorOut = runDry(["--status", "error"]);
  assert.equal(errorOut.discord_payload.embeds[0].color, 0xef4444);

  const warnOut = runDry(["--status", "warn"]);
  assert.equal(warnOut.discord_payload.embeds[0].color, 0xf59e0b);
});

test("DISCORD_SLASH_COMMANDS includes /ask and interactions.mjs routes /ask with deferred response", async () => {
  const askCmd = DISCORD_SLASH_COMMANDS.find((cmd) => cmd.name === "ask");
  assert.ok(askCmd, "ASK_SLASH_COMMAND should be registered in DISCORD_SLASH_COMMANDS");
  assert.equal(askCmd.options[0].name, "question");

  const edited = [];
  const waitPromises = [];
  const handler = createDiscordInteractions({
    config: { discordPublicKey: () => "pk", sensitiveValues: () => [] },
    reads: { listAccountBalances: async () => [], getOpenDebts: async () => [] },
    queryPrimary: async () => [{ scope: "global", key: "pref", content: "Ưu tiên Vib Max" }],
    visionRouter: {
      async callWithFallback() {
        return { provider: "groq", latencyMs: 320, data: { choices: [{ message: { content: "Nên dùng Vib Max." } }] } };
      },
    },
    discordClient: {
      async editInteractionResponse(_env, appId, token, payload) {
        edited.push({ appId, token, payload });
      },
    },
    verifyRequest: async (req) => ({ valid: true, rawBody: await req.text() }),
  });

  const req = new Request("https://bridge.test/discord/interactions", {
    method: "POST",
    body: JSON.stringify({
      type: 2,
      application_id: "app-1",
      token: "tok-1",
      data: { name: "ask", options: [{ name: "question", value: "Quẹt thẻ nào?" }] },
    }),
  });
  const res = await handler(req, {}, { waitUntil: (p) => waitPromises.push(p) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.type, 5);
  await Promise.all(waitPromises);
  assert.equal(edited.length, 1);
  assert.match(edited[0].payload.embeds[0].description, /Vib Max/);
});
