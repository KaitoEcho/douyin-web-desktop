# SPDX-License-Identifier: MIT
# Copyright (c) 2026 YG
#
# Signed release pipeline for Douyin Web Desktop.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -PreflightOnly
#       Run every precondition check (versions, key, clean tree, branch, origin,
#       gh auth, release/tag absence) and exit without building or publishing.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1
#       Build + sign + verify only (dry run). Leaves releases/PACKAGE_SHA256.txt
#       updated in the working tree; nothing is committed, pushed or published.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -Publish [-NotesFile notes.md]
#       Build + sign + verify, then commit the manifest, push main, create the
#       GitHub Release with BOTH the zip and the .sig asset, and verify assets.
#
# The signing key path comes from -KeyPath, the DWD_SIGNING_KEY environment
# variable, or this clone's local git config dwd.signingKeyPath. The private
# key must stay outside this repository.
param(
    [string]$KeyPath = $env:DWD_SIGNING_KEY,
    [string]$NotesFile = "",
    [switch]$Publish,
    [switch]$PreflightOnly
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$RepoName = 'KaitoEcho/douyin-web-desktop'
$ZipName = 'Douyin-Web-Desktop-Portable.zip'
$FolderZipName = 'Douyin-Web-Desktop-Portable-Folder.zip'
$SigName = 'Douyin-Web-Desktop-Portable.zip.sig'
$ManualUpdateNotice = @'
【旧版用户手动更新提示】如果你在 v2.6.1 或更早版本看到“检测到未完成的更新，请重启程序后再试”：请完全退出客户端，删除安装目录里的 .dwd-update 文件夹（不要删 data），重新打开后点“立即更新”；也可以到 GitHub Releases 手动下载最新便携包覆盖程序文件。
'@

function Fail([string]$Message) {
    Write-Host "[release] ERROR: $Message" -ForegroundColor Red
    exit 1
}

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
}

# PowerShell 5.1 turns native stderr redirected to PowerShell's error stream
# into a terminating error when ErrorActionPreference is Stop. Probes such as
# "gh release view" on a not-yet-existing tag are expected to fail, so run all
# external commands through this helper and inspect ExitCode explicitly.
function Invoke-NativeSafe {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @()
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& $FilePath @Arguments 2>&1 | ForEach-Object { $_.ToString() })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    $text = if ($null -eq $output) { '' } else { ($output | Out-String) }
    return [pscustomobject]@{
        ExitCode = $code
        Output = $text
    }
}

if ($Publish -and $PreflightOnly) {
    Fail "use either -Publish or -PreflightOnly, not both"
}

# --- tool availability -------------------------------------------------------
foreach ($tool in @('git', 'gh', 'node', 'powershell.exe')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        Fail "required command not found: $tool"
    }
}

# --- version consistency -----------------------------------------------------
$versionFile = Join-Path $Root 'VERSION'
if (-not (Test-Path -LiteralPath $versionFile)) { Fail "VERSION file missing: $versionFile" }
$version = ((Get-Content -LiteralPath $versionFile -TotalCount 1) -join '').Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') {
    Fail "VERSION must be a plain x.y.z version, got: '$version'"
}

$cargoPath = Join-Path $Root 'src-launcher\Cargo.toml'
$cargoText = Get-Content -LiteralPath $cargoPath -Raw
if ($cargoText -notmatch '(?m)^version\s*=\s*"([^"]+)"') {
    Fail "cannot read package version from src-launcher/Cargo.toml"
}
if ($Matches[1] -ne $version) {
    Fail "src-launcher/Cargo.toml version '$($Matches[1])' != VERSION '$version'"
}

$lockPath = Join-Path $Root 'src-launcher\Cargo.lock'
$lockText = Get-Content -LiteralPath $lockPath -Raw
if ($lockText -notmatch '(?ms)\[\[package\]\]\s*\r?\nname = "douyin-launch"\s*\r?\nversion = "([^"]+)"') {
    Fail "cannot read douyin-launch version from src-launcher/Cargo.lock"
}
if ($Matches[1] -ne $version) {
    Fail "src-launcher/Cargo.lock douyin-launch version '$($Matches[1])' != VERSION '$version'"
}

$buildScriptPath = Join-Path $Root 'scripts\build-portable.ps1'
$buildScriptText = Get-Content -LiteralPath $buildScriptPath -Raw
$literalVersions = @([regex]::Matches($buildScriptText, '\d+\.\d+\.\d+') | ForEach-Object { $_.Value } | Sort-Object -Unique)
$wrongVersions = @($literalVersions | Where-Object { $_ -ne $version })
if ($wrongVersions.Count -gt 0) {
    Fail ("scripts/build-portable.ps1 contains version literals [" + ($wrongVersions -join ', ') + "], expected all '$version'")
}
if ($buildScriptText -notmatch [regex]::Escape("Douyin Web Desktop v$version")) {
    Fail "scripts/build-portable.ps1 does not mention 'Douyin Web Desktop v$version'"
}

