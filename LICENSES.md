# 许可证与第三方声明

## 本项目自有代码

`src-launcher/`（Rust 启动器）、`app/userscripts/00-gm-shim.js`、`app/userscripts/05-background-manager.js`、`app/userscripts/16-save-video.js`、`app/userscripts/17-glass-nav.js`、`app/userscripts/18-hide-assistant.js`、`app/userscripts/20-layout-lab.js`、`app/userscripts/21-emoji-manager.js`、`scripts/build-portable.ps1`、`scripts/sign-release.mjs`、`scripts/verify-release.mjs`、`scripts/release.ps1`、`DISCLAIMER.md`、文档与构建脚本。

Copyright (c) 2026 YG。以上自有代码按根目录 `LICENSE`（MIT License）授权，各源文件头部带 `SPDX-License-Identifier: MIT` 标记。MIT 许可仅覆盖上述自有代码，不覆盖下列第三方组件。

## 内置第三方代码

| 名称 | 版本 | 作者 | 许可证 | 来源 | 再分发 |
|---|---|---|---|---|---|
| 网页抖音体验增强 (10-frequenk) | 上游 6.3 + 桌面修改 | Frequenk | **GPL-3.0** | greasyfork.org/scripts/539942；上游仓库 Frequenk/douyin-enhancer-userscript | 保留作者、来源、完整许可证文本与修改后的对应源码 |
| 抖音全屏优化 (11-akface) | 1.2.10 | akace | **GPL-3.0** | github.com/akFace/userScript | 保留完整许可证文本、版权声明与对应源码 |
| gifenc | 1.0.3 | Matt DesLauriers | **MIT** | github.com/mattdesl/gifenc | 保留版权头与许可声明（内嵌于 21-emoji-manager.js） |

## GPL-3.0 合规说明

- `app/userscripts/10-frequenk-enhancer.user.js` 与 `app/userscripts/11-akface-fullscreen.user.js` 按 **GPL-3.0** 分发；GPL-3.0 完整文本见 [`licenses/GPL-3.0.txt`](licenses/GPL-3.0.txt)。
- 本项目分发的 `10-frequenk-enhancer.user.js` 是 **Frequenk「网页抖音体验增强」上游 6.3 的桌面修改版**，不是 6.1，也不是上游原版。上游来源为 `Frequenk/douyin-enhancer-userscript`（commit `8c2ad86f8f9d8e9accbf2c1c891d64cd23778feb`）及 greasyfork.org/scripts/539942；文件头保留 `@author Frequenk`、`@license GPL-3.0 License`、来源／更新 URL 和修改声明，修改后的完整对应源码即本仓库该文件，整体仍按 **GPL-3.0** 授权。
  - **2026-12-16 桌面修改**：隐藏脚本自带的内置工具栏，并增加 `window.__DY_ENHANCER__` 接口供统一齿轮面板读取／应用开关。
  - **v2.2.7 桌面稳定性修补**：跳直播优先点击可见的原生下一条按钮并确认卡片变化或消失，按卡片内容签名有界重试，必要时回退 `ArrowDown`。
  - **2026-12-17 隔离 R&D 候选（v2.2.8-test，未发布）**：在保留上述 6.3 桌面基线的前提下，带广告标记的直播卡片走独立受控跳过路径；普通直播识别限定在 `feed-live` 内的可见入口提示或明确标识；自动最高清需确认目标档已选中且有有效媒体源，采用有界重试／退避，并在真实媒体错误时尝试向兼容档降级。改动说明与待测边界见 [`docs/RND_v2.2.8-test.md`](docs/RND_v2.2.8-test.md)，实际页面效果以最终测试验收为准。
