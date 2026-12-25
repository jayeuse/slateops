# Data Architecture

> **Scope:** Slate Operations' application schema in self-hosted Supabase PostgreSQL, provider-schema ownership, private file bytes, and schema delivery.

Supabase Database is PostgreSQL and the sole relational datastore. Supabase initializes and owns provider schemas; Slate Operations uses the `public` schema for application tables. FastAPI owns application data access, and Alembic owns application schema changes only. The active fresh-install root [`e46611902f25`](../../backend/migrations/versions/e46611902f25_slate_operations_fresh_root.py) requires that no existing `public` relations be owned by `slateops_owner` except `alembic_version`. The root seeds no organization, Sandbox document, or Company Board. This root does not import an existing installation; never stamp an existing database onto it.

## Ownership and roles

`slateops_owner` owns Slate Operations application objects and runs migrations through `MIGRATION_DATABASE_URL`. `slateops_runtime` is the constrained login used through `DATABASE_URL`; `slateops_app` supplies its application privileges. An operator uses the provider's `supabase_admin` account through `DATABASE_BOOTSTRAP_URL` only for guarded role and privilege provisioning. Keep that bootstrap connection out of the API, worker, frontend, and normal runtime configuration. Supabase retains ownership of the database and its provider schemas; Slate Operations does not transfer them to its application owner.

Application tables use ordinary PostgreSQL ownership and grants. Slate Operations does not use RLS to reproduce application role, group, or domain policy. The one provider-table exception supports immediate Auth-session liveness: `slateops_app` receives `USAGE` on `auth` and `SELECT` only on `auth.sessions.id` and `auth.sessions.user_id`, constrained by the operator-owned `slateops_session_liveness` SELECT policy. It has no Auth table-wide read or mutation grant. Supabase Data API routes for Slate Operations application tables are blocked. Alembic reflection is limited to application-owned `public` objects by [`application_migration_scope`](../../backend/app/core/database/migration_scope.py), leaving provider objects outside its schema authority.

## Organizations and row-level security

One installation holds one or more organizations. The `organizations` table (ORM class `WorkspaceProfile`) stores each organization's identity, regional settings, look, logo, MFA and IP rules, the setup items that a department added in the Sandbox starts with (`department_setup_defaults`; changing them changes no existing department or draft), and `owner_user_id`. The singleton `platform_settings` row stores installation-wide password, session, and sign-in policy. `users` holds one account per person; `memberships` give that account a role (`admin`, `member`, or `guest`), a status, and an expiry in each organization. `platform_operators` lists the installation owners. These account and installation tables have no row-level security, because account reads list one person's memberships before the person chooses an organization.

Organization tables carry `org_id NOT NULL` and composite `(org_id, id)` foreign keys between organization tables. FastAPI filters by organization explicitly. Row-level security is the backstop when a filter is missing. The root [`e46611902f25`](../../backend/migrations/versions/e46611902f25_slate_operations_fresh_root.py) enables it (`ROW_SECURITY`) and creates the policies (`POLICIES`) without `FORCE`, so the owner role keeps migration and maintenance access. Later revisions add the policies of their own tables: [`b1b3908e844b`](../../backend/migrations/versions/b1b3908e844b_audit_seals.py) for `audit_seals`, [`f8852c638a76`](../../backend/migrations/versions/f8852c638a76_system_health_samples_signals_and_.py) for `server_errors`, [`f9809993d133`](../../backend/migrations/versions/f9809993d133_sandbox_derived_objects.py) for `sandbox_derived_objects`, [`37bba4c7658e`](../../backend/migrations/versions/37bba4c7658e_worksheets.py) for the five sheet tables, [`d60adae1ec28`](../../backend/migrations/versions/d60adae1ec28_worksheet_realtime_grants.py) for `worksheet_realtime_grants`, and [`a1e1a8abb7cc`](../../backend/migrations/versions/a1e1a8abb7cc_automations_time_triggers.py) for `automation_date_marks`. [`f43c7d0ee160`](../../backend/migrations/versions/f43c7d0ee160_audit_logs_monthly_partitions.py) creates the `audit_logs` policies again on the partitioned table:

