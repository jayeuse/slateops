# Testing Architecture

> **Scope:** Test boundaries, repository gates, and acceptance evidence that must remain distinct.

## Backend and provider tests

The [`fullstack_runner.py`](../../backend/tests/fullstack_runner.py) starts a runner-
owned, isolated Supabase Compose stack with fresh per-run database and provider
credentials, private ports, Auth/Storage fixtures, and Mailpit. The runner provisions
application roles, applies and checks Alembic migrations, creates private Storage
buckets, and tears down only the resources it owns. `backend/tests/postgres_runtime.py`
retains a compatibility import surface; the disposable provider implementation is in
`backend/tests/supabase_runtime.py`. Database guarantees are not replaced by SQLite or
by a developer's persistent Supabase project.

Focused pytest cases support repair; the owning backend gate combines the complete
stack-free unit and disposable integration coverage. Separate runner modes include `--backend-coverage-only`,
`--acceptance-only`, and `--browser-only`. From `backend/`, `uv run
python -m tests.fullstack_runner --acceptance-only` exercises the isolated provider,
FastAPI, Caddy gateway, and browser flow under `ENVIRONMENT=test`; that is
local gateway evidence, not public TLS or customer-host acceptance. The [backend
workflow](../../.github/workflows/backend.yml) retains Ruff, mypy, backup contract tests,
tooling tests, and backend coverage as separate checks. Backend coverage must be at
least 90% overall and at least 90% on changed executable lines, with coverage for the
complete application source inventory. Do not lower thresholds or omit source files to
accommodate a change.

The actual client-address [integration proof](../../backend/tests/workspace/test_workspace_security_proxy.py)
requires a native Caddy executable on `PATH`, available IPv6 loopback, and its
owned test listen ports. [`caddy_runtime.py`](../../backend/tests/caddy_runtime.py)
refuses Docker fallback for that IPv6 peer proof. The backend CI coverage shards
are configured to extract the executable from the pinned test Caddy image and add
it to `PATH`; configuration does not establish hosted CI execution or native
deployment acceptance.

CI runs the stack-free tests (`not integration`) in four unit jobs, each with four
workers and `--part N/4`. Twelve integration jobs each run two of 24 shards at the same
time, and each shard has its own disposable stack. Neither a unit part nor an individual
shard applies the coverage thresholds. The `backend-verify` job combines the four unit
parts and all 24 shards, sums their test counts, and applies the 90% overall and
changed-line gates to the complete report. A missing or duplicate unit part or shard, a
skipped test, or evidence from a different source tree fails the gate. A shard reads
only the test files that name `pytest.mark.integration`
([`integration_files.py`](../../backend/tests/integration_files.py)). The unit lane
fails when a file has an integration test and does not name the mark. It skips the files
with the line `pytestmark = pytest.mark.integration`, because they hold no unit test. A
job starts to pull the images before Python installs. These jobs start at once: each
reads the scope itself and stops when the backend did not change. A job that stops
although the backend changed leaves no evidence, so the gate fails.

A push to `main` does not run the heavy lanes again when a green pull request run of the
same workflow tested the same tree: the unit and coverage jobs and `reset-acceptance`, and
the frontend build, isolated, HTTP and `measure` jobs. [`ci_scope.py`](../../scripts/ci_scope.py)
compares the merge commit with its second parent, the head that the pull request run checked
out, and needs every job of that run to be green and none skipped. A direct commit, another
tree, or evidence that it cannot read runs every lane. The light checks, the server image,
and both `verify` jobs always run, and the job summary names the pull request, the run, and
the tree. When one of these jobs could not read the evidence, use "Re-run all jobs".

