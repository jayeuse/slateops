# Cloud online whole-server backups and organization extraction

> **Status: approved (2026-12-30).** Slice C15 (goal G4, AC-8) of [cloud-service.md](../plans/cloud-service.md). Not built.

Cloud whole-server backups run while people work. One SSH command extracts one organization from a backup without using the live database. This spec needs [cloud-permissions.md](cloud-permissions.md) and aligns with [cloud-accounts.md](cloud-accounts.md), C5, and C10.

## Contract

**Outcome.** In `cloud` mode (`DEPLOYMENT_MODE=cloud`), scheduled and manual whole-server backups run while the server stays open. Restore proves database rows, Storage bytes, and audit seals agree. One SSH command extracts one organization into the C5 archive format without touching the live database.

**Keep**

- On-premise (Windows and Linux without `cloud`): format-3 offline backup (`packaging/backup/backup_installation.py`), format-3 restore (`packaging/backup/restore_installation.py`), runner stop/resume, Compose files, and UI copy.
- One small Linux server (2 GB RAM, 2 vCPU, 30 GB disk), Docker Compose, and the existing encrypted Restic repo. No new service and no paid service.
- Security boundaries: no API internet egress or Docker socket; private bytes behind FastAPI; restored sessions revoked before ingress opens (`SECURITY.md`, `infra/supabase/RESTORE.md`).
- SSH commands (`slateops-cloud`) and `/server` backup routes (`backend/app/systems/server/maintenance_router.py:55-248`).

**Not doing**

