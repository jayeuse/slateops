# Contract.Tests.ps1 - I-CON-2: the committed helper/state-check fixtures match
# Get-SetupEntry with the matching inputs, and the check/drives/kept-read
# producer key sets match the fixtures.
#
# Style follows the other *.Tests.ps1 files here (Test-Case/Assert-Equal from
# run-tests.ps1, literal expected values). Needs Windows PowerShell 5.1 on
# Windows, like the rest of this lane. There is no Pester module in this repo;
# this file plugs into run-tests.ps1 instead.

$script:ContractDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'app\contract'

function Read-ContractJson {
    param([Parameter(Mandatory = $true)][string]$Rel)
    $text = [System.IO.File]::ReadAllText((Join-Path $script:ContractDir $Rel))
    return (ConvertFrom-Json -InputObject $text)
}

function Get-ContractKeySet {
    param([AllowNull()]$Value)
    if ($Value -is [System.Collections.IDictionary]) { return @($Value.Keys | Sort-Object) }
    if ($null -ne $Value -and $null -ne $Value.PSObject) { return @($Value.PSObject.Properties | ForEach-Object { $_.Name } | Sort-Object) }
    return @()
}

function Get-ContractArray {
    # ConvertFrom-Json turns an empty JSON array into $null on 5.1; normalize.
    param([AllowNull()]$Value)
    $items = @($Value)
    if ($items.Count -eq 1 -and $null -eq $items[0]) { return @() }
    return $items
}

function New-ContractAdminFolder {
    # Same shape as New-AdminOnlyFolder (Folders.Tests.ps1), defined here so
    # this file stands alone: *.Tests.ps1 files run alphabetically at
    # dot-source time, and Folders sorts after Contract.
    param([Parameter(Mandatory = $true)][string]$Name)
    $path = Join-Path $env:SystemDrive ('{0}-{1}' -f $Name, ([guid]::NewGuid().ToString('N').Substring(0, 8)))
    [void][System.IO.Directory]::CreateDirectory($path, (Get-ProtectedDirectorySecurity))
    $null = & icacls.exe $path /setowner '*S-1-5-32-544' 2>&1
    return $path
}

function ConvertTo-ContractCanonicalJson {
    # Canonical JSON for exact comparisons: object keys sorted, no whitespace.
    # Only the shapes this lane compares travel through here (strings, booleans
    # and the state-check entries, which hold no numbers).
    param([AllowNull()]$Value)
    if ($null -eq $Value) { return 'null' }
    if ($Value -is [bool]) { if ($Value) { return 'true' } return 'false' }
    if ($Value -is [string]) {
        $escaped = $Value -replace '\\', '\\' -replace '"', '\"' -replace "`r", '\r' -replace "`n", '\n' -replace "`t", '\t'
        return ('"{0}"' -f $escaped)
    }
    if ($Value -is [System.Collections.IDictionary]) {
        $parts = @($Value.Keys | Sort-Object | ForEach-Object { ('{0}:{1}' -f (ConvertTo-ContractCanonicalJson $_), (ConvertTo-ContractCanonicalJson $Value[$_])) })
        return ('{{{0}}}' -f ($parts -join ','))
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        $parts = @($Value | ForEach-Object { ConvertTo-ContractCanonicalJson $_ })
        return ('[{0}]' -f ($parts -join ','))
    }
    if ($null -ne $Value.PSObject) {
        $parts = @($Value.PSObject.Properties | Sort-Object Name | ForEach-Object { ('{0}:{1}' -f (ConvertTo-ContractCanonicalJson $_.Name), (ConvertTo-ContractCanonicalJson $_.Value)) })
        return ('{{{0}}}' -f ($parts -join ','))
    }
    throw ('cannot canonicalize {0}' -f $Value.GetType().FullName)
}