The two Caddy proofs use fixed
ports, so `fixed_ports` in [`caddy_runtime.py`](../../backend/tests/caddy_runtime.py)
lets one shard at a time own them. A local coverage run keeps the unit lane as one part.
The commands and combine guards live in
[`backend_coverage.py`](../../backend/tests/backend_coverage.py).
`pytest-split` balances the integration shards with
`backend/tests/.test_durations` and the unit parts with
`backend/tests/.test_durations_unit`. Each CI run with these jobs uploads fresh durations in the
`backend-coverage` artifact (`test-durations.json` and `unit-durations.json`); commit
them again when the median test times of the shards or parts, over 3 full runs, spread more than 20%. Locally, a shard uses the last combined run's durations
(`backend/test-results/coverage/test-durations.json`) when they are newer than the
committed file, so new tests stop falling back to the average. Locally,
[`tests.parallel_coverage`](../../backend/tests/parallel_coverage.py) (`uv run python -m
tests.parallel_coverage` from `backend/`) runs: first
the stack-free unit lane with six workers, then three integration-only shards on
their own disposable stacks at the same time, then the same combine step and gates. Each
shard writes to its own folder under `backend/test-results/coverage-shards/`. Each test
stack gets its own `/24` in `10.199.0.0/16`, outside Docker's default address pools, under
a short cross-process allocation lock, so parallel stacks never exhaust those pools. Test
stacks run PostgreSQL without crash durability (`fsync`, `synchronous_commit`, and
`full_page_writes` off) and memoize repeated `docker inspect` answers inside one pytest
process; the per-test guard still checks the connected database identity every time.
That check and the rolled-back test session use one pooled engine per database URL per
pytest process (`backend/tests/database_pool.py`) instead of three new connections per
test. Each connection runs `DISCARD ALL` when it returns to the pool, so the next test
starts from a clean session; a test that must be the database's only consumer disposes
the pools first. Alembic heads are read once per process.
Backend-only stacks (coverage, its shards, and batches) point Auth's email templates at
their own host port, `29000` plus the stack's network block, which is unique per live
stack and below the ephemeral and Kubernetes NodePort ranges. Full-stack and smoke runs
keep port `8008`, where the runner's API serves the templates. The local default
is three integration stacks; do not reduce stack or worker counts without a
measured resource failure. The runner's lower-concurrency controls retain the
same coverage gates.

The committed Auth/Storage reset acceptance has its own mandatory
`--reset-acceptance-only` invocation. CI runs it as the separate `reset-acceptance`
job. This is provider-reset acceptance, not the full-stack/browser `--acceptance-only`
mode. Never run a backend suite beside a frontend suite or build, and never start
another heavy suite beside an active one; each suite keeps its own parallelism.
Ctrl-C, SIGTERM, or SIGHUP stops a runner so it tears down its stacks;
`tests.parallel_coverage` passes the stop to each shard once and waits for its
teardown (bounded, then killed).
The reset mode creates a new disposable stack and selects one fixed, noninteractive
acceptance target. The target is outside ordinary pytest filename discovery because
the reset CLI commits installation-wide cleanup. Public batch target validation and
the application's coverage thresholds remain unchanged; a missing, empty, skipped,
or failing reset acceptance cannot pass the dedicated gate.

Provider acceptance should cover identity binding, revoked-session rejection, invitation
and recovery links, application authorization, denied provider-key access to application
tables, private Storage transfers, file-type validation, integrity checks, and
cleanup/reconciliation. These journeys use only an isolated disposable stack and test
identities. Provider container health alone does not establish application readiness or
prove a user journey. Database-backed tests require the runner-owned target and its
ownership manifest; direct persistent-database fixtures and SQLite substitutions are
outside the supported test boundary.

## Optional mutation lane

Mutation testing is a separate, non-blocking signal for test integrity; it is never part
of a pull request gate. `backend/tests/app_mutation.py` mutates one `app/` module in its
own root against its stack-free owner tests, and `backend/tests/sample_mutation.py` does
the same for `operations/sample`.

From `backend/`, run one module at a time and nothing else beside it (root rule zero):

    uv run python tests/app_mutation.py fields app/systems/sandbox/fields/validation.py run --max-children 6
    uv run python tests/app_mutation.py fields app/systems/sandbox/fields/validation.py results --all true

The scheduled [mutation workflow](../../.github/workflows/mutation.yml) runs weekly and
selects a module when its source or one of its owner tests changed since the last
successful cycle, using [`scripts/mutation.py`](../../scripts/mutation.py) and
[`mutation-baseline.json`](../plans/mutation-baseline.json). A manual dispatch can force
modules with the `modules` input.

