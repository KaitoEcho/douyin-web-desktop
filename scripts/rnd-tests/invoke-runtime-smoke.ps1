#requires -Version 5.1
<#
.SYNOPSIS
  Non-destructive isolated runtime smoke test for a candidate launcher exe.
.DESCRIPTION
  Launches ONLY the explicitly supplied exe with fresh DY_DATA_DIR, DY_PROFILE,
  DY_SAVE_DIR and LOCALAPPDATA directories under an output folder. It never
  touches an already-running launcher, user data, src files, git, or releases.
  Checks boot version, init early/late script list, disabled-script skip lines,
  absence of inject errors, and process stability. Always stops the process it
  started. Use -DryRun to inspect the plan without launching anything.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ExePath,

    [string]$AppDir = '',
    [string]$OutputDir = '',
    [string]$ExpectedVersion = '',
    [int]$WaitForInitSeconds = 25,
    [int]$StabilitySeconds = 6,
    [int]$SampleIntervalMs = 1000,
    [switch]$DryRun,
    [switch]$AllowExistingProcess
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent (Split-Path -Parent $scriptDir)
$integrationRoot = Split-Path -Parent $repoRoot
$reportsRoot = Join-Path $integrationRoot 'reports'

function Resolve-FullPath([string]$PathValue) {
    return [System.IO.Path]::GetFullPath($PathValue)
}

function Split-ScriptList([string]$Value) {
    if ([string]::IsNullOrWhiteSpace($Value)) { return @() }
    return @($Value.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

function Compare-NameLists([string[]]$Expected, [string[]]$Actual) {
    $e = @($Expected | Sort-Object -Unique)
    $a = @($Actual | Sort-Object -Unique)
    $diff = @(Compare-Object -ReferenceObject $e -DifferenceObject $a -ErrorAction SilentlyContinue)
    return ($e.Count -eq $a.Count -and $diff.Count -eq 0)
}

function Read-SharedText([string]$PathValue) {
    if (-not (Test-Path -LiteralPath $PathValue -PathType Leaf)) { return '' }
    $stream = $null
    $reader = $null
    try {
        $stream = [System.IO.File]::Open($PathValue, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8, $true)
        return $reader.ReadToEnd()
    } catch {
        return ''
    } finally {
        if ($reader) { $reader.Dispose() }
        if ($stream) { $stream.Dispose() }
    }
}

$exeFull = Resolve-FullPath $ExePath
$exeDir = Split-Path -Parent $exeFull
if ([string]::IsNullOrWhiteSpace($AppDir)) {
    $siblingApp = Join-Path $exeDir 'app'
    if (Test-Path -LiteralPath $siblingApp -PathType Container) {
        $appDirFull = Resolve-FullPath $siblingApp
    } else {
        $appDirFull = Resolve-FullPath (Join-Path $repoRoot 'app')
    }
} else {
    $appDirFull = Resolve-FullPath $AppDir
}

if ([string]::IsNullOrWhiteSpace($ExpectedVersion)) {
    $cargoPath = Join-Path $repoRoot 'src-launcher\Cargo.toml'
    if (Test-Path -LiteralPath $cargoPath -PathType Leaf) {
        $cargoText = Get-Content -LiteralPath $cargoPath -Raw -Encoding UTF8
        $versionMatch = [regex]::Match($cargoText, '(?m)^version\s*=\s*"([^"]+)"')
        if ($versionMatch.Success) { $ExpectedVersion = $versionMatch.Groups[1].Value }
    }
    if ([string]::IsNullOrWhiteSpace($ExpectedVersion)) {
        $versionPath = Join-Path $repoRoot 'VERSION'
        if (Test-Path -LiteralPath $versionPath -PathType Leaf) {
            $ExpectedVersion = (Get-Content -LiteralPath $versionPath -TotalCount 1 -Encoding UTF8).Trim()
        }
    }
}

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $runFolder = Join-Path $reportsRoot ("smoke-{0}-{1}" -f $stamp, $PID)
} else {
    $runFolder = Resolve-FullPath $OutputDir
}
if (Test-Path -LiteralPath $runFolder) {
    if ($DryRun) {
        $suffix = 1
        $baseFolder = $runFolder
        while (Test-Path -LiteralPath $runFolder) {
            $runFolder = "{0}-{1}" -f $baseFolder, $suffix
            $suffix++
        }
    } else {
        throw "OutputDir already exists; use a fresh directory so isolation evidence is unambiguous: $runFolder"
    }
}

$dataDir = Join-Path $runFolder 'data'
$profileDir = Join-Path $runFolder 'profile'
$saveDir = Join-Path $runFolder 'save'
$localAppDataDir = Join-Path $runFolder 'localappdata'
$logPath = Join-Path $dataDir 'launcher.log'

$prefsPath = Join-Path $repoRoot 'src-launcher\src\prefs.rs'
$disabledScripts = @()
if (Test-Path -LiteralPath $prefsPath -PathType Leaf) {
    $prefsText = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8
    $arrMatch = [regex]::Match($prefsText, '(?s)DEFAULT_DISABLED_SCRIPTS\s*:[^=]*=\s*&\s*\[(.*?)\];')
    if ($arrMatch.Success) {
        $disabledScripts = @([regex]::Matches($arrMatch.Groups[1].Value, '"([^"]+\.js)"') | ForEach-Object { $_.Groups[1].Value })
    }
}
if ($disabledScripts.Count -eq 0) {
    $disabledScripts = @(
        '10-frequenk-enhancer.user.js',
        '17-glass-nav.js',
        '18-hide-assistant.js',
        '21-emoji-manager.js'
    )
}

$userscriptsDir = Join-Path $appDirFull 'userscripts'
$expectedEarly = @()
$expectedLate = @()
$allScripts = @()
if (Test-Path -LiteralPath $userscriptsDir -PathType Container) {
    $allScripts = @(Get-ChildItem -LiteralPath $userscriptsDir -Filter '*.js' -File | Sort-Object Name)
    foreach ($file in $allScripts) {
        if ($disabledScripts -contains $file.Name) { continue }
        $head = Get-Content -LiteralPath $file.FullName -TotalCount 45 -Encoding UTF8
        $runAtDocumentStart = @($head | Where-Object { $_ -match '@run-at\s+document-start' }).Count -gt 0
        if ($file.Name.StartsWith('00-') -or $runAtDocumentStart) {
            $expectedEarly += $file.Name
        } else {
            $expectedLate += $file.Name
        }
    }
}
$expectedEarly = @($expectedEarly | Sort-Object)
$expectedLate = @($expectedLate | Sort-Object)
$expectedAll = @($allScripts | ForEach-Object { $_.Name })

$existingProcesses = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessName -ieq 'DouyinLaunch' -or $_.ProcessName -ieq 'douyin-launch'
})

