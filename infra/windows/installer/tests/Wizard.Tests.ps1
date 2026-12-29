# Wizard.Tests.ps1 - the W8 criteria that a Windows runner can prove (TASK-0094): the secret
# channel's service side (W8-2, W8-5, plan 3.2 checks 1 to 3), Save report (W8-6), the first
# screen (spec 4.1), the backup target rule, and the W7 re-check fixes N-1 and N-2. The pages
# themselves run only in the setup program (W14). Uses the stand-in program of Exec.Tests.ps1.

$pipeServerSource = @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading.Tasks;
public static class TestPipeServer
{
    // The wizard's side, as the setup program builds it: one instance, first instance, owner
    // Administrators, the given principals only. Writes one input frame (unless input is
    // null) and reads one output frame (unless readOutput is false).
    public static Task<string> Start(string name, string[] sids, string input, bool readOutput)
    {
        PipeSecurity security = new PipeSecurity();
        security.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
        foreach (string sid in sids)
        {
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(sid), PipeAccessRights.ReadWrite | PipeAccessRights.Synchronize, AccessControlType.Allow));
        }
        NamedPipeServerStream server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.WriteThrough, 65536, 65536, security);
        return Task.Run(() =>
        {
            try
            {
                Task wait = server.WaitForConnectionAsync();
                if (!wait.Wait(60000)) { return "no_client"; }
                if (input != null)
                {
                    byte[] data = Encoding.ASCII.GetBytes(input);
                    byte[] header = Encoding.ASCII.GetBytes(data.Length.ToString("D8"));
                    server.Write(header, 0, header.Length);
                    server.Write(data, 0, data.Length);
                    server.Flush();
                }
                if (!readOutput) { return ""; }
                byte[] head = new byte[8];
                int got = 0;
                while (got < 8) { int n = server.Read(head, got, 8 - got); if (n == 0) { return "closed"; } got += n; }
                int length = int.Parse(Encoding.ASCII.GetString(head));
                byte[] body = new byte[length];
                got = 0;
                while (got < length) { int n = server.Read(body, got, length - got); if (n == 0) { return "closed"; } got += n; }
                return Encoding.ASCII.GetString(body);
            }
            finally { server.Dispose(); }
        });
    }
}
'@
Add-Type -TypeDefinition $pipeServerSource -Language CSharp -ReferencedAssemblies @('System.Core')

$script:SelfSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:PipeRequestId = '5f1c2a9e-3b7d-4c60-8e21-7a4b9d0c6e35'
# Known values that must never reach a file (plan 10.6 item 6).
$script:SeedPassword = 'W8-seeded-Pa55word-7c1d'
# Generated per run, so no secret-shaped literal sits in the repository (secret scan).
$script:SeedAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'  # base32, the engine's key format
$script:SeedKey = (1..8 | ForEach-Object { -join (1..4 | ForEach-Object { $script:SeedAlphabet[(Get-Random -Maximum $script:SeedAlphabet.Length)] }) }) -join '-'
$script:SeedPemBody = 'MIIE' + (-join (1..28 | ForEach-Object { 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[(Get-Random -Maximum 62)] }))
$script:PemKind = 'PRIVATE' + ' KEY'

function Get-TreeText {
    # Every file below a folder, as one text, so a test can look for a seeded value anywhere.
    param([Parameter(Mandatory = $true)][string]$Root)
    $all = New-Object System.Text.StringBuilder
    foreach ($file in @(Get-ChildItem -LiteralPath $Root -Recurse -Force -File)) {
        [void]$all.Append([System.Text.Encoding]::UTF8.GetString([System.IO.File]::ReadAllBytes($file.FullName)))
    }
    return $all.ToString()
}

