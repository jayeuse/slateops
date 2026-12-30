# Backups of one organization

> **Status: approved (2026-12-30).** Slice C5 (goal G5, AC-7) of [cloud-service.md](../plans/cloud-service.md). Not built. Needs [cloud-permissions.md](cloud-permissions.md) and [cloud-accounts.md](cloud-accounts.md) first.

Owners and administrators back up their organization in the cloud, download the encrypted file, and restore into a new organization of the same owner. The server admin starts backups and restores for an owner without opening or downloading data.

## Contract

**Outcome.** In `cloud` mode, one organization creates, downloads, and restores encrypted backups of its rows, files, and audit history. No row or file of another organization enters a backup or restore.

**Keep**

- Whole-server backups (`backend/app/systems/manage/backups/`, `packaging/backup/`), the Windows installer, and all on-premise `compose*.yaml` files.
- `Manage → Backup` on premise (`frontend/src/components/systems/manage/components/backup-panel.tsx`) and `/server` → Backups.
- Private Comms privacy (`SECURITY.md` D43): downloading a backup never exposes private conversations to administrators.
- Append-only `SELECT, INSERT` grants on `audit_logs` and `audit_seals`, and single-row ORM writes through `AuditSession`.

**Not doing**

|Item|Reason|
|---|---|
|In-place restore|Decided: shared accounts and append-only audit chains require a new organization.|
|Readable backup format|CSV and Excel exports already provide readable data.|
|Cross-server restore|Server-key encryption binds `.obk` files to this server (Decision 1).|
|Purging closed org data|Slice C6 deletes closed organizations after the waiting period.|
|New container or service|One background thread inside FastAPI runs all jobs.|

## Rules: access and encryption

- **E1. Permissions.** Organization routes live under `/api/org-backups/*` and answer `404` outside `cloud`. Members and guests get `403`.

|Action|Server admin|Owner|Administrator|Member/Guest|
|---|---|---|---|---|
|List|Date, provenance, state, size, expiry only (no user name; R7, R17)|Full|Full|`403`|
|Start backup|Yes (`/api/server/organizations/{org_id}/backups`, password)|Yes|Yes|`403`|
|Download|**No** (no route; AC-2)|Password + `aal2` MFA|Password + `aal2` MFA|`403`|
|Restore|Stored only, into owner's list (password, never opens)|Stored or upload (password + `aal2`)|`403`|`403`|
|Close old org|No|Password|`403`|`403`|

- **E2. Server-key encryption holds.** `cryptography` is installed (`backend/app/core/config/settings.py:13`). Add `ORG_BACKUP_ENCRYPTION_KEY` (32-byte base64url, required in `cloud` only). Do not reuse `SUPABASE_SESSION_ENCRYPTION_KEY`, so session-key rotation keeps old backups readable.
- **E3. Streaming AEAD format (`.obk`).** Fixed header holds `(magic, format_version=1, kid, org_id, backup_id, 32-byte salt)`. Payload uses 64 KiB `AES-256-GCM` chunks with an `HKDF-SHA256` subkey, deterministic chunk nonces, and AAD binding `(header, chunk_index, is_final)`. Plaintext is a `tar` stream (`manifest.json`, `people.json`, `audit_seals.json`, `tables/<table>.ndjson`, `files/<file_id>.bin`). Any change, reorder, or truncation fails AEAD verification before any write. Because nobody outside the server decrypts `.obk`, private Comms messages stay protected (D43).
- **E4. Download admission and notices.** Reuse `backups/actions.py:254-322` and `downloads.py:55-357`: fresh password (`ProviderPasswordGrantClient`), `aal2` MFA (`downloads.py:157`), one-time `HttpOnly`/`SameSite=Strict` cookie `slateops_org_backup_admission` (10-minute TTL), `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Accept-Ranges: none`. Downloads write `audit_logs`, `security_events` (`org_backup.download`), and an owner notification (`org_backup-downloaded`). Server admin backup and restore notify the owner and record server events (`server.org_backup_started`, `server.org_backup_restored`).

## Rules: tables, restore order, and embedded IDs

