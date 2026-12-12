#!/usr/bin/env node
/**
 * Zero-dependency Discord Gateway Daemon (Node 22+/26 built-in WebSocket & fetch).
 * Watches #submit-txn for user messages containing image attachments and forwards
 * them to POST ${BRIDGE_BASE_URL}/api/discord/ingest-message so Draft Cards appear
 * automatically without typing /txn.
 *
 * Reads DISCORD_BOT_TOKEN, DISCORD_CHANNEL_TXN_ID, BRIDGE_BASE_URL, BRIDGE_API_TOKEN
 * from process.env or .env.local. NEVER prints or logs any token values.
 *
 * Usage:
 *   node scripts/discord_gateway_daemon.mjs
 *   node scripts/discord_gateway_daemon.mjs --dry-run
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

export const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
export const DISCORD_API_BASE = "https://discord.com/api/v10";
export const DEFAULT_BRIDGE_BASE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev";
export const CHROME_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// GUILDS (1 << 0) | GUILD_MESSAGES (1 << 9) | MESSAGE_CONTENT (1 << 15) = 33281
export const GATEWAY_INTENTS = (1 << 0) | (1 << 9) | (1 << 15);

const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
const REACTION_PENDING = "%E2%8F%B3"; // ⏳
const REACTION_SUCCESS = "%E2%9C%85"; // ✅
const REACTION_ERROR = "%E2%9A%A0%EF%B8%8F"; // ⚠️

const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

export function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return result;
}

export function loadConfig(env = process.env, envFilePath = path.join(repoRoot, ".env.local")) {
  const fileEnv = parseEnvFile(envFilePath);
  const read = (name) => String(env[name] ?? fileEnv[name] ?? "").trim();
  const rawBaseUrl = read("BRIDGE_BASE_URL") || read("BRIDGE_URL") || DEFAULT_BRIDGE_BASE_URL;
  return {
    botToken: read("DISCORD_BOT_TOKEN"),
    txnChannelId: read("DISCORD_CHANNEL_TXN_ID"),
    bridgeBaseUrl: rawBaseUrl.replace(/\/+$/, ""),
    bridgeApiToken: read("BRIDGE_API_TOKEN") || read("FINANCE_BRIDGE_TOKEN"),
  };
}

export function redactSecrets(input, secrets = []) {
  let out = String(input ?? "");
  for (const secret of secrets) {
    const s = String(secret || "").trim();
    if (s.length >= 6) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  return out;
}

export function isImageAttachment(attachment) {
  if (!attachment || typeof attachment !== "object") return false;
  const url = String(attachment.url || attachment.proxy_url || "").trim();
  if (!url) return false;
  const contentType = String(attachment.content_type || "").trim().toLowerCase();
  if (contentType.startsWith("image/")) return true;
  const filename = String(attachment.filename || "").trim();
  return IMAGE_EXT_RE.test(filename);
}

function inferAttachmentContentType(attachment) {
  if (!attachment || typeof attachment !== "object") return "";
  const raw = String(attachment.content_type || "").split(";")[0].trim().toLowerCase();
  if (raw.startsWith("image/")) return raw;
  const filename = String(attachment.filename || "").trim().toLowerCase();
  if (filename.endsWith(".png")) return "image/png";
  if (filename.endsWith(".jpg") || filename.endsWith(".jpeg")) return "image/jpeg";
  if (filename.endsWith(".webp")) return "image/webp";
  return "";
}

export function shouldIngestMessage(msg, txnChannelId) {
  if (!msg || typeof msg !== "object") return false;
  const targetChannel = String(txnChannelId || "").trim();
  if (!targetChannel) return false;
  if (String(msg.channel_id || "").trim() !== targetChannel) return false;
  if (msg.author?.bot) return false;

  const content = String(msg.content || "").trim();
  if (content.startsWith("/")) return false;

  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
  return attachments.some(isImageAttachment);
}

export function buildIngestPayload(msg) {
  const attachments = Array.isArray(msg?.attachments) ? msg.attachments : [];
  const imageAttachment = attachments.find(isImageAttachment) || null;
  return {
    channel_id: String(msg?.channel_id || "").trim(),
    message_id: String(msg?.id || "").trim(),
    author_id: String(msg?.author?.id || "").trim(),
    content: String(msg?.content || "").trim(),
    attachment_url: String(imageAttachment?.url || imageAttachment?.proxy_url || "").trim(),
    attachment_content_type: inferAttachmentContentType(imageAttachment),
  };
}

async function discordReaction(method, channelId, messageId, encodedEmoji, botToken, secrets) {
  const url = `${DISCORD_API_BASE}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/reactions/${encodedEmoji}/@me`;
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bot ${botToken}`,
        "User-Agent": "DiscordBot (https://finance-manage-ag.local, 1.0)",
      },
    });
    if (!res.ok && res.status !== 204) {
      console.warn(
        `[discord-daemon] reaction ${method} ${encodedEmoji} failed: HTTP ${res.status}`,
      );
    }
  } catch (err) {
    console.warn(
      `[discord-daemon] reaction ${method} ${encodedEmoji} error: ${redactSecrets(err?.message, secrets)}`,
    );
  }
}

async function handleMessageCreate(msg, config, secrets) {
  const startMs = Date.now();
  const channelId = String(msg.channel_id || "").trim();
  const messageId = String(msg.id || "").trim();
  const payload = buildIngestPayload(msg);

  await discordReaction("PUT", channelId, messageId, REACTION_PENDING, config.botToken, secrets);

  let ok = false;
  let status = 0;
  let errSummary = "";
  try {
    const res = await fetch(`${config.bridgeBaseUrl}/api/discord/ingest-message`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bridge-Token": config.bridgeApiToken,
        "User-Agent": CHROME_USER_AGENT,
      },
      body: JSON.stringify(payload),
    });
    status = res.status;
    ok = res.ok;
    if (!ok) {
      const bodyText = await res.text().catch(() => "");
      errSummary = redactSecrets(bodyText.slice(0, 160), secrets);
    }
  } catch (err) {
    errSummary = redactSecrets(err?.message || "network error", secrets);
  }

  await discordReaction("DELETE", channelId, messageId, REACTION_PENDING, config.botToken, secrets);
  await discordReaction(
    "PUT",
    channelId,
    messageId,
    ok ? REACTION_SUCCESS : REACTION_ERROR,
    config.botToken,
    secrets,
  );

  const latencyMs = Date.now() - startMs;
  if (ok) {
    console.log(
      `[discord-daemon] ingested msg=${messageId} status=${status} latency=${latencyMs}ms`,
    );
  } else {
    console.error(
      `[discord-daemon] ingest failed msg=${messageId} status=${status} latency=${latencyMs}ms detail=${errSummary}`,
    );
  }
}

function formatBotTag(user) {
  const username = String(user?.username || "unknown");
  const discriminator = String(user?.discriminator || "");
  if (discriminator && discriminator !== "0") {
    return `${username}#${discriminator}`;
  }
  return username;
}

export function startGatewayDaemon(config) {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("Built-in WebSocket not available; requires Node 22+.");
  }

  const secrets = [config.botToken, config.bridgeApiToken];
  let ws = null;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let lastSeq = null;
  let sessionId = null;
  let resumeGatewayUrl = null;
  let heartbeatAcked = true;
  let reconnectAttempt = 0;
  let stopping = false;

  function clearHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function sendJson(obj) {
    if (ws && ws.readyState === globalThis.WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  function sendHeartbeat() {
    if (!heartbeatAcked) {
      console.warn("[discord-daemon] heartbeat ACK missed; reconnecting...");
      clearHeartbeat();
      try {
        ws?.close(4000, "Heartbeat timeout");
      } catch {
        // ignore
      }
      return;
    }
    heartbeatAcked = false;
    sendJson({ op: 1, d: lastSeq });
  }

  function scheduleReconnect(reason) {
    if (stopping) return;
    clearHeartbeat();
    if (reconnectTimer) return;
    const baseDelay = Math.min(60_000, 1000 * 2 ** Math.min(reconnectAttempt, 6));
    const jitter = Math.floor(Math.random() * 500);
    const delayMs = baseDelay + jitter;
    reconnectAttempt += 1;
    console.log(`[discord-daemon] reconnecting in ${delayMs}ms (${reason})`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
  }

  function identifyOrResume() {
    if (sessionId && lastSeq !== null) {
      sendJson({
        op: 6,
        d: {
          token: config.botToken,
          session_id: sessionId,
          seq: lastSeq,
        },
      });
      return;
    }
    sendJson({
      op: 2,
      d: {
        token: config.botToken,
        intents: GATEWAY_INTENTS,
        properties: {
          os: process.platform,
          browser: "finance-manage-ag-daemon",
          device: "finance-manage-ag-daemon",
        },
      },
    });
  }

  function connect() {
    if (stopping) return;
    const targetUrl =
      sessionId && resumeGatewayUrl
        ? `${resumeGatewayUrl.replace(/\/+$/, "")}/?v=10&encoding=json`
        : DISCORD_GATEWAY_URL;

    ws = new globalThis.WebSocket(targetUrl);

    ws.addEventListener("message", (event) => {
      let payload;
      try {
        payload = JSON.parse(String(event.data));
      } catch {
        return;
      }

      const { op, t, s, d } = payload;
      if (typeof s === "number") {
        lastSeq = s;
      }

      if (op === 10) {
        // HELLO
        const intervalMs = Number(d?.heartbeat_interval) || 41_250;
        clearHeartbeat();
        heartbeatAcked = true;
        heartbeatTimer = setInterval(sendHeartbeat, intervalMs);
        identifyOrResume();
        return;
      }

      if (op === 1) {
        // Immediate heartbeat request
        sendJson({ op: 1, d: lastSeq });
        return;
      }

      if (op === 11) {
        // HEARTBEAT_ACK
        heartbeatAcked = true;
        return;
      }

      if (op === 7) {
        // RECONNECT
        console.log("[discord-daemon] OP 7 RECONNECT received");
        clearHeartbeat();
        try {
          ws?.close(4000, "Reconnect requested");
        } catch {
          // ignore
        }
        return;
      }

      if (op === 9) {
        // INVALID_SESSION
        const resumable = Boolean(d);
        console.warn(`[discord-daemon] OP 9 INVALID_SESSION (resumable=${resumable})`);
        if (!resumable) {
          sessionId = null;
          resumeGatewayUrl = null;
          lastSeq = null;
        }
        clearHeartbeat();
        try {
          ws?.close(4000, "Invalid session");
        } catch {
          // ignore
        }
        return;
      }

      if (op === 0) {
        // DISPATCH
        if (t === "READY") {
          reconnectAttempt = 0;
          sessionId = d?.session_id || null;
          resumeGatewayUrl = d?.resume_gateway_url || null;
          const botTag = formatBotTag(d?.user);
          console.log(`[discord-daemon] READY as ${botTag} watching #${config.txnChannelId}`);
          return;
        }
        if (t === "RESUMED") {
          reconnectAttempt = 0;
          console.log(`[discord-daemon] RESUMED watching #${config.txnChannelId}`);
          return;
        }
        if (t === "MESSAGE_CREATE") {
          if (shouldIngestMessage(d, config.txnChannelId)) {
            handleMessageCreate(d, config, secrets).catch((err) => {
              console.error(
                `[discord-daemon] unhandled message error: ${redactSecrets(err?.message, secrets)}`,
              );
            });
          }
        }
      }
    });

    ws.addEventListener("error", (event) => {
      const msg = redactSecrets(event?.message || "WebSocket error", secrets);
      console.error(`[discord-daemon] socket error: ${msg}`);
    });

    ws.addEventListener("close", (event) => {
      clearHeartbeat();
      const code = Number(event?.code || 0);
      if (stopping) return;

      if (FATAL_CLOSE_CODES.has(code)) {
        const hint =
          code === 4014
            ? " — enable 'Message Content Intent' in Discord Developer Portal > Bot > Privileged Gateway Intents"
            : "";
        console.error(`[discord-daemon] fatal gateway close code=${code}${hint}`);
        process.exit(1);
      }

      scheduleReconnect(`close code=${code}`);
    });
  }

  function stop() {
    stopping = true;
    clearHeartbeat();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    try {
      ws?.close(1000, "Daemon stopping");
    } catch {
      // ignore
    }
  }

  process.on("SIGINT", () => {
    console.log("[discord-daemon] SIGINT received, shutting down...");
    stop();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    console.log("[discord-daemon] SIGTERM received, shutting down...");
    stop();
    process.exit(0);
  });

  connect();
  return { stop };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const config = loadConfig();

  if (dryRun) {
    console.log("[discord-daemon] dry-run config check (zero secrets printed):");
    console.log(`  GATEWAY_INTENTS=${GATEWAY_INTENTS}`);
    console.log(`  DISCORD_BOT_TOKEN=${config.botToken ? "set" : "missing"}`);
    console.log(
      `  DISCORD_CHANNEL_TXN_ID=${config.txnChannelId ? config.txnChannelId : "missing"}`,
    );
    console.log(`  BRIDGE_BASE_URL=${config.bridgeBaseUrl || "missing"}`);
    console.log(`  BRIDGE_API_TOKEN=${config.bridgeApiToken ? "set" : "missing"}`);
    console.log(`  WebSocket=${typeof globalThis.WebSocket === "function" ? "available" : "missing"}`);
    return;
  }

  const missing = [];
  if (!config.botToken) missing.push("DISCORD_BOT_TOKEN");
  if (!config.txnChannelId) missing.push("DISCORD_CHANNEL_TXN_ID");
  if (!config.bridgeBaseUrl) missing.push("BRIDGE_BASE_URL");
  if (!config.bridgeApiToken) missing.push("BRIDGE_API_TOKEN");

  if (missing.length > 0) {
    console.error(
      `[discord-daemon] missing required env vars in .env.local or environment: ${missing.join(", ")}`,
    );
    process.exit(1);
  }

  startGatewayDaemon(config);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(`[discord-daemon] startup failed: ${err?.message || "Unknown error"}`);
    process.exit(1);
  });
}
