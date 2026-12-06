# Sprint 10 — CRUD contract inventory

This is a **source/schema inventory**, not evidence that every operation has been exercised against production. The SQLite schema was enumerated from an isolated test database built by `tests/helpers/d1.mjs`. Actual Turso/D1 deployment and legacy Postgres schema can differ; inspect migrations and deployment before using this as an operational checklist. Raw SQL is not an MCP CRUD capability.

`C/U/D` below describe public guarded commands, not unrestricted SQL. Writes require `confirm=true`; `confirm=false` is a preview only where the relevant command provides one. Internal scheduler, projection, session, migration and trigger writes are not general-purpose CRUD. Read access is also operation-specific: a listed column is not necessarily exposed by an MCP read.

## Tables with public mutation operations

| Table | C/R/U/D and restrictions | Columns not generally editable |
|---|---|---|
| `accounts` | Guarded create, account/context read, allowlisted admin update, guarded delete subject to dependencies. | `id`, `created_at` are generated; `initial_balance` is not updateable (opening changes use a ledger adjustment); `last_salary_amount`, `initial_quantity`, `initial_unit`, `sheet_full_img` are not in the admin update allowlist. Creation accepts `initial_balance`; it is not permission to overwrite an existing balance. |
| `people` | Guarded create, context/admin read, allowlisted admin update; no general delete. | `id`, `created_at` generated. |
| `categories` | Guarded create and context read; no general update/delete command. | Updates to `id`, `code`, `name`, `type`, `parent_id`, `is_active`, `created_at`, `image_url`, `mcc` are unsupported. |
| `shops` | Guarded create and context read; no general update/delete command. | Updates to `id`, `name`, `is_active`, `created_at`, `image_url` are unsupported. |
| `cashback_rules` | Guarded create, admin read and allowlisted update; no general delete. | `id`, `created_at` generated. |
| `deploy_configs` | Admin read and allowlisted update; no general create/delete command. | `id`, `updated_at` generated/system-managed. |
| `transactions` | Guarded submit/read/update/delete, including batch; exact UUID, linked-group and reconciliation guards apply. | `id`, `raw_input`, `status`, `created_at`, `recon`, `recon_status`, `reconciled_at`, `reconciled_by`, `recon_checkpoint_id`, `not_calculate_balance`, `cancelled_at`, `idempotency_key`, `confirmed_paid_at` are not arbitrary update fields. `category_id`, `account_id`, `person_id`, `shop_id`, `from_account_id` use supported resolvers/fields, not unrestricted SQL. `settlement_stage`/`settlement_ref` require a separate eligible Credit Pay review. |
| `card_autopay_cycles` | Read and domain-specific upsert/funding/settlement; no general row CRUD. | `id`, `cycle_month`, `cluster_key`, `cluster_name`, `source_bank_id`, `payment_due_day`, `due_date`, `status`, `total_amount`, `funded_confirmed_at`, `completed_at`, `last_notified_stage`, `export_bank`, `archived_at`, `archive_note`, `notes`, `created_at`, `updated_at` are controlled by the domain operations, not arbitrary field updates. |
| `card_autopay_items` | Read and domain-specific batch/settlement operations; no general row CRUD. | `id`, `cycle_id`, `card_account_id`, `statement_amount`, `status`, `bank_out_txn_id`, `card_in_txn_id`, `settlement_source`, `settled_amount`, `settled_at`, `settlement_note`, `reference_txn_id`, `archived_at`, `created_at` are domain-controlled; historical paid receipts must not be deleted to resync. |
| `agent_aliases` | Dedicated learned-alias operation and internal lookup; no arbitrary row CRUD. | `alias`, `target_type`, `target_name`, `notes`, `updated_at` are governed by the alias operation. |
| `reconciliation_checkpoints` | Dedicated preview/confirmed sealing and checkpoint reads; no general edit/delete. | `id`, `account_id`, `cluster_key`, `checkpoint_at`, `anchor_txn_id`, `verified_available_balance`, `verified_utilized_debt`, `verified_own_balance`, `reconciled_by`, `is_locked`, `notes`, `created_at` are controlled by reconciliation. |

The admin update allowlists are defined in `src/finance/admin.mjs`; creation schemas are in `src/finance_create.mjs`; transaction masks are in `src/mcp/registry.mjs` and `src/ledger/update.mjs`. The single and batch transaction paths are distinct and must both be tested.