`backend/app/core/database/model_registry.py` registers **114 tables**:
- **17 non-org tables (excluded):** `account_licenses`, `account_registrations`, `backup_export_operations`, `backup_policies`, `backup_runs`, `identity_mfa_observations`, `identity_rate_limit_buckets`, `identity_sessions`, `installation_licenses`, `license_levels`, `platform_operators`, `platform_settings`, `registration_codes`, `system_health_samples`, `system_health_signals`, `update_statuses`, `users`. `people.json` exports only `(id, email, display_name, username)` for organization members.
- **97 org tables (`organizations` + 96 `org_id` tables):** **76 included** and **21 excluded** (verified zero FKs from included to excluded). Planned C4-S5 (`organization_invite_links`, `organization_join_requests`, `cloud-accounts.md:110`) and new C5 (`org_backups`, `org_backup_restores`) tables are excluded.

**Excluded `org_id` tables (21 + 4 planned/new)**

|Tables|Reason|
|---|---|
|`audit_seals` (`manage/audit/models.py:114`)|Hash-bound to old `org_id`/`id`; exported to `audit_seals.json` as provenance only (A3).|
|`server_errors` (`manage/health/models.py:94`)|Server diagnostics, not customer data.|
|`lifecycle_confirmation_challenges`, `lifecycle_rate_limit_buckets`, `lifecycle_rate_limit_failures` (`sandbox/lifecycle/models.py:39,121,169`)|Short-lived tokens and rate counters.|
|`comms_presence`, `comms_typing`, `comms_realtime_grants`, `comms_realtime_admissions` (`comms/realtime/models.py:23,54,72,93`), `worksheet_realtime_grants` (`openview/worksheets/models.py:256`)|Ephemeral presence and short-lived Realtime grants.|
|`scheduled_work` (`platform/scheduling/models.py:45`), `record_events` (`sandbox/record_events/models.py:44`), `automation_runs`, `automation_posts` (`sandbox/automations/models.py:217,313`), `comms_schedules` (`comms/jobs/models.py:28`)|Queues and outboxes; excluding stops work firing on restore (Q1).|
|`comms_exports`, `comms_export_sources`, `comms_export_entries`, `comms_retention_sweeps` (`comms/jobs/models.py:52,97,125,219`)|Ephemeral export jobs (D31 consent) and sweep cursors.|
|`in_app_notifications` (`platform/scheduling/models.py:260`)|Past notices; references `scheduled_work` and must not duplicate (Q1).|
|`board_event_reminders` (`boards/items/reminder_models.py:20`)|No `enabled` column; excluding stops reminders firing (Q1).|
|`organization_invite_links`, `organization_join_requests` (C4-S5), `org_backups`, `org_backup_restores` (C5)|Invite links must not revive; backup state stays server-side.|

**Included tables (76) in exact restore order.** Export filters `org_id = :source_org_id` (`id = :source_org_id` on `organizations`). Rows with `org_id IS NULL` (`files`, `audit_logs`, `security_events`) never export.