| Item | Where |
|---|---|
| Off-server S3 copy and second copy | Slice C10 (reuses the same Restic repo and host lock) |
| Continuous WAL archiving / Barman | Not now: no new service on the 2 GB / 30 GB server. The hourly backup (B7) limits the loss to about one hour. Add WAL archiving when customers need less |
| Live per-organization backup, download, and restore | Slice C5 (C15 calls C5's exporter interface) |
| Maintenance page, update, and resize commands | Slice C13 |

## Why the present backup stops writes

1. `backend/operations/backup_runner.py:381-393` claims a `BackupRun` via `backend/operations/backup_state.py:165-169` and saves audit chain heads (`backend/operations/backups/host.py:387-402`).
2. `backup_runner.py:396-397` stops Compose (`docker compose stop`) and verifies all containers are `exited` with no external volume readers (`host.py:445-467`).
3. `backup_runner.py:400` runs `backup_child` (`backend/operations/backups/archive.py:72-94`) -> `backup_installation.py:455-558`. `_project_inventory` (`:293-336`) refuses running containers. `run_backup` (`:489-551`) tars five volumes (`supabase-db-data`, `supabase-db-config`, `supabase-storage-data`, `supabase-studio-snippets`, `caddy-data`, `:42-49, 97-99`), copies configs/Compose (`:495-520`), writes `manifest.json` (`format_version: 3`, `:521-531`), and runs `restic backup` + `restic check --read-data` (`:533-536`).
4. `backup_runner.py:404` calls `host.resume(journal)` (`backend/operations/backups/docker.py:155-193`) to restart services and check `/api/ready` before `caddy`.

**Stores that must agree**

| Store | Code boundary | What breaks if it moves during copy |
|---|---|---|
| PostgreSQL (`supabase-db-data`): `public`, `auth`, `storage`, `_realtime` | `infra/supabase/compose.yaml:4-37, 55, 199, 223` | Live `tar` copies torn 8 KiB pages and mismatched WAL/control files; cluster may not start. Split dumps break `public.users.supabase_user_id` vs `auth.users` (`PLAN.md:72`) and `public.files` vs `storage.objects`. |
| Audit seals and `audit/seal-heads.json` | `seals.py:347-373`, `verify_audit_seals.py:217-222` | A seal head newer than the DB copy causes `head_mismatch`. |
| Object bytes (`supabase-storage-data`) vs `public.files` and `storage.objects` | `files/service.py:255-305`, `files/purge.py:52-77`, `comms/jobs/export_service.py:274-305`, `check_file_storage.py:102-139` | A delete after DB copy leaves a `ready` row without bytes (`missing_object`, 404). An upload after DB copy leaves orphan bytes on disk. |
| Secrets, env files, Caddyfile, TLS (`caddy-data`) | `backup_installation.py:495-512`, `packaging/cloud/server.py:567, 798` | Key rotation or config edits during copy break decryption of stored DB rows. |

## Design comparison: one consistent point without a stop

Decided limits: no new service, no paid service, 2 GB RAM, 2 vCPU (`t3.small`, 24 s/min CPU credits), 30 GB disk, existing Restic repo. Barman was the first idea: it adds a container, uses RAM and CPU all the time, and can fill the 30 GB disk if WAL stalls.

| Option | Cost | Disk (staging + repo) | Peak RAM | Risk on 2 GB / 30 GB |
|---|---|---|---|---|
| **A. `pg_dump --snapshot` + snapshot-guided Storage copy + delete hold (Recommended)** | $0 | Lowest: staging holds only logical dump (~50–60% of DB, no bloat/WAL). Storage reads from mount; Restic deduplicates per file. | Low (~40–60 MB dump; ~60–100 MB Restic with `GOMAXPROCS=1 GOGC=20`). | Lowest. One atomic DB instant (`public`, `auth`, `storage`, `seal-heads.json`). No WAL-fill risk. Simple org extraction. |
| **B. `pg_basebackup -X stream` + Storage copy + delete hold** | $0 | High: full cluster (bloat, indexes, `_supabase`, WAL, ~2–3× logical size); poorer Restic dedup. | Medium (~80–150 MB). | Medium-high. Needs matching PG binary/config, replication setup, same delete hold, heavier org extraction. |
| **C. `pg_dump` + live Storage copy without delete hold** | $0 | Low staging; copies orphan post-snapshot files. | Low. | **Unacceptable.** Logo/avatar edits, export cleanup, or purges during copy remove needed bytes (`missing_object`). |

**Recommendation: Option A.** Cost: `pg_restore` is slower than raw volume copy on large DBs and holds one read-only transaction while dumping. Solution: close the transaction before file copy and Restic, cap dump at 600 s, keep format-3 for on-premise.

## Rules: online backup (format version 4)

- **B1. Cloud switch.** `host.py:194-205` reads `app.env`. When `DEPLOYMENT_MODE=cloud`, `backup_runner.py` runs format-4 online backup (`packaging/backup/online_backup.py`); else unchanged format-3 offline backup. `backup.json` stays unchanged.
- **B2. Immutable objects.** Keys are unique (`org/<org_id>/<uuid4().hex>`, `user/<user_id>/<uuid4().hex>`, `files/service.py:157-160`; `org/<org>/<job.id.hex>`, `comms/jobs/export_worker.py:214`) with `x-upsert: false` (`supabase_storage.py:67, 138-139`). Existing bytes never change in place. `storage-api:v1.81.0` (`compose.yaml:199-208`) stores each version at `/var/lib/storage/<GLOBAL_S3_BUCKET>/<TENANT_ID>/<bucket_id>/<name>/<version>`, today `/var/lib/storage/stub/stub/...`. The content type and the cache rule are extended attributes of that file (`user.supabase.content-type`, `user.supabase.cache-control`), so each copy keeps extended attributes.
- **B3. Delete hold and drain.** Before the DB snapshot, the runner sets `delete_hold_until = now() + 30 min` on the active `BackupRun` via `backup_state.py` (refreshed every 2 min by `heartbeat`). While any `BackupRun` has `state = 'running'` and `delete_hold_until > now()`:
  - `files/purge.py:52-77` (`delete_and_finalize`: logo `workspace/router.py:220`, avatar `users/profile.py:178`, Comms retention `retention_files.py:107`, reconcile `files/service.py:394`, purge `purge.py:130`) keeps `File.state = 'deleting'`, sets `operation_expires_at = now()`, skips `storage.delete(key)`, and returns normal success.
  - `comms/jobs/export_service.py:289` (`cleanup_artifact`) keeps `cleanup_pending = true` and skips `storage.delete(key)`. C6 deletion calls `backup_delete_hold_active(db)`.
  - **Drain:** If zero `files` are `deleting` and zero `comms_exports` have `cleanup_pending`, drain takes 0 s; else wait up to `2 * SUPABASE_TIMEOUT_SECONDS + 2` s (22 s, `settings.py:97-102`) for pre-hold HTTP calls.
  - **Sweep:** Once the hold clears or expires, a 1-min sweep finishes deferred `deleting` rows (`deletion_origin IN ('logo_replacement','avatar_replacement','comms_retention','manual_purge')`) and `cleanup_artifact`.
- **B4. Atomic DB snapshot.** In `db` (`docker exec` as `supabase_admin`, `idle_in_transaction_session_timeout = '15min'`), run `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();` and with that ID:
  1. Export audit seal heads (`seals.py:347-373`) -> `bundle/audit/seal-heads.json`.
  2. Export `SELECT bucket_id, name, version, (metadata->>'size')::bigint FROM storage.objects WHERE bucket_id IN ('slateops-ready','slateops-avatars') ORDER BY bucket_id, name` -> `bundle/storage/objects-at-snapshot.json`.
  3. Stream `pg_dump --snapshot=<id> --format=custom --compress=0 --schema=public --schema=auth --schema=storage --lock-wait-timeout=5000 --no-sync` to `bundle/db/database.dump` (cap 600 s).
  4. Immediately `ROLLBACK` and close the session before file copy or Restic.
- **B5. Direct Storage copy.** Mount `<project>_supabase-storage-data` read-only at fixed path `/backup-root/bundle/storage-objects`. Check every row in `objects-at-snapshot.json` exists on disk as a regular non-symlink file matching `size_bytes`, and record SHA-256 and bytes in `manifest.json`. Post-snapshot uploads are excluded. Export `caddy-data` read-only to `bundle/volumes/caddy-data.tar` (< 5 MB) and copy configs/Compose as in format 3 (`backup_installation.py:495-516`).
- **B6. Restic backup, release, and check.** Run `restic backup --json --files-from-verbatim` on fixed path `/backup-root/bundle` with `nice -n 10`, `ionice -c 2 -n 7`, `GOMAXPROCS=1`, `GOGC=20`. Then:
  1. Clear `delete_hold_until` before `restic check`.
  2. Run `restic check`, and restore `manifest.json` to check its SHA-256. The first run of each day also runs `restic check --read-data-subset=<weekday>/7`, so each week reads the full repository.
  3. Save `size_bytes` (sum of verified bundle + Storage bytes in `manifest.json`) on `BackupRun`, and write the completion marker (`format_version: 4`).
- **B7. Hourly schedule.** The cloud adds the schedule `hourly` and uses it as its default. A run that is still active at the next hour skips that hour. Retention keeps every run of the last 24 hours, then the newest run of each day until the retention time ends. On-premise keeps `disabled`, `daily` and `weekly`, and never shows `hourly`.

## Rules: impact on the running system

| Factor | Behavior and guard |
|---|---|
| Locks | `pg_dump` takes `ACCESS SHARE` only; normal reads/writes never wait. `--lock-wait-timeout=5000` fails fast in 5 s on DDL. |
| Load | `pg_dump --compress=0` skips DB compression; Restic uses `nice 10`, `ionice 7`, `GOMAXPROCS=1`, `GOGC=20`. Weekly rotating `--read-data-subset` protects `t3.small` CPU credits. |
| Long transactions & `VACUUM` | Snapshot transaction stays open during `pg_dump` only (cap 600 s; session timeout 15 min). `autovacuum` resumes on `ROLLBACK`. |
| Connections | `max_connections` is 100 (`infra/supabase/README.md:135`); 1 API worker uses <= 13 (`packaging/engine/templates/app.env:33-34`). Backup adds 2 connections during `pg_dump` only. |
| Migrations & updates | `slateops-cloud separate` (`server.py:798`) and C13 updates hold `backups.runner_idle` (`STATE/<instance>/lock`, `engine/backups.py:159-166`). No overlap. |
| Second backup | Serialized by `flock` (`host.py:276-291`, exit 2 `runner_busy`), container `slateops-runner` (`engine/backups.py:42`), and `uq_backup_runs_unresolved` (`backups/models.py:121-126`). Extra `/server` clicks queue. |
| Full disk | Pre-flight `statvfs` refuses with `insufficient_space` before dumping if staging free space < `max(2 GiB, 2 * pg_database_size)` or repo free space < 2 GiB. |
| Crash in the middle | No container stopped, so zero outage. Next tick checks child process group (`backup_runner.py:173-190`), cleans staging, runs `restic unlock`, clears the hold, records `interrupted` (or `succeeded` with valid marker), and notifies the server admin. If the timer dies, `delete_hold_until` expires after 30 min. |

## Rules: restore verification (format version 4)

- **R1. Dispatch.** `restore_installation.py` reads `manifest["format_version"]`: format 3 runs unchanged; format 4 calls `packaging/backup/online_restore.py` with the same target preflight, distinct project and `SLATEOPS_INSTANCE_ID`, confirmation, and closed ingress.
- **R2. Execute and finalize.**
  - `--execute`: validates Restic inventory, `manifest.json` (`format_version: 4`), file SHA-256 hashes, and pinned image IDs. Creates target volumes; imports `storage-objects/` into `target_supabase-storage-data` (`1000:1000`) and `caddy-data` into `target_caddy-data`; leaves `target_supabase-db-data` empty; copies `db/database.dump`, `audit/seal-heads.json`, `storage/objects-at-snapshot.json`, `private/`, and `compose/` to `target_directory` (`0700`/`0600`); writes `restore-pending.json` (`format_version: 4`).
  - Operator starts only target `db` (`compose.yaml up -d --no-deps db`, internal network, no host port).
  - `--finalize`: checks target `db` mounts, pinned image, internal network, and `cluster_name == target_instance_id`; pre-creates `slateops_owner`, `slateops_app`, `slateops_runtime`; drops the schemas `auth`, `storage` and `public` of the fresh database; runs `pg_restore --exit-on-error --no-sync`; adds what a dump of three schemas does not carry (R5); runs `_FINALIZE_SQL` and `_SESSION_POSTCONDITION_SQL` (`restore_installation.py:47-69`); writes `restore-finalized.json` (`format_version: 4`, with `manifest_sha256`).
- **R3. Three-way agreement proof.** Operator starts `auth`, `storage`, `realtime`, `api-gw`, runs `provision_database_role.py --confirm`, starts `api`, and runs before opening `caddy`:
  1. `operations/check_file_storage.py --verify-bytes`: checks `public.files`/`comms_exports` vs `storage.objects` (`check_file_storage.py:102-139`) **and** downloads each `ready` object via `SupabaseStorage` to verify bytes and SHA-256 (today it only lists `storage.objects`). Exit 0 required.
  2. `operations/verify_audit_seals.py --heads <target_directory>/audit/seal-heads.json`: exit 0 (`verify_audit_seals.py:199-223`).
  3. `backup_runner.py recover --restore-finalized <target_directory>/restore-finalized.json`: adopts policy and closes the snapshot's `running` run (`restored_runs.py:13-44`).
- **R4. Files around the snapshot.** Post-snapshot uploads are absent from `objects-at-snapshot.json` -> 0 `extra_object`. In-progress `uploading` or `deleting` rows at snapshot pass `check_file_storage.py:39, 127-128`; `uploading` stays unreadable until reconciled (`files/service.py:396-413`), and `deleting` finishes after restore. Post-snapshot deletes were held, so row and bytes stay intact.
- **R5. Not in the dump.** The restore sets these again, and a test compares source and target: `USAGE` on schema `public` for `PUBLIC`; the default privileges of `slateops_owner` for functions (no `EXECUTE` for `PUBLIC`); the membership of `slateops_runtime` in `slateops_app`, the role attributes and the role settings (`provision_database_role.py`); the database setting `app.settings.jwt_exp`; the Realtime tenant, which Realtime makes at its start.

## Rules: extract one organization from a whole-server backup

- **E1. Command.** `sudo slateops-cloud extract-org --snapshot <64-hex-id> --org <org-uuid> --output <new-private-file>` (`packaging/backup/extract_organization.py`). Refuses existing output or non-private parent folder.
- **E2. Isolated ephemeral database.** Starts one temporary PostgreSQL container from the snapshot's pinned `db` image (`--network none`, no ports, temporary volume, `shared_buffers=64MB`, `work_mem=4MB`, `maintenance_work_mem=32MB`, `fsync=off`, `synchronous_commit=off`). Requires >= 512 MiB free RAM unless `--allow-low-memory` (operator can run on a temporary host with the Restic copy). Restores `db/database.dump` there only, never touches the live DB, and removes container and staging in `finally:`.
- **E3. Interface to slice C5.** Calls C5's exporter: `export_organization(db, org_id, read_file_bytes, output_path) -> ExportSummary`, where `db` is a read-only `slateops_runtime` session bound to `org_id` (`apply_connection_scope`), and `read_file_bytes(object_key) -> bytes` reads verified bytes from the snapshot's `storage-objects/`. Writes one mode-`0600` C5 archive plus JSON metadata (`org_id`, `format_version`, `file_count`, `size_bytes`, `sha256`).
- **E4. Isolation check.** Confirms every row belongs to `org_id` (or C5's allowed member columns), every file key starts with `org/<org_id>/`, and zero other-org, `auth.*`, session, license, or server rows appear.

## Server screen: Backups

`/server` renders `BackupPanel` (`server-backups.tsx`, `server-backups-environment.ts`, `mode: "server"`). Retention (`7`, `30`, `90` days; default 30, `policy_default.py:14-15`) stays. The schedules `disabled`, `daily` (02:00) and `weekly` (Sunday 02:00) stay, and the cloud adds `hourly` (B7).

| Element | Present code | Change in `mode === "server"` |
|---|---|---|
| Schedule | `disabled`, `daily`, `weekly` | Add "Every hour" as the default. The history groups the runs of one day |
| Size | Absent on `BackupRun` (`models.py:52-151`, `backup-api.ts:16-33`) | Add nullable `size_bytes` to `BackupRun`, API, `BackupDetail` ("Size"), and `BackupStatusPanel`. On-premise `null` shows `"—"`. |
| "Back up now" | `backup-panel.tsx:467-471` warns of a 1-min stop; `:207, 326` call `markBackupQueued()` | Say "The backup runs in the background while people keep working." Skip `markBackupQueued()`. |
| Completion row | `backup-detail.tsx:101-104` shows "Server restart" | Label `"Completed"` in `mode === "server"`; keep `"Server restart"` in `mode === "manage"`. |
| Warnings & errors | `backup-rules.ts:39-44`; `backup-api.ts:375-390` | Address server admin ("Run backup recovery over SSH..."). Add `insufficient_space` ("Not enough free disk space for a backup"). |

## Where the code changes

| Part | Change |
|---|---|
| `backend/app/systems/manage/backups/` + migration | Nullable `size_bytes` (`BigInteger`, `> 0`), `delete_hold_until` (`timestamptz`), `insufficient_space` on `backup_runs`; the schedule `hourly` in the three checks of `backup_policies` and `backup_runs`, accepted only in `cloud`; `format_version` `3\|4` in `RestoreFinalizedMarker`, `adopt_policy`, `exports.py`; `backup_delete_hold_active(db)` and hold refresh in `heartbeat`. |
| `backend/app/systems/platform/files/` & `comms/jobs/export_service.py` | Add `'manual_purge'` to `ck_files_deletion_origin`; defer `storage.delete(key)` during active hold; 1-min post-hold sweep. |
| `backend/operations/check_file_storage.py` | Add `--verify-bytes` to check byte length and SHA-256 through Storage. |
| `packaging/backup/` | Add `online_backup.py`, `online_restore.py`, `extract_organization.py`, and format-4 dispatch in `restore_installation.py`. Keep `backup_installation.py` untouched. |
| `backend/operations/backup_runner.py`, `backup_state.py`, `backups/archive.py` | Cloud online branch; 2-min heartbeats; `format_version` `3\|4` and `size_bytes`; format-4 recovery without restarts. |
| `packaging/cloud/server.py` | Format-4 online first backup in `install` step 12; add `extract-org` and `backup-check` (`--read-data`). |
| `frontend/src/components/systems/manage/backup-*` | Parse optional `size_bytes`, render Size, add `insufficient_space`, update `mode === "server"` wording, skip `markBackupQueued()`. |

## Acceptance criteria

| ID | Given, when, then | Proof |
|---|---|---|
| AC-1 | Given `cloud` and writes every 200 ms in Org A and Org B during online backup, 0 requests fail, 0 containers stop (`StartedAt` unchanged), `/api/ready` stays 200, and p95 latency < 1.5 s. | Disposable-stack test |
| AC-2 | Given a file uploaded after `pg_export_snapshot()` before Storage copy ends, on restore the file is absent and `check_file_storage.py --verify-bytes` exits 0. | Continuous-write test |
| AC-3 | Given logo, avatar, Comms export cleanup, and manual purge during backup, on restore all four download with matching SHA-256 (`--verify-bytes` exits 0) and purge on live within 2 min after hold release. | Continuous-write test |
| AC-4 | Given an expired `delete_hold_until` from a killed runner, deferred `deleting` rows purge automatically. | PostgreSQL test |
| AC-5 | Given audit hours sealed before and after the snapshot, on restore `verify_audit_seals.py --heads <target>/audit/seal-heads.json` exits 0. | Backup + restore test |
| AC-6 | Given a finalized format-4 restore before ingress opens, 0 `identity_sessions` have `revoked_at IS NULL` or tokens, and a user signs in fresh and reads pre-snapshot data. | Restore test |
| AC-7 | Given staging or repo free space < 2 GiB (or `< 2 * pg_database_size`), backup fails before dumping with `insufficient_space` and live services stay untouched. | Runner test |
| AC-8 | Given a format-4 backup killed mid-upload, on the next tick live containers stay up, hold clears, staging cleans up, run is `interrupted`, server admin gets a notice, and the next backup succeeds. | Runner recovery test |
| AC-9 | Given a running format-4 backup, a second `tick` exits 2 (`runner_busy`) and a queued `/server` backup runs next. | Concurrency test |
| AC-10 | Given a completed and a failed format-4 backup on `GET /api/server/backups`, the completed run returns `size_bytes > 0`, `finished_at`, `verified_at`, `snapshot_id`, and the failed run returns `failure_code`. | API + Playwright |
| AC-11 | Given `cloud` on `/server`, "Back up now" states the server stays open, detail shows Size, and `backupPauseExpected` stays false. | Playwright (desktop + phone) |
| AC-12 | Given no `DEPLOYMENT_MODE`, existing backup, runner, restore, and UI tests pass with zero edits and produce format-3 backups. | Existing suite |
| AC-13 | Given a format-4 snapshot with Org A (5 records, 2 files including one deleted during backup) and Org B (5 records, 2 files), `extract-org` for Org A makes 0 live-DB connections, outputs a valid C5 archive with Org A only (0 Org B/Auth/session/server rows), and removes its ephemeral container. | Extraction test |
| AC-14 | Given available RAM < 512 MiB, `extract-org` without `--allow-low-memory` refuses without starting a second DB container. | Unit test |
| AC-15 | Given `cloud` and the default schedule, a run starts each hour. After 48 hours, all runs of the last 24 hours and one run of the day before exist. On premise, the API refuses `hourly`. | PostgreSQL + runner test |
| AC-16 | Given a finalized format-4 restore, the owners, grants, row rules, constraints, triggers, functions, default privileges, role memberships and role settings equal the source, and each file keeps its content type. | Restore test |

## Slices

Four pull requests, in order, each useful and testable alone.

| Slice | Content | Criteria | Narrowest proof |
|---|---|---|---|
| **S1** | Migration (`size_bytes`, `delete_hold_until`, `insufficient_space`, `manual_purge`), delete hold, deferred deletes, post-hold sweep, `check_file_storage.py --verify-bytes`. | AC-4, AC-12 | `tests/files/`, `tests/operations/` |
| **S2** | `online_backup.py`, `online_restore.py`, format-4 dispatch, rotating `--read-data-subset`, free-space guard, continuous-write backup + restore test. | AC-1–AC-3, AC-5–AC-7, AC-16 | `packaging/backup/tests/test_online_backup_restore.py` |
| **S3** | Cloud runner dispatch, the hourly schedule with its retention, 2-min heartbeats, format-4 recovery, `slateops-cloud install` step 12 + `backup-check`, `/server` API & UI. | AC-8–AC-12, AC-15 | `tests/operations/backups/`, `tests/server/`, Playwright |
| **S4** | `extract_organization.py` and `slateops-cloud extract-org`, ephemeral isolated DB container, C5 exporter wiring. | AC-13, AC-14 | `packaging/backup/tests/test_extract_organization.py`, `packaging/cloud/tests/test_server.py` |

## Decisions

| ID | Decision | Status | Cost -> solution |
|---|---|---|---|
| 1 | Cloud stays open; on-premise keeps format-3 offline | Decided | Two formats -> share config, Restic env, and finalization helpers; isolate format-4 in new modules. |
| 2 | No new/paid service; keep Restic on 2 GB / 30 GB | Decided | A lost server can cost up to one hour of data, not some minutes -> hourly runs (B7) + manual backups; C10 copies the repository off-server. |
| 3 | Logical `pg_dump --snapshot` + read-only Storage copy + delete hold (Option A) | Decided | Slower `pg_restore`; read-only tx during dump -> close tx before file copy, cap dump at 600 s. |
| 4 | Daily `--read-data-subset=<weekday>/7` + manual `backup-check` (`--read-data`) | Decided | Corrupt pack waits up to 6 days -> full metadata check + manifest restore every run; weekly data rotation saves CPU credits. |
| 5 | Defer Storage deletes during backup instead of 503 | Decided | Deleted bytes stay ~1–5 min -> fail-safe 30-min `delete_hold_until` cap + 1-min sweep. |
| 6 | `extract-org` runs ephemeral isolated DB (`--network none`) + C5 exporter | Decided | Needs >= 512 MiB free RAM -> refuse on low memory so operator runs on a temporary host with the Restic copy. |

## Assumptions

- **Load of an hourly run.** Assumed below 5% of the processor time of a `t3.small`. S2 measures it with a database of 1 GB. If it is more, the default becomes every 4 hours.
- **Start of the services after a restore.** The three schemas restore into a fresh database of the pinned image `postgres:17.11.0.004`. Not verified: `auth`, `storage` and `realtime` start on that restored database without a migration error. S2 verifies it.
- **C5 exporter.** C5 is specified in parallel; S4 assumes `(db, org_id, read_file_bytes, output_path)` or adapts a thin wrapper.
- **Timezone.** `policy_default.py:18-28` defaults to `UTC` without an owned org (02:00 UTC = 10:00 Manila). Assumed acceptable.
