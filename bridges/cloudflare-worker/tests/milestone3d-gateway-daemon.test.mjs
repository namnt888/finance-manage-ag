import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import {
  GATEWAY_INTENTS,
  shouldIngestMessage,
  buildIngestPayload,
  redactSecrets,
} from "../../../scripts/discord_gateway_daemon.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const daemonPath = path.join(repoRoot, "scripts/discord_gateway_daemon.mjs");

const TXN_CHANNEL_ID = "1357924680123456789";

function makeMessage(overrides = {}) {
  return {
    id: "998877665544332211",
    channel_id: TXN_CHANNEL_ID,
    author: { id: "112233445566778899", username: "rei", bot: false },
    content: "Txn thẻ Max cho Lâm, back 8%",
    attachments: [
      {
        id: "att-1",
        filename: "receipt.jpg",
        content_type: "image/jpeg",
        url: "https://cdn.discordapp.com/attachments/1/2/receipt.jpg",
      },
    ],
    ...overrides,
  };
}

test("GATEWAY_INTENTS equals GUILDS | GUILD_MESSAGES | MESSAGE_CONTENT (33281)", () => {
  assert.equal(GATEWAY_INTENTS, (1 << 0) | (1 << 9) | (1 << 15));
  assert.equal(GATEWAY_INTENTS, 33281);
});

test("shouldIngestMessage accepts valid image message in txn channel", () => {
  assert.equal(shouldIngestMessage(makeMessage(), TXN_CHANNEL_ID), true);
  // Empty caption with image is also valid
  assert.equal(shouldIngestMessage(makeMessage({ content: "" }), TXN_CHANNEL_ID), true);
});

test("shouldIngestMessage accepts image by extension when content_type is missing", () => {
  for (const filename of ["bill.png", "photo.JPG", "slip.jpeg", "shot.WebP"]) {
    const msg = makeMessage({
      attachments: [
        {
          filename,
          url: `https://cdn.discordapp.com/attachments/1/2/${filename}`,
        },
      ],
    });
    assert.equal(shouldIngestMessage(msg, TXN_CHANNEL_ID), true, `expected ${filename} to pass`);
  }
});

test("shouldIngestMessage rejects wrong channel, bot authors, slash commands, and non-image messages", () => {
  assert.equal(shouldIngestMessage(makeMessage({ channel_id: "other-channel" }), TXN_CHANNEL_ID), false);
  assert.equal(
    shouldIngestMessage(makeMessage({ author: { id: "bot-1", bot: true } }), TXN_CHANNEL_ID),
    false,
  );
  assert.equal(shouldIngestMessage(makeMessage({ content: "/txn note: test" }), TXN_CHANNEL_ID), false);
  assert.equal(shouldIngestMessage(makeMessage({ content: "   /help" }), TXN_CHANNEL_ID), false);
  assert.equal(shouldIngestMessage(makeMessage({ attachments: [] }), TXN_CHANNEL_ID), false);
  assert.equal(
    shouldIngestMessage(
      makeMessage({
        attachments: [
          {
            filename: "statement.pdf",
            content_type: "application/pdf",
            url: "https://cdn.discordapp.com/attachments/1/2/statement.pdf",
          },
        ],
      }),
      TXN_CHANNEL_ID,
    ),
    false,
  );
  assert.equal(shouldIngestMessage(null, TXN_CHANNEL_ID), false);
  assert.equal(shouldIngestMessage(makeMessage(), ""), false);
});

test("buildIngestPayload extracts normalized payload and selects first image attachment", () => {
  const msg = makeMessage({
    content: "  Txn thẻ Max cho Lâm, back 8%  ",
    attachments: [
      {
        filename: "readme.txt",
        content_type: "text/plain",
        url: "https://cdn.discordapp.com/attachments/1/2/readme.txt",
      },
      {
        filename: "bill.png",
        content_type: "image/png; charset=utf-8",
        url: "https://cdn.discordapp.com/attachments/1/2/bill.png",
      },
    ],
  });

  assert.deepEqual(buildIngestPayload(msg), {
    channel_id: TXN_CHANNEL_ID,
    message_id: "998877665544332211",
    author_id: "112233445566778899",
    content: "Txn thẻ Max cho Lâm, back 8%",
    attachment_url: "https://cdn.discordapp.com/attachments/1/2/bill.png",
    attachment_content_type: "image/png",
  });
});

test("buildIngestPayload falls back to proxy_url and infers content type from extension", () => {
  const msg = makeMessage({
    attachments: [
      {
        filename: "photo.webp",
        proxy_url: "https://media.discordapp.net/attachments/1/2/photo.webp",
      },
    ],
  });

  const payload = buildIngestPayload(msg);
  assert.equal(payload.attachment_url, "https://media.discordapp.net/attachments/1/2/photo.webp");
  assert.equal(payload.attachment_content_type, "image/webp");
});

test("redactSecrets strips configured tokens from error strings", () => {
  const fakeBot = "FAKE_DISCORD_BOT_TOKEN_123456";
  const fakeBridge = "FAKE_BRIDGE_API_TOKEN_987654";
  const output = redactSecrets(
    `auth failed with ${fakeBot} and ${fakeBridge}`,
    [fakeBot, fakeBridge],
  );
  assert.equal(output.includes(fakeBot), false);
  assert.equal(output.includes(fakeBridge), false);
  assert.equal(output, "auth failed with [REDACTED] and [REDACTED]");
});

test("CLI --dry-run checks config without connecting and never prints tokens", () => {
  const fakeBotToken = "SUPER_SECRET_BOT_TOKEN_XYZ987";
  const fakeBridgeToken = "SUPER_SECRET_BRIDGE_TOKEN_ABC123";
  const stdout = execFileSync(process.execPath, [daemonPath, "--dry-run"], {
    encoding: "utf8",
    env: {
      ...process.env,
      DISCORD_BOT_TOKEN: fakeBotToken,
      DISCORD_CHANNEL_TXN_ID: TXN_CHANNEL_ID,
      BRIDGE_BASE_URL: "https://finance-manage-ag-bridge.namnt05.workers.dev/",
      BRIDGE_API_TOKEN: fakeBridgeToken,
    },
  });

  assert.match(stdout, /GATEWAY_INTENTS=33281/);
  assert.match(stdout, /DISCORD_BOT_TOKEN=set/);
  assert.match(stdout, new RegExp(`DISCORD_CHANNEL_TXN_ID=${TXN_CHANNEL_ID}`));
  assert.match(stdout, /BRIDGE_BASE_URL=https:\/\/finance-manage-ag-bridge\.namnt05\.workers\.dev/);
  assert.match(stdout, /BRIDGE_API_TOKEN=set/);
  assert.match(stdout, /WebSocket=available/);
  assert.equal(stdout.includes(fakeBotToken), false, "must never print DISCORD_BOT_TOKEN");
  assert.equal(stdout.includes(fakeBridgeToken), false, "must never print BRIDGE_API_TOKEN");
});
