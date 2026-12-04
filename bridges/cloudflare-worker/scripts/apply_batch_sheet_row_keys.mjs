import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client/web";

const MBB_COLUMNS = JSON.stringify([
  { col: "A", field: "spacer", header: "" },
  { col: "B", field: "index", header: "STT" },
  { col: "C", field: "bank_number", header: "Số tài khoản" },
  { col: "D", field: "receiver_name", header: "Tên người thụ hưởng" },
  { col: "E", field: "mapped_bank_name", header: "Ngân hàng thụ hưởng/Chi nhánh" },
  { col: "F", field: "amount", header: "Số tiền" },
  { col: "G", field: "note", header: "Nội dung chuyển khoản" },
]);
const VIB_COLUMNS = JSON.stringify([
  { col: "A", field: "index", header: "STT" },
  { col: "B", field: "receiver_name", header: "Tên người nhận" },
  { col: "C", field: "bank_number", header: "Số tài khoản nhận" },
  { col: "D", field: "amount", header: "Số tiền chuyển" },
  { col: "E", field: "note", header: "Nội dung giao dịch" },
  { col: "F", field: "mapped_bank_name", header: "Tên ngân hàng nhận" },
]);

export async function applyBatchSheetRowKeysMigration({ env = process.env, clientFactory = createClient, logger = console } = {}) {
  const url = String(env.TURSO_DATABASE_URL || "").trim();
  const authToken = String(env.TURSO_AUTH_TOKEN || "").trim();
  if (!url || !authToken) throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required");
  const client = clientFactory({ url, authToken });
  try {
    const table = await client.execute("PRAGMA table_info(batch_export_sheet_profiles)");
    const columns = table.rows.map((row) => row.name);
    if (!columns.includes("columns_json")) {
      await client.execute("ALTER TABLE batch_export_sheet_profiles ADD COLUMN columns_json TEXT");
    }
    await client.batch([
      { sql: "UPDATE batch_export_sheet_profiles SET columns_json = $1, updated_at = datetime('now') WHERE bank_type = 'MBB'", args: [MBB_COLUMNS] },
      { sql: "UPDATE batch_export_sheet_profiles SET columns_json = $1, updated_at = datetime('now') WHERE bank_type = 'VIB'", args: [VIB_COLUMNS] },
    ], "write");
    const config = await client.execute(
      "SELECT id, type, spreadsheet_url, config_json FROM deploy_configs WHERE type = 'batch_sync' ORDER BY updated_at DESC",
    );
    const result = await client.execute(
      "SELECT bank_type, sheet_name, data_start_row, columns_json FROM batch_export_sheet_profiles WHERE bank_type IN ('MBB','VIB') ORDER BY bank_type",
    );
    const profiles = result.rows.map((row) => ({
      bank_type: row.bank_type,
      sheet_name: row.sheet_name,
      data_start_row: row.data_start_row,
      columns: JSON.parse(String(row.columns_json || "[]")),
    }));
    logger.log(JSON.stringify({
      migration: "19_add_batch_sheet_row_keys",
      profiles,
      batch_sync_configs: config.rows.map((row) => ({
        id: row.id,
        type: row.type,
        spreadsheet_url: row.spreadsheet_url || null,
        configured_banks: (() => {
          try {
            const value = typeof row.config_json === "string" ? JSON.parse(row.config_json || "{}") : row.config_json;
            return Array.isArray(value?.banks) ? value.banks : [];
          } catch {
            return [];
          }
        })(),
      })),
    }, null, 2));
    return profiles;
  } finally {
    client.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  applyBatchSheetRowKeysMigration().catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}