| Tables | Policy for `slateops_app` |
| --- | --- |
| 81 organization tables | Read and write only rows where `org_id` equals the bound organization |
| The six sheet tables (`worksheets`, `worksheet_rows`, `worksheet_shares`, `worksheet_row_links`, `worksheet_row_revisions`, `worksheet_realtime_grants`) | The same rule (`organization_rows`) |
| `files`, `in_app_notifications` | Rows of the bound organization or rows without an organization (account avatars, installation notices) |
| `audit_logs`, `security_events` | Read rows of the bound organization or rows without one; insert for any organization |
| `audit_seals`, `server_errors` | Read rows of the bound organization or rows without one; insert only for the bound organization or without one (`audit_seals` also refuses an hour that starts after the database clock) |

The bound organization is the transaction-local setting `slateops.org_id`. [`organization_scope.py`](../../backend/app/core/database/organization_scope.py) applies it at the start of every transaction: a session `after_begin` listener for requests, and an Engine `begin` listener for worker passes. A transaction without the setting reads no organization rows. Joins through `memberships` must name the organization, through `bound_membership_join()` or an explicit `org_id` condition; [`test_membership_join_guard.py`](../../backend/tests/access/test_membership_join_guard.py) fails on an unscoped join.

## Identity and files

`users` is application-owned and retains the Slate Operations UUID used by application relationships and audit actors. Its nullable unique `supabase_user_id` explicitly binds an eligible local profile to a Supabase Auth subject; it is not a foreign key into the provider-owned `auth` schema. Application `identity_sessions` retain local expiry, CSRF digest, immediate revocation, and provider user/session IDs. Each session stores the digest of an opaque refresh handle and the encrypted current provider access/refresh token pair. Slate Operations rate-limit buckets remain application data. Password hashes, provider email-action tokens, and provider Auth users belong to Supabase Auth rather than an Slate Operations password/action-token table.

[`users`](../../backend/app/systems/access/users/models.py) stores account color mode, motion, and keyboard shortcut preferences; the [`WorkspaceProfile`](../../backend/app/systems/manage/workspace/models.py) stores each organization's look and security policy, and `PlatformSettings` stores the installation-wide session and password policy. Text size and density remain device-local. Durable per-user sign-in/activity history in [`identity_mfa_observations`](../../backend/app/systems/access/identity/models.py) is independent of session cleanup; its current MFA evidence remains bound to the observed provider identity.

Identity bucket cleanup selects at most 100 expired windows in timestamp order
under row locks. The `window_started_at` B-tree supports that cutoff and order;
the fingerprint primary key continues to serve per-budget lookups. The root
[`e46611902f25`](../../backend/migrations/versions/e46611902f25_slate_operations_fresh_root.py)
creates that index, `ix_identity_rate_limit_buckets_window_started_at`, with the
table. Inserts and window resets maintain the additional index.

[`files`](../../backend/app/systems/platform/files/models.py) stores application metadata, immutable object keys, lifecycle state, and nullable `enc_version` for Record and Board attachments, department library documents, workspace logos, and account avatars. File bytes are stored in private Supabase Storage buckets, accessed through the server-only Storage API adapter. Organization files use `slateops-ready` with keys `org/<org_id>/<hex>` and a 10 MiB limit. Avatars are account files: they use `slateops-avatars` with keys `user/<user_id>/<hex>`, a 2 MiB limit, and PNG or JPEG only. FastAPI makes the 64 and 256 pixel avatar thumbnails with Pillow and checks the digest of the original bytes. `storage.objects` has no policies for `anon` or `authenticated`. FastAPI authorizes upload, download, and deletion. An upload passes file-type validation, and its row becomes `ready` with digest and size in the same request; only a `ready` row permits download. A file row or guessed object key alone never grants byte access. There is no selectable local-filesystem storage adapter.

[`in_app_notifications`](../../backend/app/systems/platform/scheduling/models.py) stores recipient-specific source references and read state, with access rechecked on read. [Backup policies, runs, and exports](../../backend/app/systems/manage/backups/models.py) persist operation state and source/completion metadata. An export passphrase is encrypted while queued and cleared when its claim commits; the finished encrypted archive lives in the confined host export directory, mounted read-only into the API, separately from Storage file bytes.