# --- signing key -------------------------------------------------------------
# Priority: -KeyPath / DWD_SIGNING_KEY, then this clone's local git config
# `dwd.signingKeyPath` (not tracked or pushed; set once per machine/clone).
if (-not $KeyPath) {
    $cfgProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'config', '--get', 'dwd.signingKeyPath')
    if ($cfgProbe.ExitCode -eq 0 -and $cfgProbe.Output.Trim() -ne '') {
        $KeyPath = $cfgProbe.Output.Trim()
    }
}
if (-not $KeyPath) {
    Fail "signing key not set. Pass -KeyPath <pem>, set DWD_SIGNING_KEY, or set local git config dwd.signingKeyPath. The private key is kept outside the repository."
}
if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) {
    Fail "signing key file not found: $KeyPath"
}
$keyFull = (Resolve-Path -LiteralPath $KeyPath).Path
$rootPrefix = $Root.TrimEnd('\') + '\'
if ($keyFull.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    Fail "refusing to use a signing key stored inside the repository: $keyFull"
}

# --- git / auth preconditions ------------------------------------------------
$statusProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'status', '--porcelain')
if ($statusProbe.ExitCode -ne 0) { Fail "git status failed: $($statusProbe.Output.Trim())" }
$statusLines = @($statusProbe.Output -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
foreach ($line in $statusLines) {
    $path = if ($line.Length -ge 3) { $line.Substring(3) } else { $line }
    if ($path -ne 'releases/PACKAGE_SHA256.txt') {
        Fail "working tree is not clean (found '$line'). Commit all source changes first; only releases/PACKAGE_SHA256.txt may be modified before a release."
    }
}

$branchProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'rev-parse', '--abbrev-ref', 'HEAD')
if ($branchProbe.ExitCode -ne 0) { Fail "cannot read current branch: $($branchProbe.Output.Trim())" }
$branch = $branchProbe.Output.Trim()
if ($branch -ne 'main') { Fail "releases must be made from branch 'main', currently '$branch'" }

$remoteProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'remote', 'get-url', 'origin')
if ($remoteProbe.ExitCode -ne 0) { Fail "cannot read origin remote: $($remoteProbe.Output.Trim())" }
$remote = $remoteProbe.Output.Trim()
if ($remote -notmatch 'github\.com[:/]KaitoEcho/douyin-web-desktop(\.git)?$') {
    Fail "origin must be KaitoEcho/douyin-web-desktop (old clients hard-code this repository); got: $remote"
}

$authProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments @('auth', 'status')
if ($authProbe.ExitCode -ne 0) { Fail "gh CLI is not authenticated; run 'gh auth login' first" }

$needAbsenceCheck = $Publish -or $PreflightOnly
if ($needAbsenceCheck) {
    $releaseProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments @('release', 'view', "v$version", '-R', $RepoName, '--json', 'tagName')
    if ($releaseProbe.ExitCode -eq 0) {
        Fail "GitHub Release v$version already exists. Bump VERSION and matching files before releasing again."
    }
    $tagProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments @('api', "repos/$RepoName/git/ref/tags/v$version")
    if ($tagProbe.ExitCode -eq 0) {
        Fail "tag v$version already exists. Bump VERSION and matching files before releasing again."
    }
}

if ($PreflightOnly) {
    Write-Host "[release] PREFLIGHT OK: v$version is ready to build; release/tag v$version do not exist yet; branch=$branch; remote=$RepoName"
    exit 0
}

# --- build + sign + verify ---------------------------------------------------
$env:DWD_SIGNING_KEY = $keyFull
Write-Host "[release] building, signing and verifying v$version ..."
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScriptPath
if ($LASTEXITCODE -ne 0) { Fail "scripts/build-portable.ps1 failed" }

$distDir = Join-Path $Root 'dist'
$zipPath = Join-Path $distDir $ZipName
$folderZipPath = Join-Path $distDir $FolderZipName
$sigPath = Join-Path $distDir $SigName
$pkgDir = Join-Path $distDir 'Douyin-Web-Desktop-Portable'
if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) { Fail "zip not produced: $zipPath" }
if (-not (Test-Path -LiteralPath $folderZipPath -PathType Leaf)) { Fail "folder zip not produced: $folderZipPath" }
if (-not (Test-Path -LiteralPath $sigPath -PathType Leaf)) { Fail "signature asset not produced: $sigPath (is DWD_SIGNING_KEY usable?)" }