|Stage|Tables in insert order|Ordering and trigger rules|
|---|---|---|
|1|`organizations`, `memberships`, `departments`, `groups`, `group_members`|Insert `organizations` with `logo_file_id=NULL` and free `slug` via `free_short_name()` (`workspace/provisioning.py:66`).|
|2|`sandbox_documents`, `sandbox_versions`, `sandbox_publications`, `modules`, `fields`, `group_access`, `sandbox_bindings`|`sandbox_versions` in `sequence ASC` (self-FK `source_version_id`). Insert `modules` with `title_field_id=NULL`; update after `fields`.|
|3|`boards`, `board_groups`, `board_labels`, `board_stages`, `board_posts`, `board_post_revisions`, `board_events`, `dashboards`, `comms_categories`, `comms_conversations`, `comms_members`, `comms_channel_access`, `comms_direct_blocks`, `comms_capability_grants`, `comms_setting_locks`, `comms_settings`, `comms_templates`, `comms_personal_preferences`, `comms_member_preferences`, `comms_retention_policies`, `comms_expired_sends`, `comms_conversation_counters`, `comms_read_states`, `sandbox_derived_objects`|`dashboards` precedes `sandbox_derived_objects` (composite FK to `departments`, `groups`, `dashboards`, `comms_categories`, `comms_conversations`).|
|4|`charts`, `dashboard_widgets`, `records`, `relationship_edges`, `calculated_values`, `saved_views`, `reports`, `report_schedules`, `report_runs`, `report_run_rows`, `report_run_eligible_users`, `module_guards`, `automations`, `automation_approvals`, `automation_date_marks`, `board_calendar_sources`, `board_cards`, `board_card_labels`, `board_card_checklist_items`|Parent-before-child FK order.|
|5|`comms_messages`, `comms_message_revisions`, `comms_threads`, `comms_thread_follows`, `comms_mentions`, `comms_reactions`, `comms_reports`, `worksheets`, `worksheet_rows`, `worksheet_shares`, `worksheet_row_links`, `worksheet_row_revisions`|`comms_messages` in `seq ASC` (self-FKs `parent_id`, `reply_to_id`); omit generated `body_tsv`.|
|6|`files`, `board_record_links`, `board_post_revision_record_links`, `board_attachments`, `board_post_revision_attachments`, `comms_message_record_links`, `comms_message_attachments`|`board_record_links` before `board_post_revision_record_links` (`board_revision_record_link_guard`, `e46611902f25:58`). `board_attachments` before `board_post_revision_attachments` (`validate_revision_attachment`, `e46611902f25:424`). Update `organizations.logo_file_id` after `files`.|
|7|`audit_logs`, `security_events`|New `id`s, `org_id=new_org_id` (A2).|

**Non-FK embedded IDs, counters, search vectors, fingerprints, and keys**

|Location|Embedded values and restore rule|
|---|---|
|`records.data` (`records/models.py:39`)|Top-level keys are `field_id` UUIDs → remap keys. Keep `user` UUIDs (`06-data-architecture.md:72`) and field-local `select` option UUIDs.|
|`fields.config` (`fields/models.py:130`, `expressions/grammar.py:55-82`, `calculated/repair.py:237`, `openview/automations/service.py:421-428`)|Remap `expression` (`{f:<field_id>}`, `{l:<link_id>:in}`, `{l:<link_id>:in\|out:<field_id>}`), `source_field_id`, `repair.field_id`.|
|`automations` JSON (`automations/models.py:141-165`, `schemas.py:55-200`)|Remap expressions plus `field_id`, `copy`, `module_id`, `link_field_id`, `group_id`/`group_ids`, `user_field_ids`, `conversation_id`, `stage_id`, `repair.field_id`. Keep `user_ids`.|
|`module_guards` JSON (`guards/models.py:143-159`, `schemas.py:90-125`)|Remap `conditions` expressions, `moves[].who` (`group_ids`, `user_field_ids`, `except_user_field_ids`), `repair.field_id`. Keep select option UUIDs (`from`/`to`).|
|`charts.query`, `dashboard_widgets.config`, `reports.recipe`, `report_runs.recipe`, `saved_views.definition`/`presentation` (`records/query_schemas.py:72-365`, `views/schemas.py:19-26`)|Remap `module_id`, all `field_id`s (`columns`, `filters`, `sort`, `search_fields`, `measure`, `dimension`, `date_field`, `group_by`), `column_field_ids`, `pinned_field_ids`, `primary_field_id`, `secondary_field_id`, `group_by_field_id`.|
|`worksheets.structure` (`worksheets/structure.py:106-143`)|Remap `link.moduleId`, `lookup.fieldId`, `sheet_lookup.sourceWorksheetId`. Keep `nextColumnSeq`.|
|`worksheet_rows.data`, `worksheet_row_revisions.data` (`row_writes.py:272`, `cells.py:167`)|Keep `user` UUIDs; remap revision `{"record_id":"<uuid>"}` snapshots.|
|`comms_settings.values`, `comms_templates.document` (`comms/settings/resolution.py:162-174`, `templates/schemas.py:23-62`)|Remap `allowed_record_modules`, `record_card_fields`, `pinned_record_id`, `capabilities.group_grants[].group_id`. Keep `restricted_person_ids`.|
|`sandbox_documents`/`versions`/`publications` (`designs/models.py:49,95`, `publications/models.py:124-128`)|Drafts use local `sandbox_id`s (`sandbox_bindings` remaps live FKs). Re-hash `preview_token_digest` (global `UNIQUE`) with `new_org_id`. Best-effort remap `response_body`.|
|`audit_logs.before`/`after`, `security_events.metadata` (`audit/models.py:104,194`)|Remap `org_id` and known `id_map` UUIDs so record history (`10-audit-and-history.md:8`) matches live fields.|
|Fingerprints (`automations/approvals.py:31`, `boards/posts/models.py:29`)|Recompute `automation_approvals.fingerprint` and `board_post_revisions.content_fingerprint` from remapped data.|
|Search, sequences, keysets, keys|Omit `GENERATED ALWAYS` `comms_messages.body_tsv` (`e46611902f25:6634`). Keep `comms_messages.seq`, `comms_conversation_counters.last_seq`, `comms_read_states.last_read_seq` (D4), `sandbox_versions.sequence`, `board_post_revisions.publication_number`, `worksheet_rows.position`. D1 cursors are stateless `(created_at, id)`. Keep `comms_conversations.direct_key` (`directs.py:35`). Regenerate `files.object_key` as `org/<new_org_id>/<new_32_hex>`.|