A module with a sealed baseline fails the run when its killed count drops or an unnamed
survivor appears; that failure opens one issue. A module with no baseline is a
**proposal**: it runs, its killed count and survivor names are recorded in the artifact
and the job summary, and it never fails the run or blocks `last_success`. Adopt a
proposal in a reviewed commit after classifying each survivor in
[mutation-survivors.md](../plans/mutation-survivors.md); never accept one automatically.

## Frontend and integrated checks

The frontend uses Playwright Test for both `isolated` rules/adapters/state tests
and `http` browser journeys with a mocked `/api`. The isolated project starts no
shared HTTP server; its development-ingress spec exercises an owned Next fixture.
Default HTTP journeys use `frontend/out/` through the test-only ASGI entry over
production `StaticSite`
([`static_export_server.py`](../../backend/tests/static_export_server.py)), not
the FastAPI application or a live Supabase stack. This entry serves production
static routing, cache policy and CSP, but deliberately answers unmocked `/api`
requests with 500; it is not application API or full middleware acceptance.
[`playwright.config.ts`](../../frontend/playwright.config.ts) refuses missing or
stale exports, so build with `npm run build` before HTTP tests. For local debugging,
`PLAYWRIGHT_HTTP_SERVER=dev` opts the same HTTP project into `next dev`; it is not
a separate project or the daily development workflow. Daily `npm run dev` remains
the Next origin proxying `/api` to the local FastAPI process.

The frontend CI workflow ([`frontend.yml`](../../.github/workflows/frontend.yml))
runs `npm run check` and `npm run build` independently, and the isolated job after the
build, because GitHub gives the account about 40 runners at once. Eighteen
duration-balanced HTTP shards install, restore Chromium, and plan their
tests while the build runs. Then each shard repeats the artifact download, for at most
180 seconds, until that one artifact, the static export with its build manifests, arrives. The build job reads the change scope
itself, and `frontend-verify` fails when it skipped the build of a frontend change. [`playwright_shards.py`](../../scripts/playwright_shards.py) uses current
native collection for membership and committed duration weights for assignment. A shard
gets whole files; only a file above the fair share of one shard is divided by test, and
a file with serial tests always stays whole. After the run, the `ran` command fails a shard
that did not run exactly its tests. The shards run `--project=http --workers=2 --test-list=<selected-file>` with the
lockfile-pinned Chromium browser. The isolated CI job uses the configured default
of one worker; local Playwright uses up to three workers. UTC and `en-US` are
pinned in the config. CI allows one retry and local runs allow none; a test that
passes only on its retry must have a current entry in `frontend/tests/flaky.json`,
or `frontend-verify` fails. The `measure` project never retries. Failure contexts/traces and native JSON reports
have their own artifact paths; the `verify` job preserves one required check
(`frontend-verify`; the backend workflow has `backend-verify`). The `measure` job
runs the Comms timeline measurement alone and writes its numbers to the job
summary; `frontend-verify` does not need it, because a shared runner cannot hold
the 300 ms limit. `npm test` on a free machine keeps that limit blocking.
[`package.json`](../../frontend/package.json) declares `check` (formatting, lint,
types, contrast), `build`, `test`, and `verify` (`check` → `build` → `test`), plus
the existing section/affected/full selectors for scoped work. Full verification
runs in CI on the pull request, not after routine edits.

FastAPI HTTP coverage remains the proof for application static-site delivery,
API/static path separation and response security headers. Mocked HTTP browser
journeys do not establish live API authorization or provider behavior. The unified
server-image build verifies packaging, not deployment or production operation.
CI on the pull request is the change-selected full gate
([`ci_scope.py`](../../scripts/ci_scope.py) selects its checks). CI configuration declares checks;
it is not evidence of current-tip local/CI parity, hosted execution or deployment.

The backend runner may build the static frontend for integrated journeys. Browser
workflows use dedicated runner-created identities and isolated services. Preserve
traceable procedures and artifacts for executed E2E acceptance, including command,
working directory, revision, prerequisites, outcome, and report/trace locations;
architecture docs do not record task-run counts or results.

### OpenComms native checks and browser journey