& node (Join-Path $Root 'scripts\verify-release.mjs') $zipPath $sigPath
if ($LASTEXITCODE -ne 0) { Fail "release signature does not match the key embedded in the launcher" }

$zipHash = Get-Sha256 $zipPath
$folderZipHash = Get-Sha256 $folderZipPath
$sigHash = Get-Sha256 $sigPath
$zipSize = (Get-Item -LiteralPath $zipPath).Length

$manifestPath = Join-Path $Root 'releases\PACKAGE_SHA256.txt'
if (-not (Test-Path -LiteralPath $manifestPath)) { Fail "manifest missing: $manifestPath" }
$manifestLines = Get-Content -LiteralPath $manifestPath -Encoding UTF8
$manifestChecked = 0
$manifestProblems = @()
$hasZipLine = $false
$hasFolderZipLine = $false
foreach ($line in $manifestLines) {
    if (-not $line -or $line.StartsWith('#')) { continue }
    if ($line -match '^([0-9a-fA-F]{64})\s{2}(.+)$') {
        $expected = $Matches[1].ToLower()
        $rel = $Matches[2].Trim()
        if ($rel -eq $ZipName) {
            $file = $zipPath
            $hasZipLine = $true
        } elseif ($rel -eq $FolderZipName) {
            $file = $folderZipPath
            $hasFolderZipLine = $true
        } else {
            $file = Join-Path $pkgDir $rel
        }
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $manifestProblems += "missing $rel"
            continue
        }
        if ((Get-Sha256 $file) -ne $expected) {
            $manifestProblems += "hash $rel"
        } else {
            $manifestChecked++
        }
    }
}
if (-not $hasZipLine) { Fail "releases/PACKAGE_SHA256.txt has no line for $ZipName" }
if (-not $hasFolderZipLine) { Fail "releases/PACKAGE_SHA256.txt has no line for $FolderZipName" }
if ($manifestProblems.Count -gt 0) { Fail ("manifest verification failed: " + ($manifestProblems -join '; ')) }

$afterProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'status', '--porcelain')
if ($afterProbe.ExitCode -ne 0) { Fail "git status failed after build: $($afterProbe.Output.Trim())" }
$afterLines = @($afterProbe.Output -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
foreach ($line in $afterLines) {
    $path = if ($line.Length -ge 3) { $line.Substring(3) } else { $line }
    if ($path -ne 'releases/PACKAGE_SHA256.txt') {
        Fail "unexpected working tree change after build: '$line'. Refusing to publish."
    }
}

if (-not $Publish) {
    Write-Host "[release] DRY RUN OK: v$version built, signed (Ed25519 verified) and manifest matched ($manifestChecked entries)."
    Write-Host "[release] zip: $zipPath ($zipSize bytes) sha256=$zipHash"
    Write-Host "[release] Re-run with -Publish to commit releases/PACKAGE_SHA256.txt, push main and create the GitHub Release."
    exit 0
}

# --- commit manifest, push main before creating any tag/release --------------
$addProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'add', '--', 'releases/PACKAGE_SHA256.txt')
if ($addProbe.ExitCode -ne 0) { Fail "git add failed: $($addProbe.Output.Trim())" }
$diffProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'diff', '--cached', '--quiet')
if ($diffProbe.ExitCode -ne 0) {
    $commitProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'commit', '-m', "release: v$version")
    if ($commitProbe.ExitCode -ne 0) { Fail "git commit failed: $($commitProbe.Output.Trim())" }
}
$headProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'rev-parse', 'HEAD')
if ($headProbe.ExitCode -ne 0) { Fail "cannot read local HEAD: $($headProbe.Output.Trim())" }
$localHead = $headProbe.Output.Trim()

$pushProbe = Invoke-NativeSafe -FilePath 'git' -Arguments @('-C', $Root, 'push', 'origin', 'main')
if ($pushProbe.ExitCode -ne 0) {
    Fail "git push failed; NO GitHub Release was created. Fix network/auth and retry with -Publish (do not create a release by hand). Output: $($pushProbe.Output.Trim())"
}

$remoteMainProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments @('api', "repos/$RepoName/git/ref/heads/main", '--jq', '.object.sha')
if ($remoteMainProbe.ExitCode -ne 0) { Fail "cannot read remote main after push: $($remoteMainProbe.Output.Trim())" }
$remoteMain = $remoteMainProbe.Output.Trim()
if ($remoteMain -ne $localHead) {
    Fail "remote main ($remoteMain) != local HEAD ($localHead); refusing to create a release with the wrong commit."
}