## Rules: new IDs, audit seals, and people

- **I1. Fresh UUIDv7 keys.** Because the source org stays open and tables use global `PRIMARY KEY (id)` (plus global uniques on `organizations.slug`, `files.object_key`, `sandbox_publications.preview_token_digest`, and `audit_logs (id, created_at)`), every restored row of the 76 tables gets a new UUIDv7 `id`. `users.id` never changes.
- **I2. Fail-closed `id_map`.** Pass 1 streams decrypted rows into temporary SQLite `id_map(table_name, old_id, new_id)` under `ORG_BACKUP_ROOT/.tmp/<restore_id>/` (`PRAGMA cache_size = -4096`, 4 MiB RAM). Pass 2 rewrites every FK and embedded ID via `require_mapped(expected_table, old_id)`. Any missing required reference raises `RestoreIntegrityError` and rolls back the transaction. Historical snapshots referencing already-purged targets (`audit_logs`, `security_events`, `sandbox_publications.response_body`, `worksheet_row_revisions.data` purged links) use `map_if_known()`.
- **I3. Cross-org leak check (AC-7).** Before commit, assert zero rows in `new_org_id` hold `source_org_id` in any `org_id` or `object_key`, and zero non-historical JSON columns hold any old UUID from `id_map`.
- **A1. Audit export.** Export `audit_logs` where `org_id = :source_org_id` inside the `REPEATABLE READ` snapshot, and write `audit_seals` for `:source_org_id` (latest `hour_start`, `chain_hash`, `row_count`) to `audit_seals.json`. Never export `org_id IS NULL`.
- **A2. Audit restore.** Add a narrow restore-only flag on `AuditSession` (`manage/audit/listeners.py:216-360`, keeping single-row ORM inserts and RLS) that suppresses per-row `CREATE` emissions during load. Insert backed-up `audit_logs` with `org_id = new_org_id`, fresh UUIDv7 `id`s, original `created_at`, and remapped references. Then append one boundary `AuditLog` at `now` (`action='create'`, `entity_type='organizations'`, `entity_id=new_org_id`, `actor_label='organization-backup-restore'`, `note` citing `backup_id`, `source_org_id`, and latest source seal hour and hash).
- **A3. Honest fresh seals.** Never copy old `audit_seals`: `CANONICAL_ROW` (`seals.py:48-55`) and `chain_hash()` (`:118-134`) bind `org_id` and `id`. As restore's final step, run existing `seal_span()` (`seals.py:173`) as `slateops_app` (`search_path = pg_catalog, pg_temp`) in 24-hour spans from `chain_start(new_org_id)` to `horizon(now)`. `verify_audit_seals.py` passes immediately. New seals prove integrity from restore forward; the boundary row links back to pre-restore `seal-heads.json`.
- **P1. Owner only starts active.** Restore the owner as `role='admin'`, `status='active'`, `is_deleted=False`, clearing `invitation_email_due_at`, `provider_invitation_operation_id`, and `owner_offer_expires_at`, with `organizations.owner_user_id = owner_user_id`.
- **P2. No unheld access.** For every other existing `users.id` not in `platform_operators` (R4): omit `status='pending'` invites (Q1); restore anyone removed in the backup OR removed/absent in the still-live source org as `is_deleted=True, status='disabled'` (needs a new invite per `cloud-accounts.md` O5); restore remaining members as `status='disabled', is_deleted=False` (keeping role, groups, Comms memberships, sheet shares). Nobody enters until the owner enables them.
- **P3. Deleted `users` account (C6).** Set nullable user FKs (`performed_by`, `enabled_by`, `assignee_id`, `deleted_by`, `pinned_by`) to `NULL`. Keep loose UUIDs (`audit_logs.performed_by`, `security_events.actor_id`, `records.data`, `worksheet_rows.data`). Reassign mandatory `ON DELETE RESTRICT` authorship FKs (`files.creator_id`, `worksheets.owner_id`, `board_posts`/`board_post_revisions`/`board_events.author_id`, `comms_conversations.created_by`, `comms_messages`/`comms_message_revisions.author_id`, `comms_reports.reporter_id`, `comms_retention_policies.author_id`, `comms_channel_access`/`worksheet_shares`/`board_calendar_sources.created_by`, `automation_approvals.approved_by`, `sandbox_publications.actor_id`, `memberships.sponsor_user_id`) to `owner_user_id` and record the count in `reassigned_user_rows`. Omit per-user membership/preference rows (`memberships`, `group_members`, `comms_members`, user `comms_channel_access`/`worksheet_shares`, `comms_direct_blocks`, `comms_member_preferences`, `comms_personal_preferences`, `comms_read_states`, `comms_mentions`, `comms_reactions`, `comms_thread_follows`, `comms_expired_sends`, `board_calendar_sources`, `report_run_eligible_users`); archive direct chats missing a participant (`archived_at = restored_at`).

