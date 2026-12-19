# 发布流程（RELEASING）

本仓库的发布必须使用 `scripts/release.ps1`。无论人工还是任意 agent 工具（DSH / Codex / Claude / Cursor 等）都按本文件执行；**禁止手工 `gh release create` 或手工上传资产**。

## 签名密钥（最关键）

- 客户端自 v2.2.6 起内嵌 Ed25519 公钥（`src-launcher/src/updater.rs` 的 `UPDATER_PUBLIC_KEY_HEX`），更新时强制校验 `Douyin-Web-Desktop-Portable.zip.sig`。
- 私钥由用户保管，**绝不能**进入仓库、打包产物、Release、日志或对话。优先顺序：
  1. 参数 `-KeyPath <pem>`
  2. 环境变量 `DWD_SIGNING_KEY`
  3. 本机该仓库克隆的 **local git config** `dwd.signingKeyPath`（`git config --local dwd.signingKeyPath <pem>`，只存在 `.git/config`，不会被 commit/push）
- 当前工作机的这个克隆已配置上述 local git config；其他机器/新克隆需向用户询问私钥路径，不要换新私钥、不要跳过签名。
- 不要更换或重新生成私钥。**私钥丢失 = 已安装客户端无法验证后续更新，只能手动重装**；发现私钥不可用立即停止发版并告知用户。

## 发版前

1. 同步 `main`：`git fetch origin && git switch main && git pull --ff-only`。
2. 版本号保持一致（脚本会逐项校验）：
   - `VERSION`
   - `src-launcher/Cargo.toml` 的 package `version`
   - `src-launcher/Cargo.lock` 中 `douyin-launch` 的 `version`
   - `scripts/build-portable.ps1` 中所有版本字面量
3. 更新 README、相关文档、LICENSES；运行 `node --check`、`cargo check` / `cargo test` 等验证。
4. 提交所有源码与文档改动到 `main`；工作区必须干净（发版脚本只允许构建前 `releases/PACKAGE_SHA256.txt` 处于修改态）。
5. 可选准备一份发布说明 Markdown 文件。

## 预检（不构建、不发布）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -PreflightOnly
```

检查版本一致性、私钥、工作区、分支、origin、`gh` 登录及目标 release/tag 尚不存在，输出 `PREFLIGHT OK` 后退出。正在使用的已发布版本会被明确拦截（需先 bump 版本）。

## 预览构建（不发布）

```powershell
$env:DWD_SIGNING_KEY = '<离线私钥路径>'
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1
```

或 `-KeyPath <pem>`。脚本会：构建、签名、用启动器内嵌公钥验签、逐项校验 `releases/PACKAGE_SHA256.txt`。不会 commit/push/Release。

## 正式发布（仅在用户明确要求发版时）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -NotesFile <notes.md> -Publish
```

脚本依次执行并校验：

1. 版本一致性、私钥存在且不在仓库内、分支为 `main`、origin 为 `KaitoEcho/douyin-web-desktop`、`gh` 已登录、目标 tag/release 尚不存在
2. 构建 + Ed25519 签名 + 验签 + manifest 校验
3. 只提交 `releases/PACKAGE_SHA256.txt`（`release: vX`）
4. `git push origin main`，再确认远端 `main == 本地 HEAD`
5. `gh release create vX`，同时上传 `Douyin-Web-Desktop-Portable.zip` 与 `Douyin-Web-Desktop-Portable.zip.sig`，`--latest`
6. 回读校验：资产齐全、zip/签名摘要、tag 指向的 commit、latest 为 `vX`

- 若 `git push` 失败：脚本在创建 Release 前终止；修复网络/认证后重新执行 `-Publish`。**禁止**用 `gh release create --target main` 绕过，否则 tag 会指向旧 commit，发布包与源码不一致。
- 发布后必须确认：Release 资产两项齐全、`.sig` 能验证 zip、latest 为 `vX`，并用上一版已安装客户端实际点一次“检查更新 → 立即更新”（不能只测构建）。
- **每条 Release 说明开头必须包含“旧版用户手动更新提示”**：`scripts/release.ps1` 会自动把 `$ManualUpdateNotice` 加到 `--notes-file` 正文最前面（不得删除或重复）；提示内容说明 v2.6.1 及更早版本遇到 `.dwd-update` 残留时如何手动处理。修改脚本时必须保留 UTF-8 BOM，避免 Windows PowerShell 5.1 中文乱码。
- 仅构建：`scripts/build-portable.ps1` 在未设置 `DWD_SIGNING_KEY` 时会跳过签名并打印警告；这不是可发布的产物，必须通过 `release.ps1` 或另行验签。

## 相关脚本

- `scripts/sign-release.mjs`：仅签名
- `scripts/verify-release.mjs`：按内嵌公钥验签（`node scripts/verify-release.mjs <zip> <zip.sig>`）
- `scripts/build-portable.ps1`：构建（可选签名）
- `scripts/release.ps1`：全流程（预览 / `-Publish`）

## 硬性禁止

- 手工 `gh release create` / `gh release upload` / 删除或覆盖已发布资产
- 上传缺少 `.sig` 或使用其他私钥的包；打包后改 zip 不重签
- 覆盖已有版本 tag；修改仓库 owner/name（客户端 `REPO` 常量硬编码 `KaitoEcho/douyin-web-desktop`）
- 把私钥放进仓库、构建产物、Release、日志或回复