# --- release notes -----------------------------------------------------------
$notesPath = Join-Path ([System.IO.Path]::GetTempPath()) ('dwd-release-' + [guid]::NewGuid().ToString('N') + '.md')
try {
    $body = ''
    if ($NotesFile) {
        if (-not (Test-Path -LiteralPath $NotesFile -PathType Leaf)) { Fail "notes file not found: $NotesFile" }
        $notesFull = (Resolve-Path -LiteralPath $NotesFile).Path
        $body = (Get-Content -LiteralPath $notesFull -Raw -Encoding UTF8).TrimEnd()
    } else {
        $body = "Douyin Web Desktop v$version 正式版。"
    }
    $downloadBlock = "`n`n## 下载与校验`n`n" +
        "- 手动下载（单层目录 ``DouyinWebDesktop/``）：``$FolderZipName```n" +
        "- 自动更新包（平铺兼容旧版）：``$ZipName``（$zipSize 字节）`n" +
        "- 签名：``$SigName``（必须与自动更新包一起下载）`n" +
        "- SHA256（自动更新 zip）：``$zipHash```n`n" +
        $ManualUpdateNotice
    [System.IO.File]::WriteAllText($notesPath, $body + $downloadBlock, (New-Object System.Text.UTF8Encoding($false)))
} catch {
    Fail "failed to prepare release notes: $($_.Exception.Message)"
}

$releaseAssets = @($zipPath, $sigPath, $folderZipPath)
$createProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments (@('release', 'create', "v$version") + $releaseAssets + @('-R', $RepoName, '--title', "Douyin Web Desktop v$version", '--notes-file', $notesPath, '--target', 'main', '--latest'))
$createExit = $createProbe.ExitCode
$createOutput = $createProbe.Output.Trim()
Remove-Item -LiteralPath $notesPath -Force -ErrorAction SilentlyContinue
if ($createExit -ne 0) { Fail "gh release create failed: $createOutput" }

# --- verify published release ------------------------------------------------
$relProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments @('release', 'view', "v$version", '-R', $RepoName, '--json', 'tagName,isDraft,isPrerelease,assets,url')
if ($relProbe.ExitCode -ne 0) { Fail "cannot read back release v$version`: $($relProbe.Output.Trim())" }
try {
    $rel = $relProbe.Output | ConvertFrom-Json
} catch {
    Fail "release metadata is not valid JSON: $($relProbe.Output.Trim())"
}
if ($rel.isDraft -or $rel.isPrerelease) { Fail "release v$version is draft/prerelease" }
$assetNames = @($rel.assets | ForEach-Object { $_.name })
if (-not (($assetNames -contains $ZipName) -and ($assetNames -contains $SigName) -and ($assetNames -contains $FolderZipName))) {
    Fail ("release assets incomplete: " + ($assetNames -join ', ') + "; expected $ZipName, $SigName and $FolderZipName")
}
$zipAsset = @($rel.assets | Where-Object { $_.name -eq $ZipName })[0]
$folderZipAsset = @($rel.assets | Where-Object { $_.name -eq $FolderZipName })[0]
$sigAsset = @($rel.assets | Where-Object { $_.name -eq $SigName })[0]
if ($zipAsset.digest -and $zipAsset.digest.ToLower() -ne "sha256:$zipHash") {
    Fail "remote zip digest $($zipAsset.digest) != local sha256:$zipHash"
}
if ($folderZipAsset.digest -and $folderZipAsset.digest.ToLower() -ne "sha256:$folderZipHash") {
    Fail "remote folder zip digest $($folderZipAsset.digest) != local sha256:$folderZipHash"
}
if ($sigAsset.digest -and $sigAsset.digest.ToLower() -ne "sha256:$sigHash") {
    Fail "remote signature digest $($sigAsset.digest) != local sha256:$sigHash"
}

$tagProbe2 = Invoke-NativeSafe -FilePath 'gh' -Arguments @('api', "repos/$RepoName/commits/v$version", '--jq', '.sha')
if ($tagProbe2.ExitCode -ne 0) { Fail "cannot resolve release tag commit: $($tagProbe2.Output.Trim())" }
$tagCommit = $tagProbe2.Output.Trim()
if ($tagCommit -ne $localHead) {
    Fail "tag v$version points to $tagCommit, expected pushed main HEAD $localHead"
}

$latestProbe = Invoke-NativeSafe -FilePath 'gh' -Arguments @('api', "repos/$RepoName/releases/latest", '--jq', '.tag_name')
if ($latestProbe.ExitCode -ne 0) { Fail "cannot read latest release: $($latestProbe.Output.Trim())" }
$latestTag = $latestProbe.Output.Trim()
if ($latestTag -ne "v$version") { Fail "release v$version is not the latest release (latest=$latestTag)" }

Write-Host "[release] PUBLISHED: $($rel.url)"
Write-Host "[release] assets verified: $ZipName + $SigName; sha256=$zipHash; tag=$tagCommit"
exit 0
