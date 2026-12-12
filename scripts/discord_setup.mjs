#!/usr/bin/env node
/**
 * Register Finance OS Guild Slash Commands on Discord.
 * Reads DISCORD_APPLICATION_ID, DISCORD_GUILD_ID, and DISCORD_BOT_TOKEN from .env.local (or process.env).
 * NEVER prints or logs token values.
 *
 * Usage:
 *   node scripts/discord_setup.mjs
 *   node scripts/discord_setup.mjs --dry-run
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DISCORD_SLASH_COMMANDS, createDiscordClient } from "../bridges/cloudflare-worker/src/discord/client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function parseEnvFile(filePath) {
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
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return result;
}

function loadConfig() {
  const fileEnv = parseEnvFile(path.join(repoRoot, ".env.local"));
  const read = (name) => String(process.env[name] || fileEnv[name] || "").trim();
  return {
    applicationId: read("DISCORD_APPLICATION_ID"),
    guildId: read("DISCORD_GUILD_ID"),
    botToken: read("DISCORD_BOT_TOKEN"),
  };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const { applicationId, guildId, botToken } = loadConfig();

  if (dryRun) {
    console.log("Dry-run mode: Guild Slash Commands to register:");
    for (const cmd of DISCORD_SLASH_COMMANDS) {
      const opts = (cmd.options || []).map((o) => `${o.name}${o.required ? "*" : ""}`).join(", ");
      console.log(`  /${cmd.name} (${opts || "no options"}) — ${cmd.description}`);
    }
    console.log(`Config check: DISCORD_APPLICATION_ID=${applicationId ? "set" : "missing"}, DISCORD_GUILD_ID=${guildId ? "set" : "missing"}, DISCORD_BOT_TOKEN=${botToken ? "set" : "missing"}`);
    return;
  }

  const missing = [];
  if (!applicationId) missing.push("DISCORD_APPLICATION_ID");
  if (!guildId) missing.push("DISCORD_GUILD_ID");
  if (!botToken) missing.push("DISCORD_BOT_TOKEN");
  if (missing.length) {
    console.error(`Missing required env vars in .env.local or environment: ${missing.join(", ")}`);
    process.exit(1);
  }

  const client = createDiscordClient({
    config: {
      sensitiveValues: () => [botToken],
    },
  });

  const registered = await client.registerGuildCommands(null, {
    applicationId,
    guildId,
    botToken,
    commands: DISCORD_SLASH_COMMANDS,
  });

  const list = Array.isArray(registered) ? registered : [];
  console.log(`Registered ${list.length} Guild Slash Commands on guild ${guildId}:`);
  for (const cmd of list) {
    console.log(`  /${cmd.name} (id=${cmd.id})`);
  }
}

main().catch((err) => {
  console.error(`Discord setup failed: ${err?.publicMessage || err?.message || "Unknown error"}`);
  process.exit(1);
});