$planLines = @(
    "mode=$(if ($DryRun) { 'DRY-RUN' } else { 'RUN' })",
    "exe=$exeFull",
    "exeExists=$(Test-Path -LiteralPath $exeFull -PathType Leaf)",
    "appDir=$appDirFull",
    "expectedVersion=$ExpectedVersion",
    "reportsRoot=$reportsRoot",
    "runDir=$runFolder",
    "DY_DATA_DIR=$dataDir",
    "DY_PROFILE=$profileDir",
    "DY_SAVE_DIR=$saveDir",
    "DY_STARTUP_TRACE=1",
    "LOCALAPPDATA=$localAppDataDir",
    "expectedEarly=$($expectedEarly -join ',')",
    "expectedLate=$($expectedLate -join ',')",
    "expectedDisabledSkip=$($disabledScripts -join ',')",
    "existingLauncherProcesses=$($existingProcesses.Count)",
    "waitForInitSeconds=$WaitForInitSeconds stabilitySeconds=$StabilitySeconds sampleIntervalMs=$SampleIntervalMs"
)

if ($DryRun) {
    New-Item -ItemType Directory -Path $runFolder -Force | Out-Null
    $planLines | Set-Content -LiteralPath (Join-Path $runFolder 'smoke-plan.txt') -Encoding UTF8
    Write-Output 'SMOKE DRY-RUN: no process launched, no environment changed, no data written outside runDir.'
    $planLines | ForEach-Object { Write-Output $_ }
    Write-Output 'plannedChecks=boot_log_present,boot_version,init_log_present,init_scripts,disabled_scripts_skipped,no_inject_errors,process_stable,isolated_data'
    exit 0
}

if (-not (Test-Path -LiteralPath $exeFull -PathType Leaf)) {
    Write-Output "SMOKE FAIL (preflight): exe not found: $exeFull"
    exit 2
}
if (-not (Test-Path -LiteralPath $userscriptsDir -PathType Container)) {
    Write-Output "SMOKE FAIL (preflight): userscript directory not found: $userscriptsDir"
    exit 2
}
if ($existingProcesses.Count -gt 0 -and -not $AllowExistingProcess) {
    Write-Output "SMOKE FAIL (preflight): an existing DouyinLaunch/douyin-launch process is running (single-instance mutex would focus it instead of testing the candidate). Close it first or pass -AllowExistingProcess only when you know it is safe."
    exit 2
}

New-Item -ItemType Directory -Path $runFolder, $dataDir, $profileDir, $saveDir, $localAppDataDir -Force | Out-Null
$planLines | Set-Content -LiteralPath (Join-Path $runFolder 'smoke-plan.txt') -Encoding UTF8

