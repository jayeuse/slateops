# Cloud Release QA Plan (Agentic Hands-On E2E)

> **Status: proposed (2027-01-01).**

## Purpose

This plan defines the repeatable, hands-on quality assurance (QA) gate that runs before every cloud release of Slate Operations (`DEPLOYMENT_MODE=cloud`). It complements [docs/hands-on-testing.md](../hands-on-testing.md) (which covers the on-premise development stack) and automated CI suites.

Mocked HTTP suites and unit tests can stay green while real contract mismatches, static-export routing bugs, and cross-role regressions reach users. No cloud release ships until this plan passes on a production-built static preview with zero release-blocking defects.

## Release gate criteria

A cloud release candidate passes QA only when all of these hold:

1. **Zero P0 or P1 defects** across all personas (Server Admin, Org Owner, Org Admin, Manager, Member, Guest, and Signed-Out User).
2. **Zero server errors** on `/server?view=errors` at the end of the sweep, and zero uncaught `pageerror`, `ApiContractError`, or HTTP `5xx` responses.
3. **Production static parity:** Tested against `frontend/out/` served directly by FastAPI (`WEB_ASSETS_ROOT`), with no `next dev` Node.js process.
4. **Desktop and phone usability:** All primary journeys pass at `1440x900` (desktop) and `390x844` (phone) with `0px` horizontal overflow and reachable actions/dialogs.
5. **TDD closure:** Every defect found during QA gets a failing-first automated regression test at the lowest faithful layer, a minimal fix, a fresh `frontend/out/` build, and a hands-on re-test.

## Preview environment contract

Run QA on an isolated, disposable cloud stack so developer data and on-premise volumes are never touched:

| Setting | Requirement |
|---|---|
| **Stack** | Disposable PostgreSQL, Supabase Auth/Storage, and Mailpit (`slateops-e2e-*`). Never touch `slateops-supabase-local-*` or its volumes. |
| **Frontend build** | Production static export (`cd frontend && npm run build`) served directly by FastAPI via `WEB_ASSETS_ROOT=<repo>/frontend/out`. No `next dev` server. |
| **Backend mode** | `DEPLOYMENT_MODE=cloud`, `E2E_BACKGROUND_WORKERS=true`, `ENVIRONMENT=test` (loopback HTTP for frictionless headless Chromium). When verifying TLS/HSTS/`Secure` cookies specifically, run an additional HTTPS pass under `ENVIRONMENT=production`. |
| **Origin parity** | `PUBLIC_ORIGIN` and Supabase GoTrue `SITE_URL` MUST match the exact origin FastAPI listens on (for example `http://localhost:8000`) so email links in Mailpit open directly without URL rewriting. |
| **Credentials** | Generated per run, stored `0600` outside the repo; never printed in chat, logs, or tracked files (SEC-R3). |

### Seeded QA fixtures (isolated per role)

Seed separate organizations and accounts so parallel QA agents do not collide on shared state:

| Fixture | Accounts / Roles | Purpose |
|---|---|---|
| **QA Server Admin** | 1 dedicated `PlatformOperator` account | Tests `/server` without touching the owner's personal admin authenticator. |
| **Org A (Licensed / Office)** | Owner, Admin, Dept Manager, Member (write), Reader (read-only), Guest (read-capped), No-Access Member | Full daily operations across every role and module without Free-plan restrictions. |
| **Org B (Free Plan)** | Owner + 2 members (3 total on 2-seat Free limit) | Tests over-limit read-only banner, seat-limit refusals on invite/join, and Office feature gates. |
| **Org C (Isolation Target)** | Owner + seeded record, board, file, and conversation | Provides valid foreign IDs so Org A/B personas can verify strict cross-org `404` / denial. |
| **Fresh Self-Registered User** | Created live during QA via `/register` + Mailpit | Proves first-run registration, email wording, password setup, empty states, and new-org creation. |

## Agentic execution model

Run QA with **5 parallel QA agents** (one per persona group), each using its own isolated Playwright Chromium browser context (`browser.newContext()`). Never share one browser tab, cookie jar, or `playwright` MCP session across parallel agents.

### Mandatory telemetry per agent

Every agent script attaches automatic watchers on every page it opens:

- `pageerror` (uncaught exceptions)
- `console.error` (excluding expected `401` on initial signed-out `/api/auth/refresh` and expected `403` on intentional negative permission/edition tests)
- HTTP `5xx` responses on any `/api/*` route, plus unexpected `4xx` responses on happy paths
- Visible UI contract failure copy (`"The server returned an unexpected response"`, `"could not be loaded"`, `"Error code "`)
- Horizontal overflow (`document.documentElement.scrollWidth - document.documentElement.clientWidth > 0`) at `390x844`

### Two-stage schedule (prevents global-state races)

1. **Stage 1 — Serial Global Setup (Server Admin agent):**
   - Verifies all 12 `/server` views first.
   - Tests Registration closed vs open, then leaves Registration **Open** and Org A **Licensed (Office)** before Stage 2 starts.