## Rules: files, consistency, quiet state, and jobs

- **F1. File scope.** Include `files` where `org_id = :source_org_id` (`record_attachment`, `board_attachment`, `library_document`, `comms_attachment`, `workspace_logo`), including trash (`is_deleted=True, state='ready'`). Exclude `user_avatar` (`org_id IS NULL`, `slateops-avatars`, `files/models.py:27`) and transient `awaiting_upload`/`uploading`/`rejected` rows; restore `purged` rows without bytes. Sheets have no images (`worksheets/structure.py:30-35`, `files/models.py:52-63`).
- **F2. Streaming and checksums.** Add 64 KiB streaming `download_to_stream` and `upload_from_stream` to `SupabaseStorage` (`platform/files/supabase_storage.py:28-164`). Backup pipes Storage → SHA-256 → `tar` → AEAD → `.obk.part`, failing on digest/size mismatch (`file_integrity_failed`). Restore checks SHA-256 and size while streaming to `org/<new_org_id>/<new_32_hex>`.
- **F3. Consistency.** Export all 76 tables in one `REPEATABLE READ READ ONLY` transaction (`worker_organization(source_org_id)`, `statement_timeout='120s'`, 500-row batches), then close it before Storage I/O (`postgres-patterns` 16). Storage keys are immutable (`supabase_storage.py:29`). On `NoSuchKey`, re-read `files.state`: if `deleting`/`purged` (`files/purge.py:57`), record `purged_during_backup` (metadata only); if still `ready`, fail (`storage_object_missing`).
- **F4. Peak memory and disk (2 GB RAM, 2 CPU).** Peak RAM: **≤ 25 MiB** (64 KiB I/O/crypto, 500-row batches, 4 MiB SQLite cache). Peak extra disk: **1× encrypted archive** (streamed to `.obk.part`, no uncompressed copy); restore uses **≤ 10 MiB** scratch under `ORG_BACKUP_ROOT/.tmp/` (never `/tmp`, which is 64 MiB `tmpfs` in `compose.production.yaml:90`) plus restored Storage bytes.
- **Q1. Quiet state after restore.** Force `automations.enabled=False` (`enabled_by=NULL`), `report_schedules.enabled=False`, and `board_posts.status='draft'` (`publish_at=NULL`) for scheduled posts. Queues, reminders, notifications, pending invites, owner offers, and invite links are excluded.
- **Q2. Temporary second org and close.** Restore bypasses `owned_organization_id` (`workspace/provisioning.py:23`) when no unconfirmed restored pair exists. Add nullable `organizations.closed_at` (keeping `ck_workspace_profiles_not_deleted`, `workspace/models.py:55`). `organization_is_open()`, `active_organization_ids()`, `eligible_memberships()`, and `owned_organization_id()` treat `closed_at IS NOT NULL` as closed. Owner confirmation (fresh password) sets `closed_at = now` on the old org; C6 deletes it later.
- **J1. State tables.**
  - `org_backups` (`org_id NOT NULL`, RLS `organization_rows`, audited): `id`, `org_id`, `name`, `provenance` (`manual`|`scheduled`|`server_admin`), `requester_id`, `idempotency_hash`, `scheduled_for`, `state` (`queued`|`running`|`ready`|`failed`|`interrupted`|`expired`), `phase`, `progress_percent`, `attempt_count` (0–3), `next_attempt_at`, `lease_token`, `lease_expires_at`, `started_at`, `finished_at`, `expires_at`, `retention_days`, `size_bytes`, `sha256`, `row_count`, `file_count`, `format_version`, `source_seal_hour`, `source_seal_hash`, `failure_code`, `artifact_deleted_at`, plus the four admission columns (`backups/models.py:287-291`).
  - `org_backup_restores` (`source_org_id` nullable, RLS `source_org_id IS NULL OR source_org_id = BOUND`, unaudited): `id`, `source_org_id`, `source_backup_id`, `owner_user_id`, `requester_id`, `provenance` (`owner_stored`|`owner_upload`|`server_admin`), `target_org_id`, `state` (`queued`|`running`|`ready`|`failed`|`interrupted`), `phase`, `progress_percent`, `lease_token`, `lease_expires_at`, `started_at`, `finished_at`, `reassigned_user_rows`, `failure_code`, `confirmed_old_closed_at`.
