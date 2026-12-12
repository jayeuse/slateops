# Security Architecture

> **Scope:** Implemented application controls and deployment gaps.

FastAPI is the application authorization, data, and static-content boundary.
Supabase Auth verifies email/password credentials and issues provider JWTs.
FastAPI's [identity dependency](../../backend/app/common/dependencies/auth.py)
verifies the signature, issuer, audience, expiry, subject, and provider session
through [`SupabaseAuthClient`](../../backend/app/core/integrations/supabase_auth.py).
It then requires an explicit `users.supabase_user_id` binding to an eligible
Slate Operations profile. A provider account or matching email alone never grants
application access. FastAPI owns the local profile, roles, groups, permissions,
and domain authorization.

[`effective_levels`](../../backend/app/systems/access/policy/scope.py) resolves a
person's access once for each transaction (plan step 3.4,
[`transaction_access.py`](../../backend/app/systems/access/policy/transaction_access.py)).
The stored result is keyed by the transaction's current organization and the person,
tagged with the root transaction, and read-only. These clear it: a commit of the root
transaction, any rollback (a savepoint's too), the end of the root transaction (the only
event of `Session.close()`), a lookup under another root transaction, and a flush that
writes a group, group member, group access row, membership, user, module or department.
A savepoint release does not clear it. Only a lock or a fresh read of a person's
authority resolves it again: `forget_access` drops that person's result and stored
membership in the lock helpers of `checks.py` and `delegation.py`, in
`organization_membership(fresh=True)` (and so `fresh_membership` and
`require_fresh_exact_admin`), in `fresh_user` (`platform/files/access.py`, which file,
Board card, attachment, record link, avatar and profile routes call), and in the Report schedule
manager check, which locks the person's `users` row. A lock of a content row does not
drop it, so a check after such a lock reads the result stored earlier in the
transaction. Three content locks are named exceptions and resolve again after the lock,
so a revocation that committed before the lock is seen: Views `get_view(write=True)`
(update, archive, restore), Reports `_report(lock=True)` (update, archive, restore, a
Report run) and Dashboards `_dashboard(lock=True)` (update, archive, restore).
`create_dashboard` is not an exception: it locks the department row and checks again
with the stored result, which `require_fresh_module_access` replaces with a fresh one
when the new Dashboard names widget sources. A load or reload of a `User` or
`Membership` row drops the result too. That is the only drop for the notification
query (`current_user_notification_query`) and the scheduled post's author check
(`_current_actor`), which reload the person with `populate_existing`, so a test owns it
(`test_a_reload_of_the_person_drops_the_stored_resolution`). Two more callers reload the
person with `populate_existing`: the Comms protected-job password check (`password_admin`
in `comms/jobs/protected.py`) and the Realtime grant cleanup (`revoke_stale` in
`comms/realtime/grants.py`). Both then read the membership fresh
(`require_fresh_exact_admin`, `fresh_membership`), so for them the reload drop is a backup. A caller that passes `now`
or a membership resolves again; the post-lock check of a group delegation passes a fresh
membership, and `require_fresh_module_access`, whose locks hold until commit, stores its
result over any earlier one. Without a lock, a revocation that commits during a request
is not seen by later checks of the same transaction, and account and membership expiry
are checked once for each transaction: the same as one check at the start of the request.

Production browsers use a same-origin Caddy gateway with one FastAPI upstream.
The [cookie helpers](../../backend/app/systems/access/auth/cookies.py) set
Secure, HttpOnly cookies in production. `slateops_access` contains the provider
access JWT; `slateops_refresh` contains an opaque application handle. FastAPI
stores the handle digest and encrypted provider token pair in `identity_sessions`,
along with local expiry and revocation state. A CSRF cookie/token protects
state-changing browser requests. Session listing, self/admin revocation, and
account-disablement checks in
[`provider_sessions.py`](../../backend/app/systems/access/identity/provider_sessions.py)
remain application-owned; a valid provider JWT does not revive a revoked
application session. CLI clients use bearer tokens through the same admission
checks, and mixed cookie/bearer credentials are rejected.

