; SlateOpsBootstrap.iss - thin headless bootstrapper for the WebView2 installer app.
;
; What this is: a silent self-extracting stub, not an installer. It extracts the published
; SlateOpsApp.exe plus the installer scripts and the release payload into a per-run staging
; folder under {tmp}, launches SlateOpsApp.exe elevated (this stub already runs elevated),
; waits for it, deletes the staging folder, and exits with the app's exit code. It shows no
; window of its own and defines no wizard pages. The Pascal wizard in wizard\*.iss is still
; the reference for behavior, but this stub does not include any of it. DO NOT delete
; wizard\*.iss here; a later step removes it after integration is verified.
;
; Build inputs (ISPP defines, passed with ISCC /D from release.yml or the command line):
;   AppVersion  release version, e.g. 1.2.3 (default 0.0.0; baked into payload file names)
;   AppDir      host publish output holding SlateOpsApp.exe, the self-contained single-file
;               publish of app\host\src\SlateOpsApp (default "app\host\publish", relative to
;               this file; release.yml passes an absolute folder with /DAppDir=...)
;   ScriptsDir  installer scripts folder holding setup-helper.ps1 and lib\*.ps1
;               (default "scripts", relative to this file; release.yml passes /DScriptsDir=...)
;   PayloadDir  optional release payload folder (version.json, the pinned WSL MSI, the Linux
;               image, the engine bundle, the two image archives, the manifest and its
;               sigstore bundle). Omit it to compile a payload-less stub (CI smoke only).
;
; Staging layout (single extraction, no second copy inside the stub):
;   {tmp}\stage\SlateOpsApp.exe          the host; Program.cs requires scripts\ next to it
;   {tmp}\stage\scripts\*.ps1            setup-helper.ps1 and version.json (next to scripts,
;   {tmp}\stage\scripts\lib\*.ps1        read by Read-SetupVersion, as today)
;   {tmp}\stage\payload\<parts>          WSL MSI, Linux image, engine bundle, server and
;               caddy archives, manifest + bundle. This is exactly the folder the unmodified
;               scripts already read staging payload from: setup-helper.ps1 sets
;               $helperRoot to the parent of scripts\ (the stage dir), and prepare-data,
;               update-prepare, prepare-pc and update-wsl read (Join-Path $helperRoot
;               'payload'). The engine's receive stream reads Layout.Payload instead, which
;               is a different folder (see below); the existing Copy-PayloadPart step moves
;               the parts there once, unchanged.
;
; Payload folder the engine expects (Exec.ps1 receive path, for the record):
;   <DataRoot>\payload, i.e. Join-Path $DataRoot 'payload' (Common.ps1 Set-LayoutDataRoot),
;   where DataRoot is the user-chosen data folder recorded as data_root in
;   %ProgramData%\SlateOps\state\install.json (e.g. D:\SlateOps\payload). The stub cannot
;   place files there directly: DataRoot is chosen at runtime in the app UI, after the stub
;   has run. Placing them there with zero copies needs an app-side change (list in the
;   integration report, not done here), e.g. a --payload-dir flag or a move/hardlink in
;   Copy-PayloadPart instead of Copy-Item.
;
; Exit codes: the stub forwards the app's code unchanged (host ExitCodes: 0 done, 1
; cancelled, 2 failed, 3 WebView2 Runtime missing, 4 state folder unsafe). Stub-side
; failures (bad arguments, missing files, launch failure) exit 2. Inno has no SetExitCode
; for InitializeSetup, so the stub ends with ExitProcess after deleting the staging folder.
;
; Single-file ceiling: the compiled stub must stay under 2,147,483,648 bytes. The build
; asserts this in the release.yml installer job ($setup.Length -ge 2147483648 throws, W8-7);
; that job currently names SlateOpsSetup-<version>.exe, so it must be extended to the
; SlateOpsBootstrap-<version>.exe asset when this stub ships (integration step, not here).
;
; Signing and hashes: unchanged. cosign + SHA-256 verification stay in release.yml; the
; stub adds no signing step and changes no ordering assumption.
;
; Elevation: PrivilegesRequired=admin, matching the host's requireAdministrator manifest.
; The child inherits elevation, so no secret ever travels on a command line: only --mode
; is forwarded from the stub command line (validated against a fixed allow-list), plus
; --setup-path with the stub's own path ({srcexe}). --resume is never forwarded: resume
; state comes from the helper entry only (PROTOCOL.md 10.1). The Debug-only smoke
; flag --selftest-screenshot is forwarded with its PNG path (Program.ScreenshotPath reads
; the flag plus the next argument; the Release host refuses it), so CI can prove the stub
; launches the app. Nothing else reaches the app command line: no secret or URL can leak
; through the stub, and the only path is the smoke PNG. The one visible
; UI of a silent-stub launch is Windows' own UAC consent prompt (see integration report).

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppDir
  #define AppDir "app\\host\\publish"
