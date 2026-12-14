# SlateOpsApp host ↔ UI contract (normative)

`SlateOpsApp.exe` replaces the Inno Setup wizard for Install, Update, Maintenance and Uninstall. A C#/.NET 8 host owns everything privileged. A React UI owns pixels, navigation and live validation. This file is the only interface between them. Only the parent (Claude) edits it; if a side needs a change, report it and stop.

Behavior source: `docs/specs/windows-installer-wizard.md` (screens, copy rules) and `docs/plans/windows-installer.md` (technical contract). Current behavior to port: `wizard/*.iss` (Pascal), `scripts/**` (kept unchanged, Windows PowerShell 5.1), `packaging/engine/**` (kept unchanged).

## 1. Process and CLI

`SlateOpsApp.exe --mode=setup|update|maintenance|uninstall [--resume] [--setup-path=<file>] [--dev-url=<url>]`

- `--mode` is required, except when the stub starts the app with no arguments at all (double-click): that is a plain setup run. Setup mode asks `Get-SetupEntry` (via helper `state-check`) and routes to Welcome, Welcome-back, Kept-data, or hands off to the Update or Maintenance screen group. `update` forces the Update group. `--resume` is new: after the `Prepare this PC` restart the app resumes from the saved progress. It carries no secrets.
- `--setup-path=<file>` is the stub's own path (`{srcexe}`), forwarded by the stub on every launch. The host forwards it to the helper as `-SetupPath` for `save-progress`/`Register-SetupResume` (the per-run stage folder is deleted on exit, so the app directory itself is not a valid setup path). Setup-only, like `--resume`.
- Elevation: manifest `requireAdministrator`. One instance per mode (named mutex); a second start focuses the first.
- `--dev-url` is honored only in Debug builds (loads the Vite dev server).
- Exit codes: 0 done or user closed after success, 1 cancelled, 2 failed, 3 WebView2 Runtime missing, 4 state folder unsafe.

## 2. WebView2 rules (host)

- UI assets are embedded in the exe and served from `https://app.slateops.invalid/` through `WebResourceRequested`. No network, no `file://`.
- CSP header on every response: `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.
- Release: DevTools off, default context menu off, zoom off (Ctrl+wheel, pinch), drag-drop off, status bar off, autofill off, new windows blocked. External navigation is blocked; `app.openExternal` opens `https://` URLs on an allow-list (`https://*.local`, `https://github.com/jayeuse/*`) in the default browser as the original user.
- `userDataFolder`: a fresh per-process folder `SlateOps-<pid>-<guid>` in the system temp dir, created with a protected DACL for Administrators and SYSTEM only in one call (no inheritance; fails if it already exists). It is never under `C:\ProgramData\SlateOps`, so a fresh install's state-folder check stays clean. Delete it on exit and sweep stale ones at start. Never under `C:\Program Files`.
- Missing WebView2 Runtime: show a native Win32 message (`TaskDialog`) with the evergreen download link and exit 3.
- Window: native chrome, `DwmSetWindowAttribute` dark title bar and Mica where available, per-monitor-v2 DPI, 1040×720 default, 880×620 minimum, centered, resizable. Window title `Slate Operations`.

## 3. Message envelope

Transport: `chrome.webview.postMessage(obj)` (UI→host) and `PostWebMessageAsJson` (host→UI). The UI subscribes with `window.chrome.webview.addEventListener("message", e => handler(e.data))`. Every message is a JSON object with `"v":1`.

```
UI→host  { v:1, id:"<uuid>", type:"call",   method:"<name>", params:{...} }
host→UI  { v:1, id:"<same>", type:"result", ok:true,  value:{...} }
host→UI  { v:1, id:"<same>", type:"result", ok:false, error:{ code:"<snake>", message:"<plain English>" } }
host→UI  { v:1, type:"event", event:"<name>", data:{...} }
```