- **J2. Single worker, retries, shutdown.** `OrgBackupWorker` (one daemon thread in `app/main.py`, `cloud` only, `signals.beat("org_backups")`) claims one job via `FOR UPDATE SKIP LOCKED` and a server-wide advisory lock. Lease TTL is 5 minutes (renewed every 30 s). Shutdown (`_SHUTDOWN_SECONDS=5`) checks `self._stop` per batch/chunk, deletes `.part` files, marks interrupted, and exits. Startup cleans expired leases, `.part` files, and uncommitted `org/<target_org_id>/*` keys. Backups retry 3 times (`60 s`, `300 s`, `900 s`); failed restores never auto-retry.
- **J3. Disk guard, schedule, retention, pause, license end.** Require `ORG_BACKUP_MAX_TOTAL_BYTES` headroom and `≥ 25%` free partition space before starting (`disk_space_low` + `operational_attention`). Add cloud-only `Limit` keys in `manage/licensing/editions.py:25-34` (editable on `/server` → Licenses): `backup_retention_days` (Free `7`, Office `14`, HQ `30`; `1–90`) and `backup_manual_per_day` (`1`, `1`, `1`; `1–5`). Office/HQ run daily backups staggered across `02:00–04:00` org TZ; server admin backups bypass daily manual caps. Hourly sweep deletes expired `.obk` (`expires_at <= now`, sets `state='expired'`) and `.tmp/` files older than 2 hours. **Pause** stops scheduled backups; owner still downloads; existing backups expire normally; server admin still triggers backups. **License end** keeps paid schedule through grace/warning; at `Phase.ENDED` (Free), daily schedule stops, existing backups keep their `expires_at` (`cloud-accounts.md` P4), and new manual backups use Free retention.
- **J4. Host disk storage, no double whole-server backup.** Store `.obk` files in `ORG_BACKUP_ROOT` (default `/var/lib/slateops/org-backups`, `0750`, UID/GID `10001`), bind-mounted `rw` into `api` only in the cloud Compose overlay. `packaging/backup/backup_installation.py:42-48` backs up only `_BASE_VOLUMES` (`supabase-db-data`, `supabase-db-config`, `supabase-storage-data`, `supabase-studio-snippets`) and `caddy-data`. Keeping `.obk` outside `supabase-storage-data` avoids duplicating them inside whole-server backups and avoids the 10 MiB Storage limit (`supabase_storage.py:143`).

