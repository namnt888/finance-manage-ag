DELETE FROM admin_audit_log;
DELETE FROM transactions;
DELETE FROM cashback_cycles;
DELETE FROM cashback_rules;
DELETE FROM categories;
DELETE FROM accounts;

INSERT INTO categories (id, code, name, type, is_active) VALUES
 ('b1000000-0000-4000-8000-000000000001','balance_adjustment','Balance Adjustment','system',1),
 ('ed446973-11f5-5274-b53d-63b05bebde4c','credit_pay','Credit Pay','income',1),
 ('e2443534-cf57-4e0b-a8f7-d797af865094','internal_transfer','Internal Transfer','transfer',1),
 ('650df87e-4c0a-447a-b7a9-34d258862a51','uncategorized','Uncategorized','expense',1);

INSERT INTO accounts (id,name,type,initial_balance,is_active,credit_limit,billing_day,payment_due_day,account_number) VALUES
 ('a0000000-0000-4000-8000-000000000001','VIB mom','bank',100000,1,0,NULL,NULL,'383874'),
 ('a0000000-0000-4000-8000-000000000002','ACB Platinum','credit_card',0,1,1000000,24,19,'77176'),
 ('a0000000-0000-4000-8000-000000000003','Acb Platinum #mom','credit_card',0,1,500000,24,19,'121933299');

INSERT INTO transactions (id,amount,final_price,type,account_id,category_id,occurred_at,notes,status,persisted_cycle_tag,is_sync_sheet,not_calculate_balance) VALUES
 ('t0000000-0000-4000-8000-000000000001',20000,20000,'expense','a0000000-0000-4000-8000-000000000001','650df87e-4c0a-447a-b7a9-34d258862a51','2026-01-01T10:00:00+07:00','fixture opening flow','posted','2026-01',0,0),
 ('t0000000-0000-4000-8000-000000000002',100000,100000,'expense','a0000000-0000-4000-8000-000000000002','650df87e-4c0a-447a-b7a9-34d258862a51','2026-08-10T10:00:00+07:00','card spend exact','posted','2026-08',0,0),
 ('t0000000-0000-4000-8000-000000000003',5000,5000,'income','a0000000-0000-4000-8000-000000000002','ed446973-11f5-5274-b53d-63b05bebde4c','2026-08-22T10:00:00+07:00','credit pay exact','posted','2026-08',0,0),
 ('t0000000-0000-4000-8000-000000000004',100000,80000,'expense','a0000000-0000-4000-8000-000000000002','650df87e-4c0a-447a-b7a9-34d258862a51','2026-10-10T10:00:00+07:00','cashback mismatch','posted','2026-10',0,0),
 ('t0000000-0000-4000-8000-000000000005',5000,5000,'income','a0000000-0000-4000-8000-000000000003','e2443534-cf57-4e0b-a8f7-d797af865094','2026-08-22T06:59:00+07:00','misclassified card payment','posted','2026-08',0,0),
 ('t0000000-0000-4000-8000-000000000006',100,80,'expense','a0000000-0000-4000-8000-000000000003','650df87e-4c0a-447a-b7a9-34d258862a51','2026-11-29T10:00:00+07:00','future fixture','posted','2026-11',0,0);

INSERT INTO cashback_cycles (id,account_id,cycle_tag,spent_amount,virtual_profit,cb_min_spend,cb_max_budget) VALUES
 ('c0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002','2026-10',100000,0,0,10000),
 ('c0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000003','2026-08',0,0,0,10000);

DELETE FROM people;
DELETE FROM shops;
DELETE FROM agent_aliases;
INSERT INTO people (id, name, label, is_active) VALUES ('p0000000-0000-4000-8000-000000000001','Lam','Lam',1);
INSERT INTO shops (id, name, is_active) VALUES ('s0000000-0000-4000-8000-000000000001','Shopee',1);
INSERT INTO agent_aliases (alias, target_type, target_name, notes) VALUES ('acb', 'account', 'ACB Platinum', 'fixture');
UPDATE transactions SET person_id = 'p0000000-0000-4000-8000-000000000001', debt_cycle_tag = '2026-01' WHERE id = 't0000000-0000-4000-8000-000000000001';
UPDATE transactions SET shop_source = 'Shopee HCM' WHERE id = 't0000000-0000-4000-8000-000000000002';
DELETE FROM finance_idempotency;
DELETE FROM transaction_audit_log;