Test-Case 'I-CON-2 state-check fixtures equal Get-SetupEntry with the matching inputs' {
    $cases = @(
        @{ File = 'helper/state-check/absent.s01.json'; Progress = $null; Installed = ''; SetupVersion = '1.2.3' },
        @{ File = 'helper/state-check/safe.s01.json'; Progress = $null; Installed = ''; SetupVersion = '1.2.3' },
        @{ File = 'helper/state-check/safe.s01-cleanup.json'; Progress = @{ stage = 'install_started'; setup_version = '0.0.0' }; Installed = ''; SetupVersion = '1.2.3'; Leftover = $true },
        @{ File = 'helper/state-check/safe.s01-program-unreadable.json'; Progress = $null; Installed = ''; SetupVersion = '1.2.3'; ProgramUnreadable = $true },
        @{ File = 'helper/state-check/safe.s02-welcome-back.json'; Progress = @{ stage = 'check_restart'; setup_version = '1.2.3' }; Installed = ''; SetupVersion = '1.2.3' },
        @{ File = 'helper/state-check/safe.s06-s07.json'; Progress = @{ stage = 'feature_restart'; setup_version = '1.2.3' }; Installed = ''; SetupVersion = '1.2.3' },
        @{ File = 'helper/state-check/safe.s06-s14.json'; Progress = @{ stage = 'install_finished'; setup_version = '1.2.3' }; Installed = ''; SetupVersion = '1.2.3' },
        @{ File = 'helper/state-check/safe.m01.json'; Progress = $null; Installed = '1.0.1'; SetupVersion = '1.0.1' },
        @{ File = 'helper/state-check/safe.m05.json'; Progress = $null; Installed = '1.0.1'; SetupVersion = '1.2.3' }
    )
    foreach ($case in $cases) {
        $fixture = Read-ContractJson $case.File
        $entry = Get-SetupEntry -Progress $case.Progress -Installed $case.Installed -SetupVersion $case.SetupVersion -Leftover:($case.ContainsKey('Leftover') -and [bool]$case['Leftover']) -ProgramUnreadable:($case.ContainsKey('ProgramUnreadable') -and [bool]$case['ProgramUnreadable'])
        Assert-Equal (ConvertTo-ContractCanonicalJson $fixture.values.entry) (ConvertTo-ContractCanonicalJson $entry) $case.File
    }
    # An unsafe state carries no entry: the host opens s01 with the code.
    $unsafe = Read-ContractJson 'helper/state-check/unsafe_owner.json'
    Assert-True ($null -eq $unsafe.PSObject.Properties['values']) 'unsafe_owner has no values'
}

Test-Case 'I-CON-2 check key sets match the fixtures' {
    # The helper projects every New-CheckResult row (Checks.ps1) to
    # [ordered]@{ id; class; code; values } (setup-helper.ps1 check), so that
    # projection is the producer key set; message_key is dropped there.
    $live = New-CheckResult -Id 'C01' -Class 'pass' -Code 'ok' -Values @{}
    $liveRowKeys = @(Get-ContractKeySet ([ordered]@{ id = $live.id; class = $live.class; code = $live.code; values = $live.values }))
    $files = @(Get-ChildItem -LiteralPath (Join-Path $script:ContractDir 'helper\check') -Filter '*.json') +
        @(Get-ChildItem -LiteralPath (Join-Path $script:ContractDir 'helper\recheck') -Filter '*.json')
    Assert-True ($files.Count -gt 0) 'check fixtures exist'
    foreach ($file in $files) {
        $rel = $file.FullName.Substring($script:ContractDir.Length + 1)
        $fixture = Read-ContractJson $rel
        Assert-Equal @('rows', 'verdict') @(Get-ContractKeySet $fixture.values) ($rel + ' values')
        $rows = @(Get-ContractArray $fixture.values.rows)
        Assert-True ($rows.Count -gt 0) ($rel + ' has rows')
        $rowKeys = @(Get-ContractKeySet $rows[0])
        Assert-Equal $liveRowKeys $rowKeys ($rel + ' first row')
        foreach ($row in $rows) {
            Assert-Equal $rowKeys @(Get-ContractKeySet $row) ($rel + ' uniform rows')
        }
        $verdictKeys = @(Get-ContractKeySet $fixture.values.verdict)
        foreach ($key in @('verdict', 'message_key')) {
            Assert-True ($verdictKeys -contains $key) ($rel + ' verdict has ' + $key)
        }
        foreach ($key in $verdictKeys) {
            Assert-True (@('verdict', 'message_key', 'restart_needed', 'stop_ids', 'fix_count', 'fix_ids') -contains $key) ($rel + ' verdict key ' + $key)
        }
    }
}

