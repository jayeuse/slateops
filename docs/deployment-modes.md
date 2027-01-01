# On-premise and cloud deployment modes

> **Status: reference (2027-01-01).** Living map of how `on_premise` and `cloud` diverge inside one codebase. Update this document in any pull request that adds a `deployment_mode` branch, an `only_in_the_cloud` route, a `CLOUD_ONLY_PAGES` entry, or an `isCloud` UI behavior.

Slate Operations ships from one repository and switches behavior with one setting: `DEPLOYMENT_MODE` (`on_premise` by default, or `cloud`), defined in `backend/app/core/config/settings.py`.

- **Server authority:** FastAPI enforces every mode rule and returns `deployment_mode` in `GET /api/auth/me` (`backend/app/systems/access/users/profile.py`).
- **Frontend presentation:** Screens read `isCloud(identity)` (`frontend/src/lib/auth-api.ts`) to show or hide cloud controls.
- **Static page guard:** `backend/app/core/static_site.py` returns `404` for `CLOUD_ONLY_PAGES` (`/join`, `/register`, `/auth/device`) when `DEPLOYMENT_MODE=on_premise`.
- **Startup guard:** `backend/app/systems/server/startup.py` refuses to start in `cloud` mode while a `PlatformOperator` still owns an active organization (`require_separated_server_admin`).

## Implemented differences (`main`)

