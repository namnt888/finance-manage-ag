-- Phase 1 fixture data for in-process Telegram/MCP characterization tests (in-memory SQLite only).
-- Synthetic names and amounts; never mirrors live ledger values.
INSERT INTO categories (id, code, name, type, is_active) VALUES
 ('650df87e-4c0a-447a-b7a9-34d258862a51','uncategorized','Uncategorized','expense',1),
 ('ed446973-11f5-5274-b53d-63b05bebde4c','credit_pay','Credit Pay','income',1);

INSERT INTO accounts (id, name, type, initial_balance, is_active, credit_limit, billing_day, payment_due_day, account_number) VALUES
 ('f1000000-0000-4000-8000-000000000001','VIB','bank',5000000,1,0,NULL,NULL,'383874'),
 ('f1000000-0000-4000-8000-000000000002','VIB Online 2in1','credit_card',0,1,30000000,20,5,'383874'),
 ('f1000000-0000-4000-8000-000000000003','VIB Super Card','credit_card',0,1,20000000,20,5,'383874'),
 ('f1000000-0000-4000-8000-000000000004','VIB Travel Elite','credit_card',0,1,40000000,20,5,'383874'),
 ('f1000000-0000-4000-8000-000000000005','Vib Max','credit_card',0,1,50000000,20,5,'383874'),
 ('f1000000-0000-4000-8000-000000000006','Vcb Salad','bank',20000000,1,0,NULL,NULL,'9389191959'),
 ('f1000000-0000-4000-8000-000000000007','VCB Visa Signature','credit_card',0,1,150000000,20,15,'9389191959'),
 ('f1000000-0000-4000-8000-000000000008','TPBank','bank',4000000,1,0,NULL,NULL,'tpb-001');

INSERT INTO transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, created_at, persisted_cycle_tag, is_sync_sheet) VALUES
 ('e1000000-0000-4000-8000-000000000001',1250000,1250000,'expense','f1000000-0000-4000-8000-000000000002','650df87e-4c0a-447a-b7a9-34d258862a51','2026-11-20T12:00:00+07:00','fixture lunch','posted','2026-11-20 05:00:00','2026-11',0),
 ('e1000000-0000-4000-8000-000000000002',3000000,3000000,'income','f1000000-0000-4000-8000-000000000001','ed446973-11f5-5274-b53d-63b05bebde4c','2026-11-21T09:00:00+07:00','fixture payment','posted','2026-11-21 02:00:00','2026-11',0);