Test-Case 'I-CON-2 drives key sets match the fixtures' {
    # The live facts through the setup-helper.ps1:501-503 projection
    # ([ordered]@{ letter; drive_type; file_system; free_bytes; compressed;
    # encrypted }), row by row, against each fixture row.
    $rows = @(Get-DriveFact | ForEach-Object { [ordered]@{ letter = $_.letter; drive_type = $_.drive_type; file_system = $_.file_system; free_bytes = $_.free_bytes; compressed = $_.compressed; encrypted = $_.encrypted } })
    Assert-True ($rows.Count -gt 0) 'the runner has at least one drive'
    $liveRowKeys = @(Get-ContractKeySet $rows[0])
    foreach ($row in $rows) {
        Assert-Equal $liveRowKeys @(Get-ContractKeySet $row) 'uniform projected rows'
    }
    foreach ($rel in @('helper/drives/listed.two-fixed.json', 'helper/drives/listed.none-eligible.json')) {
        $fixture = Read-ContractJson $rel
        Assert-Equal @('drives') @(Get-ContractKeySet $fixture.values) ($rel + ' values')
        foreach ($row in @(Get-ContractArray $fixture.values.drives)) {
            Assert-Equal $liveRowKeys @(Get-ContractKeySet $row) ($rel + ' row')
        }
    }
}

Test-Case 'I-CON-2 kept-read key sets match the fixtures' {
    # Fabricated kept data under an administrator-only folder, the same shape
    # Uninstall.Tests.ps1 uses (the runner's temp parents fail the S91-2 rule).
    $root = New-ContractAdminFolder 'SlateOpsContractKept'
    try {
        $layout = New-SlateOpsLayout -StateRoot (Join-Path $root 'ProgramData\SlateOps') -DataRoot (Join-Path $root 'SlateOps')
        $null = Initialize-ProtectedTree -Tree $layout.DataTree
        [System.IO.File]::WriteAllBytes((Join-Path $layout.Distro 'ext4.vhdx'), (New-Object byte[] 2048))
        $info = @{ instance_id = 'abc123'; business_name = 'Test Org'; public_host = 'test-org.local' }
        Assert-Equal 'kept' (Move-KeptDisk -Layout $layout -Info $info -Version '0.2.1' -Record).code
        $kept = Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.2.1'
        Assert-Equal 'kept' $kept.code
        Assert-Equal 'kept_newer' (Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.2.0').code
        Assert-Equal 'kept_older' (Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.3.0').code
        Assert-Equal 'none' (Get-KeptData -DataRoot (Join-Path $script:TestRoot 'no-such\SlateOps') -SetupVersion '0.2.1').code
        foreach ($pair in @(
            @{ Rel = 'helper/kept-read/kept.json'; Code = 'kept' },
            @{ Rel = 'helper/kept-read/kept_newer.json'; Code = 'kept_newer' },
            @{ Rel = 'helper/kept-read/kept_older.json'; Code = 'kept_older' },
            @{ Rel = 'helper/kept-read/kept_unreadable.json'; Code = 'kept_unreadable' },
            @{ Rel = 'helper/kept-read/none.json'; Code = 'none' })) {
            $fixture = Read-ContractJson $pair.Rel
            Assert-Equal $pair.Code $fixture.code ($pair.Rel + ' code')
            $live = Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.2.1'
            if ($pair.Code -eq 'kept_unreadable') {
                Remove-Item -LiteralPath (Join-Path $layout.Distro 'ext4.vhdx') -Force
                $live = Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.2.1'
            } elseif ($pair.Code -eq 'none') {
                $live = Get-KeptData -DataRoot (Join-Path $script:TestRoot 'no-such\SlateOps') -SetupVersion '0.2.1'
            } elseif ($pair.Code -eq 'kept_newer') {
                $live = Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.2.0'
            } elseif ($pair.Code -eq 'kept_older') {
                $live = Get-KeptData -DataRoot $layout.DataRoot -SetupVersion '0.3.0'
            }
            Assert-Equal $pair.Code $live.code ($pair.Rel + ' live code')
            Assert-Equal @(Get-ContractKeySet $fixture.values) @(Get-ContractKeySet $live.values) ($pair.Rel + ' values')
        }
    } finally { Remove-PathNoFollow -Path $root }
}
