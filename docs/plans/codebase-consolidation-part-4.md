# Codebase consolidation, Part 4: operations, installer and sample data

> **Status: done (2026-12-27).** All 8 rows are merged, with the defaults of all decisions. O4 is dropped (D7).

This plan replaces the Part 4 cards of [codebase-consolidation](codebase-consolidation.md). The common contract, criteria C-1 to C-8 and the rules for work without the owner are in [that plan](codebase-consolidation.md#parts-4-5-7-and-8-common-contract). Card text before this check: `git show 3d016fd4c:docs/plans/codebase-consolidation.md`.

## Contract

- **Outcome:** each rule of the reset, the installer and the sample packs has one home. A rule that must stay in two languages has a test that compares the copies.
- **Keep:** the data that each sample pack makes, the tables that the reset locks and empties, each refusal of the reset, and each result code of the installer.
- **Not doing:** changes to CI or release workflows, a new installer step, new sample data, and changes to what the reset deletes.
- **Users see:** nothing.

### Extra criteria

| ID | Criterion | Proof |
|---|---|---|
| P4-1 | The reset still refuses the same bad replies | The reset tests pass before and after with no change. They use fakes or an isolated database, never the development stack |
| P4-2 | The sample data does not change | A script writes the full plan of all 7 packs as text, with a fixed date and seed, on the old code and on the new code. The two texts are equal, byte for byte |
| P4-3 | The installer still works | The Windows CI jobs are green. No Windows test runs on this machine |
| P4-4 | The engine stays standalone | No file in `packaging/` imports from `backend/` |

**Never** run the installation-wide reset on the development database. **Security review:** R20 and R23, because the reset deletes accounts and files.

## Order

One row is one PR, except where the table says two commits. The Windows card is last, because only CI can check it.

| Order | Card | Size | After | State |
|---|---|---|---|---|
| 1 | R19a and R19b Installer parity tests (two commits) | S | | done, #333 |
| 2 | O3 Small packaging helpers | S | | done, #334 |
| 3 | O2 Reset lists its tables once | S | | done, #335 |
| 4 | R20 One reader for sign-in accounts | S | | done, #336 |
| 5 | R23 Storage names, limits and listing | M | R20 | done, #337 |
| 6 | R32a Sample packs share their builders | M | D14 | done, #338 |
| 7 | R32b Sample controls share their helpers | S-M | R32a | done, #339 |
| 8 | O1 Windows data-folder rules | S | | done, #340 |
| | O4 CI steps as composite actions | | D7 | dropped if D7 is "No" |

## Decisions

| ID | Question | Default | Blocks |
|---|---|---|---|
| D7 | May a PR change the CI workflow files? | No. A mistake there can stop every check and every release. The cost is that some setup steps stay repeated | O4 |
| D14 | The sample packs have different holiday lists. Which one is right? | Each pack keeps its own list. The holidays that all lists hold come from one shared list, and each pack adds its own days. So no sample data changes | R32a |
| D19 | May a card join two copies with the same body and no bug? | Yes, but only into a file that already owns the rule | O3, R32b |

## What this check corrected

| Card | The old card said | The code says |
|---|---|---|
| R19b | Remove `export-trust` and compare the lists | The [installer plan](windows-installer.md) lists `export-trust`, and `Exec.ps1` says that the engine refuses a job that it does not have yet. So it is planned, not a mistake. It stays, and the test names it. The engine also has five jobs that Windows does not start on purpose: `renew-certificate`, `tick`, `runner-recover`, `runner-adopt`, `package-night` |
| R20 | Three users of one reader | Yes, but only the reset refuses a repeated ID. The two sample readers get this refusal too |
| R23 | One listing | The two listings differ. One stops at 10,000 objects in a folder. The other goes into subfolders and checks each ID. The shared one does both |
| O3 | Export `LOCAL_ENVIRONMENTS` | The lists differ on purpose: `provision_database_role.py` also allows "test". Dropped |
| R32a | 11 or 13 holidays | Four lists: 11, 13, 13 and 15 fixed dates. Local government adds its own days |

### Items of the old cards that need a word

The old card texts name more items than the search for equal code found. This table gives each one a result. For "Not checked", the card compares the copies first. It joins them only if they are equal, and the PR writes the result.

| Card | Item | Result |
|---|---|---|
| O1 | Move the patterns to `Common.ps1` | Stays. Each pattern is written once in PowerShell. R19a compares it with Python |
| O3 | Tests for constants that must stay copied | R19a and R19b do this for the patterns, the job lists and the container flags. No other test was added |
| R32a | `_peso`, `_guest` | Stay, or join only the packs with an equal body |
| R32b | `SIMPLE_FIELD_KINDS` | Three equal copies of the table from field type to config kind. The design schema owns it now as `FIELD_KINDS`, and the sample data reads it there |

## Cards

Run each count command in the root folder.

### R19a and R19b. Installer parity tests

PowerShell and Python each hold the rule for an installation name, a host name, a checksum and the container flags. They run on different machines, so they cannot share code.

- **Do:** Commit 1: tests in `packaging/engine/tests` read the patterns from `Uninstall.ps1` and `Exec.ps1`, and compare them with `core.py`, `answers.py` and `status.py`. Commit 2: one test compares the Windows job list with `JOBS` in `cli.py`, and names the planned job and the five engine jobs; one test compares the container flags in `operations/backups/host.py` with those in `packaging/engine/backups.py`.
- **Keep:** The copies. `Mdns.ps1`, `joblog.py` and `restore_installation.py` differ on purpose. `host.py`, `packaging/engine` and `packaging/backup` stay standalone.
- **Done when:** R19-1: each parity test fails when one character of one copy changes, and passes again after that change is undone. R19-2: a new Windows job that the engine does not have fails the test. No installer file changes, so there is no count.

### O3. Small packaging helpers

- **Do:** Move `_folder`, `_json_tail` and `_unescape` to `packaging/engine/core.py`. Share `_ActionsFormatter` between `release_linux_image.py` and `release_sources.py`.
- **Keep:** Each runnable script still starts alone, with its own `sys.path` line.
- **Done when:** O3-1: the engine tests and `tests/tooling` pass. O3-2: each release script still starts with `--help`.
- **Count:** `git grep -nP 'def _(folder|json_tail|unescape)\(|class _ActionsFormatter' -- packaging scripts`: 8 before, 0 after. The shared names have no underscore.

### O2. Reset lists its tables once

`operations/reset/models.py` holds the table names twice: in `APPLICATION_TABLES` and in a hand-written lock statement of 50 lines.

- **Do:** Build the lock statement from `("alembic_version", *APPLICATION_TABLES)`.
- **Keep:** Do not build it from `DELETE_ORDER`: a table that the reset keeps must also stay locked. The order of the locks stays.
- **Done when:** O2-1: a test shows that the new statement is equal to the old text, except for spaces. O2-2: the table parity tests pass with no change.
- **Changed at the work:** the old text had the same 111 names in another order. The names now follow `APPLICATION_TABLES`. The order has no effect while the application is stopped. Later, the test refactor (PR-07) removed `NOWAIT`: the reset waits up to its 5 s limit for each table. O2-1 compares the names and the lock mode.

### R20. One reader for sign-in accounts

- **Do:** Add `ResetAuth.iter_accounts()` in `operations/reset/auth.py`. The reset, `sample/organization.py` and `sample/removal.py` use it.
- **Keep:** It stops on a repeated ID, an empty email, a page of the wrong size and a total that does not match. The three error texts stay.
- **Done when:** R20-1: one table test sends each bad page through the shared reader, and each one stops the work. R20-2: the reset and sample tests pass with no change.
- **Count:** `git grep -nF 'provider Auth inventory' -- backend/operations`: 12 before, 7 after. The removal keeps one line, because only it reads the application ID of an account.
- **Security review.**

### R23. Storage names, limits and listing

- **Do:** Commit 1: one list of bucket names, and the upload limits come from `MAX_BYTES` and `LOGO_BYTES`. Commit 2: one listing in `operations/storage/listing.py`.
- **Keep:** The product's own storage client stays separate from the reset client. At 10,000 objects in one folder the listing **stops with an error**. It never returns a part of the list. An unknown ID, a repeated name or a reply that is too large also stops it.
- **Done when:** R23-1: a test with 10,001 objects gets an error, not 10,000 names. R23-2: a test with a repeated name, a bad ID and a folder in a folder gives the same result as the old reset listing. R23-3: provisioning sends the same limits as before (10,485,760 and 2,097,152 bytes).
- **Count:** `git grep -nF '"slateops-avatars"' -- backend/operations backend/app`: 4 before, 1 after.
- **Changed at the work:** the old listing stopped at 10,000 *folders*, not at 10,000 objects in one folder. That rule stays as it was: an object limit would break the storage check for a client with many files. So R23-1 tests the folder limit. The reset gets this limit too.
- **Security review.**

### R32a. Sample packs share their builders

Seven sample packs each hold their own copy of the same small builders.

- **Do:** Add `operations/sample/packs/builders.py` with the builders that have the same body in three packs or more: `_field`, `_choice`, `_member`, `_email`, `_module`, `_field_value`, `build_automations`, `report_names`, `date_cluster` and the shared holidays. First write the comparison script of P4-2 and save the old text.
- **Keep:** A builder that differs stays in its pack. No builder gets a mode for one pack. Harbor differs in several places.
- **Done when:** R32a-1: P4-2 passes for all 7 packs. R32a-2: the pack tests pass with no change.
- **Count:** `git grep -nP 'def (_field|_choice|_member|_email|_module|_field_value|build_automations|report_names)\(' -- backend/operations/sample/packs`. 54 before. After: 8 in `builders.py`, plus the packs that differ. The PR names them.
- **Changed at the work:** 12 after: 7 in `builders.py` and 5 in Harbor and School, which differ. `build_automations` needs no function: each pack binds its rules to `resolve_automations`. The search also found equal copies of 14 smaller builders, the list of link kinds, and the number of named first records. They moved too. One-line functions around a pack's own data stay in the pack.

### R32b. Sample controls share their helpers

- **Do:** One `call_route` for the controls whose `call` has the same body. One strict ID check and one loose ID check for the 8 copies. Use `scope.rank` in place of the two level tables. Reuse `_canonical_document` and `_applied_actions`.
- **Keep:** The controls test the product from outside. Each ID check keeps its level: a strict copy stays strict. Do not fix a control to agree with a product defect. Park it and report.
- **Done when:** R32b-1: a table test gives each ID check a normal ID, an ID in capitals, an ID with no dashes and a text. The result is the same as in the old copy. R32b-2: the control tests pass with no change.
- **Count:** `git grep -nP 'def _uuid\(' -- backend/operations`: 8 before, 2 or fewer after. `git grep -nF '"read": 1' -- backend/operations`: 2 before, 0 after.

### O1. Windows data-folder rules

- **Do:** `Initialize-DataFolder` calls `Test-DataFolderChoice` first. The save-report step checks the state folder once, not twice (bug V3B8).
- **Keep:** Each result code, each log line, the label check, and the free-space check. `Mdns.ps1` and `Checks.ps1` differ on purpose.
- **Done when:** O1-1: the Windows jobs in CI are green with no changed assertion. O1-2: the save-report step calls `Test-StateFolder` once.
- **Changed at the work:** both functions call one new function, `Get-DataFolderFact`, because each one writes other log lines. The label check now comes after the folder checks. So a wrong label and a bad folder together give the code of the folder.
- **Stop:** after one red CI run, one fix is allowed. After a second red run, park the card.

## Main risk

The reset deletes accounts and files, so a mistake there costs the most. R20 and R23 only make it stricter, and P4-1 proves this on fakes. The second risk is the installer: only CI can test it, so O1 is last and can be parked without an effect on the other cards.
