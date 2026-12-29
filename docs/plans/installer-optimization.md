# Installer optimization

> **Status: in progress (2026-12-29), PR #393 to #400.** S1 to S8 are built. The owner approved the plan and the decisions below on 2026-12-29.

The [installer plan](windows-installer.md) stays the contract for how setup works. This plan makes setup smaller, faster and more reliable, and changes no safety check.

## Outcome

The first Slate Operations release is **v0.0.1**. The trial build 1.0.1 was incomplete, counts as a defect and has no users. Nothing here supports an upgrade from it or its data; its sizes are only the baseline.

| Metric | Baseline (1.0.1) | Target | Measured by |
|---|---|---|---|
| Setup file | 781.0 MB | at most 289 MB (about 272 MB expected) | size cap in the release workflow |
| Total download, PC with WSL 3.0.5 or newer | 1,622.9 MB | at most 1,131 MB | setup file and image manifests |
| Total download, PC that needs WSL | 1,622.9 MB | at most 1,499 MB | the same, plus the WSL package |
| Install time | 352 s, of which the engine 226 s (one PC) | set after the first S1 numbers | `report.json`, `timing.install` |
| Update downtime | not measured | set after the first S1 numbers | `report.json`, `timing.update.downtime_ms` |
| Left on the PC after setup | about 409 MB of archives, and all old images | no archive, at most one prior release | tests and `docker image ls` |
| Dropped connection during a pull | the install fails | 3 tries, then a clear reason | unit tests and the wizard self-test |

## Owner decisions (2026-12-29)

