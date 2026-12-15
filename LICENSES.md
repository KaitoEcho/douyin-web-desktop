# 许可证与第三方声明

## 本项目自有代码

`src-launcher/`（Rust 启动器）、`app/userscripts/00-gm-shim.js`、`app/userscripts/05-background-manager.js`、`app/userscripts/16-save-video.js`、`app/userscripts/17-glass-nav.js`、`app/userscripts/18-hide-assistant.js`、`app/userscripts/20-layout-lab.js`、`experimental/emoji-manager/douyin-emoji-manager.user.js`（实验性模块）、`scripts/build-portable.ps1`：作者自用项目，未对外声明开源许可证。交付给第三方时按"可本地使用、不可再分发为商业产品"理解，具体条款由作者另行决定。

## 内置第三方代码

| 名称 | 版本 | 作者 | 许可证 | 来源 | 再分发 |
|---|---|---|---|---|---|
| Vue (runtime) | 3.x min | Evan You / Vue 团队 | MIT | vuejs.org | 允许，保留版权头 |
| 网页抖音体验增强 (10-frequenk) | 6.1 | Frequenk | **GPL-3.0** | greasyfork.org/scripts/539942 | 允许，须保留声明与源码可得 |
| 抖音全屏优化 (11-akface) | 1.2.10 | akace | **GPL-3.0** | github.com/akFace/userScript | 允许，须保留声明与源码可得 |
| Universal Video Sniffer (15) | 22.3 | jw23 | **MIT** | tampermonkey 社区 | 允许，保留版权头 |
| gifenc | 1.0.3 | Matt DesLauriers | **MIT** | github.com/mattdesl/gifenc | 允许，保留版权头与许可声明（内嵌于实验模块脚本） |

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
| ureq | MIT OR Apache-2.0 | 下载与 GM 跨域请求 |
| base64 | MIT OR Apache-2.0 | 二进制响应编码 |
| winresource | MIT | 仅编译期，嵌入图标与版本信息 |

`Cargo.lock` 共 105 个包（含编译期与平台专用包）。其中 95 个已按本机 cargo registry 的 `Cargo.toml` 核对许可证，全部为宽松许可（MIT、Apache-2.0、ISC、BSD-3-Clause、0BSD、Zlib、Unlicense、CDLA-Permissive-2.0、Unicode-3.0），不含 GPL 类 Copyleft。其余 10 项是本项目自身与 9 个本机缓存中未包含的平台专用包，如需完整清单请按 `Cargo.lock` 逐个核对。
