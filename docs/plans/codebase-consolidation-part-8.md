# Codebase consolidation, Part 8: test helpers

> **Status: done (2026-12-27).** All six cards are merged, with the defaults of all decisions.

This plan replaces the Part 8 cards of [codebase-consolidation](codebase-consolidation.md). The common contract, criteria C-1 to C-8 and the rules for work without the owner are in [that plan](codebase-consolidation.md#parts-4-5-7-and-8-common-contract). Card text before this check: `git show 3d016fd4c:docs/plans/codebase-consolidation.md`.

## Contract

- **Outcome:** when a reply or a sign-in rule changes, one test helper changes, not ten files. A test that could hide a lost job can no longer hide it.
- **Keep:** each test, its name and each assertion.
- **Not doing:** a cleanup of all test files. The seven sample packs also repeat whole tests. They stay, because one shared test would move assertions.
- **Users see:** nothing. No file in `frontend/src`, `backend/app` or `backend/operations` changes.

### Extra criteria

| ID | Criterion | Proof |
|---|---|---|
| P8-1 | No product code changes | The PR has files only in test folders |
| P8-2 | No test is lost | The number of collected tests is the same before and after |
| P8-3 | A shared helper is not weaker than any copy | Where copies differ, the strictest one is the shared one |

## Order

One card is one PR.

| Order | Card | Size | After | State |
|---|---|---|---|---|
| 1 | K1 Tests that can hide a lost job or a closed socket | S | | done, #313 |
| 2 | K2 License and password fakes | S-M | | done, #314 |
| 3 | K4 Small screen-test helpers | S | | done, #315 |
| 4 | K3 List replies | S | | done, #316 |
| 5 | K5 Small server-test helpers | S | | done, #317 |
| 6 | K6 Lighter app for route tests | S | | done, #318 |

## Decisions

D19 of the main plan (join two equal copies: yes) applies here.

## What this check corrected

| Card | The old card said | The code says |
|---|---|---|
| K1 | Share `drain_claims`, which checks the result | Four copies. Two check that each job ran, and two do not. The two loose copies get the check |
| K2 | `install_edition` helper | 15 places install the test license key by hand |
| K3 | 75 and 35 files | `pageOf` already exists in `tests/helpers/pagination.ts`. Only the local copies with the same reply join |
| K4 | One barrier helper | `gate()` and `heldResponse()` exist. Nine files still write their own `deferred` |
| K6 | 14 files | The list is not kept. `rbac/support.py` is first. Then each file that opens a client and does not need the start-up |

### Items of the old cards that need a word

The old card texts name more items than the search for equal code found. This table gives each one a result. For "Not checked", the card compares the copies first. It joins them only if they are equal, and the PR writes the result.

| Card | Item | Result |
|---|---|---|
| K4 | `openAdvanced` | Two local copies joined. The third, in `boards-live-management.spec.ts`, stays: it clicks without a look, so it also proves that the block starts closed |
| K4 | `openViewField`, `systemStatusBody`, `installCommsWorld` | Nothing to join: the first two names are gone, and the third has one copy |
| K5 | `compose_support.py` | Four server tests read the Compose files with the same loader, so they share `load_compose`. The Compose fakes of the runner tests stay, because each fakes another command |
| K5 | `calculated/support.py` | Nothing to join: the builders have other parameters, defaults and IDs |
| K5 | `ok` helper | The three Comms copies are one now, and the two ETag checks too |
| K5 | Sample sign-in | 42 fake sign-in replies and five signed-in clients were equal or almost equal. They are one now, in `client_support.py` |
| K5 | Migration tests | Ten tests open and restore the database with one helper. It always runs `alembic check` at the end, as the strictest copies did |
| K5 | What stays | Equal helpers of one or two lines, and builders of rows that use the IDs of their own file |
| K6 | `rbac/support.py` | Stays. Its tests never open the client with `with`, so the start-up does not run and there is nothing to gain. The same is true for most files that call `create_app()` |
| K6 | Files that change | 13 files, which 279 database tests use. The batch took 100.5 s before and 61.6 s after, with one run each |

## Cards

Run each count command in `frontend/`, and the ones of K1, K2 and K6 in `backend/`.

### K1. Tests that can hide a lost job or a closed socket

- **Do:** Commit 1: add the missing check to the two loose copies, in `test_rule_outside_actions_integration.py` and `test_rule_who_integration.py`, and run them. Commit 2: one `drain_claims` for the four files, with the check. Commit 3: `realtime-client.spec.ts` uses the shared fake socket.
- **Keep:** The most steps that each file allows (10, 12 or 20).
- **Done when:** K1-1: when a job does not run, the shared helper fails the test. K1-2: the four files pass on PostgreSQL.
- **Stop:** if a test fails after commit 1, it can be a real defect. Do not loosen the check. Park the card and report.
- **Count:** `git grep -nP 'def _drain(_claims)?\(' -- tests`: 4 before, 0 after.

### K2. License and password fakes

- **Do:** One `install_edition` in `tests/licensing/support.py`. It also replaces the nine places that change the edition inside a test, and `remove_licenses` replaces the eleven clean-ups. The password fakes with the same answers use `patch_password_boundary`.
- **Keep:** `test_concurrency_integration.py` keeps its own classes, because they wait on purpose. A fake that checks the email or the password keeps that check.
- **Done when:** K2-1: the changed files pass, and the fake still refuses a wrong password.
- **Count:** `git grep -nP 'DEVELOPMENT_PUBLIC_KEY", development_public_key' -- tests`: 15 before, 2 or fewer after.

### K4. Small screen-test helpers

- **Do:** Shared helpers for `deferred`, `documentScrolls`, `installFetch`, `closeMenu`, `scrollToEnd` and the write holder of Kanban and Gantt. `look-strength.spec.ts` holds four color helpers twice; it keeps one of each.
- **Keep:** A helper with the same name and another rule stays. The sign-in specs `api-fetch-session` and `auth-api` stay local.
- **Done when:** K4-1: each changed spec passes, one worker lane at a time.
- **Count:** `git grep -nP '(function|const) deferred\b' -- tests`: 9 before, 2 or fewer after. `git grep -nP '(function|const) documentScrolls\b' -- tests`: 5 before, 2 after (the Reports one allows no extra pixel, so it is stricter and stays).

### K3. List replies

- **Do:** The local `listPage` and `page` helpers with the same reply use `pageOf`. This also covers the two shared post and purge replies that a browser test and an isolated test both write.
- **Keep:** A local helper that makes a wrong page on purpose.
- **Done when:** K3-1: the changed specs pass, and each reply is the same as before.
- **Count:** `git grep -nP 'const (wirePost|purgePreview: BoardPurgePreview)\b' -- tests`: 4 before, 2 after.

### K5. Small server-test helpers

- **Do:** One Git helper for `tests/tooling`, and one place for the small helpers that two or more server test files repeat in one folder, such as `_statements`, `foreign_member`, `review_draft` and `_login_response`.
- **Keep:** `backend/tests` and `tests/tooling` stay separate. A helper that only two folders share stays.
- **Done when:** K5-1: the changed files pass.
- **Count:** `git grep -nP 'def _?git\(' -- ../tests` in `backend/`: 8 before, 2 or fewer after.

### K6. Lighter app for route tests

- **Do:** Route tests that do not need the start-up use `route_app()`. `rbac/support.py` is first.
- **Keep:** Tests of events, of workers and of the start-up use the full app, as `tests/route_app_support.py` says.
- **Done when:** K6-1: the changed files pass. K6-2: the PR shows their run time before and after.

## Main risk

A shared test helper with a mistake can make many tests pass for the wrong reason. So each card first shows that the helper fails when the product is wrong, and only then moves the copies.