- The host rejects unknown methods with `method_unknown` and malformed params with `params_invalid`. The UI never receives a stack trace, a path outside the allowed set, or a secret.
- A call never blocks the UI: long work returns `{ jobId }` at once and reports through events.
- The UI ships a **mock host** (`ui/src/ipc/mock`) that implements this contract from fixtures. All UI work and screenshots use it.

## 4. Secrets

- Secret names: `adminPassword`, `smtpPassword`. Secrets travel only UI→host in `secret.set` and are never returned, logged, put in events, URLs, `localStorage`, `sessionStorage`, `IndexedDB`, cookies, command lines, environment variables, scheduled-task properties or files.
- The host keeps a secret in a pinned `byte[]` and zeroes it when used or on `secret.clear`. The UI clears its own copy right after `secret.set` returns.
- A job that needs secrets names them in `exec.start.secrets`. The host opens the per-request named pipe exactly as `Wizard.iss:1917-1946` and `Exec.ps1:299-390` define (name `\\.\pipe\SlateOps-<requestId>`, first instance, reject-remote, owner Administrators, access Administrators + `slateops-svc` only, 8-digit length frame). The host writes the JSON that the engine job expects — protocol names mapped to engine keys (`adminPassword`→`admin_password`, `smtpPassword`→`password`) — and never writes the pipe content anywhere else. No file fallback.
- The recovery key leaves a job only through the pipe output. The host emits it once as `recovery.key` and keeps it only in memory for `recovery.save` and `recovery.print`. The UI shows it in a recessed well and drops it on `recovery.discard` or when the page unmounts.
- Zero secrets on disk across the `Prepare this PC` restart: nothing secret exists before the Install click.

## 5. Methods

Params and values are JSON. `Code` strings are the helper result `code` values from `setup-helper.ps1`. All methods return `{ok:false}` with a stable `code` on refusal.