## Tables without general public CRUD

The following columns are not exposed for arbitrary create/update/delete. Some are exposed through a filtered read, used internally, or created by migration. The absence of a general endpoint is intentional where noted, not evidence that the underlying SQLite database cannot be changed.

| Table | Columns | Reason / supported access |
|---|---|---|
| `account_relationships` | `id`, `account_id`, `related_account_id`, `relation_type`, `label`, `created_at` | Relationship model/internal reads; no general admin mutation. |
| `cashback_cycles` | `id`, `account_id`, `cycle_tag`, `spent_amount`, `virtual_profit`, `real_awarded`, `status`, `cb_min_spend`, `cb_max_budget` | Cycle aggregates; derived/accounting integrity. |
| `cashback_entries` | `id`, `transaction_id`, `account_id`, `amount`, `created_at`, `mode` | Attribution/evidence records; not arbitrary ledger CRUD. Unknown evidence remains unknown. |
| `services` | `id`, `name`, `code`, `price_per_cycle`, `total_slots`, `is_active`, `account_id`, `created_at` | Domain service/automation data; no general admin CRUD. |
| `subscriptions` | `id`, `service_id`, `person_id`, `account_id`, `slot_number`, `next_due`, `prepaid_until`, `is_active`, `last_synced_at`, `is_synced` | Domain automation state; no general admin CRUD. |
| `batches` | `id`, `name`, `source_account_id`, `month_year`, `created_at` | Batch workflow data; no general admin CRUD. |
| `batch_items` | `id`, `batch_id`, `target_account_id`, `cleared_account_id`, `phase_name`, `receiver_name`, `bank_code`, `bank_number`, `amount`, `status`, `note`, `created_at` | Batch destination/history; no general admin CRUD. |
| `bank_mappings` | `bank_code`, `short_name`, `mbb_name`, `vib_name`, `aliases`, `updated_at` | Export mapping managed by migration/configuration, not arbitrary MCP mutation. |
| `batch_export_profiles` | `bank_type`, `template_path`, `template_sha256`, `profile_version`, `target_sheet_xml`, `header_row`, `start_row`, `bank_name_field`, `columns_json`, `note_template`, `is_active`, `updated_at` | Versioned bank-template contract and checksum; migration-managed. |
| `batch_export_bank_mappings` | `export_bank_type`, `bank_code`, `display_name`, `updated_at` | Versioned export mapping; migration-managed. |
| `batch_export_sheet_profiles` | `bank_type`, `sheet_name`, `data_start_row`, `columns_json`, `updated_at` | Template sheet layout; migration-managed. |
| `telegram_sessions` | `chat_id`, `history`, `pending_action`, `updated_at` | Internal, potentially sensitive bot state; not a public CRUD resource. |
| `admin_audit_log` | `id`, `resource`, `record_id`, `action`, `before_json`, `after_json`, `reason`, `actor`, `created_at` | Audit is append-only; filtered admin audit read. |
| `transaction_audit_log` | `id`, `operation`, `transaction_id`, `before_json`, `after_json`, `created_at` | Trigger-generated audit; no arbitrary mutation. |
| `finance_idempotency` | `operation`, `idempotency_key`, `state`, `transaction_id`, `response_json`, `created_at`, `completed_at` | Internal replay/commit state; not a public CRUD resource. |

## Verification boundaries

- Preview and commit are covered only by the specific regression cases actually run in this branch; this inventory does **not** assert exhaustive per-column CRUD execution.
- An early isolated ledger run passed 34 tests, before later changes. The final date regression rerun was denied by Assisted Permissions, so it is not evidence that the final ledger changes pass.
- Legacy Postgres `database/schema/01_tables.sql` includes additional tables, including `category_keywords`, `cashback_type_configs`, `transaction_events`, `batch_templates`, `batch_template_items`, `batch_settings`, `installment_plans`, `installment_slots`, `gold_prices`, `sheet_export_configs` and `user_settings`. The current ledger service rejects legacy Postgres atomic submission; its schema and deploy state were not integration-tested here.
- Never infer that a preview means a commit succeeded; never create/delete live test records without a separately approved test plan and rollback.
