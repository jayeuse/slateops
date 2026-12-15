#Requires -Version 5.1
<#
.SYNOPSIS
  CI end-to-end for the installer app (INTEGRATION-SPEC 7.3, risk R7).

  Drives the REAL Debug host process with the REAL embedded UI on the
  elevated windows-latest runner through the real screens and asserts the
  TEXT on each screen (plus PNGs). Faked only what needs WSL, the engine
  or a real PC: the Debug-only --e2e-fixtures replay plus the Debug-only
  --remote-debugging-port CDP hook (both compiled out of Release).

  Phases: setup-ok (real PC check, fixture install) -> program-folder and
  ARP asserts -> maintenance (fixture status, real report zip, proved free
  of the test password) -> update (bumped version, DisplayVersion) ->
  uninstall (folder and key gone) -> setup-fail (s13 text, no registration).

  Every phase kills its host processes, and the script always cleans the
  program folder, the uninstall key and the report zip it created. It
  never prints the test password.
#>
param([switch]$Force)

$ErrorActionPreference = 'Stop'

if ($env:CI -ne 'true' -and -not $Force) {
  throw 'app-e2e.ps1 changes the program folder and HKLM; it runs on the CI runner only (pass -Force to override).'
}

$InstallerRoot = Split-Path -Parent $PSScriptRoot
$AppRoot = Join-Path $InstallerRoot 'app'
$UiDir = Join-Path $AppRoot 'ui'
$E2eDir = Join-Path $AppRoot 'e2e'
$ContractDir = Join-Path $AppRoot 'contract'

$Version = '1.2.3'
$UpdateVersion = '1.2.4'
$CdpPort = 19311
$TestPassword = 'E2e-Test-Password-001!'
$PfPath = Join-Path $env:ProgramFiles 'Slate Operations'
$ArpKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps'
$StartMenuLink = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'Slate Operations settings.lnk'

# The workflow uploads ${{ runner.temp }}/app-e2e/artifacts, so work under RUNNER_TEMP on CI.
$WorkBase = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$Work = Join-Path $WorkBase 'app-e2e'
$Stage = Join-Path $Work 'stage'
$Fx = Join-Path $Work 'fixtures'
$Out = Join-Path $Work 'artifacts'
$LogFile = Join-Path $Work 'app-e2e.log'
New-Item -ItemType Directory -Path $Out -Force | Out-Null
$HostProj = Join-Path $AppRoot 'host\src\SlateOpsApp\SlateOpsApp.csproj'

$preKey = $false
$prePf = $false

function Write-E2eLog([string]$text) {
  $line = ('{0:O} {1}' -f [DateTime]::UtcNow, $text)
  $line | Out-File -LiteralPath $LogFile -Append -Encoding utf8
  Write-Host $line
}

function Fail-E2e([string]$text) {
  Write-E2eLog ('FAIL: {0}' -f $text)
  throw $text
}

function Assert-E2e([bool]$condition, [string]$text) {
  if (-not $condition) { Fail-E2e $text }
  Write-E2eLog ('ok: {0}' -f $text)
}

function Clear-HostProcesses {
  foreach ($name in @('SlateOpsApp')) {
    $left = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
    if ($left.Count -gt 0) {
      Write-E2eLog ('stopping {0} leftover process(es)' -f $left.Count)
      $left | Stop-Process -Force -ErrorAction SilentlyContinue
    }
  }
}

function Wait-Cdp([int]$port, [int]$seconds) {
  $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $answer = Invoke-WebRequest -Uri ('http://127.0.0.1:{0}/json/version' -f $port) -UseBasicParsing -TimeoutSec 5
      if ($answer.StatusCode -eq 200) { return }
    } catch { }
    Start-Sleep -Seconds 2
  }
  Fail-E2e ('the CDP endpoint 127.0.0.1:{0} never came up' -f $port)
}