### app
- `app.init` → `{ mode, resume, version, runId, installedVersion?, theme:"light"|"dark", highContrast, dpiScale, osBuild, locale:"en", entry?:{screen,next,welcomeBack?,unsafeCode?}, devBuild }` (`runId` is the host's run ID; the UI uses it in every `exec.start` input.)
- `app.openExternal {url}` → `{}`
- `app.close {exitCode}` → no value; the host exits after the UI's last event.
- `app.setBusy {busy}` → `{}`: the host blocks window close while busy and emits `app.closeRequested` instead.
- event `theme.changed {theme, highContrast}`; event `app.closeRequested {}`.

### helper (short allow-listed PowerShell work)
- `helper.run {action, args?:{...}, limitMs?}` → `{code, ...resultFields}`. The host runs `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <scripts>\setup-helper.ps1 -Action <action> -RunId <guid> -OutFile <file> [extra]` and reads the result file, exactly as `Wizard.iss:566-612`. Result, input and progress files live in `<appDir>\run\<runId>\`, inside the helper root (`setup-helper.ps1` `$helperRoot`), never in the temp folder. `action` must be in the `setup-helper.ps1` `ValidateSet`; the host validates every argument against the same patterns before spawning. Default limits are the Pascal constants in `Limits.cs` (see §7). Typed UI wrappers exist per action (`checkPc`, `dataCheck`, `nameCheck`, `drives`, `driveCheck`, `prepareBackup`, `keptRead`, `printers`, `httpsCheck`, `reportCollect`, `reportZip`, …).
- `helper.runLong {action, args?, limitMs?}` → `{jobId}`; events as for exec jobs. Used for `check`, `service`, `import-distro`-adjacent steps and `windows-steps`.

### exec (engine and Windows jobs through `\SlateOps\Exec`)
- `exec.start {job, input?:{...}, secrets?:[name], limitMinutes?}` → `{jobId, requestId}`. `job` must be in `Exec.ps1` `EngineJobs` or `WindowsJobs`. The host builds the JSON on stdin from `input` plus held secrets, submits `job -Job <name> -RequestId <guid>`, then polls `job-result` every 15 s with the AC-W8 rules (`Wizard.iss:2256-2349`): the limit holds even when the result file is never seen.
- `exec.cancel {jobId}` → `{}` (helper `job-stop`).
- event `exec.progress {jobId, job, key, n, total, state:"start"|"done", at}`: parsed only from the strict stderr line `progress <job> <n>/<t> <key> <start|done>` (`packaging/engine/progress.py`, `Wizard.iss:2049`); the last complete line wins; anything else is dropped. `at` is host milliseconds since process start.
- event `exec.slow {jobId, afterMs}`: the job passed its "slow" threshold; the UI shows the slow line.
- event `exec.done {jobId, ok, code, detail?}`. `detail` is the engine's redacted `detail` (AC-O9).
- Job result payload for a known job is returned in `exec.done.result` (small JSON, no secrets).

### secret
- `secret.set {name, value}` → `{}` ; `secret.clear {name?}` → `{}`; `secret.has {name}` → `{set:boolean}`.
- Host re-validates `adminPassword` (≥12 code points, ≤72 UTF-8 bytes, no control characters) and returns `password_invalid` with the same `code`s as `PasswordProblem` (`Wizard.iss:4383-4413`).

### recovery
- event `recovery.key {key, groups}` (once). `recovery.save {drive}` → `{path}` (never the backup drive — the host reads it from install state `windows-changes.json`, `Wizard.iss` `s14_backup_drive` rule). `recovery.print {}` → `{}` (paper printers only; file printers refused). `recovery.discard {}` → `{}`. `recovery.listUsb {}` → `{drives:[{letter,label}]}`.

### dialogs (native Win32, `IFileDialog`)
- `dialog.pickFolder {purpose:"program"|"data"|"backup", initial?}` → `{path|null}`. The host validates fixed-NTFS, not USB or network, and returns free space: `{path, driveLetter, freeBytes, fixedNtfs}`.
- `dialog.saveFile {purpose:"report"|"recoveryKey", suggestedName}` → `{path|null}`.

### registration (host-internal; the UI only triggers phases)
- `registration.apply {phase}` → `{}`. `phase` ∈ `install`, `update`, `uninstall`. `install` writes `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps` (`DisplayName`, `DisplayVersion`, `DisplayIcon`, `Publisher`, `InstallLocation`, `UninstallString` = `"<app>\SlateOpsApp.exe" --mode=uninstall`, `ModifyPath` = `"<app>\SlateOpsApp.exe" --mode=maintenance`, `NoModify`=0, `NoRepair`=1), the Start-menu shortcut `Slate Operations settings`, and the desktop address shortcut as an INI `.url` file (`URL=https://<label>.local`, label from install state; skipped when unknown). There is no Save report shortcut: no CLI mode saves a report headlessly, and `--mode=maintenance` already offers Save report. The PowerShell side must read the new key and still read the old `{8B0C1D7E-…}_is1` key during migration (`Checks.ps1:44`, `Get-InstalledProgram`).
- `resume.register {}` / `resume.clear {}`: via the existing `Register-SetupResume` logic the helper writes HKCU RunOnce `SlateOpsSetup` = `explorer.exe "<setup>"` and the desktop shortcut `Continue Slate Operations setup` for the stub's own path. The host takes that path from `--setup-path` (never from UI params) and forwards it as `-SetupPath`; it writes no shortcut itself.

### log
- `log.append {level, message}` → `{}`: host redacts, caps at 4 KiB per call, writes to `%ProgramData%\SlateOps\logs\app-<date>.log`. Lines are held in memory until the helper reports the state folder safe, so a fresh PC writes nothing under the state root.

## 6. Screen state ownership

UI owns: navigation, every screen state, all copy, input validation for live feedback (ports of `ValidEmail`, `PasswordProblem`, `ValidLabel`, `LabelFromName`, `UserFromName` with the same limits), the progress model (weights, monotonic bar, time text; ports of `Bar*`), the QR code (bundled library, offline), keyboard and focus behavior.
Host owns: every call that touches the OS, WSL, files, registry, printers, pipes or processes; every timeout; the allow-lists; SemVer comparison (helper `Compare-ReleaseVersion`); RunOnce and shortcuts; cancel and removal ordering (Keep-my-data rename verified before and after `wsl --unregister`, `Uninstall.iss:386-464`).

## 7. Limits (host constants, keep the Pascal values)

`HELPER_LIMIT_MS=600000`, `CHECK_LIMIT_MS=300000`, `DATA_CHECK_MS=60000`, `NAME_CHECK_MS=30000`, `DATA_LIMIT_MS=1800000`, `INSTALL_STEP_MS=600000`, `INSTALL_JOB_MINUTES=45`, `UPDATE_JOB_MINUTES=60`, `RESTORE_MINUTES=300`, `JOB_ASK_MS=15000`, `JOB_ANSWER_MS=120000`, `WSL_LIMIT_MS=1800000` with 3×60 s on MSI 1618, `RECEIVE_BUSY_TRIES=10`, uninstall `U_SHORT_SEC=60 U_STOP=720 U_DATA=660 U_WINDOWS=180 U_REPORT=300`. Values come from `Wizard.iss:55-119`, `Maintenance.iss`, `Uninstall.iss:46-71`; the host reads them from one `Limits.cs`.

## 8. Theme and visuals

The UI reproduces the Slate look from `frontend/src/app/globals.css` (tokens in `ui/src/styles/slate-tokens.css`, from the R3 extraction). Light and Dark follow Windows; `forced-colors` and `prefers-reduced-motion` are honored. Fonts are bundled woff2 (Geist, Geist Mono, Schibsted Grotesk 700–800); no network font loads.

## 9. Acceptance IDs (referenced by briefs and tests)

- **A-HOST-1** WebView2 locked down as §2; verified by an xUnit test of the response headers and an automated navigation-block test.
- **A-HOST-2** Every `helper.run` and `exec.start` call refuses names and arguments outside the allow-lists; test per refusal code.
- **A-HOST-3** Secret channel: a test proves a secret appears in no command line, environment, log, event or file; the pipe is first-instance with the §4 ACL.
- **A-HOST-4** Limits and AC-W8: a job whose result file never appears still ends at its limit.
- **A-HOST-5** Registration writes and removes exactly the §5 keys and shortcuts, and `Get-InstalledProgram` reads both key names.
- **A-UI-1** Every screen and state in the inventory renders in Light and Dark, 100/125/150 % scale, at 1040×720 and 880×620, with no clipping.
- **A-UI-2** Tokens, radii (8/12/16/4 with concentric inner corners), 4-point spacing and 3-layer depth match `globals.css`; one filled primary button per screen.
- **A-UI-3** WCAG AA contrast, visible focus, full keyboard path, `forced-colors`, `prefers-reduced-motion`.
- **A-UI-4** Validation ports match the Pascal limits (unit tests ported from `SelfTest.iss`).
- **A-UI-5** No secret in browser storage; no network request; CSP respected.
- **A-SPEED-1** `import-distro` hashes and decompresses in one read pass with the same integrity guarantee; existing tests pass.
- **A-SPEED-2** Per-phase timing is recorded and readable; no behavior change.

## 10. Protocol v2 (real-host integration; wins over sections 1, 5 and 6 where they differ)

Why: the first UI read nearly all data from mock seeds the real host never sent. Rule P1: the host and the PowerShell helper are the single source of truth. The UI owns navigation, copy, validation of typed input and the progress-bar model, and never invents or defaults a value a helper, the engine or install state owns. A missing value is a host defect; the UI shows a neutral "Reading..." state, never a sample value. Rule P2: JSON fixtures under `app/contract/` define every message shape; host tests and UI tests (and the mock transport) read the same files; no other mock data exists (`mockSeed`, `scenarios.ts` and `seedOf` are removed).

### 10.1 `app.init` payload (host-built)
`{ mode, version, wslVersion, installedVersion, runId, entry, address, theme, highContrast, dpiScale, osBuild, locale, devBuild }`
- `version` and `wslVersion` come from `scripts\version.json`; no version constant exists in host source.
- `entry = { screen, next, welcomeBack, cleanup, newRecoveryKey, unsafeCode }`: lower-case UI ids (`s01 s02 s06 m01 m05 u01`), camelCase keys, normalized from the helper's `Get-SetupEntry` (`S01`, `welcome_back`, ...). `unsafeCode` is `unsafe|unsafe_owner|unsafe_access|unsafe_link|program_unreadable|null`.
- `osBuild` is a number. `--resume` and `init.resume` are removed; resume state comes from `entry` only.
- The license text stays bundled in the UI (`LICENSE.txt`). `app.notices {}` returns `{thirdParty, sourceOffer}` read from the app folder.
- Unsafe state: the window opens on `s01` with `unsafeCode` and writes nothing under the state root; `app.close` then exits 4.
- Routing handoff: the host runs `state-check` once, then mints the final `runId` with the routed prefix (`install|update|maintenance|uninstall`). Setup with entry `M01` becomes `mode:"maintenance"`; `M05` becomes `mode:"update"`. One global mutex `Local\SlateOpsApp` covers all modes.

### 10.2 Methods
Keep: `app.*`, `secret.*`, `recovery.save|print|discard|listUsb`, `dialog.*`, `log.append`, `registration.apply`.
Add:
- `flow.start {flow, params}` -> `{flowId}`; a second write flow gets `flow_busy`. `flow.cancel {flowId}` where the flow is cancellable.
- `query.drives | keptRead {dataRoot} | dataCheck {dataRoot, useKept} | nameCheck {label} | driveCheck {drive} | providerDetect {domain} | uninstallInfo | securityCode`: short read-only helper calls, result normalized to `{code, message_key, values}`.
- `recovery.get {}` -> `{key, groups}` or `recovery_key_missing` (pull; fixes the event-before-subscribe race; the `recovery.key` event stays as a hint).
- `app.openSettings {page}` with `page` in `windowsupdate|storagesense|dateandtime|bitlocker` (host allow-list).
Events: `flow.step {flowId, flow, step, n, total, milestone, state, at}`, `flow.line`, `flow.slow`, `flow.done {flowId, flow, outcome:"ok|failed|cancelled|stopped", code, stage?, values?, detail?}`, `flow.removal {flowId, phase, n, end?}`.
Release builds remove `helper.run`, `helper.runLong` and `exec.start` from the UI surface (Debug only). The host runs every multi-step flow as a C# orchestrator (setup check, prepare-PC, install, removal, update, maintenance actions, uninstall, report); secrets, the recovery key and the CA certificate never pass through the UI between steps. Helper switches (`-Keep`, `-UseKept`, `-Lid`, `-PemFile`, ...) are typed host values, never UI strings.
- Helper result envelope everywhere: `{code, message_key, values, action, run_id}`. A job verdict is `values.exec.code` with `values.exec.exit_code`; `ok` means the job's OK code (per-job table in the host), not the first `"code"` in the file.

### 10.3 Program folder and registration
Before `registration.apply install`, the host copies `SlateOpsApp.exe`, `scripts\`, `version.json` and the notices to `%ProgramFiles%\Slate Operations` (write: Administrators and SYSTEM; read and run: Users; `run\` Administrators and SYSTEM only), then registers that path. The uninstall key never points at the stub's temp folder. An old Inno v1.0.x record and its files are removed after the new key is written; the old `unins000.exe` is never started. `--mode=uninstall` relaunches from a protected temp copy, then removes the program folder.

### 10.4 Verification rules
Every screen shows only fixture-shaped host data; the CI end-to-end job drives the real host with the real UI and asserts per-screen text. Only a real PC proves the VMP/WSL restart and resume, the real WSL import and engine install, HTTPS trust, USB key save, printing, UAC and the stub's start time.