## Screens

|Screen|Audience|Controls|
|---|---|---|
|`Manage → Backups` (`cloud` only)|Owner & admins|Schedule summary, last backup, progress, **Back up now**, history list (desktop table, phone cards), **Download** (password + MFA; notes server-only restore and links to CSV/Excel). **Owner only:** **Restore**, **Restore from file…**, and banner (**Open restored organization** / **Close previous organization**).|
|`/server` → Organizations|Server admin|Adds **Backups…** beside Pause/Resume (`server-organizations.tsx:464-482`): lists date, provenance, state, size, expiry only (no user name, no download), plus **Back up now** and **Restore for owner** (`ServerChangeDialog` password).|
|`/server` → Licenses|Server admin|Adds `Backup retention (days)` and `Manual backups per day` rows (`server-licenses.tsx:161-190`).|

## Where the code changes

- `backend/app/core/config/settings.py`: `org_backup_encryption_key`, `org_backup_root`, `org_backup_max_total_bytes`, `org_backup_max_upload_bytes` (`cloud` only).
- `backend/migrations/versions/`: revision adding `org_backups`, `org_backup_restores`, `organizations.closed_at`, RLS, and `slateops_app` grants.
- `backend/app/systems/manage/org_backups/`: models, AEAD container, 76-table manifest + SQLite `id_map` rewriter, runners, `OrgBackupWorker`, `/api/org-backups` router.
- `backend/app/systems/platform/files/supabase_storage.py`: `download_to_stream`, `upload_from_stream`.
- `backend/app/systems/manage/audit/listeners.py`: narrow restore-only flag suppressing per-row `CREATE` emissions.
- `backend/app/systems/manage/licensing/editions.py`, `server/level_records.py`, `server/organizations_router.py`: new cloud limits and `/api/server/organizations/{org_id}/backups` routes.
- `frontend/src/components/workspace-navigation.ts`, `manage/`, `server/`: cloud `Manage → Backups` panel, Organizations Backups dialog, Licenses rows.

## Acceptance criteria

|ID|Given, when, then|Proof|
|---|---|---|
|BC-1|Given cloud orgs A and B with records, boards, sheets, files, private Comms, and audit rows, when A backs up and restores into A2, then A2 has all 76 tables' rows and files of A, zero IDs or bytes of B, and A is unchanged.|PostgreSQL + Storage test (AC-7).|
|BC-2|Given a `.obk` with one flipped byte, when uploaded, then AEAD fails before any DB row or Storage upload.|Backend test.|
|BC-3|Given an archive missing a `field_id` used in `automations.actions` or `worksheets.structure`, when restored, then `RestoreIntegrityError` rolls back everything.|PostgreSQL test.|
|BC-4|Given a member removed after backup, a pending invitee, and a deleted `users` post author, when restored, then only owner is `active`, removed member is `is_deleted=True`, invitee is absent, other members are `disabled`, and `author_id` moves to owner (`reassigned_user_rows >= 1`).|PostgreSQL test.|
|BC-5|Given enabled automations, scheduled reports, event reminders, scheduled posts, and `scheduled_work`, when restored, then automations and report schedules are `enabled=False`, scheduled posts are `draft`, and zero reminders, notices, or jobs fire.|PostgreSQL + worker test.|
|BC-6|Given a restored org with 48 h of `audit_logs`, when `verify_audit_seals.py` runs, then it exits `0` with zero findings and the boundary row names the source seal hash.|PostgreSQL test.|
|BC-7|Given a file purged after the backup DB snapshot closes, backup records `purged_during_backup` and succeeds; a missing still-ready file fails (`storage_object_missing`).|Backend test (mocked Storage).|
|BC-8|Given a non-owner admin, create and download (password + `aal2`) succeed and notify owner; restore returns `403`. Members and guests get `403` everywhere.|PostgreSQL test.|
|BC-9|Given server admin, list shows no user name, no download route exists (`404`), start/restore notify owner, and restored org appears in owner's list.|PostgreSQL test.|
|BC-10|Given Free (1/day, 7 d) and Office (daily, 14 d), second same-day manual backup gets `429`; changing Office retention on Licenses to 21 d gives new backups `+21 d`; sweep removes expired files.|PostgreSQL test.|
|BC-11|Given `cloud`, owner backup/download/restore/close and server admin Organizations → Backups work on desktop and phone with no on-premise server-PC text.|Playwright (desktop + phone).|
|BC-12|Given `on_premise`, `/api/org-backups/*` returns `404` and all present tests pass unchanged.|CI.|