- 本项目分发的 `11-akface-fullscreen.user.js` 是修改版：2026-12-16 移除了原「问题反馈」菜单命令（文件头已标注修改说明），仍按 GPL-3.0 授权，修改后的源码即本仓库该文件；上游原版见 github.com/akFace/userScript。
- v2.2.4 起不再随包分发 `15-akface-download.user.js`（Universal Video Sniffer，MIT），相关视频嗅探与并发下载数功能已删除。
- 这两个脚本的版权归原作者所有，其许可证独立于本项目自有代码的 MIT 许可，不能由本项目单方面改为 MIT 或附加额外限制。
- **MIT 与 GPL-3.0 的范围不变：** 根目录 `LICENSE`（MIT）只覆盖第 1 节列出的项目自有代码与文档；对 10 号脚本的桌面桥接及 v2.2.8-test R&D 修改仍属于 GPL-3.0 修改版，不会使项目自有核心变为 GPL，也不会把第三方 GPL 脚本改为 MIT。
- 对应源码可直接从本仓库 `app/userscripts/` 获取，上游来源见上表；`scripts/build-portable.ps1` 打包时会自动把 `licenses/GPL-3.0.txt`、`LICENSES.md` 与 `DISCLAIMER.md` 复制进便携包，便携包不单独删改第三方许可证文本与版权信息。
- 如适用法律认定 GPL-3.0 脚本与本项目自有代码构成结合作品，则包含它们的整体分发包按 GPL-3.0 兼容方式提供；项目自有代码的 MIT 许可与 GPL-3.0 兼容。

## 未打包的第三方脚本（许可证状态不明）

以下脚本的文件头没有许可证声明，因此**不放入交付包**，只提供官方来源与版本，由使用者自行获取：

| 名称 | 版本 | 作者 | 来源 | 说明 |
|---|---|---|---|---|
| DouYinPlus (12) | 1.0.1 | Xiao Lan | github.com/isxlan0/DouYinPlus | 文件头仅 `@namespace`/`@author`，无 `@license` |
| 抖音推荐影响器 (13) | 2.3.5 | Baianjo | github.com/baianjo/Douyin-Smart-Feed-Assistant | 同上 |

> 若将来确认这两个项目的许可证，可按下表补充进 `app/userscripts/` 并更新 `releases/PACKAGE_SHA256.txt`。

## 运行时依赖

| 组件 | 版本 | 许可证 | 说明 |
|---|---|---|---|
| Microsoft Edge WebView2 Runtime | 系统自带（Win11 预装） | 专有免费软件 | 2.0 起由它提供页面渲染 |

## 编译进 DouyinLaunch.exe 的第三方 Rust 库

直接依赖（版本见 `src-launcher/Cargo.lock`）：

| 库 | 许可证 | 用途 |
|---|---|---|
| webview2-com | MIT | WebView2 COM 绑定 |
| windows、windows-core | MIT OR Apache-2.0 | Win32 API 绑定 |
| serde、serde_json | MIT OR Apache-2.0 | 偏好与消息序列化 |
| ureq | MIT OR Apache-2.0 | GM 跨域请求与更新下载等既有网络路径 |
| reqwest | MIT OR Apache-2.0 | 隔离 R&D 媒体流下载（rustls-tls，无默认特性） |
| tokio | MIT | 异步下载运行时、分层超时与分块读取 |
| flate2 | MIT OR Apache-2.0 | 下载响应 gzip 流式解码 |
| base64 | MIT OR Apache-2.0 | 二进制响应编码 |
| zip | MIT | 解压更新包（仅更新功能使用） |
| sha2 | MIT OR Apache-2.0 | 校验更新包 SHA256 |
| hex | MIT OR Apache-2.0 | SHA256 十六进制编码 |
| ed25519-dalek | BSD-3-Clause | 校验更新包 Ed25519 签名 |
| winresource | MIT | 仅编译期，嵌入图标与版本信息 |

`Cargo.lock` 共 197 个包（含编译期、平台专用包，以及隔离 R&D 新增的 `reqwest`、`tokio` 及其传递依赖；`flate2` 原先已由其他依赖引入）。已核对的直接依赖均为宽松许可（MIT、Apache-2.0、ISC、BSD-3-Clause、0BSD、Zlib、Unlicense、CDLA-Permissive-2.0、Unicode-3.0），不含 GPL 类 Copyleft；完整传递依赖清单与许可证以 `Cargo.lock` 及各 crate 的 `Cargo.toml` 为准。
