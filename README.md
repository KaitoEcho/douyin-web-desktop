# Douyin Web Desktop

[![最新版本](https://img.shields.io/github/v/release/KaitoEcho/douyin-web-desktop?display_name=tag&label=release)](https://github.com/KaitoEcho/douyin-web-desktop/releases/latest)
[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-1677ff?logo=windows11&logoColor=white)](#-下载与运行)
[![Rust + WebView2](https://img.shields.io/badge/Rust-WebView2-dea584?logo=rust&logoColor=white)](#-源码与开发)
[![MIT + GPL-3.0](https://img.shields.io/badge/license-MIT%20%2B%20GPL--3.0-lightgrey)](LICENSES.md)

**抖音网页版电脑版 / 抖音桌面版**：把网页版抖音装进一个轻量、顺手的 Windows 原生窗口。更专注、更可定制，也能把喜欢的内容和表情真正留在本地。

> 当前正式版 **v2.3.1** · 免费开源 · 非抖音官方客户端，不修改抖音服务器。

---

## 💡 普通用户能得到什么

如果你每天用电脑刷抖音，下面这些变化比“用了什么技术”更重要：

- 🖥️ **打开就是桌面应用，不再淹没在浏览器标签里。** 独立窗口、单实例、深色原生标题栏，最小化自动暂停；不用为了刷抖音让整个浏览器越来越卡。
- 🎯 **更专注，只留下你真正会用的入口。** 可选隐藏「AI 抖音 / 放映厅 / 短剧 / 小游戏」和智能助手，也能跳过直播预览、广告、按关键词屏蔽内容；默认不启用任何增强，是否清理页面由你决定。
- 🎬 **真正的无边框大屏全屏。** 点右下角全屏按钮或按 `F11`，窗口覆盖包括任务栏在内的整块屏幕；全屏键还能改成你喜欢的组合键，退出后回到原来的窗口大小。
- ⬇️ **喜欢的作品，一键带走。** 视频／图文、背景音乐、封面、音乐封面、作者头像、文案六类资源自选；认不准当前作品时会拒绝，不悄悄下错视频。
- 🧸 **收藏表情包变成自己的表情库。** 支持分类勾选、批量删除、下载为 PNG／GIF／WebP，还能把表情直接拖到桌面或聊天窗口；收藏很多也不至于翻半天。
- 🪶 **真的很轻。** 项目自己的 exe 约 **3.48 MB**，直接复用 Windows 的系统 WebView2，不捆绑一整套浏览器或 Node.js 运行时。
- 🔐 **本地感更强。** 登录态、设置、日志、下载都由自己掌控；把 `data` 文件夹放在程序旁就能整套带走。没有本项目自己的广告、弹窗或遥测，更新有签名、有备份、可回滚。
- 🎨 **界面克制，还能自己长成顺手的样子。** 右下角设置分成四页，功能不靠一层套一层窗口；项目 MIT／GPL 开源，有需要可以自己改，甚至换一个 AI 继续维护。

### 🆚 和直接在浏览器里开网页版比

官方网页胜在零安装、打开就用；桌面版进一步补齐了“当成长期工具用”的体验：独立窗口、全屏不被任务栏打断、下载面板、表情包管理、专注模式，以及统一在右下角的原生感和控制入口。

### 🆚 和官方客户端比，我们选择另一条路

官方客户端功能完整；这个项目不试图复刻它，而是为**想要更轻、更少打扰、更可掌控**的人做一个“刚好够用”的版本：约 3.48 MB 的壳、可关的增强、可自定义的快捷键、透明的源码和能验证的更新。网页有新内容时通常不需要等桌面壳大版本即可看到，真正影响体验的小需求也可以由你或社区直接改。

## 🚀 下载与运行

1. 打开 **[Releases](https://github.com/KaitoEcho/douyin-web-desktop/releases/latest)**，下载 `Douyin-Web-Desktop-Portable.zip`。
2. 解压到**可写目录**，双击 `DouyinLaunch.exe`。不建议放进 `Program Files`，因为一键更新需要写入安装目录。
3. 按页面提示扫码登录。首次运行需要系统自带或已安装的 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 通常已有）。

> 🔐 **`.sig` 是什么？** `Douyin-Web-Desktop-Portable.zip.sig` 是发布包的数字签名，不是插件。普通用户只需要手动下载 ZIP；客户端自动更新时会自己同时取得新版 ZIP 和 `.sig`。发布者漏传 `.sig` 时，旧客户端会拒绝那次自动更新。

> 分享给朋友前，确认目录里没有 `data` 文件夹，否则可能把你的登录态一起打包送出去。

## 🎮 界面与快捷键

右下角竖向排列的是本项目的悬浮按钮，鼠标靠近时才明显显示：

- **全屏按钮**：四角括号图标，位于下载按钮上方，用来进入／退出无边框全屏。
- **下载按钮**：向下箭头，打开当前作品下载面板，也是默认下载选项入口。
- **设置按钮**：齿轮，打开右下角设置面板。
- **表情管理入口**：圆形笑脸，仅在启用「表情包管理」脚本后出现。

| 快捷键 | 作用 |
|---|---|
| `F5` | 刷新当前页面 |
| `F11` | 切换无边框全屏（覆盖任务栏区域）；再按一次恢复原生窗口 |
| `=` | 开关「自动跳过直播」（需启用网页体验增强） |
| 自定义全屏键 | 设置 →「常规」→ 点击当前键位，直接按下新快捷键 |

自定义全屏键可以是 `F1–F24`，或带 `Ctrl`／`Alt` 的字母、数字、`Enter`、空格；`Esc` 取消录制，「默认」恢复 F11。修改立即生效并保存。

## 🧩 功能地图

### 🪟 更像桌面应用的窗口

- 正常模式保留原生标题栏、贴靠和拖动；标题栏颜色跟随抖音深色顶栏，文字隐藏，应用图标与任务栏图标正常显示。
- 无边框全屏只覆盖当前显示器，不改变显示分辨率；退出后恢复原来的最大化或窗口大小。
- 单实例：再次双击不会多开一个窗口。
- 最小化或隐藏时暂停播放；恢复后等你手动继续。

### 🎛️ 一个不乱堆的设置面板

右下角齿轮里的「设置」按四页收纳：

| 分页 | 放什么 |
|---|---|
| 常规 | 录制无边框全屏快捷键；启用／停用四个默认关闭的增强脚本（保存后重启生效） |
| 增强 | 网页体验增强的即时开关与各自配置；改动立即生效并保存 |
| 更新 | 当前版本、检查更新／立即更新、跳过此版本、GitHub 仓库入口 |
| 账号 | 「账号登录 Cookie」高敏感导出入口，带警告和二次确认 |

默认关闭的四个脚本：**网页体验增强**、**隐藏左侧入口**、**隐藏智能助手**、**表情包管理**。启用即由你自行判断并承担使用风险。

### ⬇️ 下载当前作品

- 六类内容可选：视频／图文、背景音乐、视频封面、音乐封面、作者头像、视频文案。
- 会先锁定当前作品再下载；详情页、主页浮层、搜索页、关注页、朋友页都尽量识别，**认不出来就拒绝**。
- 多图并发最多 4 路，先写 `.part` 临时文件再改名；失败会清理并给出反馈。
- 下载依赖第三方解析接口：默认 `https://parse.rcuts.com:8443/v1/parse`，可在下载设置里换成自己的 `http(s)` 地址。使用下载时会把作品链接发给该接口。

### 🌿 可选增强脚本

- **网页体验增强**：跳直播、跳过广告、内容／关键词屏蔽、最高清、分辨率筛选、定时切换、自动清屏等。来自 Frequenk 上游 6.3 的 GPL-3.0 桌面修改版。
- **隐藏左侧入口**：只留「精选 / 推荐 / 关注 / 朋友 / 我的 / 直播」，收起 AI 抖音、放映厅、短剧、小游戏。
- **隐藏智能助手**：隐藏页面上的助手悬浮球。
- **表情包管理**：虚拟网格、圈选／拖选、批量删除并重新核对服务端、下载为 PNG／GIF／WebP、长按拖出到桌面或聊天窗口。详见 [表情包管理说明](docs/emoji-manager/README.md)。

> ⚠️ 当前桌面版本里，增强脚本的 **「AI 喜好」只保留开关和配置界面，自动判断入口在源码中标记为 `[DISABLED]`**，不会自动分析视频或点赞。默认「想看什么内容」为空，不再预填推荐词。

### 🔄 有签名的自动更新

- 默认每 24 小时后台静默检查一次；也可以在「设置 → 更新」手动检查。
- 新版本 ZIP 和 `.sig` 由更新器自己下载，先校验 SHA256，再验证 Ed25519 签名；内置公钥在启动器里，私钥只在发布者离线保管。
- 更新采用事务替换：旧文件有备份，新程序启动并创建 WebView2 后才确认成功；中途失败会在下次启动回滚。
- 更新只替换程序文件，保留 `data/` 与个人文件。

## 🔐 数据与隐私

| 内容 | 默认位置 |
|---|---|
| 登录态、偏好、日志、WebView2 数据 | `%LOCALAPPDATA%\DouyinWebDesktop` |
| 脚本开关、下载偏好、解析接口、全屏快捷键 | 上述目录的 `download-preferences.json` |
| 下载的视频／图片／音频 | 通常 `D:\Media\Douyin`；没有 D 盘时 `%USERPROFILE%\Downloads\Douyin`，可在面板修改 |

想把整套数据带着走：在 `DouyinLaunch.exe` 同级新建一个空文件夹 `data`，之后登录态、配置和日志都会放进去。

- **Cookie 导出是敏感操作**：导出的是本人当前登录凭据的完整 Cookie JSON，会明文进入系统剪贴板。需要点击两次确认，页面不回显明文，不写日志、不上传、不落盘；用完请清剪贴板并关闭面板。
- **增强脚本默认关闭**；启用后脚本会按各自功能访问抖音页面。AI 喜好配置如填写第三方模型地址或密钥，相关内容会发送给你选择的模型服务。
- **桌面端不接管抖音账号服务端**，也不绕过平台限制。

## 🩺 遇到问题

- **用久了内存变高？** WebView2 长时间运行可能占用数 GB；按 `F5` 通常能回收较多内存，登录态不受影响。证据与边界见 [docs/HANDOVER.md](docs/HANDOVER.md)。
- **偶尔重开先黑屏一会儿？** 可能是网络、页面自身加载或 WebView2 初始化，目前尚无足够证据归因。v2.3.0 起 `data\launcher.log` 会记录 `[startup]` 环境、控制器、导航结果与 DOM 加载耗时；复现时保留该日志比直接清缓存更有帮助。
- **看不到更新签名？** 自动更新遇到缺少 `.sig`、签名不匹配或下载内容异常会拒绝安装。此时从 Release 手动下载 ZIP 覆盖程序文件，保留自己的 `data/`。
- **左上角返回为什么没了？** 回退会触发整页重载并丢掉推荐流位置，体验更差，所以移除了；等做到真正的站内无刷新返回再放回来。
- **下载失败？** 第三方解析接口可能不可用或不支持某类作品；面板会显示失败原因，不会把失败的半成品留在目标目录。

更多历史细节在 [docs](docs/)；完整版本变更已移到 [CHANGELOG.md](CHANGELOG.md)。

## 🛠️ 源码与开发

仓库很小：Rust 启动器负责窗口、WebView2、下载、偏好和更新；`app/userscripts` 里是原样注入的页面脚本。

```text
src-launcher/        Rust 宿主：main.rs / downloader.rs / prefs.rs / updater.rs
app/userscripts/     页面脚本：00 设置面板、16 下载、21 表情管理、增强脚本等
app/assets/          应用图标
docs/                架构交接、历史研发、启动与表情包专题、许可说明
scripts/             本地构建、签名、发布脚本
releases/            PACKAGE_SHA256.txt（由发布脚本更新）
```

```powershell
# 开发前检查
cargo test --manifest-path src-launcher\Cargo.toml
node --check app\userscripts\00-gm-shim.js

# 只编译 release
cargo build --release --manifest-path src-launcher\Cargo.toml

# 发布前预检（不发版）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -PreflightOnly

# 正式签名发布（仅在明确要发版时）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -NotesFile <notes.md> -Publish
```

需要 Rust 工具链、Node.js、GitHub CLI、Windows PowerShell，以及发布机的离线签名密钥配置。**不要只跑 `build-portable.ps1` 后手工上传**：没有签名或漏传 `.sig` 的包不会被旧客户端信任。

### 🤝 接手维护

先读 [AGENTS.md](AGENTS.md)，再读 [docs/HANDOVER.md](docs/HANDOVER.md)。前者是硬规则，后者讲清楚项目为什么这样设计、各模块怎么协作、踩过哪些坑、哪些问题还没解决。准备发版时再读 [RELEASING.md](RELEASING.md)。

如果你只是来改一行文案：欢迎；但涉及偏好存储、更新、下载、签名、Cookie 或用户脚本默认值时，请先看懂交接文档里的约束。

## 📜 许可与非官方声明

- 自有代码：MIT，见 [LICENSE](LICENSE)。
- `10-frequenk-enhancer.user.js`、`11-akface-fullscreen.user.js`：GPL-3.0，完整文本见 [licenses/GPL-3.0.txt](licenses/GPL-3.0.txt)。
- 第三方脚本、gifenc 与 Rust 依赖声明：[LICENSES.md](LICENSES.md)、[docs/THIRD_PARTY_DEPENDENCIES.md](docs/THIRD_PARTY_DEPENDENCIES.md)。
- 本项目与抖音、字节跳动及其关联公司无关联，未获其授权或背书。请阅读 [DISCLAIMER.md](DISCLAIMER.md)，仅用于个人学习、研究与技术交流。