## Slices

|Slice|Pull request content|Criteria|
|---|---|---|
|**B1**|Migration, settings, AEAD container, `OrgBackupWorker`, 76-table `REPEATABLE READ` export + seal provenance, `/api/org-backups` create/list, Manage → Backups list/make UI|BC-1 (rows), BC-12|
|**B2**|`download_to_stream`, checksums & purge race, password + `aal2` download admission, streaming download route, owner notice, Download UI|BC-7, BC-8 (download)|
|**B3**|AEAD reader, SQLite `id_map`, JSON/text/fingerprint rewriters + fail-closed checks, people & quiet-state rules, fresh `seal_span`, confirm-close, Restore (stored) UI|BC-1 (rows), BC-2–6, BC-8 (restore)|
|**B4**|`upload_from_stream` + rollback cleanup, logo rebind, streaming `.obk` upload route, "Restore from file…" UI|BC-1 (full), BC-11 (customer)|
|**B5**|`backup_retention_days` & `backup_manual_per_day` on Licenses, staggered daily schedule, hourly sweep, pause & license-end rules|BC-10|
|**B6**|Server admin `/api/server/organizations/{org_id}/backups` list/create/restore routes, owner notices, `/server` → Organizations Backups dialog|BC-9, BC-11 (server admin)|

## Decisions

|ID|Decision|What it costs → solution|
|---|---|---|
|1|Server-key streaming AEAD `.obk` (default holds)|Restores only on this cloud service → state on Download dialog; link CSV/Excel exports.|
|2|Non-owner members restore `disabled` (removed stay `is_deleted=True`); gone accounts' mandatory authorship FKs move to owner|Owner enables active staff after restore → prevents reviving removed/expired access and avoids fake `users` rows.|
|3|Exclude `board_event_reminders` instead of adding `enabled`|Users re-add reminders → zero schema change and zero unwanted reminders.|
|4|Add `organizations.closed_at` for owner-confirmed close|Keeps `ck_workspace_profiles_not_deleted` intact → feeds C6 deletion without breaking tests.|
|5|Store `.obk` on host `ORG_BACKUP_ROOT` outside `supabase-storage-data`|Cloud Compose overlay adds one mount → prevents double whole-server backup and 10 MiB Storage cap.|
|6|Fresh UUIDv7 PKs via on-disk SQLite `id_map` + fresh `seal_span` seals|Restored audit IDs differ from source org → zero PK collision, `verify_audit_seals.py` passes immediately, boundary row keeps source seal proof.|

## Assumptions

- C4-S5 (`organization_invite_links`, `organization_join_requests`) may land before or after B1; B1's explicit 76-table allowlist excludes them.
- `cryptography` in `backend/pyproject.toml` includes `AESGCM` and `HKDF` alongside `Fernet`.
- Cloud server setup creates `ORG_BACKUP_ROOT` (`0750`, UID/GID `10001`) before enabling `DEPLOYMENT_MODE=cloud`.
- Backup download email notices arrive in slice C12; C5 writes the in-app owner notification that C12 hooks into.
