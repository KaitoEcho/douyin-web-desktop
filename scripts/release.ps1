# SPDX-License-Identifier: MIT
# Copyright (c) 2026 YG
#
# Signed release pipeline for Douyin Web Desktop.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1
#       Build + sign + verify only (dry run). Leaves releases/PACKAGE_SHA256.txt
#       updated in the working tree; nothing is committed, pushed or published.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -Publish [-NotesFile notes.md]
#       Build + sign + verify, then commit the manifest, push main, create the
#       GitHub Release with BOTH the zip and the .sig asset, and verify assets.
#
# The signing key path comes from -KeyPath or the DWD_SIGNING_KEY environment
# variable. The private key must stay outside this repository.
param(
    [string]$KeyPath = $env:DWD_SIGNING_KEY,
    [string]$NotesFile = "",
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$RepoName = 'KaitoEcho/douyin-web-desktop'
$ZipName = 'Douyin-Web-Desktop-Portable.zip'
$SigName = 'Douyin-Web-Desktop-Portable.zip.sig'

function Fail([string]$Message) {
    Write-Host "[release] ERROR: $Message" -ForegroundColor Red
    exit 1
}

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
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
    $cfgKey = @(& git -C $Root config --get dwd.signingKeyPath 2>$null)
    if ($LASTEXITCODE -eq 0 -and $cfgKey.Count -gt 0 -and $cfgKey[0].Trim() -ne '') {
        $KeyPath = $cfgKey[0].Trim()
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
$statusOutput = @(& git -C $Root status --porcelain 2>&1)
if ($LASTEXITCODE -ne 0) { Fail "git status failed: $($statusOutput -join ' ')" }
$statusLines = @($statusOutput | Where-Object { $_ -and $_.Trim() -ne '' })
foreach ($line in $statusLines) {
    $path = if ($line.Length -ge 3) { $line.Substring(3) } else { $line }
    if ($path -ne 'releases/PACKAGE_SHA256.txt') {
        Fail "working tree is not clean (found '$line'). Commit all source changes first; only releases/PACKAGE_SHA256.txt may be modified before a release."
    }
}

$branch = (& git -C $Root rev-parse --abbrev-ref HEAD 2>&1 | Out-String).Trim()
if ($branch -ne 'main') { Fail "releases must be made from branch 'main', currently '$branch'" }

$remote = (& git -C $Root remote get-url origin 2>&1 | Out-String).Trim()
if ($remote -notmatch 'github\.com[:/]KaitoEcho/douyin-web-desktop(\.git)?$') {
    Fail "origin must be KaitoEcho/douyin-web-desktop (old clients hard-code this repository); got: $remote"
}

& gh auth status 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "gh CLI is not authenticated; run 'gh auth login' first" }

if ($Publish) {
    & gh release view "v$version" -R $RepoName --json tagName 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Fail "GitHub Release v$version already exists. Bump VERSION and matching files before releasing again."
    }
    & gh api "repos/$RepoName/git/ref/tags/v$version" 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Fail "tag v$version already exists. Bump VERSION and matching files before releasing again."
    }
}

# --- build + sign + verify ---------------------------------------------------
$env:DWD_SIGNING_KEY = $keyFull
Write-Host "[release] building, signing and verifying v$version ..."
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScriptPath
if ($LASTEXITCODE -ne 0) { Fail "scripts/build-portable.ps1 failed" }

$distDir = Join-Path $Root 'dist'
$zipPath = Join-Path $distDir $ZipName
$sigPath = Join-Path $distDir $SigName
$pkgDir = Join-Path $distDir 'Douyin-Web-Desktop-Portable'
if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) { Fail "zip not produced: $zipPath" }
if (-not (Test-Path -LiteralPath $sigPath -PathType Leaf)) { Fail "signature asset not produced: $sigPath (is DWD_SIGNING_KEY usable?)" }

& node (Join-Path $Root 'scripts\verify-release.mjs') $zipPath $sigPath
if ($LASTEXITCODE -ne 0) { Fail "release signature does not match the key embedded in the launcher" }

$zipHash = Get-Sha256 $zipPath
$sigHash = Get-Sha256 $sigPath
$zipSize = (Get-Item -LiteralPath $zipPath).Length