Daily development opens Next.js directly and uses its same-origin
development-only `/api` proxy to reach loopback FastAPI. In
`ENVIRONMENT=development`, local loopback/private/link-local browser origins
and local HTTP are permitted only while FastAPI remains bound to loopback. Test
and production-level Caddy/full-stack paths retain strict origin, host,
response-header, body-limit, concurrency, and rate-limit policy. Test,
production, and non-loopback development require the exact configured Origin.
Relaxed loopback development accepts a missing Origin or a valid local browser
Origin.

Production Uvicorn resolves forwarded client addresses only from the configured
Caddy/API private subnet; Caddy overwrites `X-Forwarded-For` with its socket peer.
IP policy and throttling use that resolved server address, not arbitrary browser
headers. Only Caddy and API may join the trusted network; see the
[proxy boundary](../../infra/supabase/README.md#production-application-overlay).

Supabase Auth owns password credentials and invitation/recovery action tokens;
Slate Operations retains local login throttling. Lifecycle password challenges
reverify through Supabase Auth and require the result to map back to the same
eligible local actor. Supabase Database is PostgreSQL. Separate bootstrap,
application-owner, and constrained-runtime roles isolate provisioning,
Alembic, and request queries. [`migration_scope.py`](../../backend/app/core/database/migration_scope.py)
limits Alembic to application objects; Supabase owns Auth and Storage schemas.
The runtime's only Auth-schema read is the narrowly granted provider-session
liveness check provisioned by
[`provision_database_role.py`](../../backend/operations/provision_database_role.py).
The browser receives no database credentials, and provider user metadata is
never an authorization source.

File metadata and authorization state remain application-owned. File bytes use
opaque keys in the private Supabase Storage `slateops-ready` bucket through a
server-only [Storage client](../../backend/app/systems/platform/files/supabase_storage.py).
FastAPI authorizes every transfer. Uploads pass a file-extension
allowlist, and a [bounded parser subprocess](../../backend/app/systems/platform/files/validation_worker.py)
checks that each file is a real PDF, PNG, JPEG, DOCX, XLSX, or PPTX before the
Storage write. Downloads are served as attachments with `nosniff`. Slate Operations
runs no antivirus scan; type validation is not malware detection. A private
bucket or privileged Storage key does not replace application authorization.

Sheet Excel import (`POST /api/worksheet-import-files`) parses the file in its own
child process ([`import_worker.py`](../../backend/app/systems/openview/worksheets/import_worker.py),
[`import_child.py`](../../backend/app/systems/openview/worksheets/import_child.py)).
The route admits at most 10 MiB and shares the file-processing slots
(`file_transfer_policy` in [`file_transfers.py`](../../backend/app/core/middleware/file_transfers.py)).
Guests cannot import. The parent sends the checked bytes on stdin, gives the child a
minimal environment, discards its stderr, reads a bounded answer, and stops the child
on overflow or after 60 seconds. The child limits CPU time and core files, and on Linux
also its address space. Before python-calamine reads the file, the child applies the
file validator's archive bounds, refuses other formats inside the zip, and pre-scans
the chosen tab with `defusedxml` for the row, column and cell-length limits. Each parse
writes one `worksheets.import.file_parsed` security event with no file content.
Sheet export (CSV, Excel or template) builds the file from the exporter's own masked
view in a separate snapshot transaction. It then checks the exporter's module access,
session and sheet visibility again and commits `worksheets.export.authorized` before it
releases the bytes ([`export.py`](../../backend/app/systems/openview/worksheets/export.py)).
A leave that opens sheets writes `worksheets.opened_on_leave` with a count only
([Authentication and authorization](08-authentication-authorization.md#sheets)).

Conversation attachments use the same inventory and private bucket with a
`comms_attachment` purpose and an organization-bound conversation parent.
[Comms file admission](../../backend/app/systems/comms/files/access.py) requires
current conversation access; uploads additionally require the uploader and
`attachFiles` capability. Transfers recheck authority after provider I/O. Generic
UUID-only file reads do not expose conversation files, and existing administrator
reconciliation also requires current private-parent access. Retained message links
block file/source-record purge without exposing private conversation identifiers.

Ordinary private-conversation readability (D43) remains distinct from privileged
purposes. Report-bound moderation takes no request body and returns only report
metadata, not private message content or an ordinary read grant. Export is an
export-only exact-administrator purpose (D31), with fresh password confirmation
and a recorded reason for private sources, captured authority and current-source
rechecks. It is not a general private-read bypass. A temporary password set by an
administrator is an accepted exception: that administrator can sign in as the
person and read their private conversations. Owners and the actor are refused,
a verified two-step factor needs the audited reset first, and
`identity.temporary_password` records the actor. Retention irreversibly removes
expired content/revisions and fences attachments while confirmed Storage cleanup
finishes; a retained linkage anchor is not restorable content. See the
[API purpose contracts](07-api-architecture.md#ordinary-private-reads-versus-privileged-purposes)
and [Comms lifecycle](09-lifecycle-and-state-management.md#comms-retention-and-durable-work).

Encrypted [backup exports](../../backend/app/systems/manage/backups/downloads.py)
require an eligible administrator and current-password reauthentication through
Supabase Auth. Admission is a short-lived, single-use handle bound to the actor,
session, and export in an HttpOnly, Secure, Strict cookie scoped to the content
path; responses expose only its expiry. The host produces an encrypted Restic
repository archive in its confined export root. The API's read-only export bind
contains finished archives; source repositories, Restic password files, and private
backup configuration are not mounted into it. Content preparation validates the
owned file and commits a `backup.export.download` ATTEMPT before streaming.
An ATTEMPT is not proof that the browser saved the archive.

Audit history is also scope-aware. Administrators can list across departments;
other users must hold department-level `manage` and explicitly filter one
department. Audit-log detail, export, and SecurityEvent access remain
administrator-only ([`audit/router.py`](../../backend/app/systems/manage/audit/router.py)).
The audit listener derives the department from entity ancestry before a purge
removes parent rows ([`department_ancestry.py`](../../backend/app/systems/manage/audit/department_ancestry.py)).

Authenticated SSE continues to carry other application invalidations over
PostgreSQL `LISTEN`/`NOTIFY`. Comms uses private Realtime conversation topics backed
by FastAPI's expiring current-access projection, own-user topics and organization
presence. The five-minute purpose-specific token is not an Auth/API/Storage content
credential. Browser Comms topics are read-only; content and presence/typing commands
remain authorized HTTP operations. Sheet presence is the one browser-written state:
on its own `org:<org>:worksheet:<id>` topic, with a 60-second topic-bound token and
grant issued after a sheet visibility check, a browser tracks only its current cell;
the write policy admits `presence` and nothing else there. Current content access is refused immediately
after removal, while already-joined ID-only delivery may continue until token
expiry. Public channels and row-change subscriptions are not application data paths.

Production Caddy and the development launcher admit only the exact-origin
WebSocket upgrade and inject the gateway key server-side. The server publisher
uses a separate authenticated private listener, unpublished in production;
development loopback publication still requires the server key. Request-buffered
events submit after response completion. Resource-owned durable jobs instead
submit after their own commit/Session close, without awaiting a triggering HTTP
response. Neither path retains a Session or pooled connection through publisher
HTTP I/O, and neither makes network delivery atomic with SQL. See the
[protected runtime boundary](../../SECURITY.md#current-opencomms-runtime-boundary).

Rule text is data, never code: message templates substitute display values of fields the rule's module exposes and never mention anyone, notification text lives in the run summary and is filtered at read time by the reader's current access, and a rule is bounded by 50 rules per module, 10 conditions, 10 actions, 50 notify recipients, the shared event depth stop of 10 and the shared action budget ([`automations/engine.py`](../../backend/app/systems/sandbox/automations/engine.py), [`validate.py`](../../backend/app/systems/sandbox/automations/validate.py)).

A date-reached or scheduled run has no person: its audit entries have no acting user, a condition on who made the change is not met for every operator (negations included), and a status move limited to people is refused. A status path narrows a write but does not control the User field it names: a person with `write` can set a User field such as Approver to themselves and then make the move, unless the path also excludes them through an `except` field, or the move is limited to a group they are not in.

Resource bounds remain concrete, not throughput guarantees. The
[SSE hub](../../backend/app/systems/platform/events/hub.py) uses queues of 32,
four streams per user and a process ceiling of
`min(128, max(1, SERVER_MAX_CONCURRENCY - 8))`. The
[Comms publisher](../../backend/app/systems/comms/realtime/publisher.py) queues
64 batches of at most 100 events, uses one HTTP connection with a one-second
HTTPX timeout configuration, and disables redirects/environment proxies. Its
[transaction buffer](../../backend/app/systems/comms/realtime/publication.py)
is capped at 1024 events. Full queues report safe reason codes and may lose
invalidations; clients must recover through authorized reads. Work hints
(`work_scheduled`, `work_triggers`) carry an organization only and travel on the
same channel to wake background workers; the hub refuses them for every subscriber,
administrators included, before any other rule. Every audited sheet table publishes as the
`worksheets` entity with the sheet ID only, and any other `worksheet*` entity publishes
nothing ([`events/models.py`](../../backend/app/systems/platform/events/models.py),
[`audit/listeners.py`](../../backend/app/systems/manage/audit/listeners.py)). After the
organization checks, the hub delivers a `worksheets` event only when its ID is in the
subscriber's `worksheet_ids`, which the sheet access rule (`visible_worksheet_ids`)
fills when the stream opens and again at each fresh identity check
(`refresh_subscription`). There is no administrator pass, and the access signature
carries the sheet IDs, so a change to the visible set is detected. The
[Compose tenant ceilings](../../infra/supabase/compose.yaml) are 500 concurrent
Realtime users and 1000 events/second, not a guarantee of application throughput.

FastAPI separates exact static exports, `/api`, and
`/api/events`; it never sends UI HTML for an API or missing-asset path. Static
route/asset cache policy and response security headers belong to FastAPI/Caddy,
not a Node.js frontend process. Audit redacts sensitive fields and does not
record raw passwords, tokens, object paths, or bytes.

[`/api/ready`](../../backend/app/main.py) reports bounded Database, Auth,
Storage, and SMTP-configuration component states
([`readiness.py`](../../backend/app/core/readiness.py)). This component report
does not establish mail delivery, schema compatibility, backup integrity, or
complete stack readiness. The encrypted [Restic backup](../../packaging/backup/backup_installation.py)
and [restore](../../packaging/backup/restore_installation.py) commands support the
operator procedure. A guarded production Compose rehearsal exercised TLS trust,
encrypted five-volume restore, restored-file authorization, and service restart
using Linux containers on macOS Docker Desktop. Local encrypted-export verification
is separate from pending production-bind and native-browser gateway acceptance.
Native Linux host boot/reboot and final release acceptance remain pending. The
Windows server path is the setup program with its own WSL2 image and Docker Engine
(`infra/windows/installer/`, `packaging/linux-image/`); its acceptance is limited, as
Deployment Architecture states. macOS is not a server target. The only installer is
the Windows setup program; no Linux or macOS server installer exists. These deployment boundaries must not be described as verified
production controls. See [Deployment Architecture](12-deployment-architecture.md)
and the [Supabase implementation plan](../../infra/supabase/PLAN.md).