#endif
#ifndef ScriptsDir
  #define ScriptsDir "scripts"
#endif

#ifndef NoticesDir
  #define NoticesDir "notices"
#endif

#if !FileExists(AddBackslash(AppDir) + "SlateOpsApp.exe")
  #error "SlateOpsBootstrap: SlateOpsApp.exe not found. Pass the host publish folder with /DAppDir=<folder>."
#endif

[Setup]
AppName=Slate Operations
AppVersion={#AppVersion}
AppVerName=Slate Operations {#AppVersion}
AppPublisher=Slate Operations
VersionInfoVersion={#AppVersion}
VersionInfoDescription=Slate Operations setup bootstrapper
; The stub installs nothing and registers nothing: the app's registration phase owns the
; uninstall key and the shortcuts (PROTOCOL.md section 5).
Uninstallable=no
CreateUninstallRegKey=no
CreateAppDir=no
; Silent by construction: no welcome / dir / program-group / ready / finished pages, no
; startup prompt, no setup log left in {tmp} (the app writes its own HostLog to
; %ProgramData%\SlateOps\logs; a setup log would leak on the ExitProcess path below).
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
DisableStartupPrompt=yes
SetupLogging=no
; The host manifest requires administrator; the stub elevates first so the child starts
; elevated without its own prompt. A second stub instance exits on this mutex.
PrivilegesRequired=admin
SetupMutex=SlateOpsBootstrapSetupMutex
; Same floor as the full setup: Windows 10+, x64. The PC check still decides.
MinVersion=10.0
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=output
OutputBaseFilename=SlateOpsBootstrap-{#AppVersion}
Compression=lzma2
; The big parts are archives already and are extracted on demand below; a solid block
; would make that slow (same reason as in SlateOpsSetup.iss).
SolidCompression=no

[Files]
; dontcopy: staged only, extracted once by [Code] below. Wildcard extracts
; recreate the entry path below {tmp}; the two single-file extracts land flat
; in {tmp} and are moved into the stage tree (see BootExtractStage).
; The host exe and the small files compress; the large payload parts do not.
Source: "{#AppDir}\SlateOpsApp.exe"; DestDir: "{tmp}\stage"; Flags: dontcopy
Source: "{#ScriptsDir}\*.ps1"; DestDir: "{tmp}\stage\scripts"; Flags: dontcopy
Source: "{#ScriptsDir}\lib\*.ps1"; DestDir: "{tmp}\stage\scripts\lib"; Flags: dontcopy
; The host reads both texts from the app folder for app.notices (I-NOT-1).
; The files come from the release packaging; payload-less smoke builds skip
; them (skipifsourcedoesntexist), and the app tolerates their absence there.
Source: "{#NoticesDir}\THIRD-PARTY-NOTICES.txt"; DestDir: "{tmp}\stage"; Flags: dontcopy skipifsourcedoesntexist
Source: "{#NoticesDir}\SOURCE-OFFER.txt"; DestDir: "{tmp}\stage"; Flags: dontcopy skipifsourcedoesntexist
#ifdef PayloadDir
; version.json lives next to the scripts, as Read-SetupVersion expects.
Source: "{#PayloadDir}\version.json"; DestDir: "{tmp}\stage\scripts"; Flags: dontcopy
; The five large parts stream with nocompression: MSI, Linux image, engine bundle and the
; two image archives. Manifest and bundle compress (small).
Source: "{#PayloadDir}\wsl.*.x64.msi"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy nocompression
Source: "{#PayloadDir}\slateops-linux-{#AppVersion}-amd64.tar.gz"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy nocompression
Source: "{#PayloadDir}\slateops-engine-{#AppVersion}.tar.gz"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy nocompression
Source: "{#PayloadDir}\slateops-server-{#AppVersion}-amd64.oci.tar"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy nocompression
Source: "{#PayloadDir}\slateops-caddy-{#AppVersion}-amd64.oci.tar"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy nocompression
Source: "{#PayloadDir}\release-manifest.json"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy
Source: "{#PayloadDir}\release-manifest.json.sigstore.json"; DestDir: "{tmp}\stage\payload"; Flags: dontcopy
#endif

[Code]
const
  BOOT_MODE_PREFIX = '--mode=';
  BOOT_SETUP_PREFIX = '--setup-path=';
  { The Debug smoke flag takes its PNG path as the next argument, exactly as the host
    reads it (Program.ScreenshotPath); the Release host refuses it. }
  BOOT_SCREENSHOT_FLAG = '--selftest-screenshot';

var
  BootStageDir: String;

{ Inno has no SetExitCode for the InitializeSetup path, so the stub ends the process
  itself with the app's code after deleting the staging folder (see InitializeSetup). }
procedure BootHalt(ExitCode: Longword); external 'ExitProcess@kernel32.dll stdcall';

procedure BootCleanup;
begin
  if BootStageDir <> '' then
  try
    if DirExists(BootStageDir) then
      DelTree(BootStageDir, True, True, True);
    { ExitProcess skips Inno's own cleanup, so remove the whole per-run temp folder. }
    DelTree(ExpandConstant('{tmp}'), True, True, True);
  except
  end;
end;

{ Accepts only --mode=<setup|update|maintenance|uninstall> and --setup-path.
  --selftest-screenshot is accepted with its PNG path as the next argument (Debug smoke
  only; the Release host refuses it). --resume is ignored: resume state comes from the
  helper entry only (PROTOCOL.md 10.1), and the host refuses the flag. Anything else,
  including --dev-url (Debug-only) and any other unknown argument, is ignored and never
  reaches the app command line, so no secret or URL can leak through the stub. The stub
  always sets --setup-path itself from its own file below. A double-click with no
  arguments is a plain setup run.
  Mirrors the host Cli rules: --mode is required unless there are no arguments at all,
  --setup-path is only valid with setup. }
function BootParseArgs(var Mode: String; var ShotPath: String): Boolean;
var
  I: Integer;
  S, V: String;
begin
  Mode := '';
  ShotPath := '';
  Result := False;
  for I := 1 to ParamCount do
  begin
    S := ParamStr(I);
    if S = '--resume' then
      S := S { ignored: resume state comes from the helper entry only }
    else if Pos(BOOT_SETUP_PREFIX, S) = 1 then
      S := S { ignored: the stub sets setup-path from its own file below }
    else if Pos(BOOT_MODE_PREFIX, S) = 1 then
    begin
      V := Copy(S, Length(BOOT_MODE_PREFIX) + 1, MaxInt);
      if (V = 'setup') or (V = 'update') or (V = 'maintenance') or (V = 'uninstall') then
        Mode := V
      else
        Exit;
    end
    else if S = BOOT_SCREENSHOT_FLAG then
    begin
      { The PNG path is the next argument; a flag with no path is a bad invocation. The
        path token itself is ignored when the loop reaches it. }
      if I = ParamCount then
        Exit;
      ShotPath := ParamStr(I + 1);
    end;
  end;
  if Mode = '' then
  begin
    { Double-click with no arguments: a plain setup run. }
    if ParamCount = 0 then
    begin
      Mode := 'setup';
      Result := True;
    end;
    Exit;
  end;
  Result := True;
end;

(* Extraction layout (Setup.ExtractFileFunc): ExtractTemporaryFiles recreates
   the entry path below {tmp}, so the wildcard extracts land straight in
   {tmp}\stage. ExtractTemporaryFile instead drops the bare file name directly
   in {tmp}, ignoring DestDir: the two single files are moved into the stage
   tree here. {tmp} itself is a fresh per-run folder, so {tmp}\stage is per-run.
   Without the moves FileExists(AppPath) below fails and the stub exits 2. *)
procedure BootExtractStage;
var
  FlatExe: String;
#ifdef PayloadDir
  FlatVersion: String;
#endif
begin
  { The flat file is moved into the stage folder below: it must exist first. }
  if not ForceDirectories(BootStageDir) then
    RaiseException('Cannot create the stage folder');
  ExtractTemporaryFile('SlateOpsApp.exe');
  FlatExe := ExpandConstant('{tmp}\SlateOpsApp.exe');
  if not RenameFile(FlatExe, BootStageDir + '\SlateOpsApp.exe') then
    RaiseException('Cannot stage SlateOpsApp.exe');
  ExtractTemporaryFiles('{tmp}\stage\scripts\*.ps1');
  ExtractTemporaryFiles('{tmp}\stage\scripts\lib\*.ps1');
  { The notices are optional in payload-less smoke builds (skipifsourcedoesntexist
    above): a missing staged file raises here, so each extract is guarded the
    same way BootCleanup guards its deletes. }
  try
    ExtractTemporaryFile('THIRD-PARTY-NOTICES.txt');
    if not RenameFile(ExpandConstant('{tmp}\THIRD-PARTY-NOTICES.txt'),
        BootStageDir + '\THIRD-PARTY-NOTICES.txt') then
      RaiseException('Cannot stage THIRD-PARTY-NOTICES.txt');
  except
  end;
  try
    ExtractTemporaryFile('SOURCE-OFFER.txt');
    if not RenameFile(ExpandConstant('{tmp}\SOURCE-OFFER.txt'),
        BootStageDir + '\SOURCE-OFFER.txt') then
      RaiseException('Cannot stage SOURCE-OFFER.txt');
  except
  end;
#ifdef PayloadDir
  ExtractTemporaryFile('version.json');
  FlatVersion := ExpandConstant('{tmp}\version.json');
  if not RenameFile(FlatVersion, BootStageDir + '\scripts\version.json') then
    RaiseException('Cannot stage version.json');
  ExtractTemporaryFiles('{tmp}\stage\payload\*');
#endif
end;

{ No wizard is ever shown: everything happens here, then the process ends with the app's
  exit code. Returning False is only a fallback; the normal path never returns. }
function InitializeSetup(): Boolean;
var
  Mode: String;
  ShotPath: String;
  AppPath, AppArgs: String;
  WaitCode: Integer;
begin
  Result := False;
  BootStageDir := ExpandConstant('{tmp}\stage');
  if not BootParseArgs(Mode, ShotPath) then
    BootHalt(2);
  try
    BootExtractStage;
  except
    BootCleanup;
    BootHalt(2);
  end;
  AppPath := BootStageDir + '\SlateOpsApp.exe';
  if not FileExists(AppPath) then
  begin
    BootCleanup;
    BootHalt(2);
  end;
  AppArgs := '--mode=' + Mode;
  { The helper's Register-SetupResume needs the original setup file, and the per-run
    stage folder is deleted on exit: the stub passes its own path to the app, which
    forwards it to the helper as -SetupPath. The smoke PNG path is forwarded only when
    the caller gave it (Debug smoke; the Release host refuses the flag). }
  AppArgs := AppArgs + ' --setup-path="' + ExpandConstant('{srcexe}') + '"';
  if ShotPath <> '' then
    AppArgs := AppArgs + ' --selftest-screenshot "' + ShotPath + '"';
  { Stay alive until the app exits and forward its code (host ExitCodes 0..4). SW_SHOW:
    the app owns its window; the stub creates none. The working dir is the stage dir so
    the exe-relative scripts\ folder resolves even if the host is started elsewhere. }
  if Exec(AppPath, AppArgs, BootStageDir, SW_SHOW, ewWaitUntilTerminated, WaitCode) then
  begin
    BootCleanup;
    BootHalt(WaitCode);
  end
  else
  begin
    BootCleanup;
    BootHalt(2);
  end;
end;