OpenView persists department Dashboards and widget configurations in [`dashboards` and `dashboard_widgets`](../../backend/app/systems/openview/dashboards/models.py). Each Dashboard has a required `department_id` (foreign key to `departments`, `ON DELETE RESTRICT`), a non-negative `position` and a bounded refresh cadence. [`saved_views`](../../backend/app/systems/openview/views/models.py) and [`reports`](../../backend/app/systems/openview/reports/models.py) belong to a module and have no owner or audience columns. The partial unique index `uq_saved_views_module_default` on `saved_views (module_id) WHERE is_default IS TRUE AND is_deleted IS FALSE` allows one active default view for each module. These rows contain settings rather than materialized Record results; each data view queries authorized Records when rendered.

`report_run_eligible_users` records the module readers at the time each run is created. A run read also requires current read access on the module.

Calculated values and guards. `calculated_values (org_id, record_id, field_id, value jsonb, computed_at)` holds one stored value per calculated field and record, written in the record's transaction by [`settle_records`](../../backend/app/systems/sandbox/calculated/settle.py) and removed with the record or field (`ON DELETE CASCADE`). It is not audited, has row-level security on `slateops.org_id`, and is read by the record queries through a correlated subquery so sort, filter and aggregate use the stored value. `fields.added_by_department_id` marks a manager-added field. A parent value (for example a Receivable's remaining budget) is recomputed after its parent row is locked `FOR UPDATE` in `id` order; a deadlock retries once and then answers 503. `module_guards` holds each guard with its module, severity, conditions, `enabled` and a nullable `repair` reason; a guard of kind `status_path` adds `status_field_id` and `moves` (the allowed moves of one select field, each with the groups and User fields that may make it), and a partial unique index allows one live status path for each module and field. `automations` holds each rule (conditions and actions as JSONB, `enabled`, `enabled_by`, a nullable `repair` reason, and its When: the record event, or `when_offset_days` for a date-reached rule, or `schedule` for a scheduled one); `automation_runs` is its queue support, with one row per (event, rule) so a retried event never runs a rule twice, and `record_id` is empty on a scheduled run; `automation_date_marks` holds one row for each rule and record with the target date that was last queued, is not audited, has no retention and is removed with the rule or record (`ON DELETE CASCADE`); `automation_posts` is the Comms outbox sent after commit by the Comms jobs worker. Runs and sent posts are deleted after 90 days ([`retention.py`](../../backend/app/systems/platform/scheduling/retention.py)); a run with a pending post is kept. A parent value change enqueues one `field-changed` row in the record event queue as a child of the saving record's event. The queue also carries the `daily-check`, `date-reached` and `rule-schedule` events, whose `automation_id` is a plain UUID with no foreign key, so a purge never has to delete rules before their events.

The [retention sweep](../../backend/app/systems/platform/scheduling/retention.py) bounds the tables that grow with use. It runs on the scheduling worker every 300 seconds, for one organization at a time, and yields to any record event that has waited longer than 1 second.