| # | Decision | Effect |
|---|---|---|
| 1 | The setup file stays unsigned | SmartScreen warns, and Smart App Control blocks setup. Signing is not part of this plan |
| 2 | Download the pinned WSL package only when the PC needs it, and check its SHA-256 | A PC without WSL 3.0.5 needs access to GitHub |
| 3 | No "Try again" button (keeps DEC-0038, DEC-0041 and AC-W3) | Retries are automatic; a failed install is removed |
| 4 | Links stay out of the Tab order (keeps AC-W7) | No keyboard access to the wizard links |
| 5 | Inno Setup preset `lzma2/ultra64`, and `ctr` stays in the Linux image | Slower release build, smaller setup file |
| 6 | The first release is v0.0.1 | See [Release](#release) |

## Keep

Inno Setup and one setup file; the 27 checks before Install; the named-pipe bridge with `pipe-test` and R7; the cosign check; SHA-256 before use; the offline first backup with `restic check --read-data`; the health gates; rollback to `<base>-r<n>`; "Keep my data"; no server work before Install (DEC-0041).

## Not doing

| Idea | Reason |
|---|---|
| Pull images in parallel | Docker already downloads 3 layers at once, so a slow link gains nothing. Look again only if S1 shows more than 90 s of idle transfer on a fast link |
| Skip the `api` and `caddy` start before the first backup | The backup needs their stopped containers (`packaging/backup/backup_installation.py`) |
| Work before Install | Breaks DEC-0041 |
| Parallel volume archives, fewer inventories, fewer hash checks | Unproven, or weakens a check |
| Envoy distroless image | Its entrypoint and health check need a shell |
| Separate update file, GHCR pull of our images, silent install, more languages | Breaks the one-file rule or the private builds, or nobody needs it |

## Slices

Each slice is one pull request, with its failing test first. Revert the pull request to undo it.

| Slice | Result | Decisions | Acceptance criteria |
|---|---|---|---|
| **S1** Times and size caps (built) | The report shows where the time goes, and a release cannot grow unseen | `timing` in `report.json` for `receive`, `prepare`, `install` and `update`: milliseconds for each step, `total_ms`, and `downtime_ms` for an update (from the stop of the services until HTTPS answers). Caps in `scripts/release_artifacts.py` (`SIZE_CAPS`), at 1.0.1 plus 5 percent | Every step has an integer time; `downtime_ms` covers exactly the outage; the entry has no personal data; a file one byte above its cap fails the release |
| **S2** Pull retries (built) | A short network drop does not end an install, and a failed pull says why | Class `pull_transient` (connection reset, EOF, broken pipe): 3 tries, waits of 15 and 45 s (`WAITS` in `prefetch.py`). `INSTALL_JOB_MINUTES` 70 in `Wizard.iss`. A text for each `pull_*` class and `insufficient_space` (`EngineFailText`) | A reset, then a good try, ends in `prefetch_done`; each code shows its text; the wizard limit is longer than `PREFETCH_WAIT_SECONDS` |
| **S3** Older setup, space, antivirus text (built) | An older setup file cannot repair a newer installation, and a full `C:` stops before unpacking | `Get-SetupEntry` marks an older setup file (`older`); setup then names both versions, offers to open the installed settings program, and closes (`ShowOlderSetup`). `Test-C07` needs 2 GB on the `{tmp}` drive. The antivirus texts also name `C:\ProgramData\SlateOps` and, after the data folder is chosen, that folder | An older setup offers no Repair and no Update; 1 GB on `C:` with 50 GB on `D:` fails C07 |
| **S4** Faster start (built) | Install, update and restart finish sooner | `api`: `start_period` 60 s, `start_interval` 2 s, with interval 30 s and 3 retries kept. `api-gw`, `db`, `auth`: `start_period` 30 s, `start_interval` 2 s. `storage`, `realtime`: `start_interval` 2 s. `POLL_SECONDS` 1.0 in the engine | An `api` that needs 20 s is healthy in at most 24 s; the steady interval does not change; a broken `api` still fails before `HEALTH_SECONDS` |
| **S5** Smaller images (built) | The setup file loses about 35 MB | One-layer Caddy image that keeps its environment, user, folder, entrypoint and command. zstd layers with OCI media types; BuildKit's highest level packs like `zstd -7`, not like the `zstd -19` of the first estimate, and Caddy 2.11.9 is larger. Measured: Caddy 22.1 MB. Estimated: server 85 MB. Caps: server 90 MB, Caddy 23.2 MB, setup file 289 MB (estimated size: about 272 MB; the owner accepted this limit on 2026-12-29). The `container` check builds, copies and starts the Caddy image. If `skopeo` refuses zstd, drop only zstd | The digest is the same after `docker load`; the Caddy image has one layer, no file capability and `CADDY_VERSION` |
| **S6** Smaller Linux part (built) | The setup file loses about 110 MB, and no archive stays on the disk | Leave out documentation, manuals and other languages, but keep every licence file and the links that `release_linux_image.py` reads. The setup file holds the plain `.tar` with `lzma2/ultra64` and `LZMAUseSeparateProcess=yes`; the release asset stays `.tar.gz`. The build and later package updates use the same dpkg rules (`slateops-excludes`), and the release check refuses a lost licence. `Exec.ps1` keeps its hash check and holds the file while WSL imports it, so no second copy is unpacked. Setup deletes the `{tmp}` copy after the copy to `payload`, and the `payload` copy in the `start-boot` step. Caps: Linux image 246 MB, setup file 705 MB | No licence is missing; package updates do not bring the documentation back; a wrong hash stops the import; no archive stays |
| **S7** WSL package on demand (built) | The setup file loses 368 MB | `wsl_url`, `wsl_version` and `wsl_msi_sha256` in `version.json`. `Save-WslPackage` downloads in the S05 and M05 helpers to `{tmp}\payload` (3 tries, 20 minutes at most); the hash is checked after the download and before `msiexec`. M05 downloads before it asks whether the engine is idle. C12 tests the address only when WSL is needed (`no_github`). Cap: setup file 289 MB with S5 | A PC with WSL 3.0.5 passes C12 with GitHub blocked; a PC that needs WSL stops at C12; a wrong hash never reaches `msiexec` |
| **S8** Clean disk (built) | Updates do not fill the disk | Setup deletes its parts in `<data>\payload` after a finished install or update (`Remove-FinishedPayload`). After the update is recorded as succeeded, the engine removes our images and engine folders other than the current and the prior version (`_prune` in `update.py`); a failure there is only logged | After two updates, the current and one prior release stay, and the payload folder is empty |

## Release

1. After S8, cut `v0.0.1-rc.1` with everything on `main`.
2. The owner does one fresh install on a clean Windows 11 PC or VM without WSL 3.0.5. This proves the WSL download, the Linux import and the times. The update path is proven by `install-proof` in the release workflow.
3. `Release v0.0.1` sets both manifests from 1.0.1 to 0.0.1 and starts the changelog's first release section.
4. Done on 2026-12-29: the 1.0.1 release is a draft again, and its tag stays. Installations read `releases/latest` and compare versions, so a 0.0.1 installation would otherwise offer the defective 1.0.1 as an update.

Stop if a check is red, a digest changes, a licence is missing, the setup file is above its cap, or a security, backup or rollback check gets weaker.

## Risks

| Risk | Answer |
|---|---|
| The office blocks GitHub | Only a PC that needs WSL is affected; C12 stops before any change |
| `skopeo --preserve-digests` refuses zstd layers | Not proven until the first rc; drop only zstd and keep the one-layer Caddy image |
| `lzma2/ultra64` needs more memory or time | Not proven until the first rc; fall back to `lzma2` |

## Known items

- The setup file is unsigned (decision 1).
- `VHD_MIN_GB` is 25, but the space check needs 15 GB.
- The WSL disk file never shrinks after files are deleted.
- An installed PC keeps its first Linux configuration files after an update.
- A forced sign-out skips the cancel question; the next start cleans up.
- `Uninstall.iss` waits with `ping.exe`.