2. **Stage 2 — Parallel Role & Chaos Sweep (5 agents in parallel):**
   - Each agent runs **Part A (Intended Daily Use)** first, then **Part B (Chaotic & Adversarial Operations)**.
   - No Stage 2 agent mutates global server settings or another agent's organization.
3. **Stage 3 — Final Server Audit & Monitoring Accuracy (Server Admin agent):**
   - Opens `/server?view=errors` and verifies **0 server errors** were logged across the entire Stage 2 chaos sweep (and that intentional `4xx` refusals did not leak into Server Errors).
   - Verifies **Server Status & Live Monitoring accuracy** against the real work performed in Stage 2:
     - **Status (`/server`):** All 4 parts show accurate live states, `Database size` is populated and realistic, all 6 cloud workers (including `Account emails`) report accurate live status, and `Version` matches the running server.
     - **Live (`/server?view=live`):** CPU, Memory, DB pool, Server disk, and Database size show real populated values (not `—` or `NaN`); **Requests (15 min)**, **Request traffic & errors**, **Which requests take time**, and **Logs & details** reflect the real Stage 2 traffic (non-zero request counts, real routes, matching status codes); **Uploaded files** reflects files uploaded during Stage 2.
     - **Organizations & Accounts:** Counts, plan tiers (`Office` vs `Free`), seat counts, and newly registered accounts/orgs match the actual actions taken in Stage 2.
   - Downloads the support file and verifies it is non-empty and contains no secrets.

## Persona test charters

### 1. Server Admin (`PlatformOperator`)

**Intended use:**
- Visit all 12 `/server` views: **Status** (confirm `Account emails` worker appears alongside the 5 core workers), **Live** (CPU/memory/requests/workers load with no `ApiContractError`), **Errors**, **Jobs**, **Accounts**, **Registration**, **Organizations**, **Licenses**, **Backups**, **Security**, **Email**, **Updates**.
- Toggle self-registration Closed ↔ Open, set domain rules, and update terms version.
- Inspect Organizations: grant/change license level on Org A, pause and resume a throwaway org, verify paused org blocks member mutations.
- Inspect Accounts: search, view account security/MFA status, verify no private org records leak into `/server`.
- Download the support file and verify it returns valid non-empty content without secrets.
- Verify the local license generator page (S7) produces a valid license file and renders cleanly on desktop and phone.

**Chaotic operations:**
- Rapid double-click on registration toggle and license save.
- Refresh mid-form on Registration and Organization license edits.
- Navigate directly to workspace routes (`/sandbox`, `/openview`, `/access`) and verify a pure `PlatformOperator` cannot enter customer org data.

### 2. Signed-Out User & Org Owner (Org A + Fresh Org)

**Intended use:**
- **Self-registration (S4):** Open `/` signed out, verify registration CTA matches server setting (hidden when closed, shown when open). Register a fresh email, accept terms, confirm Mailpit email wording (no "invited" wording), open link, set password, create a new organization, and verify **Access → People** shows the maker's display name (not just email).
- **Account settings (`/settings`):** Verify profile loads cleanly, edit display name/timezone, verify persistence after reload, verify **Plan** section shows accurate tier/usage, verify **Recovery codes** row stays hidden when Two-step is Off.
- **Invite links (S5):** Create an invite link (with approval required and without), verify one-time URL dialog, open `/join#<token>` signed out and signed in, submit a join request from a non-member, verify live appearance on **Access → Invite links**, approve request, verify approved user enters the org, revoke an active link and verify it stops working.
- **Owner lifecycle:** Verify owner controls (organization rename/settings, ownership transfer or leave guardrails).

**Chaotic operations:**
- Submit `/register` twice rapidly with the same email; submit invalid email, missing terms acceptance, and blocked domain.
- Open an already-used confirmation link or expired/revoked invite link.
- Submit an invite-link join request, withdraw it, and re-submit repeatedly to verify rate/cycle limits.
- Double-click **Make a link** and **Approve** on a join request; refresh immediately after submit.

### 3. Org Admin & Security / MFA / Device Recovery (Org A)

**Intended use:**
- **Access management:** Invite a member by email (Mailpit), manage Groups and department permissions, review Security policy and active sessions.
- **MFA & Recovery codes (S6):** Open `/settings` → **Two-step → Manage…**, enroll TOTP authenticator, verify 10 recovery codes appear, verify focus-loss concealment (`blur` conceals, `focus` restores without clearing codes), test Copy and Download, check `"I saved these codes"` gate, and regenerate codes with password confirmation (verify wrong password fails cleanly).
- **24-hour lost-device recovery (S6):** Sign out, sign in with password → **Lost your device? → I have no code** → enter password → confirm Mailpit email → open `/auth/device` link → confirm 24-hour wait (verify local timezone display) → sign in again to verify `"Device removal scheduled"` screen.
- **Live `"This was not me"` cancel (S6):** With an active 24-hour wait, verify the **Device recovery banner** appears in an already-signed-in workspace session AND inside `OrganizationGate` (account with no org), click **"This was not me"**, verify the confirmation `AlertDialog` opens *above* any modal curtain and cancels the wait cleanly.
- **Recovery-code sign-in (S6):** Sign in with password + one recovery code, verify TOTP device is removed, other sessions end, and the used code cannot be replayed.