| Rows | Kept |
|---|---|
| Record events (renamed to `record_events` in the last migration of PR #156) | 30 days after the last attempt if succeeded, 90 days if failed; pending and running events stay, and a root event stays while a child event references it |
| `in_app_notifications` | 30 days from creation if read, 90 days if unread |
| `report_runs`, with their rows, notifications, eligible users and work row | The latest 30 of each report, and every run younger than 30 days |
| `sandbox_test_runs` | The latest 20 live runs of each document; cleared runs do not stay |

Each batch is one commit of individual ORM deletes with at most 50 audited rows. Audited rows keep a delete entry in the audit history.

`audit_logs` is the one partitioned table: one partition for each month, and `audit_logs_default` for rows with no month ([Audit and History](10-audit-and-history.md)). Grants and row-level security policies are on the parent, and PostgreSQL applies them to rows that a statement reads through it. A statement that names a partition gets neither, and the default privileges of `slateops_owner` would give `slateops_app` full rights on a new table. So each partition loses those rights in the transaction that creates it, and has row-level security on with no policy. Check constraints reach every partition. A partition inherits no storage parameters, so `create_audit_partition` sets the autovacuum values on each one. Alembic does not manage the partitions: [`migration_scope.py`](../../backend/app/core/database/migration_scope.py) excludes them from `alembic check`, and the reset allowlist and `read_user_references` read only the parent. A new index on `audit_logs` cannot use `CONCURRENTLY` on the parent; build it with `CREATE INDEX ON ONLY`, then concurrently on each partition, then `ALTER INDEX ... ATTACH PARTITION`.

[`charts`](../../backend/app/systems/openview/charts/models.py) stores shared, revisioned chart definitions: a name, a chart type, the query, the source `module_id`, and the `department_id` of that module. The root [`e46611902f25`](../../backend/migrations/versions/e46611902f25_slate_operations_fresh_root.py) creates the table and the widget column `dashboard_widgets.chart_id` (`fk_dashboard_widgets_chart_id_charts`, `ON DELETE RESTRICT`). A widget holds exactly one of a `chart_id` and its own `config` (`ck_dashboard_widgets_query_source`). Results are queried at read time under current access; saved definitions contain no materialized Record output.

## Fresh-root construction and lifecycle

The root was produced by Alembic autogeneration from the registered SQLAlchemy
models against an empty application schema. Review added the objects that
autogeneration does not create: deferred `use_alter` foreign keys
(`DEFERRED_FOREIGN_KEYS`), the Board, Comms, Realtime and security-event
functions and the Board, Comms and file triggers (`FUNCTIONS`, `TRIGGERS`), row-level
security and its policies (`ROW_SECURITY`, `POLICIES`), and explicit grants and
default privileges (`PRIVILEGES`). The only seed is the installation's
`platform_settings` row. No provider object is created or changed.

The root's downgrade removes its application tables and owned routines; it is
destructive, not a data-preserving rollback. Reinstallation recreates the blank
`platform_settings` row. Existing installations require a separately approved fresh
initialization or supported restoration, not a revision stamp. Recreating the
provider volume also removes Auth and Storage state and requires explicit
approval under the installation procedure.

## Field values and record titles

Sandbox documents use version 4. A select field stores `config.options` as
`[{id, label}]`, with unique UUID option IDs and labels; record JSON stores the
option ID. Renaming an option changes its display label without rewriting
record values. Equality and membership filters compare IDs, while select search
and contains matching use current labels. See [field validation](../../backend/app/systems/sandbox/fields/validation.py)
and the [query compiler](../../backend/app/systems/sandbox/records/query.py).

A `user` field stores a user UUID. Live record creation, assignments, and restores validate current active module readers
through the application access policy. PATCH `data` replaces the active field
values and revalidates explicitly included person IDs; a PATCH without `data`
retains existing values. Moving a record between modules remains unsupported. The module-scoped
`GET /api/modules/{id}/assignable-users` response exposes only ID, display name
and username to module readers; it does not expose email addresses. Sandbox's
draft simulator uses explicitly simulated UUIDs rather than live assignments.

Record responses retain raw IDs in `data` and add transient `display_values`
for select labels and eligible person names. Group keys remain IDs; their
labels, CSV cells and report capture use the same
[display resolver](../../backend/app/systems/sandbox/records/display.py).
A person who no longer qualifies displays as `Unavailable user`; stored IDs are
not rewritten. Captured report output remains a snapshot of its run.

`modules.title_field_id` is a nullable, restricted foreign key to `fields`.
Publication requires an active field of the same module with an allowed text,
numeric or select type. Board links and revision links store record references,
not copied labels: authorized reads resolve the current title, falling back to
`Record <first eight ID characters>` when empty. Without source-record access,
the link displays `Record unavailable` and no destination URL. Closing a whole
module preserves its title selection; standalone removal of the selected field
requires clearing or changing the selection first. Subtree purge clears doomed
module pointers before deleting fields in the audited transaction.

## Record reads and projections

The shared Record query compiler retains bound JSONB filters, database sorting,
exact counts and offset pagination. Query, grouped/windowed results, CSV export
and report capture select Record metadata plus the requested top-level JSON
keys through `sandbox/records/query.py`. A correlated `jsonb_each` and
`jsonb_object_agg` projection keeps explicit JSON nulls and nested values while
omitting absent keys; an empty column selection returns an empty object. Filter
and sort fields need not be returned. See PostgreSQL's
[JSON functions](https://www.postgresql.org/docs/17/functions-json.html).

Filter definitions keep `version: 1` and add `relative_date` (`today`, `this_week`,
`this_month`), `between` (`{"min", "max"}` with at least one bound and `min <= max`),
and the `"me"` sentinel on `user` fields (`eq`, `neq`, `in`). `relative_date` and
datetime `between` bounds evaluate at query time as inclusive whole days in the
organization's `timezone` and `week_start` (returning `503` if missing or invalid).
`between` occupies one of the 10 filter slots and compiles to one atomic `AND` inside
an `or` query. `"me"` resolves to the requesting user's `id` on every user-scoped
query path and is rejected with `422` in `ReportRecipe` or when there is no reader.

Filtered or searched interactive pages evaluate matching Record IDs once in a
materialized CTE, then reuse them for the exact total and ordered page in one
statement. Empty pages retain the total, including offsets beyond the last match.
The intermediate set contains all matching IDs, so its memory or temporary-file
cost grows with selectivity; it does not materialize full Record JSON. Unfiltered
pages retain their separate count and page queries. See PostgreSQL's
[CTE materialization rules](https://www.postgresql.org/docs/17/queries-with.html#QUERIES-WITH-CTE-MATERIALIZATION).

Projected rows are separate read values, never partially populated `Record`
entities in the session identity map. Report grouping can additionally select
its grouping field without changing the requested output columns. CSV and
report capture keep their independent repeatable-read transactions and existing
row/byte limits. Grouped aggregate snapshots fetch at most their bucket limit
plus one; this detects overflow and supplies the exact complete-result count
without running the grouping query again just to count it.

Relationship pages select joined metadata and archive flags without loading
Record JSON. Lifecycle field-purge planning uses the JSONB top-level key-existence
operator and selects matching Record IDs, including archived Records. Execution
still locks, replans and performs individual audited ORM mutations. These read
changes add no per-field indexes or materialized result cache; index selection
for dynamic fields still requires workload-specific query-plan evidence.

## List paging

Lists that use the shared helper (`backend/app/common/listing/query.py`) count at most 10,000 rows (`TOTAL_CAP`, decision D1). The count reads the filtered statement with `LIMIT 10001`; above the cap, `total` is 10,000 and `total_is_capped` is true, so `total` is a lower bound. `has_more` comes from the page itself: the page statement reads one row more than the limit, and `capped_pagination` drops that row. Every `pagination` object carries `total_is_capped`. Records lists keep their exact count: `RECORD_LIST_SPEC` sets `exact_total`, and the Record query compiler above keeps its own count.

A sort on a `NOT NULL` table column uses PostgreSQL's default null order, which a forward or backward index scan gives; a nullable column or an expression sorts nulls last.

Two lists also accept a keyset cursor (D1): the audit log (`GET /api/audit-logs`, list and record history) and the relationship list (`GET /api/relationships`). Their request model is `KeysetListRequest`, and their spec sets `ListQuerySpec.keyset`; notifications keep offset paging (D23). The cursor is base64url, with no padding, of the last row's `created_at` with its offset and its id (`backend/app/common/listing/cursor.py`). It replaces `offset` and pages only the default `created_at` order. The decoder checks the length (128 characters at most) before it decodes, and every bad value gets one fixed 422 that echoes nothing. The condition `(created_at, id) > or < (cursor)` binds typed values on the page statement only; the count stays the count of the whole filter. The response names the next position in `next_cursor`, or null when no row follows.

- **Audit log.** `audit_log_statement` in `backend/app/systems/manage/audit/service.py` is the start of every audit read (list, count, options, record history, export and detail) and adds the bound-organization condition exactly once. Row-level security passes every row with no organization, so this condition is the only filter for account and installation rows. `_member_link_scope` adds a department manager's link check above the partitions (REQ-0006) and no organization condition. The first and cursor pages of a large organization's list read the audit leaves through an index in creation order (the department index for a manager). A small organization's administrator page sorts a bounded set of its own rows, which the two arms of the condition select, and a department manager's page near the end of the department can sort the rows left after the cursor. Known gap: with an action filter, a department page of 50 rows still sorts all its matching rows, and an administrator's page of 25 or 50 rows walks the creation-order index across every organization's rows until it finds its matches. Both pages were slower before keyset paging, when every page sorted all its matches.
- **Relationships.** The page is chosen from `relationship_edges` alone: the readable check, availability and module filters sit in one `EXISTS` correlated to the edge, and the edge index `ix_relationship_edges_org_created (org_id, created_at, id)` gives the order. The records, the field and the modules are joined only for the rows of the page.

## Sheets

OpenView sheets are person-owned grids on one record or one module ([`openview/worksheets/models.py`](../../backend/app/systems/openview/worksheets/models.py), revision [`37bba4c7658e`](../../backend/migrations/versions/37bba4c7658e_worksheets.py)). Every key to another organization table is a composite `(org_id, <column>)` foreign key with `RESTRICT`.

| Table | Content |
| --- | --- |
| `worksheets` | Exactly one of `record_id` and `module_id` (`ck_worksheets_anchor`), `owner_id` (never changes), `title`, the column definitions in `structure` (JSONB), `revision`, and the counters `live_row_count` (at most 10,000) and `data_bytes` (at most 8 MiB). Soft delete. |
| `worksheet_rows` | `data`: one JSONB object keyed by sheet-local column keys, at most 32 KiB (`data_bytes`); `position` and `revision` |
| `worksheet_shares` | One View or Edit share to one person or one group; one live share for each subject (`uq_worksheet_shares_active`) |
| `worksheet_row_links` | One live link for each link cell (`uq_worksheet_row_links_cell`): a target record, or `target_removed` after that record is purged (`ck_worksheet_row_links_target`) |
| `worksheet_row_revisions` | Sheet history: one row for each row create, update, delete or restore. The migration revokes `UPDATE` from `slateops_app`; `DELETE` stays for the purge. |
| `worksheet_realtime_grants` | Presence join grants ([`d60adae1ec28`](../../backend/migrations/versions/d60adae1ec28_worksheet_realtime_grants.py)): not audited, removed with their sheet or person (`CASCADE`) |

A sheet stores no open or private state. The access rule derives it on each read from the owner's membership ([Authentication and authorization](08-authentication-authorization.md#sheets)). The only access column is `memberships.worksheets_released_at`. An invitation that reuses a removed membership sets it ([`access/users/service.py`](../../backend/app/systems/access/users/service.py)), so the sheets that the person made before stay open. The five audited sheet models redact their content and target columns through `__audit_redacted_fields__`: the audit history of a sheet holds no title, structure, cell value, link target or share subject.

Close, reopen and delete of a record or module change no sheet row; the access rule reads the anchor's state. A deleted sheet stays until its record or module is purged. No retention sweep removes it. A purge of records or modules ([`worksheets/lifecycle.py`](../../backend/app/systems/openview/worksheets/lifecycle.py)) deletes their sheets with the rows, shares, links and revisions, one audited ORM delete for each row, children first. It marks links in other sheets to a purged record as `target_removed`. The planner keeps the state of each affected sheet row in the purge digest, so a sheet made after the preview makes the purge refuse. The impact response shows `worksheet_count` only. Known limit (REQ-0026): the purge runs inside the HTTP request ([`sandbox/lifecycle/router.py`](../../backend/app/systems/sandbox/lifecycle/router.py)), and production Caddy waits 60 seconds for `/api` response headers ([`Caddyfile.template`](../../infra/caddy/Caddyfile.template)). A purge of a record that holds a large sheet can pass that limit; the browser then gets a proxy error while the server continues and commits.

## Comms realtime rows

A grant renewal changes only `comms_realtime_grants.expires_at`, and a presence heartbeat changes `comms_presence.last_seen_at` and sometimes `state`. No index holds those columns, so these frequent updates can be HOT, and both tables keep `fillfactor = 80` for the new row versions ([`078b17c76d8a`](../../backend/migrations/versions/078b17c76d8a_comms_realtime_hot_updates.py), plan step 3.6, decision D11). The 30-second sweeps read their organization's rows through the unique keys that start with `org_id`. Realtime authorization does not depend on the dropped indexes: `can_join_realtime_topic` looks a grant up by `(org_id, user_id)` and the topic.

## Schema workflow

1. Change the registered SQLAlchemy model.
2. Generate and review an Alembic revision from `backend/`.
3. Apply `uv run alembic upgrade head` against the admitted Supabase installation with `MIGRATION_DATABASE_URL` as `slateops_owner`.
4. Run `uv run alembic check`; reflection covers application-owned objects and excludes Supabase provider schemas.

Do not edit an applied baseline or use SQLite as a substitute. The new lineage is for fresh installations. No importer is provided for earlier vanilla PostgreSQL application data, Auth accounts, or local filesystem files.