The existing runner's `--comms-realtime-only`, `--comms-jobs-only` and other
`--comms-…-only` native selectors exercise their fixed backend/provider targets;
they are not rendered-browser or complete integrated acceptance. The separate
`--comms-browser-only` selector uses the same guarded disposable Supabase, real
Auth/Mailpit, FastAPI/static export and Caddy/Realtime wiring, and selects only
[`comms-two-account.spec.ts`](../../frontend/tests/fullstack/comms-two-account.spec.ts).
It does not run backend coverage/batches, the admission burst or the operational
checker. It is not a second runner or permission to use a developer's accounts.

The browser fixture defines a journey that provisions its owned administrator, invites
an ordinary member through the actual API/mail flow, and uses separate browser
contexts for send/receive/reply/name assertions. An owned second-organization tab
and independent logout exercise organization/session isolation. Messages, SSE and
WebSockets are not mocked. Credentials remain in the runner's private handoff or
test memory; auth traces, screenshots and video are disabled. Unit/collection/static
checks of the fixture do not prove that the invitation or rendered journey has
executed successfully. Integrated acceptance requires compatible frontend/backend
artifacts and an actual run against the owned provider stack. Execution status and
results belong in run evidence, not this test-boundary description.

Integrated acceptance separately covers the full journey matrix, provider/sample
packs, removal/expiry, reconnect behavior and capacity/latency. Capacity testing
includes a **9000-delivery burst and latency distribution** and **600-event fan-out**;
a two-account functional journey or service handshake does not cover those workloads.
The existing [10k purge case](../../backend/tests/comms/routes/test_comms_purge.py)
has a **15-second timing requirement**; see [active OpenComms risks](20-architecture-risks.md).

Before an authorized measurement window, follow the [root test policy](../../AGENTS.md):
record and stop only authorized development runtimes, preserve all volumes, obtain
the common exclusive heavy-lane lock, and document machine headroom. Never overlap
backend work with frontend tests/builds. Measure the purge case on the freed machine;
if it misses the target, diagnose the actual ORM/driver path before repair and
reverification. Preserve audit/confirmation controls and the timing assertion.
Restore every runtime actually stopped and report any restoration failure.

## Full local runs

Run a full suite locally only when the root test policy allows it. Free the machine first:

1. Stop the dev servers and processes you started (`npm run dev`, `uv run python -m app`,
   preview servers, sample runs, idle agent clients).
2. Stop the owned Supabase stack with `python3 scripts/dev.py stop`.
3. Stop other projects' development containers with `docker stop`, and tell the user which
   ones. Never remove them or their volumes.
4. Check that the `uptime` load is near or below the core count. If the machine is busy,
   report it and do not start.
5. After the run, restart the owned stack (`python3 scripts/dev.py db`) and anything the
   user was using.

Choose worker and stack counts from measurements and record actual runtimes; a slow,
complete, passing run is valid. Preserve hang and deadline protections, required
scenarios, isolation, and cleanup guards. Keep the summaries under
`backend/test-results/` and `frontend/test-results/`, installed dependencies, browsers,
and Docker images for later work. Check the ownership of a stack by its Compose label and
creation time before you remove it.

To repair a failed CI gate, run the fast checks, then:

- Backend: `COVERAGE_BASE_REF=<base-ref> uv run python -m tests.fullstack_runner --backend-coverage-only`
- Frontend: `npm run verify`

Do not rerun them after a passing CI run unless a failure invalidates that evidence.

## Release check

The release check is the release smoke suite plus the full-stack browser journeys. CI
does not run them. Pull request CI and the release workflow are the release gate; run the
release check only when the owner asks, one at a time, under the root test policy:

1. From `backend/`, run `uv run python -m tests.smoke_runner`.
2. When it ends, run `uv run python -m tests.fullstack_runner --acceptance-only` from `backend/`.

## Release smoke suite

The release smoke suite runs one main path per screen against seeded Harbor data. It
belongs to the release check, not to every push.