$envNames = @('DY_DATA_DIR', 'DY_PROFILE', 'DY_SAVE_DIR', 'DY_STARTUP_TRACE', 'LOCALAPPDATA', 'DY_REMOTE_DEBUG_PORT')
$savedEnv = @{}
foreach ($name in $envNames) {
    $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

function Restore-SmokeEnvironment {
    foreach ($name in $envNames) {
        [Environment]::SetEnvironmentVariable($name, $savedEnv[$name], 'Process')
    }
}

$startedProcess = $null
$started = $false
$startedAt = $null
$samples = @()
$exitCode = 1
$summaryPath = Join-Path $runFolder 'smoke-summary.txt'
$resultPath = Join-Path $runFolder 'smoke-result.json'

try {
    [Environment]::SetEnvironmentVariable('DY_DATA_DIR', $dataDir, 'Process')
    [Environment]::SetEnvironmentVariable('DY_PROFILE', $profileDir, 'Process')
    [Environment]::SetEnvironmentVariable('DY_SAVE_DIR', $saveDir, 'Process')
    [Environment]::SetEnvironmentVariable('DY_STARTUP_TRACE', '1', 'Process')
    [Environment]::SetEnvironmentVariable('LOCALAPPDATA', $localAppDataDir, 'Process')
    [Environment]::SetEnvironmentVariable('DY_REMOTE_DEBUG_PORT', $null, 'Process')

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exeFull
    $psi.WorkingDirectory = $runFolder
    $psi.UseShellExecute = $false
    $startedAt = Get-Date
    $startedProcess = [System.Diagnostics.Process]::Start($psi)
    $started = ($null -ne $startedProcess)
} finally {
    Restore-SmokeEnvironment
}

try {
    if (-not $started) { throw 'Process.Start returned null' }
    $initDeadline = (Get-Date).AddSeconds($WaitForInitSeconds)
    $initReady = $false
    while ((Get-Date) -lt $initDeadline) {
        $startedProcess.Refresh()
        if ($startedProcess.HasExited) { break }
        if (Test-Path -LiteralPath $logPath -PathType Leaf) {
            $snapshot = Read-SharedText $logPath
            if ($snapshot -match '(?m)^\[\d+\]\s+boot v' -and $snapshot -match '(?m)^\[\d+\]\s+init: early\[') {
                $initReady = $true
                break
            }
        }
        Start-Sleep -Milliseconds 300
    }

    $stableDeadline = (Get-Date).AddSeconds($StabilitySeconds)
    do {
        Start-Sleep -Milliseconds $SampleIntervalMs
        $startedProcess.Refresh()
        $sampleExited = $startedProcess.HasExited
        $sample = [ordered]@{
            at = (Get-Date).ToString('o')
            exited = $sampleExited
            pid = $startedProcess.Id
        }
        if (-not $sampleExited) {
            $sample.responding = $startedProcess.Responding
            $sample.workingSetMB = [math]::Round($startedProcess.WorkingSet64 / 1MB, 1)
            $sample.windowTitle = $startedProcess.MainWindowTitle
        } else {
            $sample.exitCode = $startedProcess.ExitCode
        }
        $samples += [pscustomobject]$sample
        if ($sampleExited) { break }
    } while ((Get-Date) -lt $stableDeadline)

    $startedProcess.Refresh()
    $processAlive = -not $startedProcess.HasExited
    $finalExitCode = if ($processAlive) { $null } else { $startedProcess.ExitCode }
    $logText = Read-SharedText $logPath

    $bootMatch = [regex]::Match($logText, '(?m)^\[\d+\]\s+boot v([^\s]+) \(WebView2 \+ verbatim userscripts\)\s*$')
    $bootVersion = if ($bootMatch.Success) { $bootMatch.Groups[1].Value } else { '' }
    $initMatch = [regex]::Match($logText, '(?m)^\[\d+\]\s+init: early\[([^\]]*)\] late\[([^\]]*)\]\s*$')
    $actualEarly = if ($initMatch.Success) { @(Split-ScriptList $initMatch.Groups[1].Value) } else { @() }
    $actualLate = if ($initMatch.Success) { @(Split-ScriptList $initMatch.Groups[2].Value) } else { @() }

    $missingSkipLines = @()
    foreach ($name in $disabledScripts) {
        $skipPattern = '(?m)^\[\d+\]\s+init: skip ' + [regex]::Escape($name) + ' \(disabled in prefs\)\s*$'
        if ($logText -notmatch $skipPattern) { $missingSkipLines += $name }
    }
    $injectErrorLines = @($logText -split "`r?`n" | Where-Object { $_ -match '\[inject(?:\s+[^\]]+)?\]' -or $_ -match 'init script failed' })
    $consoleErrorLines = @($logText -split "`r?`n" | Where-Object { $_ -match '^\[\d+\]\s+console\.error:' })
    $uncaughtLines = @($logText -split "`r?`n" | Where-Object { $_ -match '\b(?:Uncaught|ReferenceError|TypeError)\b' })

    $respondedEverySample = ($samples.Count -gt 0)
    foreach ($sample in $samples) {
        if ($sample.exited -or -not $sample.responding) { $respondedEverySample = $false }
    }

    $checks = [ordered]@{
        boot_log_present = $bootMatch.Success
        boot_version = ($bootMatch.Success -and $bootVersion -eq $ExpectedVersion)
        init_log_present = $initMatch.Success
        init_scripts = ($initMatch.Success -and (Compare-NameLists $expectedEarly $actualEarly) -and (Compare-NameLists $expectedLate $actualLate))
        disabled_scripts_skipped = ($missingSkipLines.Count -eq 0)
        no_inject_errors = ($injectErrorLines.Count -eq 0)
        process_stable = ($processAlive -and $respondedEverySample -and $samples.Count -gt 0)
        isolated_data = (Test-Path -LiteralPath $logPath -PathType Leaf)
    }
    $allPassed = $true
    foreach ($key in $checks.Keys) {
        if (-not $checks[$key]) { $allPassed = $false }
    }

    $result = [ordered]@{
        status = if ($allPassed) { 'PASS' } else { 'FAIL' }
        completedAt = (Get-Date).ToString('o')
        exe = $exeFull
        appDir = $appDirFull
        expectedVersion = $ExpectedVersion
        bootVersion = $bootVersion
        runDir = $runFolder
        dataDir = $dataDir
        profileDir = $profileDir
        saveDir = $saveDir
        localAppDataDir = $localAppDataDir
        launcherLog = $logPath
        startedAt = if ($startedAt) { $startedAt.ToString('o') } else { $null }
        initReady = $initReady
        processAlive = $processAlive
        startedProcessId = $startedProcess.Id
        startedProcessExitCode = $finalExitCode
        samples = $samples
        expectedEarly = $expectedEarly
        actualEarly = $actualEarly
        expectedLate = $expectedLate
        actualLate = $actualLate
        expectedDisabledScripts = $disabledScripts
        missingDisabledSkipLines = $missingSkipLines
        injectErrorLines = $injectErrorLines
        consoleErrorLines = $consoleErrorLines
        uncaughtLines = $uncaughtLines
        checks = $checks
    }

    $summaryLines = @(
        "SMOKE RESULT: $($result.status)",
        "exe=$exeFull",
        "appDir=$appDirFull",
        "expectedVersion=$ExpectedVersion",
        "bootVersion=$bootVersion",
        "runDir=$runFolder",
        "launcherLog=$logPath",
        "initReady=$initReady",
        "processAlive=$processAlive",
        "samples=$($samples.Count)",
        "expectedEarly=$($expectedEarly -join ',')",
        "actualEarly=$($actualEarly -join ',')",
        "expectedLate=$($expectedLate -join ',')",
        "actualLate=$($actualLate -join ',')",
        "missingDisabledSkipLines=$($missingSkipLines -join ',')",
        "injectErrorCount=$($injectErrorLines.Count)",
        "consoleErrorCount=$($consoleErrorLines.Count)",
        "uncaughtCount=$($uncaughtLines.Count)"
    )
    foreach ($key in $checks.Keys) {
        $summaryLines += ("check.{0}={1}" -f $key, $(if ($checks[$key]) { 'PASS' } else { 'FAIL' }))
    }
    if ($injectErrorLines.Count -gt 0) {
        $summaryLines += '--- inject error lines ---'
        $summaryLines += $injectErrorLines
    }
    if ($consoleErrorLines.Count -gt 0) {
        $summaryLines += '--- console.error lines ---'
        $summaryLines += $consoleErrorLines
    }
    $summaryLines | Set-Content -LiteralPath $summaryPath -Encoding UTF8
    $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resultPath -Encoding UTF8
    Write-Output ($summaryLines -join [Environment]::NewLine)
    $exitCode = if ($allPassed) { 0 } else { 1 }
} catch {
    $failureLines = @(
        'SMOKE RESULT: FAIL (exception)',
        "exe=$exeFull",
        "runDir=$runFolder",
        "error=$($_.Exception.Message)"
    )
    $failureLines | Set-Content -LiteralPath $summaryPath -Encoding UTF8
    Write-Output ($failureLines -join [Environment]::NewLine)
    $exitCode = 1
} finally {
    if ($started -and $null -ne $startedProcess) {
        try {
            $startedProcess.Refresh()
            if (-not $startedProcess.HasExited) {
                Stop-Process -Id $startedProcess.Id -Force -ErrorAction SilentlyContinue
                [void]$startedProcess.WaitForExit(5000)
            }
        } catch {
            Write-Output "WARN: failed to stop smoke process: $($_.Exception.Message)"
        }
    }
}

exit $exitCode
