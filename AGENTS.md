# Repository Guide

When two rules conflict, the first match wins:

1. The latest user message.
2. Rule zero, the testing rules, and the security rules in this file. `SECURITY.md` wins over its restatement here.
3. The nearest `AGENTS.md`, inside its folder. Read it before you work there.
4. The rest of this file, then skills.

## Rule zero: never run backend and frontend tests at the same time

Together they run 2–3 times slower on the development machine and fail timing-sensitive tests at random.

- Run one heavy side at a time. Backend: pytest batches, coverage, shards, fullstack, smoke. Frontend: Playwright, the frontend build.
- Start nothing else beside a heavy lane: no focused tests, batches, or sample runs.
- Do not lower `--shards` or the Playwright workers without a measured failure.
- Before a full local run, free the machine as [Full local runs](docs/architecture/16-testing-architecture.md#full-local-runs) says.

## Testing rules

These rules are the one source for when tests run.

- **While you work:** use focused tests. Run one relevant batch when the work stabilizes, and reuse passing evidence until the relevant code or setup changes.
- **Before a push, run only:**
  - the fast checks for the changed side: frontend `npm run check`; backend `uv run ruff check . ../scripts ../tests/tooling ../packaging/backup` and `uv run mypy app operations`; `python3 scripts/assertion_guard.py --base <base-ref>` when tests changed;
  - the focused tests and one batch for the changed files and their direct callers (`scripts/run_tests.py ... --match`, or the frontend specs that the change touches).
- **CI runs the heavy suites.** Do not run full coverage, the full Playwright suite, fullstack or reset acceptance, or the smoke suite locally, unless the user asks or CI is unavailable. After the push, read the CI result. Work is done, and a pull request is ready to merge, only when CI is green.
- **Fix failures narrowly.** Reproduce the failure with the focused test, then rerun only the affected batch or check. Never weaken assertions, use blind retries, or remove runner guards. Prove database guarantees on isolated PostgreSQL.
- **If the user skips tests,** stop active runs, start no replacements, and report the omitted checks. Documentation-only edits need no tests.
- **After a push, remove only what this work created:** `slateops-e2e-*` stacks, test processes, dev servers, and scratch files. Never remove the development stack (`slateops-supabase-local-*`) or its volumes, and never run `docker system prune`.

Correct: "Changed `files/service.py`; ruff, mypy and the `tests/files` integration batch pass; pushed; CI coverage green."
Wrong: "Finished a review fix; ran the full backend coverage gate and the full Playwright suite locally to be safe before pushing."

## Scope and approval

- Get approval for scope expansion, unrelated files, new services, unrequested public API/schema/storage/wire-format changes, data deletion, overwriting user work, discarding uncommitted changes, or rewriting Git history. A needed dependency needs no approval.
- If you are about to add an abstraction layer, a configuration surface, a speculative option, or roughly more than five files, stop and reduce the design first.
- A deferred, skipped, or unavailable check is unverified, never passed.
- For a feature, fix, or refactor, use the `sdd-workflow` and `tdd-workflow` skills if your machine has them. Skills are not in Git: refer to a skill by its name, never by a file path.

## Pull requests and the changelog

Fill the three headings of `.github/pull_request_template.md` in plain words: `## What changed`, `## How`, `## Problem solved`. Then add one line under `## [Unreleased]` in `CHANGELOG.md`, in `### Added`, `### Changed`, `### Fixed`, or `### Removed`. Only Dependabot is exempt.

- Write one brief sentence on the result, in words a non-developer understands, then the pull request number.
- An internal change with nothing to see goes under `### Changed` and starts with "Internal:".
- A security fix says only what is now safer, never how the old code could be misused.
- On a merge conflict in `CHANGELOG.md`, keep both lines.

Correct: `- Sheets can be exported as Excel files. (#141)`
Wrong: `- Refactored SheetExportService to use a strategy pattern and added openpyxl writer with streaming support.`

## Releases

A published release reaches every installed customer and cannot be undone. Before any version bump, `Release vX.Y.Z` pull request, tag, release workflow run, or publish, read and follow [docs/release-process.md](docs/release-process.md). Publish only after the owner says so in chat.

## Security

- SEC-R1: Never put details of an unfixed vulnerability in code on `main` in a public issue, PR title/body/comment, commit message, branch name, code comment, or discussion. A problem only in a pull request's unmerged changes may be described in that pull request's review.
- SEC-R3: Never read, print, copy, or send secret values: `.env`, `.env*.local`, provider and application env files, connection strings, provider keys and other credentials, backup repositories and their passwords, export passphrases, and `docker compose config` output without `--quiet`. Keep them out of browser code, tracked files, and reports. Variable names are fine.
- SEC-R8: Never send traffic to an installation other than a local stack that the user runs.
- Before any code review, security test, or security report, read [Reference for automated tools](SECURITY.md#reference-for-automated-tools). It holds SEC-R1 to SEC-R8 and the controls that reviews protect. Submit a vulnerability report only when the user tells you to.

## Setup and commands

- Python `>=3.12,<3.15` and Node `>=24` (`.node-version`). Run Python/uv/Alembic in `backend/` and npm/Playwright in `frontend/`.
- Root `scripts/` is repository automation, `backend/operations/` is operator commands, and `frontend/tooling/` is npm-owned launch plumbing. Add no other product directory named `scripts`.
- Setup and daily commands: `CONTRIBUTING.md`, Local development. Operator contracts: `infra/supabase/README.md`. Release gaps: `infra/supabase/PLAN.md`. Backup and restore: `infra/supabase/RESTORE.md`.
- Never run `docker compose down -v`. The provider volumes hold the installation database, Auth state, and Storage bytes.

## System boundaries

`docs/architecture/README.md` describes the system. Read the numbered document for the area, and cite it when you explain architecture. Never break these rules:

- **Authorization:** one installation holds several organizations, and a request binds one. Every decision goes through `backend/app/systems/access/policy/scope.py`; RLS on `slateops.org_id` is a backstop. An admin manages only their organization, a guest is capped at `read`, no access row means no access, and an unreadable module is hidden (404).
- **Database:** never substitute SQLite for the Supabase PostgreSQL, and never expose `DATABASE_BOOTSTRAP_URL` to application processes. Alembic owns only the application schema; Supabase owns Auth and Storage.
- **Mutations:** only audited, individual ORM changes through `AuditSession`, never bulk or raw ORM mutations.
- **Transport:** only `ENVIRONMENT=development` with a loopback bind relaxes transport controls.
- **Files and events:** private bytes pass through FastAPI, never straight from Storage. SSE carries opaque invalidations, never row snapshots.
- **Production:** one Compose stack per client, on Windows 11 through the Windows installer. FastAPI serves the static Next export, with no Node.js process. macOS is for development only.

## Instruction budget

Agents load these files on every task. Word limits (`wc -w`): this file 1,500; `CLAUDE.md` 500; each scoped `AGENTS.md` 1,200; `DESIGN-RULES.md` 300. Write each rule once, and only if an agent would get it wrong without it. A new rule merges with or replaces an old one. A procedure for one kind of task goes in `docs/`, with one routing line here.