Test-Case 'W8-2 W8-5 a pipe job takes its input from the pipe, gives its output back through it, and writes neither to disk' {
    $layout = New-ExecLayout 'w8-pipe'
    $logDir = New-TestDirectory 'w8-pipe-logs'
    Start-RunLog -RunId $script:RunId -Directory $logDir -NoConsole
    $answers = '{"answers":{"admin_email":"maria@example.com"},"password":"' + $script:SeedPassword + '","run_id":"' + $script:RunId + '"}'
    $server = [TestPipeServer]::Start(('SlateOps-{0}' -f $script:PipeRequestId), @('S-1-5-32-544', $script:SelfSid), $answers, $true)
    Set-ExecRequest -Layout $layout -RequestText (Get-RequestText -Job 'install' -RequestId $script:PipeRequestId) -InputBytes $null
    $env:SLATEOPS_STANDIN_MODE = 'key'
    $env:SLATEOPS_STANDIN_KEY = $script:SeedKey
    try { $result = Invoke-ExecRequest -Layout $layout -WslPath $script:StandIn }
    finally { Remove-Item Env:\SLATEOPS_STANDIN_MODE; Remove-Item Env:\SLATEOPS_STANDIN_KEY }
    $output = $server.Result
    $sha = New-Object System.Security.Cryptography.SHA256Managed
    $expected = -join ($sha.ComputeHash([System.Text.Encoding]::ASCII.GetBytes($answers)) | ForEach-Object { $_.ToString('x2') })
    Assert-True ($output.Contains('"recovery_key":"' + $script:SeedKey + '"')) 'the key reaches the wizard through the pipe'
    Assert-True ($output.Contains('"sha256":"' + $expected + '"')) 'the engine read exactly the bytes the wizard sent'
    Assert-Equal 'installed' $result.code
    Assert-Equal $true $result.recovery_key_shown
    Assert-Equal ([long]$answers.Length) $result.pipe_input_bytes
    Assert-Equal '' $result.stdout_file 'no output file for a pipe job'
    $disk = (Get-TreeText -Root (Split-Path -Parent $layout.StateRoot)) + (Get-TreeText -Root $logDir)
    Assert-True (-not $disk.Contains($script:SeedPassword)) 'the password is on no Windows disk'
    Assert-True (-not $disk.Contains($script:SeedKey)) 'the recovery key is on no Windows disk'
    Assert-True ($disk.Contains('"recovery_key_shown":true')) 'the result file holds recovery_key_shown'
}

Test-Case 'W8-2 3.2 check 2 Exec refuses a pipe whose access list allows another principal, before it reads or runs anything' {
    $layout = New-ExecLayout 'w8-pipe-untrusted'
    $id = '6a2d3b0f-4c8e-4d71-9f32-8b5c0e1d7f46'
    $server = [TestPipeServer]::Start(('SlateOps-{0}' -f $id), @('S-1-5-32-544', $script:SelfSid, 'S-1-1-0'), $null, $false)
    Set-ExecRequest -Layout $layout -RequestText (Get-RequestText -Job 'smtp-test' -RequestId $id) -InputBytes $null
    $result = Invoke-ExecRequest -Layout $layout -WslPath $script:StandIn
    # Exec closes an untrusted pipe without reading it, so the server's write may fail with a
    # broken pipe; only Exec's answer matters here.
    try { $null = $server.Wait(5000) } catch { $null = $_ }
    Assert-Equal 'pipe_untrusted' $result.code
    Assert-Equal 0 @(Get-ChildItem -LiteralPath $layout.SvcOut -Filter '*.stdout.json').Count 'the engine never ran'
    Assert-Equal 'input_on_disk' (Test-ExecRequest -RequestText (Get-RequestText -Job 'smtp-test' -RequestId $id) -InputBytes ([System.Text.Encoding]::ASCII.GetBytes('{}'))).code
}