| Area | On-premise (`on_premise`, default) | Cloud (`cloud`) | Primary source paths |
|---|---|---|---|
| **Packaging & host** | One Compose stack per customer on Windows 11 via the Windows installer (`infra/windows/installer/`). | One shared Linux Compose stack managed over SSH (`slateops-cloud`). | `infra/windows/installer/`, `docs/plans/cloud-one-server.md` |
| **Organizations** | One organization per installation. No self-serve creation, pause, or owner-transfer UI. | Many organizations on one installation. Each account may own 1 organization and join unlimited others. Server admin can pause/resume organizations; owners can transfer ownership or leave. | `backend/app/systems/access/auth/organization_router.py`, `ownership_router.py`, `backend/app/systems/server/organizations_router.py` |
| **Server admin (`PlatformOperator`)** | Same account is both installer operator and organization administrator. | Strictly separated account: zero organization memberships, cannot join or open customer data, mandatory two-step sign-in, cannot remove its last TOTP factor, recovered only via SSH or recovery code. | `backend/app/systems/server/access.py`, `separation.py`, `startup.py`, `backend/app/systems/access/identity/server_admin_recovery.py` |
| **Admin console (`/server`)** | Unavailable (`404`). Server health, backups, updates, and licensing live under **Manage**. | Dedicated `/server` screen for the server admin only: Health, Backups, Updates, Accounts, Licenses, Organizations, Registration. Those server-wide tabs are hidden from customer **Manage**. | `backend/app/systems/server/router.py`, `frontend/src/app/(app)/server/page.tsx`, `frontend/src/components/systems/manage/page.tsx` |
| **Licensing & plans** | Signed `.lic` file imported under **Manage → Updates & licensing** (Desk / Office / Headquarters). Local license-file generator runs offline on the vendor machine (`operations.licenses.page`). | Per-account license (`account_licenses`) governs the organization that account owns. Editable level limits (`license_levels`: Free with 2 people, Office, Headquarters). Customers view **Account settings → Plan** and receive `license-changed` notices. | `backend/app/systems/manage/licensing/state.py`, `limits.py`, `backend/app/systems/access/auth/plan_router.py`, `backend/operations/licenses/page.py` |
| **Registration & onboarding** | No self-registration. Administrators invite people by email or personal link. | `/register` with modes `closed` (default), `code` (server-admin codes), or `open`. Same response for known and unknown emails. Background `registration/worker.py` delivers emails and cleans up unfinished sign-ups after 24 hours. | `backend/app/systems/access/registration/`, `backend/app/systems/server/registration_router.py`, `frontend/src/app/register/page.tsx` |
| **Invite links & join requests** | Unavailable (`404`). **Access** has no Invite links tab. | Administrators and owners create shareable `/join` links (approval on by default, optional toggle). Returning/paused/cancelled users always require approval. | `backend/app/systems/access/invite_links/`, `frontend/src/app/join/page.tsx`, `frontend/src/components/systems/access/components/invite-links-view.tsx` |
| **Two-step recovery** | Organization admin resets MFA or local console recovery (`recover_workspace_security.py`). No recovery codes or 24-hour wait (`recovery_codes_left`, `recovery`, and `device_recovery_at` stay `null`). | 10 single-use recovery codes shown once on first TOTP device; password + code removes devices immediately. Without codes: 24-hour email-confirmed wait (`/auth/device`) with open-session stop banners across workspace, account-only, and org-chooser screens. Email password recovery stops open waits and blocks email device recovery until TOTP/code is proven. | `backend/app/systems/access/device_recovery/`, `backend/app/systems/access/identity/mfa.py`, `frontend/src/app/auth/device/page.tsx`, `frontend/src/components/mfa-recovery/` |
| **Cross-org & shared-account boundaries** | Organization admin sees account-level audit rows, security state, and sessions for organization members. | Organization admins cannot reset MFA, trigger recovery, or revoke cross-org sessions of accounts shared with other organizations. Organization audit logs exclude account-level rows (`org_id IS NULL`) and private self `device-recovery` notices. | `backend/app/systems/access/users/security.py`, `sessions_router.py`, `backend/app/systems/manage/audit/service.py`, `listeners.py` |
| **Notifications & live updates** | Core workspace notifications only; no cloud-only notice kinds emitted. | Adds `owner-offer`, `owner-changed`, `join-request`, `device-recovery` (self + admins of MFA-requiring orgs only), `license-changed` (owner's own org only), and server-admin health/release notices. | `backend/app/systems/platform/scheduling/notification_creation.py`, `notification_sources.py`, `backend/app/systems/access/device_recovery/notices.py` |
| **Password rules in UI** | Existing sign-in and password-change rules. | Password change and registration screens fetch live password rules via `/api/auth/password-rules` (`rules_router.py`). | `backend/app/systems/access/auth/rules_router.py`, `frontend/src/app/auth/change-password/page.tsx` |

## Cloud-only routes and pages (return `404` on premise)

Every route group below depends on `only_in_the_cloud` (`backend/app/systems/access/auth/rules_router.py`) or `require_server_admin` (`backend/app/systems/server/access.py`), and every page below is gated by `CLOUD_ONLY_PAGES` (`backend/app/core/static_site.py`) or server-admin routing:

| Surface | Path prefix / route | Source |
|---|---|---|
| Registration | `/api/auth/register*`, `/register` | `backend/app/systems/access/registration/router.py` |
| Password rules | `/api/auth/password-rules` | `backend/app/systems/access/auth/rules_router.py` |
| Create organization | `/api/auth/organizations` | `backend/app/systems/access/auth/organization_router.py` |
| Account plan | `/api/auth/me/plan` | `backend/app/systems/access/auth/plan_router.py` |
| Owner transfer & leave | `/api/auth/owner-offer*`, `/api/auth/leave` | `backend/app/systems/access/auth/ownership_router.py` |
| Invite links & join | `/api/invite-links*`, `/api/join*`, `/join` | `backend/app/systems/access/invite_links/router.py` |
| Recovery codes & lost-device wait | `/api/auth/mfa/recovery-codes`, `/api/auth/mfa/recovery-code`, `/api/auth/mfa/lost-device*`, `/auth/device` | `backend/app/systems/access/device_recovery/router.py` |
| Server admin API & UI | `/api/server/*`, `/server` | `backend/app/systems/server/router.py` |

## Planned divergence (not built yet)

These items are specified in `docs/plans/cloud-service.md` and its linked specs; they apply only to `cloud` mode and keep `on_premise` unchanged:

| Slice | Cloud behavior (planned) | On-premise behavior | Spec / plan |
|---|---|---|---|
| **C5** | Per-organization encrypted `.obk` backup, download, and restore into a new organization; server admin can trigger and restore without downloading. | Unchanged: whole-installation offline backup and restore in **Manage → Backups**. | [cloud-organization-backup.md](specs/cloud-organization-backup.md) |
| **C6** | Self-serve organization and account deletion with waiting period and full row/file purge. | Unchanged. | [cloud-service.md](plans/cloud-service.md) |
| **C7** | Per-organization file storage limits, server-wide account cap, and fair background scheduling. | Unchanged. | [cloud-service.md](plans/cloud-service.md) |
| **C8** | API rate limits across public and authenticated routes. | Shared or cloud-tuned per rate-limit plan. | [api-rate-limits.md](plans/api-rate-limits.md) |
| **C15** | Online whole-server backup while users stay active + SSH extraction of one organization into `.obk`. | Unchanged: format-3 offline installation backup/restore. | [cloud-online-backup.md](specs/cloud-online-backup.md) |
| **C10–C19** | Off-server S3 backup copy, SES/domain email, external message sender, alerts/maintenance/update commands, legal pages, load test, bot-check relay, marketing site, Paddle billing. | Unchanged: customer-owned Windows PC, local SMTP, offline `.lic` license files. | [cloud-service.md](plans/cloud-service.md) |

## Shared core (must stay identical in both modes)

- **Authorization authority:** Every permission check runs through `backend/app/systems/access/policy/scope.py`, backed by PostgreSQL row-level security on `slateops.org_id`.
- **Database & storage boundaries:** Pin-matched Supabase PostgreSQL, Auth, Storage (`slateops-ready` private bucket behind FastAPI), and Realtime; Alembic owns application tables.
- **Audited mutations:** Individual ORM changes through `AuditSession`, never bulk/raw writes.
- **Product modules:** Boards, OpenView, Comms, Sandbox, Sheets, Automations, Views/Reports, and Profile share the same code and behavior in both modes.