**Chaotic operations:**
- Enter wrong 6-digit TOTP codes, malformed recovery codes, and already-used recovery codes.
- Hit Back/Forward/Reload during Step 2 (QR/key) and Step 3 (recovery codes) of MFA setup.
- Replay a `magiclink` device-recovery token on password recovery (and vice versa) — must be rejected.
- Open `/server` as an Org Admin — must be denied/hidden.

### 4. Manager & Daily Workspace Operations (Org A)

**Intended use:**
- **Sandbox & OpenView:** Edit a department/module in Sandbox (as Admin/Owner) or operate published modules (as Manager): create, edit, filter, sort, search, and export records; verify reload persistence.
- **Boards & Calendar:** Create/move cards, checklists, comments, and attachments; verify dates on calendar/gantt views.
- **Sheets:** Create/edit a sheet, add rows, share within permissions, export.
- **OpenComms:** Send messages in a department channel and DM, verify real-time delivery in a second browser context (measure latency), upload/download an attachment (verify bytes stream through `/api/*`, never direct Storage URLs).
- **Notifications & SSE:** Verify unread bell updates live when another user triggers an event.

**Chaotic operations:**
- Double-click Save/Publish/Send on records, cards, and messages.
- Reload mid-edit and verify dirty-state / unsaved-changes behavior does not corrupt saved data.
- Paste long strings, Unicode/emoji, and HTML/script strings (`<script>alert(1)</script>`) into record fields, board cards, and messages — verify plain text rendering (no XSS).
- Upload an unsupported file type or oversized file — verify clean refusal message, no `5xx`.
- Sign out in Tab 1 while Tab 2 is open, then attempt a mutation in Tab 2 — verify clean session-expired handling.

### 5. Member, Guest, Free-Plan Limits & Adversarial Chaos (Org A, B, C)

**Intended use:**
- **Member (Org A):** Read and write only in granted departments; verify restricted modules and Access/Manage admin actions are hidden.
- **Guest (Org A):** Verify read-capped behavior (cannot mutate records, boards, or settings).
- **No-Access Member (Org A):** Verify empty/minimal workspace without errors or leaked modules.
- **Free-Plan Limits (Org B):** Verify over-limit banner appears, member mutations are blocked while admin remediation remains available, Office-only features (such as OpenComms, Dashboards, Reports) show clean edition refusals (never unhandled crashes), and approving a join request over the seat limit is refused cleanly.

**Chaotic & cross-boundary operations:**
- **Direct URL probing:** As Org A Member/Guest, navigate directly to `/server`, `/access`, `/sandbox`, `/manage`, and to valid Org C resource URLs (records, boards, files, conversations). Every unauthorized resource must be hidden (`404`) or cleanly refused (`403`) with zero leaked titles or data.
- **API parameter fuzzing via browser:** Invalid pagination (`limit=-1`, `offset=999999`), nonexistent UUIDs, and stale `If-Match` / revision conflicts (two contexts editing the same record concurrently).
- **Mobile stress (`390x844`):** Navigate sidebar/drawers, open dialogs, fill forms, and submit actions across Landing, Login, Register, `/join`, `/settings`, `/access`, OpenView, Boards, and OpenComms with `0px` horizontal overflow.

## Defect severity and reporting

Every QA agent reports findings in this exact structure:

| Severity | Meaning | Release action |
|---|---|---|
| **P0 (Blocker)** | Crash, `5xx`, auth/authorization bypass, cross-org leak, data loss, broken sign-in/MFA/recovery, or `ApiContractError` breaking a screen. | Must fix with TDD and re-verify before release. |
| **P1 (Release-Blocking)** | Broken primary flow, misleading/broken button, failed email/invite/join flow, or unusable mobile layout (overflow or clipped action). | Must fix with TDD and re-verify before release. |
| **P2 (Follow-Up)** | Minor copy polish, non-blocking visual quirk, or cosmetic issue with an easy workaround. | Log as one-line known item; does not block release. |

Each defect entry must include:
1. **Persona & viewport** (e.g., `Org Admin — 390x844`)
2. **Exact reproduction steps**
3. **Expected vs actual behavior**
4. **Evidence** (`X-Request-Id` / error code, HTTP method/path/status, console message, or DOM snippet)
5. **Suggested lowest test layer** (`isolated`, `pytest`, or `http` spec) for the failing-first regression test

## Cleanup and hygiene

- After the QA pass and any re-tests finish, tear down **only** the disposable `slateops-e2e-*` Compose stack, its temporary directory, and any QA scratch scripts.
- Never run `docker compose down -v` on the on-premise dev stack (`slateops-supabase-local-*`) and never run `docker system prune`.
- Do not commit QA execution logs or run transcripts into `docs/`. Keep only durable contract updates, automated regression tests, and product fixes in Git.
