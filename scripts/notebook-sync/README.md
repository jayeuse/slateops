# Notebook sync

Packs the repository into Markdown slices with [Repomix](https://github.com/yamadashy/repomix) and overwrites one fixed Google Doc per slice. A Gemini notebook that has those Docs as sources then reads the latest `main`.

The workflow `.github/workflows/sync-notebook.yml` runs on every push to `main` (only the slices whose files changed) and on a manual run (`all`, or a list of slice ids).

## Files

| File | Purpose |
| --- | --- |
| `slices.json` | The slices: `id`, `title`, `doc_id_env`, `compress`, `include`, `ignore`, `watch_paths`, plus `common_ignore` for all slices. |
| `sync_notebook.py` | Standard-library Python 3 tool: builds, measures and pushes slices. |
| `apps_script_receiver.gs` | Google Apps Script web app that writes a slice into its Doc. No IDs or secrets in it. |

## Slice rules

- Repomix is pinned (`REPOMIX_VERSION` in the tool). Bump it on purpose.
- A Google Doc holds about 1.02M characters. The tool fails above **900,000** and prints a warning above **750,000**. Split a slice in `slices.json` along a folder boundary before it reaches the warning.
- `compress: true` slices (`01*`) pack tree-sitter signatures with comments and blank lines removed: the system map of all code. The `04*` (backend) and `05*` (frontend) slices pack the same code as full source, so the map and the full slices overlap on purpose.
- Left out on purpose: tests, lockfiles, caches, binaries, `.env` files (only `.env.example`), `contracts/openapi.json` (one 1.9M file that cannot fit a Doc; it is generated from the backend routes, and `frontend/api-route-manifest.json` is in `03-contracts`), the sample-pack data under `backend/operations/sample/packs` and `controls`, and three generated plan files (`test-ledger.md`, `mutation-baseline.json`, `mutation-survivors.md`).
- `watch_paths` accept a folder (`backend/app/core/`), an exact file, or a glob where `*` stays in one folder and `**` crosses folders. A change to this folder or to the workflow re-syncs every slice.
- Each Doc starts with a header: slice id, scope, commit SHA, commit time, UTC sync time, character count and headroom, and the last 10 commits.

## Commands

Run from the repository root. Node is needed because Repomix runs through `npx`.

```bash
python3 scripts/notebook-sync/sync_notebook.py --dry-run                      # build .ai-context/, print sizes, no network
python3 scripts/notebook-sync/sync_notebook.py --dry-run --slices 03-contracts
python3 scripts/notebook-sync/sync_notebook.py --changed-only --base-ref <sha> # only affected slices
```

`--dry-run` exits non-zero when a slice is over the cap. A real run builds every selected slice first and pushes nothing if one fails to build or is too large.

## One-time setup

1. Create one empty Google Doc per slice in `slices.json` and add them as sources in the notebook.
2. In Apps Script, paste `apps_script_receiver.gs`. In Project Settings, set Script properties `SYNC_SECRET` (a long random string) and `ALLOWED_DOC_IDS` (the Doc IDs, comma-separated).
3. Deploy as a web app: execute as you, access "Anyone". Copy the web app URL.
4. In GitHub, add repository secrets: `GDRIVE_SYNC_URL` (the web app URL), `GDRIVE_SYNC_SECRET` (the same value as `SYNC_SECRET`), and one secret per `doc_id_env` in `slices.json` holding that slice's Doc ID.
5. Run the workflow once by hand with `slices` set to `all`.

After you edit the receiver, create a new deployment version; the old version keeps running until you do.

## Adding or splitting a slice

1. Edit `slices.json`. Give the slice a new `doc_id_env`.
2. Add `<doc_id_env>: ${{ secrets.<doc_id_env> }}` to the sync step in the workflow. A test fails if a variable is missing there.
3. Create the Doc, add its ID to the secret and to `ALLOWED_DOC_IDS`.

## Failure behavior

- The tool never prints the URL, the secret or a Doc ID. Network errors print only the error class or the HTTP status.
- A response counts only if its body is JSON with `ok` true and the right `docId`. Apps Script answers HTTP 200 with an HTML page on a script or sign-in error; that fails the run.
- Timeouts, HTTP 5xx and 429, and a busy lock retry up to 4 attempts with growing delays. Each request waits at most 60 seconds.
- Runs queue one after another (`cancel-in-progress: false`). GitHub keeps only the newest waiting run, so if three pushes arrive during one run, the middle push's changes are skipped by `--changed-only`. After a burst of pushes, or after a failed run that you cannot re-run, start the workflow by hand with `all`.
- A new top-level folder (for example `backend/app/systems/<new>/`) is in no slice until you add it to `slices.json`. Compare `git ls-files` with the slice `include` lists when you add one.
- Until the Docs and secrets exist, every run fails on "missing environment variables". Do the one-time setup first.
