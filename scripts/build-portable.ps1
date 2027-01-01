# SPDX-License-Identifier: MIT
# Copyright (c) 2026 YG
$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
$Manifest = Join-Path $Root 'src-launcher\Cargo.toml'

Write-Host '[1/4] Building Release binary...'
cargo build --release --manifest-path $Manifest
if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }

$ExeSrc = Join-Path $Root 'src-launcher\target\release\douyin-launch.exe'
$DistBase = Join-Path $Root 'dist'
$PkgDir = Join-Path $DistBase 'Douyin-Web-Desktop-Portable'
$ZipPath = Join-Path $DistBase 'Douyin-Web-Desktop-Portable.zip'
$FolderZipPath = Join-Path $DistBase 'Douyin-Web-Desktop-Portable-Folder.zip'

$SigPath = "$ZipPath.sig"

if (Test-Path -LiteralPath $PkgDir) { Remove-Item -LiteralPath $PkgDir -Recurse -Force }
if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
if (Test-Path -LiteralPath $SigPath) { Remove-Item -LiteralPath $SigPath -Force }
if (Test-Path -LiteralPath $FolderZipPath) { Remove-Item -LiteralPath $FolderZipPath -Force }

Write-Host '[2/4] Assembling portable directory...'
New-Item -ItemType Directory -Force -Path (Join-Path $PkgDir 'app\userscripts') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PkgDir 'app\assets') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PkgDir 'licenses') | Out-Null

Copy-Item $ExeSrc (Join-Path $PkgDir 'DouyinLaunch.exe')
Copy-Item (Join-Path $Root 'app\userscripts\*.js') (Join-Path $PkgDir 'app\userscripts\')
Copy-Item (Join-Path $Root 'app\assets\douyin.ico') (Join-Path $PkgDir 'app\assets\douyin.ico')
Copy-Item (Join-Path $Root 'LICENSE'),(Join-Path $Root 'LICENSES.md'),(Join-Path $Root 'DISCLAIMER.md') -Destination $PkgDir
Copy-Item (Join-Path $Root 'licenses\GPL-3.0.txt') (Join-Path $PkgDir 'licenses\GPL-3.0.txt')

@"
Douyin Web Desktop v2.9.15 便携包
==============================
1. 手动下载建议解压 Douyin-Web-Desktop-Portable-Folder.zip（单层文件夹 DouyinWebDesktop/），进入后双击 DouyinLaunch.exe 即可使用；Douyin-Web-Desktop-Portable.zip 为自动更新专用平铺包。
2. 登录态、下载偏好与日志默认保存在 %LOCALAPPDATA%\DouyinWebDesktop，升级程序不丢登录。
3. 如需将所有数据保存在便携包同目录（如 U 盘），请在 DouyinLaunch.exe 同级新建一个名为 data 的空文件夹。
4. 快捷键：
   - F5：刷新当前页面
   - = ：开关自动跳过直播
   - F11：切换无边框全屏（可在右下角齿轮的「常规」设置中自定义；再按一次恢复原生窗口）
5. 悬浮按钮：⬇ 按钮可下载当前作品六类资源；其上方是无边框全屏切换按钮；再上方的 AB 是 A-B 循环（默认开启）；齿轮是设置（鼠标靠近按钮列才显现），包含启动脚本、增强功能开关、更新、账号 Cookie 导出；齿轮下方的笑脸是表情管理入口。设置 →「增强」里的「画中画（实验性）」默认关闭，开启后按钮列顶部会出现原生 PiP 入口（原生 PiP 控件，主窗最小化仍可播放）。注意：悬浮按钮的窗口/弹层自适应目前是「实验性（未完成）」项目，可能随抖音页面更新发生变化，目标与现状见项目 README。
6. 顶部搜索框左侧「表情管理」按钮（可按住拖动并记住位置）：读取全部收藏表情，支持右上角圆圈勾选、按住左键拖选、全选、指定与批量删除，删除后自动核对服务端结果；支持「下载选中」保存到本地（Ctrl+S 下载，单张另存为、多张选文件夹；格式可选自动 PNG/GIF、WebP 原图、PNG、JPG、GIF，默认自动：静图转 PNG、动图转 GIF），长按卡片约 0.32 秒可拖出到桌面或其他应用（按住已勾选卡片拖出全部选中，最多 50 张，按住 Alt 可立即进入拖拽准备）。
7. 本程序为非官方第三方工具，与抖音、字节跳动及其关联公司无任何关联。使用前请阅读 DISCLAIMER.md；第三方许可证见 LICENSES.md 与 licenses/GPL-3.0.txt。
"@ | Set-Content -Path (Join-Path $PkgDir '使用说明.txt') -Encoding UTF8

Write-Host '[3/4] Creating zip archives (flat for auto-update + single-folder for manual)...'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$ZipFiles = Get-ChildItem -LiteralPath $PkgDir -Recurse -File | Sort-Object FullName

# Flat archive (backwards-compatible with legacy auto-updaters)
$Zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($File in $ZipFiles) {
    $RelPath = $File.FullName.Substring($PkgDir.Length + 1).Replace('\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Zip, $File.FullName, $RelPath, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally {
  $Zip.Dispose()
}

# Single top-level folder archive (clean manual extraction)
$TopDir = 'DouyinWebDesktop'
$FolderZip = [System.IO.Compression.ZipFile]::Open($FolderZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($File in $ZipFiles) {
    $RelPath = $File.FullName.Substring($PkgDir.Length + 1).Replace('\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($FolderZip, $File.FullName, "$TopDir/$RelPath", [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally {
  $FolderZip.Dispose()
}

if ($env:DWD_SIGNING_KEY) {
  Write-Host '[3.5/4] Signing update package...'
  & node (Join-Path $Root 'scripts\\sign-release.mjs') $ZipPath
  if ($LASTEXITCODE -ne 0) { throw 'sign-release failed' }
} else {
  Write-Host '[3.5/4] DWD_SIGNING_KEY not set; skipped update signature (auto-update will refuse this release)'
}

Write-Host '[4/4] Generating SHA256 manifest...'
$ShaOut = Join-Path $Root 'releases\PACKAGE_SHA256.txt'
New-Item -ItemType Directory -Force -Path (Split-Path $ShaOut) | Out-Null
$Items = Get-ChildItem -LiteralPath $PkgDir -Recurse -File | Sort-Object FullName
$Lines = @("# Douyin Web Desktop v2.9.15 Portable SHA256")
foreach ($it in $Items) {
  $h = (Get-FileHash $it.FullName -Algorithm SHA256).Hash.ToLower()
  $rel = $it.FullName.Substring($PkgDir.Length + 1).Replace('\', '/')
  $Lines += "$h  $rel"
}
$zipHash = (Get-FileHash $ZipPath -Algorithm SHA256).Hash.ToLower()
$Lines += "$zipHash  Douyin-Web-Desktop-Portable.zip"
$folderZipHash = (Get-FileHash $FolderZipPath -Algorithm SHA256).Hash.ToLower()
$Lines += "$folderZipHash  Douyin-Web-Desktop-Portable-Folder.zip"
$Lines | Set-Content -Path $ShaOut -Encoding UTF8

$ZipSizeMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
$FolderZipSizeMB = [math]::Round((Get-Item $FolderZipPath).Length / 1MB, 2)
Write-Host "DONE: $ZipPath ($ZipSizeMB MB) + $FolderZipPath ($FolderZipSizeMB MB)"