function Invoke-Driver([string]$script, [string[]]$arguments) {
  $nodeArgs = @((Join-Path $E2eDir $script)) + $arguments
  Write-E2eLog ('driver: node {0} {1}' -f $script, ($arguments -join ' '))
  $process = Start-Process -FilePath 'node' -ArgumentList $nodeArgs -NoNewWindow -PassThru -Wait
  Write-E2eLog ('driver exit code: {0}' -f $process.ExitCode)
  return $process.ExitCode
}

function Start-HostRun([string]$mode, [string]$stageDir, [string[]]$extraArgs) {
  $exe = Join-Path $stageDir 'SlateOpsApp.exe'
  Assert-E2e (Test-Path -LiteralPath $exe) ('the staged host exists: {0}' -f $exe)
  $arguments = @("--mode=$mode", "--e2e-fixtures=$Fx", "--remote-debugging-port=$CdpPort") + $extraArgs
  $stdout = Join-Path $Out ("host-{0}.stdout.log" -f $mode)
  $stderr = Join-Path $Out ("host-{0}.stderr.log" -f $mode)
  Write-E2eLog ('host: starting {0} {1}' -f $exe, ($arguments -join ' '))
  return (Start-Process -FilePath $exe -ArgumentList $arguments -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr)
}

function Stop-HostRun($process, [string]$mode, [int]$seconds) {
  if ($null -eq $process) { return }
  try {
    if ($process.WaitForExit($seconds * 1000)) {
      Write-E2eLog ('host {0} exited with code {1}' -f $mode, $process.ExitCode)
    } else {
      Write-E2eLog ('host {0} did not exit; killing it' -f $mode)
      try { $process.Kill() } catch { }
    }
  } catch { }
  # The uninstall copy (and any straggler) is a different process than the
  # one started above: always sweep the name after a phase.
  Clear-HostProcesses
}

function Write-Plan([hashtable]$entries) {
  $obj = [ordered]@{}
  foreach ($key in ($entries.Keys | Sort-Object)) { $obj[$key] = $entries[$key] }
  ($obj | ConvertTo-Json -Depth 3) | Out-File -LiteralPath (Join-Path $Fx 'plan.json') -Encoding ascii -NoNewline
  Write-E2eLog ('plan: {0} entries' -f $entries.Count)
}

function Write-SetupPlan([bool]$fallback, [bool]$failing) {
  $entries = [ordered]@{
    'helper.prepare-data'   = 'contract/helper/prepare-data/ready.json'
    'helper.service'        = 'contract/helper/service/created.json'
    'helper.account-sid'    = 'contract/helper/account-sid/found.json'
    'helper.start-boot'     = 'contract/helper/start-boot/started.json'
    'helper.prepare-backup' = 'contract/helper/prepare-backup/ready.json'
    'helper.windows-steps'  = 'contract/helper/windows-steps/done.json'
    'helper.https-check'    = 'contract/helper/https-check/ok.json'
    'helper.r7'             = 'contract/helper/r7/clear.json'
    'job.wslconfig'         = 'contract/job/wslconfig/ok.json'
    'job.import-distro'     = 'contract/job/import-distro/ok.json'
    'job.receive'           = 'contract/job/receive/ok.json'
    'job.prepare'           = 'contract/job/prepare/ok.json'
    'job.prefetch'          = 'contract/job/prefetch/ok.json'
    'pipe.new-recovery-key' = 'contract/pipe/new-recovery-key/ok.json'
  }
  if ($failing) {
    $entries['job.install'] = 'contract/job/install/provisioning_failed.json'
  } else {
    $entries['pipe.install'] = 'contract/pipe/install/installed.json'
  }
  if ($fallback) {
    $entries['fallback.check'] = 'contract/helper/check/ready.json'
    $entries['fallback.recheck'] = 'contract/helper/recheck/ready.json'
  }
  Write-Plan $entries
}