$manifestPath = Join-Path $Root 'releases\PACKAGE_SHA256.txt'
if (-not (Test-Path -LiteralPath $manifestPath)) { Fail "manifest missing: $manifestPath" }
$manifestLines = Get-Content -LiteralPath $manifestPath -Encoding UTF8
$manifestChecked = 0
$manifestProblems = @()
$hasZipLine = $false
foreach ($line in $manifestLines) {
    if (-not $line -or $line.StartsWith('#')) { continue }
    if ($line -match '^([0-9a-fA-F]{64})\s{2}(.+)$') {
        $expected = $Matches[1].ToLower()
        $rel = $Matches[2].Trim()
        if ($rel -eq $ZipName) {
            $file = $zipPath
            $hasZipLine = $true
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
if ($manifestProblems.Count -gt 0) { Fail ("manifest verification failed: " + ($manifestProblems -join '; ')) }

$afterStatus = @(& git -C $Root status --porcelain 2>&1)
if ($LASTEXITCODE -ne 0) { Fail "git status failed after build" }
$afterLines = @($afterStatus | Where-Object { $_ -and $_.Trim() -ne '' })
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
& git -C $Root add -- releases/PACKAGE_SHA256.txt
if ($LASTEXITCODE -ne 0) { Fail "git add failed" }
& git -C $Root diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    & git -C $Root commit -m "release: v$version"
    if ($LASTEXITCODE -ne 0) { Fail "git commit failed" }
}
$localHead = (& git -C $Root rev-parse HEAD 2>&1 | Out-String).Trim()

& git -C $Root push origin main
if ($LASTEXITCODE -ne 0) {
    Fail "git push failed; NO GitHub Release was created. Fix network/auth and retry with -Publish (do not create a release by hand)."
}

$remoteMain = (& gh api "repos/$RepoName/git/ref/heads/main" --jq '.object.sha' 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { Fail "cannot read remote main after push: $remoteMain" }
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
        "- 便携包：``$ZipName``（$zipSize 字节）`n" +
        "- 签名：``$SigName``（必须与便携包一起下载）`n" +
        "- SHA256（zip）：``$zipHash```n"
    [System.IO.File]::WriteAllText($notesPath, $body + $downloadBlock, (New-Object System.Text.UTF8Encoding($false)))
} catch {
    Fail "failed to prepare release notes: $($_.Exception.Message)"
}

& gh release create "v$version" $zipPath $sigPath -R $RepoName --title "Douyin Web Desktop v$version" --notes-file $notesPath --target main --latest
$createExit = $LASTEXITCODE
Remove-Item -LiteralPath $notesPath -Force -ErrorAction SilentlyContinue
if ($createExit -ne 0) { Fail "gh release create failed" }

# --- verify published release ------------------------------------------------
$relJson = (& gh release view "v$version" -R $RepoName --json tagName,isDraft,isPrerelease,assets,url 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) { Fail "cannot read back release v$version`: $relJson" }
$rel = $relJson | ConvertFrom-Json
if ($rel.isDraft -or $rel.isPrerelease) { Fail "release v$version is draft/prerelease" }
$assetNames = @($rel.assets | ForEach-Object { $_.name })
if (-not (($assetNames -contains $ZipName) -and ($assetNames -contains $SigName))) {
    Fail ("release assets incomplete: " + ($assetNames -join ', ') + "; expected $ZipName and $SigName")
}
$zipAsset = @($rel.assets | Where-Object { $_.name -eq $ZipName })[0]
$sigAsset = @($rel.assets | Where-Object { $_.name -eq $SigName })[0]
if ($zipAsset.digest -and $zipAsset.digest.ToLower() -ne "sha256:$zipHash") {
    Fail "remote zip digest $($zipAsset.digest) != local sha256:$zipHash"
}
if ($sigAsset.digest -and $sigAsset.digest.ToLower() -ne "sha256:$sigHash") {
    Fail "remote signature digest $($sigAsset.digest) != local sha256:$sigHash"
}

$tagCommit = (& gh api "repos/$RepoName/commits/v$version" --jq '.sha' 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { Fail "cannot resolve release tag commit: $tagCommit" }
if ($tagCommit -ne $localHead) {
    Fail "tag v$version points to $tagCommit, expected pushed main HEAD $localHead"
}

$latestTag = (& gh api "repos/$RepoName/releases/latest" --jq '.tag_name' 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { Fail "cannot read latest release: $latestTag" }
if ($latestTag -ne "v$version") { Fail "release v$version is not the latest release (latest=$latestTag)" }

Write-Host "[release] PUBLISHED: $($rel.url)"
Write-Host "[release] assets verified: $ZipName + $SigName; sha256=$zipHash; tag=$tagCommit"
exit 0
