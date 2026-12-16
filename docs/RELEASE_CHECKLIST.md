# 发布检查清单

**自动化发版（强制）**：无论人工还是任意 agent 工具，都必须使用 `scripts/release.ps1 -Publish` 完成构建、签名、验签、提交 manifest、推送 main 与创建 Release；流程与禁止事项见根目录 `RELEASING.md` 与 `AGENTS.md`。不要手工 `gh release create`。

每次发布便携包前逐项确认（对应 `scripts/build-portable.ps1` / `scripts/release.ps1` 与 GitHub Release）：

- [ ] `VERSION`、`src-launcher/Cargo.toml`、`src-launcher/Cargo.lock`、`scripts/build-portable.ps1`、启动日志中的版本号一致。
- [ ] 仓库根目录 `LICENSE` 与 `LICENSES.md` 的自有代码范围、许可条款一致，无相互冲突表述。
- [ ] 第三方脚本与库的许可未变动：`LICENSES.md`、`docs/THIRD_PARTY_DEPENDENCIES.md` 与 `app/userscripts/` 文件头一致。
- [ ] `licenses/GPL-3.0.txt` 存在且完整；便携包内包含 `LICENSE`、`LICENSES.md`、`DISCLAIMER.md` 与 `licenses/GPL-3.0.txt`。
- [ ] `DISCLAIMER.md` 存在，README 首屏有链接；窗口标题、README、发布说明均声明为非官方第三方工具。
- [ ] `app/assets/douyin.ico` 不使用第三方官方 logo（当前待替换项，发布前确认状态）。
- [ ] 增强类脚本默认关闭并在设置中可勾选；设置保存、重启生效提示正常。
- [ ] 下载解析接口默认值、用户自定义逻辑、README 中外发说明一致。
- [ ] `node --check` 校验全部自有用户脚本；`cargo check` / `cargo build --release` 通过。
- [ ] `build-portable.ps1` 重新生成 `releases/PACKAGE_SHA256.txt`，清单哈希与便携包内文件逐项一致。
- [ ] `releases/PACKAGE_SHA256.txt` 与便携包一起提交/发布，Release 附校验值。
- [ ] 确认 GitHub Release 资产的 `digest`（sha256）已生成且与 `PACKAGE_SHA256.txt` 中 `Douyin-Web-Desktop-Portable.zip` 一行一致。
- [ ] 使用 `scripts/release.ps1 -Publish`，设置 `DWD_SIGNING_KEY` 或传入 `-KeyPath`；确认生成 `Douyin-Web-Desktop-Portable.zip.sig`，zip 与 `.sig` 同时成为 Release 资产且验签通过；缺少 `.sig` 时客户端会拒绝自动更新。私钥不得进入仓库、构建产物或 Release。
- [ ] 未把个人登录态/配置打进包（确认包内无 `data/`、`download-preferences.json`、`launcher.log`）。
- [ ] 发布说明包含非官方声明、风险提示与已知限制。

涉及商业化或大规模分发时，先进行一次外部法律审查。