function Get-EligibleDrives {
  # The same eligibility rule the UI applies (setup.tsx eligibleDrives)
  # over the REAL helper drives reply, so the s07 assertion cannot drift.
  # The gate file must live inside the helper root (Assert-InsideRoot).
  $runId = 'install-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-e2edrv'
  $gateOut = Join-Path $Stage 'e2e-drives.json'
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $Stage 'scripts\setup-helper.ps1') `
    -Action drives -RunId $runId -OutFile $gateOut
  if ($LASTEXITCODE -ne 0) { Fail-E2e 'the drives helper did not answer' }
  $reply = Get-Content -LiteralPath $gateOut -Raw | ConvertFrom-Json
  Remove-Item -LiteralPath $gateOut -Force -ErrorAction SilentlyContinue
  Assert-E2e ($reply.code -eq 'listed') 'the drives helper listed the drives'
  $eligible = @()
  foreach ($drive in $reply.values.drives) {
    if ($drive.drive_type -ne 'Fixed') { continue }
    if ($drive.file_system -ne 'NTFS') { continue }
    if ($drive.compressed -eq $true -or $drive.encrypted -eq $true) { continue }
    if ($drive.free_bytes -lt 15GB) { continue }
    $eligible += [pscustomobject]@{ letter = [string]$drive.letter }
  }
  $eligible = @($eligible | Sort-Object { (Get-PSDrive -Name ($_.letter.TrimEnd(':'))).Free } -Descending)
  Assert-E2e ($eligible.Count -ge 1) 'at least one eligible drive exists on the runner'
  return $eligible
}

function Write-ExpectJson {
  $eligible = Get-EligibleDrives
  $dataDrive = $eligible[0].letter
  $backup = if ($eligible.Count -gt 1) { $eligible[1].letter } else { $eligible[0].letter }
  $obj = [ordered]@{
    drives      = @($eligible | ForEach-Object { [ordered]@{ letter = $_.letter } })
    dataRoot    = ('{0}:\SlateOps' -f $dataDrive.TrimEnd(':'))
    dataDrive   = $dataDrive
    backupDrive = $backup
    password    = $TestPassword
    version     = $Version
  }
  ($obj | ConvertTo-Json -Depth 4) | Out-File -LiteralPath (Join-Path $Work 'expect.json') -Encoding ascii -NoNewline
  Write-E2eLog ('expect: drives={0} dataRoot={1} backup={2}' -f (($eligible | ForEach-Object { $_.letter }) -join ','), $obj.dataRoot, $backup)
}

function Copy-RunEvidence([string]$phase, [string]$stageDir) {
  $runDir = Join-Path $stageDir 'run'
  if (Test-Path -LiteralPath $runDir) {
    $target = Join-Path $Out ("run-{0}" -f $phase)
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Copy-Item -Recurse -Force -Path (Join-Path $runDir '*') -Destination $target -ErrorAction SilentlyContinue
  }
  $logs = @(Get-ChildItem -LiteralPath (Join-Path $env:ProgramData 'SlateOps\logs') -Filter 'app-*.log' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1)
  if ($logs.Count -gt 0) {
    Copy-Item -LiteralPath $logs[0].FullName -Destination (Join-Path $Out ("host-{0}.log" -f $phase)) -Force
  }
}

function Assert-NoPassword([string]$path) {
  # The test password must never reach an artifact, a report or a host log.
  $bytes = [System.IO.File]::ReadAllBytes($path)
  $text = [System.Text.Encoding]::UTF8.GetString($bytes)
  if ($text.Contains($TestPassword)) { Fail-E2e ('the test password is inside {0}' -f $path) }
  Write-E2eLog ('ok: no test password in {0}' -f (Split-Path -Leaf $path))
}

function Assert-Installed([string]$wantVersion, [string]$stageDir) {
  Assert-E2e (Test-Path -LiteralPath $ArpKey) 'the uninstall key exists'
  $key = Get-ItemProperty -LiteralPath $ArpKey
  Assert-E2e ($key.InstallLocation -eq $PfPath) 'InstallLocation is under Program Files'
  Assert-E2e ($key.DisplayVersion -eq $wantVersion) ('DisplayVersion is {0}' -f $wantVersion)
  Assert-E2e (Test-Path -LiteralPath (Join-Path $PfPath 'SlateOpsApp.exe')) 'the program exe exists'
  Assert-E2e (Test-Path -LiteralPath (Join-Path $PfPath 'scripts\setup-helper.ps1')) 'the helper exists'
  $stagedVersion = (Get-Content -LiteralPath (Join-Path $PfPath 'version.json') -Raw | ConvertFrom-Json).version
  Assert-E2e ($stagedVersion -eq $wantVersion) ('program version.json is {0}' -f $wantVersion)
  # The staged tree matches by SHA-256 (the host verified at install time;
  # this re-verifies from disk), except the per-run folder and the Debug
  # symbols (spec 6.1 names the product tree: exe, version.json, notices,
  # scripts; the .pdb rides along the stage only). Only what the host copies:
  # the exe, scripts\**, the notices, and scripts\version.json as the root version.json.
  $staged = @{}
  $productFiles = @(Get-ChildItem -LiteralPath (Join-Path $stageDir 'scripts') -File -Recurse | Where-Object { $_.Extension -ne '.pdb' })
  foreach ($file in $productFiles) {
    $staged[$file.FullName.Substring($stageDir.Length + 1)] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
  }
  foreach ($name in @('SlateOpsApp.exe', 'THIRD-PARTY-NOTICES.txt', 'SOURCE-OFFER.txt')) {
    $path = Join-Path $stageDir $name
    if (Test-Path -LiteralPath $path) { $staged[$name] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }
  }
  $versionSource = Join-Path $stageDir 'scripts\version.json'
  if (Test-Path -LiteralPath $versionSource) { $staged['version.json'] = (Get-FileHash -LiteralPath $versionSource -Algorithm SHA256).Hash }
  $compared = 0
  foreach ($rel in $staged.Keys) {
    $target = Join-Path $PfPath $rel
    Assert-E2e (Test-Path -LiteralPath $target) ('program file exists: {0}' -f $rel)
    $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    Assert-E2e ($actual -eq $staged[$rel]) ('SHA-256 matches: {0}' -f $rel)
    $compared++
  }
  Write-E2eLog ('ok: {0} program files match the stage by SHA-256' -f $compared)
  $staged.GetEnumerator() | ForEach-Object { [pscustomobject]@{ path = $_.Key; sha256 = $_.Value } } |
    ConvertTo-Json | Out-File -LiteralPath (Join-Path $Out 'program-files.json') -Encoding ascii
  Assert-E2e (Test-Path -LiteralPath $StartMenuLink) 'the Start-menu settings link exists'
}

function Assert-NotInstalled {
  Assert-E2e (-not (Test-Path -LiteralPath $PfPath)) 'the program folder is gone'
  Assert-E2e (-not (Test-Path -LiteralPath $ArpKey)) 'the uninstall key is gone'
  Assert-E2e (-not (Test-Path -LiteralPath $StartMenuLink)) 'the Start-menu link is gone'
}

function Assert-ReportClean([string]$fileName) {
  $desktops = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'))
  $zipPath = $null
  foreach ($desk in $desktops) {
    $candidate = Join-Path $desk $fileName
    if (Test-Path -LiteralPath $candidate) { $zipPath = $candidate }
  }
  Assert-E2e ($null -ne $zipPath) ('the report zip is on the desktop: {0}' -f $fileName)
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    $names = @($zip.Entries | ForEach-Object { $_.FullName })
    Write-E2eLog ('report entries: {0}' -f ($names -join ', '))
    Assert-E2e ($names.Count -gt 0) 'the report zip is not empty'
    foreach ($entry in $zip.Entries) {
      $stream = $entry.Open()
      try {
        $buffer = New-Object byte[] $entry.Length
        $null = $stream.Read($buffer, 0, $buffer.Length)
        $text = [System.Text.Encoding]::UTF8.GetString($buffer)
        if ($text.Contains($TestPassword)) { Fail-E2e 'the test password is inside the report zip' }
      } finally { $stream.Dispose() }
    }
    Write-E2eLog 'ok: no test password in the report zip'
  } finally { $zip.Dispose() }
  Remove-Item -LiteralPath $zipPath -Force
}

try {
  New-Item -ItemType Directory -Path $Out -Force | Out-Null
  Write-E2eLog 'app-e2e starting'
  Clear-HostProcesses

  $preKey = Test-Path -LiteralPath $ArpKey
  $prePf = Test-Path -LiteralPath $PfPath
  Write-E2eLog ('before: uninstall key present={0} program folder present={1}' -f $preKey, $prePf)

  # UI + host inputs the Debug host embeds and stages.
  Assert-E2e (Test-Path -LiteralPath (Join-Path $UiDir 'node_modules')) 'the UI dependencies are installed'
  $dist = Join-Path $UiDir 'dist\index.html'
  Assert-E2e (Test-Path -LiteralPath $dist) 'the UI is built (dist exists)'

  Write-E2eLog 'publishing the Debug self-contained host'
  dotnet publish $HostProj -c Debug -r win-x64 --self-contained /p:PublishSingleFile=true /p:PublishTrimmed=false /p:IncludeNativeLibrariesForSelfExtract=true -o $Stage
  if ($LASTEXITCODE -ne 0) { Fail-E2e 'dotnet publish failed' }
  Copy-Item -Recurse -Force -Path (Join-Path $InstallerRoot 'scripts') -Destination (Join-Path $Stage 'scripts')
  $scriptsDir = Join-Path $Stage 'scripts'
  @{ schema_version = 1; version = $Version; wsl_version = '3.0.5.0'; wsl_msi_sha256 = ('0' * 64); linux_image_sha256 = ('0' * 64) } |
    ConvertTo-Json | Out-File -LiteralPath (Join-Path $scriptsDir 'version.json') -Encoding ascii -NoNewline
  'Third-party notices for E2E (test placeholder).' | Out-File -LiteralPath (Join-Path $Stage 'THIRD-PARTY-NOTICES.txt') -Encoding ascii -NoNewline
  'Source offer for E2E (test placeholder).' | Out-File -LiteralPath (Join-Path $Stage 'SOURCE-OFFER.txt') -Encoding ascii -NoNewline
  $payload = Join-Path $Stage 'payload'
  New-Item -ItemType Directory -Path $payload -Force | Out-Null
  foreach ($name in @('wsl.3.0.5.0.x64.msi', 'slateops-linux-0.0.0-amd64.tar.gz', 'slateops-engine-0.0.0.tar.gz', 'slateops-server-0.0.0-amd64.oci.tar', 'slateops-caddy-0.0.0-amd64.oci.tar', 'release-manifest.json', 'release-manifest.json.sigstore.json')) {
    'e2e fake payload' | Out-File -LiteralPath (Join-Path $payload $name) -Encoding ascii -NoNewline
  }

  New-Item -ItemType Directory -Path $Fx -Force | Out-Null
  # The destination must exist first: copying several items onto a missing folder fails.
  New-Item -ItemType Directory -Path (Join-Path $Fx 'contract') -Force | Out-Null
  Copy-Item -Recurse -Force -Path (Join-Path $ContractDir '*') -Destination (Join-Path $Fx 'contract')
  Write-ExpectJson

  # Diagnostic: the real check helper alone, timed, with its own log. The host
  # runs this same helper for the S02 screen; the time and output show whether
  # a stuck screen is the helper or the host/UI path.
  $chkDir = Join-Path $InstallerRoot 'e2e-check'
  New-Item -ItemType Directory -Path $chkDir -Force | Out-Null
  $chkOut = Join-Path $chkDir 'helper-check.json'
  $chkErr = Join-Path $Out 'helper-check.stderr.log'
  $chkSw = [System.Diagnostics.Stopwatch]::StartNew()
  $chkProc = Start-Process -FilePath 'powershell.exe' -PassThru -WindowStyle Hidden -RedirectStandardError $chkErr `
    -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $InstallerRoot 'scripts\setup-helper.ps1'),
      '-Action', 'check', '-RunId', 'install-20260101T000000Z-e2echk', '-OutFile', $chkOut)
  if (-not $chkProc.WaitForExit(330000)) { try { $chkProc.Kill() } catch { }; Write-E2eLog 'diagnostic: helper check did not finish in 330 s' }
  else { Write-E2eLog ('diagnostic: helper check finished in {0:N1} s, exit {1}' -f $chkSw.Elapsed.TotalSeconds, $chkProc.ExitCode) }
  Copy-Item -Path (Join-Path $chkDir '*') -Destination $Out -Force -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $chkDir -ErrorAction SilentlyContinue

  # Phase 1: fresh setup. The real PC check runs first; when the runner is
  # genuinely not suitable the driver asserts the stop text (exit 3) and
  # the ready path is covered through the fallback fixtures.
  Write-SetupPlan -fallback $false -failing $false
  $hostProcess = Start-HostRun 'setup' $Stage @()
  Wait-Cdp $CdpPort 120
  $code = Invoke-Driver 'phase-setup.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'setup')", "--expect=$Work")
  Stop-HostRun $hostProcess 'setup' 60
  Copy-RunEvidence 'setup' $Stage
  if ($code -eq 3) {
    Write-E2eLog 'setup: the real check was not ready; covering the ready path through fallback fixtures'
    Copy-Item -LiteralPath (Join-Path $Out 'setup\verdict.json') -Destination (Join-Path $Out 'setup\verdict-real.json') -Force
    Write-SetupPlan -fallback $true -failing $false
    $hostProcess = Start-HostRun 'setup' $Stage @()
    Wait-Cdp $CdpPort 120
    $code = Invoke-Driver 'phase-setup.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'setup')", "--expect=$Work")
    Stop-HostRun $hostProcess 'setup' 60
    Copy-RunEvidence 'setup-fallback' $Stage
  }
  Assert-E2e ($code -eq 0) 'the setup driver passed'
  Assert-Installed $Version $Stage

  # Phase 2: maintenance. Engine status from the fixture; the report is real.
  Write-Plan ([ordered]@{ 'helper.engine-status' = 'contract/helper/engine-status/ok.running.json' })
  $hostProcess = Start-HostRun 'maintenance' $Stage @()
  Wait-Cdp $CdpPort 120
  $code = Invoke-Driver 'phase-maintenance.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'maintenance')")
  Stop-HostRun $hostProcess 'maintenance' 60
  Copy-RunEvidence 'maintenance' $Stage
  Assert-E2e ($code -eq 0) 'the maintenance driver passed'
  $reportName = (Get-Content -LiteralPath (Join-Path $Out 'maintenance\report.json') -Raw | ConvertFrom-Json).fileName
  Assert-ReportClean $reportName

  # Phase 3: update. A temp copy with the bumped version, like a new setup file.
  $updStage = Join-Path $Work 'stage-update'
  if (Test-Path -LiteralPath $updStage) { Remove-Item -LiteralPath $updStage -Recurse -Force }
  Copy-Item -Recurse -Path $Stage -Destination $updStage
  $versionJson = Get-Content -LiteralPath (Join-Path $updStage 'scripts\version.json') -Raw | ConvertFrom-Json
  $versionJson.version = $UpdateVersion
  ($versionJson | ConvertTo-Json) | Out-File -LiteralPath (Join-Path $updStage 'scripts\version.json') -Encoding ascii -NoNewline
  Write-Plan ([ordered]@{
    'helper.engine-status' = 'contract/helper/engine-status/ok.running.json'
    'helper.update-prepare' = 'contract/helper/update-prepare/copied.json'
    'helper.update-wsl' = 'contract/helper/update-wsl/present.json'
    'helper.update-done' = 'contract/helper/update-done/copied.json'
    'job.receive' = 'contract/job/receive/ok.json'
    'job.update' = 'contract/job/update/updated.json'
  })
  $hostProcess = Start-HostRun 'update' $updStage @()
  Wait-Cdp $CdpPort 120
  $code = Invoke-Driver 'phase-update.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'update')", "--from=$Version", "--to=$UpdateVersion")
  Stop-HostRun $hostProcess 'update' 60
  Copy-RunEvidence 'update' $updStage
  Assert-E2e ($code -eq 0) 'the update driver passed'
  Assert-Installed $UpdateVersion $updStage

  # Phase 4: uninstall. The Debug host relaunches the protected temp copy
  # with the hooks attached; the copy deletes the folder and the key.
  Write-Plan ([ordered]@{
    'helper.uninstall-stop' = 'contract/helper/uninstall-stop/stopped.json'
    'helper.uninstall-data' = 'contract/helper/uninstall-data/removed.json'
    'helper.remove-windows' = 'contract/helper/remove-windows/removed.json'
  })
  $hostProcess = Start-HostRun 'uninstall' $Stage @()
  Wait-Cdp $CdpPort 180
  $code = Invoke-Driver 'phase-uninstall.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'uninstall')")
  Stop-HostRun $hostProcess 'uninstall' 60
  Copy-RunEvidence 'uninstall' $Stage
  Assert-E2e ($code -eq 0) 'the uninstall driver passed'
  Start-Sleep -Seconds 5
  Assert-NotInstalled

  # Phase 5: negative path. A failing install fixture -> s13, no registration.
  # The real check runs first (exit 3 when the runner is not suitable);
  # then the ready path is covered through the fallback fixtures.
  Write-SetupPlan -fallback $false -failing $true
  $hostProcess = Start-HostRun 'setup' $Stage @()
  Wait-Cdp $CdpPort 120
  $code = Invoke-Driver 'phase-setup.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'setup-fail')", "--expect=$Work", '--fail')
  Stop-HostRun $hostProcess 'setup' 60
  Copy-RunEvidence 'setup-fail' $Stage
  if ($code -eq 3) {
    Write-E2eLog 'setup-fail: the real check was not ready; covering the failing install through fallback fixtures'
    Copy-Item -LiteralPath (Join-Path $Out 'setup-fail\verdict.json') -Destination (Join-Path $Out 'setup-fail\verdict-real.json') -Force
    Write-SetupPlan -fallback $true -failing $true
    $hostProcess = Start-HostRun 'setup' $Stage @()
    Wait-Cdp $CdpPort 120
    $code = Invoke-Driver 'phase-setup.mjs' @("--cdp-port=$CdpPort", "--out=$(Join-Path $Out 'setup-fail')", "--expect=$Work", '--fail')
    Stop-HostRun $hostProcess 'setup' 60
    Copy-RunEvidence 'setup-fail-fallback' $Stage
  }
  Assert-E2e ($code -eq 0) 'the failing-install driver passed'
  Assert-E2e (-not (Test-Path -LiteralPath $ArpKey)) 'no registration after the failed install'

  foreach ($artifact in @(Get-ChildItem -LiteralPath $Out -File -Recurse)) {
    Assert-NoPassword $artifact.FullName
  }

  Write-E2eLog 'app-e2e passed'
} finally {
  Clear-HostProcesses
  if ((Test-Path -LiteralPath $PfPath) -and -not $prePf) {
    Write-E2eLog 'cleanup: removing the E2E program folder'
    Remove-Item -LiteralPath $PfPath -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ((Test-Path -LiteralPath $ArpKey) -and -not $preKey) {
    Write-E2eLog 'cleanup: removing the E2E uninstall key'
    Remove-Item -LiteralPath $ArpKey -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $StartMenuLink) {
    Remove-Item -LiteralPath $StartMenuLink -Force -ErrorAction SilentlyContinue
  }
}
