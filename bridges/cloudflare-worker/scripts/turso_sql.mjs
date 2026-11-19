#!/usr/bin/env node

import { createClient } from "@libsql/client";
import { translatePgToSqlite } from "../src/sql_compat.mjs";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input || "{}");
const url = process.env.TURSO_DATABASE_URL?.trim();
const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
if (!url || !authToken) throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required");

const { sql, params } = translatePgToSqlite(request.query || "", request.params || []);
const client = createClient({ url, authToken });
try {
  const result = await client.execute({ sql, args: params });
  console.log(JSON.stringify({ backend: "turso", rows: result.rows.map((row) => ({ ...row })) }));
} finally {
  client.close();
}