The runner creates a new disposable stack and builds the static export. FastAPI serves
the export behind the Caddy gateway, as in production; `next dev` is not used. The runner
seeds Harbor Small once through the sample-data seeder (seed 42, anchor date 2026-09-30).
The seeder trusts the gateway's local certificate authority, because the test environment
sends `Secure` session cookies. Two switches exist only for a test stack, and the API refuses
to start with either one outside `ENVIRONMENT=test`:

- `E2E_BACKGROUND_WORKERS=true` runs the automation and scheduling workers, as production
  does. Other test runs drive these workers directly.
- `E2E_SEEDING_WITHOUT_ANONYMOUS_LIMITS=true` turns off the anonymous invitation limit
  (5 completions per 15 minutes from one address) while the seeder completes every invitation.
  The runner then restarts the API without it, so the browser tests run with every limit on.

Playwright signs in once per role (administrator, department lead, service clerk, guest)
and saves each session as a `storageState` file.
The tests in `frontend/tests/fullstack/smoke/` read and edit the seeded data and build no
fixtures. Credentials and saved sessions stay in the private run directory.

Each test carries a feature tag (`@records`, `@boards`, `@access`, `@manage`, `@platform`,
`@sandbox`). `frontend/test-results/smoke-summary.json` records the result, the time of
each stage, the revision, and each test's status, place, title, and duration. It keeps no
credentials; the private run directory is removed after a passing run. A full run takes about eight minutes. Seeding Harbor Small through the seeder takes
about 6.5 minutes of sequential API calls, and the browser suite takes under a minute.

## Test output

Test runs are quiet by default. Drawing a line for each of about 3,000 tests in the
desktop app's terminal slowed the whole machine, so speed comes first:

- The backend runners (`tests.fullstack_runner`, `tests.parallel_coverage`,
  `tests.smoke_runner`) show stage names and the final result. Set
  `SLATEOPS_TEST_PROGRESS=1` to also show one line per finished test (progress, outcome,
  test ID). Parallel coverage puts the shard name in front of each line, for example
  `[2/3]`. The full output stays in the private run log, because it can contain stack
  credentials.
- The frontend suite uses the Playwright `line` reporter.
- The full-stack acceptance and smoke suites run headless. Set `SLATEOPS_E2E_HEADED=1` to
  watch them in a visible browser; CI always runs them headless. Add `--headed` to
  `npm test` to watch the `http` project.

The runners turn SIGTERM and SIGHUP into an interrupt and stop each command's whole
process group before attempting owned-stack cleanup. Cleanup is ownership-guarded,
not a promise that every interrupted run leaves nothing behind. The fullstack runner
removes its private directory after success but can retain failed-run diagnostics,
including credential-bearing files. Check safe cleanup metadata/resource labels;
do not print raw logs, Settings representations or environment files to establish
resource state. Retained diagnostics are not an authorization to delete general history.

## Acceptance boundaries

Compose validation, unit tests, and migrations alone do not establish clean-host
installation, reboot persistence, physical restore, TLS/ingress, or Windows behavior.
A guarded isolated production Compose rehearsal exercised a real five-volume encrypted
backup and restore, TLS trust, authorization and file access, and service restart using
Linux containers on macOS Docker Desktop. Native Linux host installation and post-reboot
recovery remain unaccepted. Windows runs the installer's own WSL2 image, not Docker Desktop.
No automated check starts WSL or the installed stack on Windows: the release install proof
runs on Linux, and the Windows workflows compile the setup file and run script tests only
(`.github/workflows/release.yml`, `.github/workflows/windows-installer.yml`). macOS is a
development workstation only, not a supported server target.

`/api/ready` reports Database, Auth, Storage, and SMTP configuration states.
Acceptance must exercise provider outages, missing mail configuration, and caller
deadlines without spawning replacement work. Production readiness still requires live acceptance; its response
does not establish mail delivery, schema compatibility, or backup integrity. Supabase
Realtime and its Comms authorization/publication paths are implemented; readiness
does not establish end-to-end Realtime delivery. Browser/provider delivery, capacity
and configured gates each require separate acceptance evidence, alongside the
target-platform boundaries above.
Documentation-only edits require diff and link review, not application test execution.
See [Deployment Architecture](12-deployment-architecture.md) for the current release and
restore limits.
