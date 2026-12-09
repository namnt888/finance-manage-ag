-- Template: đăng ký deploy config cho batch_sync theo bank (Turso/D1).
-- KHÔNG chạy trực tiếp. Copy, điền giá trị thật, rồi chạy sau khi user duyệt.
-- Giá trị <...> lấy từ Apps Script (Project Settings → Script ID) và
-- Manage deployments → Web app URL (/macros/s/<DEPLOYMENT_ID>/exec).
--
-- Quy ước: 1 bank = 1 row deploy_configs(type='batch_sync'), KHÔNG sửa row có sẵn.

-- VPBank
INSERT INTO deploy_configs (id, type, sheet_url, spreadsheet_url, config_json, updated_at)
VALUES (
  '<uuid-v4-cho-row-vpb>',
  'batch_sync',
  'https://script.google.com/macros/s/<VPB_DEPLOYMENT_ID>/exec',
  'https://docs.google.com/spreadsheets/d/<VPB_SPREADSHEET_ID>/edit',
  '{"banks":["VPB"],"script_id":"<VPB_SCRIPT_ID>","deployment_id":"<VPB_DEPLOYMENT_ID>","min_gas_version":35,"features":["BATCH_SYNC","BATCH_PRUNE"],"sheet_tabs":{"VPB":"<TAB_NAME>"}}',
  datetime('now')
);

-- OCB (chuẩn bị sẵn, chưa điền)
INSERT INTO deploy_configs (id, type, sheet_url, spreadsheet_url, config_json, updated_at)
VALUES (
  '<uuid-v4-cho-row-ocb>',
  'batch_sync',
  'https://script.google.com/macros/s/<OCB_DEPLOYMENT_ID>/exec',
  'https://docs.google.com/spreadsheets/d/<OCB_SPREADSHEET_ID>/edit',
  '{"banks":["OCB"],"script_id":"<OCB_SCRIPT_ID>","deployment_id":"<OCB_DEPLOYMENT_ID>","min_gas_version":35,"features":["BATCH_SYNC","BATCH_PRUNE"],"sheet_tabs":{"OCB":"<TAB_NAME>"}}',
  datetime('now')
);