Test-Case 'W8-6 Save report holds no seeded secret or personal data, follows no link, and lists what it left out' {
    $parent = New-TestDirectory 'w8-report'
    $layout = New-SlateOpsLayout -StateRoot (Join-Path $parent 'SlateOps')
    $null = Initialize-ProtectedTree -Tree $layout.StateTree
    $seeded = @(
        ('SMTP_PASS={0}' -f $script:SeedPassword),
        'postgres://slateops_owner:Db-seeded-S3cret@db:5432/postgres',
        'Authorization: Bearer seededtoken0123456789',
        ('-----BEGIN {0}-----' -f $script:PemKind), $script:SeedPemBody, ('-----END {0}-----' -f $script:PemKind),
        '123456-234567-345678-456789-567890-678901-789012-890123',
        ('recovery {0}' -f $script:SeedKey),
        'invited maria.santos@example.com',
        'C:\Users\maria.santos\Downloads\SlateOpsSetup-0.2.0.exe'
    ) -join "`r`n"
    [System.IO.File]::WriteAllText((Join-Path $layout.StateRoot 'logs\setup\install-20261117T032000Z-abc123.log'), $seeded)
    $outside = New-TestDirectory 'w8-report-outside'
    [System.IO.File]::WriteAllText((Join-Path $outside 'secret.log'), 'OUTSIDE-SEEDED-SECRET')
    $null = & cmd.exe /c mklink /J (Join-Path $layout.StateRoot 'logs\setup\linked') $outside 2>&1
    $staging = Join-Path $parent 'staging'
    $made = New-ReportStaging -Layout $layout -StagingDir $staging -RunId 'report-20261117T040000Z-def456' -StateTrusted -Facts @{ note = 'test' }
    $desktop = New-TestDirectory 'w8-report-desktop'
    $zip = Complete-Report -StagingDir $staging -RunId 'report-20261117T040000Z-def456' -Destination $desktop
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
    $text = New-Object System.Text.StringBuilder
    try {
        foreach ($entry in $archive.Entries) {
            $reader = New-Object System.IO.StreamReader($entry.Open())
            try { [void]$text.Append($reader.ReadToEnd()) } finally { $reader.Dispose() }
        }
    } finally { $archive.Dispose() }
    $all = $text.ToString()
    foreach ($value in @($script:SeedPassword, 'Db-seeded-S3cret', 'seededtoken0123456789', $script:SeedPemBody, '123456-234567', $script:SeedKey, 'maria.santos', 'OUTSIDE-SEEDED-SECRET')) {
        Assert-True (-not $all.Contains($value)) ('the report holds {0}' -f $value)
    }
    Assert-True ($all.Contains('[email]') -and $all.Contains('[recovery key]')) 'placeholders replace the values'
    Assert-True ($all.Contains('logs__setup__linked (a link)')) 'the link is listed as left out'
    Assert-Equal ('SlateOps-report-20261117T040000Z-def456.zip') (Split-Path -Leaf $zip) 'the report- of the run ID is not repeated'
    Assert-True ($made.files -ge 1)
}

Test-Case 'AC-O7 Save report works when nothing is left out (the first file meets an empty list)' {
    # Add-ReportFile alone: the list of left-out files is empty at the first file.
    $source = Join-Path (New-TestDirectory 'o7-add') 'install-20261123T010000Z-abc123.log'
    [System.IO.File]::WriteAllText($source, 'setup.state INFO safe')
    $leftOut = New-Object System.Collections.Generic.List[string]
    $staging = New-TestDirectory 'o7-add-staging'
    Assert-Equal $true (Add-ReportFile -Source $source -StagingDir $staging -Name 'logs__setup__one.log' -LeftOut $leftOut)
    Assert-Equal 0 $leftOut.Count
    # The whole staging of a trusted state folder with plain logs only: no link, nothing left out.
    $parent = New-TestDirectory 'o7-report'
    $layout = New-SlateOpsLayout -StateRoot (Join-Path $parent 'SlateOps')
    $null = Initialize-ProtectedTree -Tree $layout.StateTree
    [System.IO.File]::WriteAllText((Join-Path $layout.StateRoot 'logs\setup\install-20261123T010000Z-abc123.log'), 'setup.state INFO safe')
    $made = New-ReportStaging -Layout $layout -StagingDir (Join-Path $parent 'staging') -RunId 'report-20261123T010500Z-o7none' -StateTrusted -Facts @{ note = 'x' }
    Assert-Equal '1 0' ('{0} {1}' -f $made.files, $made.left_out)
}

Test-Case 'W8-1 spec 4.1 the first screen follows the saved progress, then the installed version by SemVer precedence' {
    Assert-Equal -1 (Compare-ReleaseVersion -Left '0.2.0-rc.1' -Right '0.2.0-rc.2')
    Assert-Equal -1 (Compare-ReleaseVersion -Left '0.2.0-rc.9' -Right '0.2.0')
    Assert-Equal 1 (Compare-ReleaseVersion -Left '0.10.0' -Right '0.9.9')
    Assert-Equal 0 (Compare-ReleaseVersion -Left '0.2.0' -Right '0.2.0')
    Assert-Equal 'M05' (Get-SetupEntry -Progress $null -Installed '0.2.0-rc.1' -SetupVersion '0.2.0-rc.2').screen
    Assert-Equal 'M01' (Get-SetupEntry -Progress $null -Installed '0.2.0' -SetupVersion '0.2.0-rc.3').screen
    Assert-Equal 'M01' (Get-SetupEntry -Progress @{ stage = 'key_saved' } -Installed '0.2.0' -SetupVersion '0.2.0').screen
    Assert-Equal 'S14' (Get-SetupEntry -Progress @{ stage = 'install_finished' } -Installed '0.2.0' -SetupVersion '0.2.0').next
    Assert-Equal 'S01' (Get-SetupEntry -Progress $null).screen
    # docs/plans/installer-optimization.md, S3: only a setup file that is older is marked.
    foreach ($row in @(@('0.2.0', '0.2.0-rc.3', $true), @('0.0.2', '0.0.1', $true), @('0.2.0', '0.2.0', $false), @('0.2.0', '', $false))) {
        $entry = Get-SetupEntry -Progress $null -Installed $row[0] -SetupVersion $row[1]
        Assert-Equal $row[2] ([bool]$entry['older']) ('{0} over {1}' -f $row[1], $row[0])
        Assert-Equal $row[0] $entry.installed
    }
}

