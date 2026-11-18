#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

function parseEnvFile(filePath) {
  const env = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    env[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return env;
}

function sqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replace(/'/g, "''")}'`;
}

const sourceEnvPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(repoRoot, "../money-gemini/.env.local");
const sourceEnv = parseEnvFile(sourceEnvPath);
const supabaseUrl = (sourceEnv.SUPABASE_URL || sourceEnv.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const supabaseKey = sourceEnv.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(`Missing SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY in ${sourceEnvPath}`);
}

const headers = {
  apikey: supabaseKey,
  Authorization: `Bearer ${supabaseKey}`,
};

const [configResponse, peopleResponse] = await Promise.all([
  fetch(`${supabaseUrl}/rest/v1/deploy_configs?select=id,type,person_id,sheet_url,spreadsheet_url,updated_at&type=eq.people_sync`, { headers }),
  fetch(`${supabaseUrl}/rest/v1/people?select=id,sheet_show_bank_account,sheet_show_qr_image,sheet_receipt_info`, { headers }),
]);

if (!configResponse.ok || !peopleResponse.ok) {
  throw new Error(`Source metadata read failed: deploy_configs=${configResponse.status}, people=${peopleResponse.status}`);
}

const configs = await configResponse.json();
const people = (await peopleResponse.json()).filter((person) =>
  Boolean(
    person.sheet_receipt_info ||
    person.sheet_show_bank_account ||
    person.sheet_show_qr_image
  )
);

if (!Array.isArray(configs) || configs.length === 0) {
  throw new Error("No people_sync deploy_configs found in the source database");
}

const statements = [
  ...configs.map((config) =>
    `INSERT INTO deploy_configs (id, type, person_id, sheet_url, spreadsheet_url, updated_at)
     VALUES (${sqlValue(config.id)}, ${sqlValue(config.type)}, ${sqlValue(config.person_id)}, ${sqlValue(config.sheet_url)}, ${sqlValue(config.spreadsheet_url)}, ${sqlValue(config.updated_at)})
     ON CONFLICT(id) DO UPDATE SET
       type = excluded.type,
       person_id = excluded.person_id,
       sheet_url = excluded.sheet_url,
       spreadsheet_url = excluded.spreadsheet_url,
       updated_at = excluded.updated_at;`
  ),
  ...people.map((person) =>
    `UPDATE people
     SET sheet_show_bank_account = ${sqlValue(Boolean(person.sheet_show_bank_account))},
         sheet_show_qr_image = ${sqlValue(Boolean(person.sheet_show_qr_image))},
         sheet_receipt_info = ${sqlValue(person.sheet_receipt_info ? JSON.stringify(person.sheet_receipt_info) : null)}
     WHERE id = ${sqlValue(person.id)};`
  ),
];

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "finance-sheet-metadata-"));
const sqlPath = path.join(tempDir, "metadata.sql");

try {
  fs.writeFileSync(sqlPath, statements.join("\n"), { mode: 0o600 });
  const result = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", "finance-manage-ag-db", "--remote", "--file", sqlPath],
    {
      cwd: path.join(repoRoot, "bridges/cloudflare-worker"),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (result.status !== 0) {
    throw new Error(`D1 metadata migration failed (${result.status}): ${result.stderr.trim()}`);
  }
  console.log(`Migrated ${configs.length} deploy configs and ${people.length} people metadata rows without transaction changes.`);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