Test-Case 'W8-1 the backup target is <drive>:\SlateOps-backups by the engine rule, never a root and never overlapping the data folder' {
    # Pairs, not a hash literal: its keys ignore case, and case is part of the rule.
    $cases = @(
        @('E:\SlateOps-backups', ''),
        @('E:\', 'backup_target_invalid'),
        @('e:\SlateOps-backups', 'backup_target_invalid'),
        @('E:\a\b\c\d\e\f\g\h\i', 'backup_target_invalid'),
        @('E:\CON', 'backup_target_invalid'),
        @('E:\name.', 'backup_target_invalid'),
        @('E:\..', 'backup_target_invalid'),
        @('E:\bad*name', 'backup_target_invalid'),
        @('D:\SlateOps', 'backup_target_overlaps_data'),
        @('D:\SlateOps\backups', 'backup_target_overlaps_data'),
        @('D:\SlateOps-backups', '')
    )
    foreach ($case in $cases) { Assert-Equal $case[1] (Get-BackupTargetProblem -Target $case[0] -DataRoot 'D:\SlateOps') $case[0] }
    Assert-Equal 'backup_target_overlaps_data' (Get-BackupTargetProblem -Target 'D:\Data' -DataRoot 'D:\Data\SlateOps')
}

Test-Case 'N-1 the C29 removal deletes a real kit folder that holds the kit account entries, and keeps its logs' {
    $name = 'slateops-w8kit'
    $sid = New-TestUser $name
    $root = Join-Path $script:TestRoot 'n-1-kit'
    $kit = @{ AccountName = $name; Root = $root; TaskPath = '\SlateOpsW8NoKit\'; RuleName = 'SlateOpsW8NoKit-rule'; HyperVRule = 'SlateOpsW8NoKit-hv' }
    $problems = @(Initialize-ProtectedTree -Tree (Get-KitTree -Kit $kit) -ServiceSid $sid)
    Assert-Equal 0 $problems.Count ($problems -join '; ')
    [System.IO.File]::WriteAllText((Join-Path $root 'kit\script.ps1'), 'kit')
    [System.IO.File]::WriteAllText((Join-Path $root 'logs\run.log'), 'log')
    $result = Remove-KitLeftovers -Kit $kit
    Assert-Equal 'removed' $result.code ('{0}' -f (ConvertTo-JsonText $result))
    Assert-Equal @('logs') @(Get-ChildItem -LiteralPath $root -Force | ForEach-Object { $_.Name })
    Assert-Equal $null (Get-LocalUser -Name $name -ErrorAction SilentlyContinue)
}

Test-Case 'N-2 import-distro keeps the data tree check but not the parent check that the service account cannot read' {
    $root = New-TestDirectory 'n-2-import'
    $layout = New-SlateOpsLayout -StateRoot (Join-Path $root 'ProgramData\SlateOps') -DataRoot (Join-Path $root 'Data\SlateOps')
    foreach ($path in @($layout.Requests, $layout.SvcOut, $layout.Scripts, $layout.State)) { [void][System.IO.Directory]::CreateDirectory($path) }
    $parent = Split-Path -Parent $layout.DataRoot
    [void][System.IO.Directory]::CreateDirectory($parent)
    # A folder above with an entry that the administrator-side check refuses: before N-2 the
    # job refused it; the job now leaves the folders above to that check.
    $null = & icacls.exe $parent /grant '*S-1-5-11:(OI)(CI)M' 2>&1
    $problems = @(Initialize-ProtectedTree -Tree $layout.DataTree -ServiceSid $script:SelfSid)
    Assert-Equal 0 $problems.Count ($problems -join '; ')
    $tar = Join-Path $layout.Payload 'slateops-linux-0.2.0-amd64.tar'
    [System.IO.File]::WriteAllText($tar, 'rootfs')
    $hash = Get-FileSha256 -Path $tar
    Write-JsonFile -Path (Join-Path $layout.Scripts 'version.json') -Value ([ordered]@{ schema_version = 1; version = '0.2.0'; wsl_version = '3.0.5.0'; wsl_url = 'https://github.com/microsoft/WSL/releases/download/3.0.5/wsl.3.0.5.0.x64.msi'; wsl_msi_sha256 = ('0' * 64); linux_image_sha256 = $hash })
    Write-JsonFile -Path $layout.StateFile -Value ([ordered]@{ schema_version = 1; data_root = $layout.DataRoot; vhd_size_gb = 32 })
    Set-ExecRequest -Layout $layout -RequestText (Get-RequestText -Job 'import-distro') -InputBytes $null
    $env:SLATEOPS_STANDIN_MODE = 'big'
    try { $result = Invoke-ExecRequest -Layout $layout -WslPath $script:StandIn }
    finally { Remove-Item Env:\SLATEOPS_STANDIN_MODE }
    Assert-Equal 'imported' $result.code
}

Test-Case 'S6 import-distro gives WSL the checked image itself, and a wrong SHA-256 never reaches WSL' {
    $root = New-TestDirectory 's6-import'
    $layout = New-SlateOpsLayout -StateRoot (Join-Path $root 'ProgramData\SlateOps') -DataRoot (Join-Path $root 'Data\SlateOps')
    foreach ($path in @($layout.Requests, $layout.SvcOut, $layout.Scripts, $layout.State, (Split-Path -Parent $layout.DataRoot))) { [void][System.IO.Directory]::CreateDirectory($path) }
    $problems = @(Initialize-ProtectedTree -Tree $layout.DataTree -ServiceSid $script:SelfSid)
    Assert-Equal 0 $problems.Count ($problems -join '; ')
    $tar = Join-Path $layout.Payload 'slateops-linux-0.2.0-amd64.tar'
    [System.IO.File]::WriteAllText($tar, 'rootfs')
    $hash = Get-FileSha256 -Path $tar
    Write-JsonFile -Path $layout.StateFile -Value ([ordered]@{ schema_version = 1; data_root = $layout.DataRoot; vhd_size_gb = 32 })
    $seen = Join-Path $root 'seen.txt'
    $env:SLATEOPS_STANDIN_MODE = 'import'
    $env:SLATEOPS_STANDIN_OUT = $seen
    try {
        foreach ($case in @(@{ sha = ('0' * 64); code = 'image_hash_mismatch' }, @{ sha = $hash; code = 'imported' })) {
            Write-JsonFile -Path (Join-Path $layout.Scripts 'version.json') -Value ([ordered]@{ schema_version = 1; version = '0.2.0'; wsl_version = '3.0.5.0'; wsl_url = 'https://github.com/microsoft/WSL/releases/download/3.0.5/wsl.3.0.5.0.x64.msi'; wsl_msi_sha256 = ('0' * 64); linux_image_sha256 = $case.sha })
            Set-ExecRequest -Layout $layout -RequestText (Get-RequestText -Job 'import-distro') -InputBytes $null
            $result = Invoke-ExecRequest -Layout $layout -WslPath $script:StandIn
            Assert-Equal $case.code $result.code
            Assert-Equal ($case.code -eq 'imported') (Test-Path -LiteralPath $seen) ('WSL ran: {0}' -f $case.code)
        }
    } finally { Remove-Item Env:\SLATEOPS_STANDIN_MODE; Remove-Item Env:\SLATEOPS_STANDIN_OUT }
    Assert-Equal ('{0}|{1}' -f $tar, $hash) ([System.IO.File]::ReadAllText($seen))
    Assert-Equal 0 @(Get-ChildItem -LiteralPath $layout.Distro -Force).Count 'no second copy of the image'
}

Test-Case 'W8-1 C17 (plan F1) decides from the mDNS facts; an unreadable value is Advice' {
    $ok = @{ dns_client_running = $true; multicast_off = $false; private_rule = 'MDNS-In-UDP-Private-Active'; private_rule_enabled = $true; rule_from_policy = $false }
    Assert-Equal 'pass' (Get-Check C17 @{ mdns = $ok }).class
    $off = $ok.Clone(); $off.private_rule_enabled = $false
    Assert-Equal 'fix rule_off' ('{0} {1}' -f (Get-Check C17 @{ mdns = $off }).class, (Get-Check C17 @{ mdns = $off }).code)
    $policy = $off.Clone(); $policy.rule_from_policy = $true
    Assert-Equal 'policy' (Get-Check C17 @{ mdns = $policy }).code
    $multicast = $ok.Clone(); $multicast.multicast_off = $true
    Assert-Equal 'policy' (Get-Check C17 @{ mdns = $multicast }).code
    Assert-Equal 'advice cannot_read' ('{0} {1}' -f (Get-Check C17 @{}).class, (Get-Check C17 @{}).code)
}

# --- W8 correction 1 (TASK-0094): one test per fix that a Windows runner can show ---

Test-Case 'AC-1 (TASK-0097, QA B1, Architect A-B1) a resume prepares the data folder again: this version''s parts and scripts, the recorded disk limit, no receive part of another version' {
    # The owner's PC: rc.22 ran prepare-data at S07 and saved continue_later; the next setup file
    # resumes. Its receive parts and its Exec scripts must be on disk before the background runs.
    $root = New-AdminOnlyFolder 'SlateOpsAc1Resume'
    try {
        [void][System.IO.Directory]::CreateDirectory((Join-Path $root 'ProgramData'))
        $dataRoot = Join-Path $root 'SlateOps'
        $sources = @{}
        foreach ($v in @('0.1.0-rc.22', '0.1.0-rc.24')) {
            $scripts = New-TestDirectory ('ac-1-scripts-{0}' -f $v)
            [void][System.IO.Directory]::CreateDirectory((Join-Path $scripts 'lib'))
            foreach ($name in @('exec.ps1', 'start.ps1', 'setup-helper.ps1', 'version.json', 'lib\Common.ps1')) { [System.IO.File]::WriteAllText((Join-Path $scripts $name), $v) }
            $payload = New-TestDirectory ('ac-1-payload-{0}' -f $v)
            $version = @{ version = $v; linux_image_name = ('slateops-linux-{0}-amd64.tar' -f $v) }
            foreach ($name in (@($version.linux_image_name) + @(Get-ReceivePartNames -Version $v))) { [System.IO.File]::WriteAllText((Join-Path $payload $name), $v) }
            $sources[$v] = @{ scripts = $scripts; payload = $payload; version = $version }
        }
        $old = $sources['0.1.0-rc.22']
        $layout = New-SlateOpsLayout -StateRoot (Join-Path $root 'ProgramData\SlateOps')
        $first = Invoke-PrepareData -Layout $layout -DataRoot $dataRoot -ScriptsDir $old.scripts -PayloadDir $old.payload -Version $old.version
        Assert-Equal 'ready' $first.code (ConvertTo-JsonText $first)
        # The disk limit that the first run recorded (free space shrinks once the parts are copied).
        Write-JsonFile -Path $layout.StateFile -Value ([ordered]@{ schema_version = 1; data_root = $dataRoot; vhd_size_gb = 77 })
        # The service step ran before Continue later: the account exists, is recorded, and has its
        # entries in both trees (as Install-ServiceAccountAndTasks gives them).
        $sid = New-TestUser 'slateops-ac1res'
        Write-JsonFile -Path (Join-Path $layout.State 'windows-changes.json') -Value ([ordered]@{ account_sid = $sid })
        Set-LayoutDataRoot -Layout $layout -DataRoot $dataRoot
        $granted = @(Grant-ServiceAccess -Tree $layout.StateTree -ServiceSid $sid) + @(Grant-ServiceAccess -Tree $layout.DataTree -ServiceSid $sid)
        Assert-Equal 0 $granted.Count ('grant: ' + ($granted -join '; '))
        Assert-Equal $sid (Get-RecordedServiceSid -Layout $layout)
        $new = $sources['0.1.0-rc.24']
        $resume = New-SlateOpsLayout -StateRoot (Join-Path $root 'ProgramData\SlateOps')
        $again = Invoke-PrepareData -Layout $resume -DataRoot $dataRoot -ScriptsDir $new.scripts -PayloadDir $new.payload -Version $new.version -ServiceSid $sid
        Assert-Equal 'ready' $again.code (ConvertTo-JsonText $again)
        $left = @(Get-ChildItem -LiteralPath (Join-Path $dataRoot 'payload') -Force | ForEach-Object { $_.Name })
        Assert-Equal (Get-OrdinalSorted @('release-manifest.json', 'release-manifest.json.sigstore.json', 'slateops-caddy-0.1.0-rc.24-amd64.oci.tar',
            'slateops-engine-0.1.0-rc.24.tar.gz', 'slateops-linux-0.1.0-rc.22-amd64.tar', 'slateops-linux-0.1.0-rc.24-amd64.tar',
            'slateops-server-0.1.0-rc.24-amd64.oci.tar')) (Get-OrdinalSorted $left) 'the receive parts of rc.22 go; the Linux images stay (DEC-0036 rule)'
        Assert-Equal '0.1.0-rc.24' ([System.IO.File]::ReadAllText((Join-Path (Join-Path $dataRoot 'payload') 'release-manifest.json'))) 'the shared manifest is this version''s'
        Assert-Equal '0.1.0-rc.24' ([System.IO.File]::ReadAllText((Join-Path $resume.Scripts 'exec.ps1'))) 'the Exec task runs this version''s scripts'
        Assert-Equal '0.1.0-rc.24' ([System.IO.File]::ReadAllText((Join-Path $resume.Scripts 'lib\Common.ps1')))
        # Installer optimization S6: no second copy of the image stays in the temporary folder.
        Assert-Equal $false (Test-Path -LiteralPath (Join-Path $new.payload 'slateops-linux-0.1.0-rc.24-amd64.tar'))
        $state = Read-InstallState -Layout $resume
        Assert-Equal $dataRoot $state.data_root
        Assert-Equal 77 $state.vhd_size_gb 'the recorded disk limit stays'
    } finally { Remove-PathNoFollow -Path $root }
}

Test-Case 'W8 correction 5 a task that could not sign in the account is named by its last result' {
    Assert-Equal $true (Test-TaskLogonFailure -LastResult 2147943727) '0x8007052F'
    Assert-Equal $true (Test-TaskLogonFailure -LastResult 2147943785) '0x80070569'
    Assert-Equal $true (Test-TaskLogonFailure -LastResult -2147023569) '0x8007052F as a signed value'
    Assert-Equal $false (Test-TaskLogonFailure -LastResult 267011) 'SCHED_S_TASK_HAS_NOT_RUN'
    Assert-Equal $false (Test-TaskLogonFailure -LastResult 0)
}

Test-Case 'W8 correction 7 Save report before S07 holds the helper logs and names a state folder that does not exist yet' {
    $parent = New-TestDirectory 'w8c-early-report'
    $layout = New-SlateOpsLayout -StateRoot (Join-Path $parent 'SlateOps')
    $early = New-TestDirectory 'w8c-early-report-logs'
    [System.IO.File]::WriteAllText((Join-Path $early 'install-20261117T032000Z-abc123.log'), 'check.c05 INFO stop too_small')
    $staging = Join-Path $parent 'staging'
    $null = New-ReportStaging -Layout $layout -StagingDir $staging -RunId 'report-20261117T040000Z-early1' -StateAbsent -HelperLogs $early -Facts @{ note = 'x' }
    Assert-True (Test-Path -LiteralPath (Join-Path $staging 'setup-early__install-20261117T032000Z-abc123.log')) 'the early helper log is in the report'
    $summary = [System.IO.File]::ReadAllText((Join-Path $staging 'report.txt'))
    Assert-True ($summary.Contains('C:\ProgramData\SlateOps (not created yet)')) $summary
    Assert-True (-not $summary.Contains('failed the safety check')) $summary
}

Test-Case 'W9 review item 3 a saved key_saved stage with no installed program starts a new setup' {
    # QA W9-B3: progress left by an uninstall with leftovers does not open maintenance.
    Assert-Equal 'S01' (Get-SetupEntry -Progress @{ stage = 'key_saved' }).screen
    Assert-Equal 'S01' (Get-SetupEntry -Progress @{ stage = 'key_saved' } -Installed '' -SetupVersion '0.2.1').screen
    Assert-Equal 'M01' (Get-SetupEntry -Progress @{ stage = 'key_saved' } -Installed '0.2.1' -SetupVersion '0.2.1').screen
}
