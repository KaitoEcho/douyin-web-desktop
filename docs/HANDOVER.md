# 项目交接手册

> 面向下一个维护这个仓库的人，或者下一个 AI。
> 更新基准：**v2.3.1 / 2026-12-18**。行为以源码和实测为准，本文解释“为什么”。

## 1. 先用一分钟认识它

Douyin Web Desktop 是一个个人维护的 Windows 桌面壳：把 `www.douyin.com` 放进 Rust + WebView2 创建的原生窗口里，再向页面注入一组用户脚本，让网页抖音更像桌面应用，并补上网页本身没有或不好用的能力。

它不是抖音官方客户端，不抓取或修改抖音服务端，不做账号池、刷量、绕过风控。所有增强都在本机窗口和页面脚本层发生。

项目经历过一次大的技术换血：早期 v1.x 是 Node + Playwright + Chrome，包大、依赖重；v2.0 起重写为 Rust + WebView2，目标就是把体积压下来、保留用户自己的浏览器登录和脚本生态，同时维持单文件便携与签名更新。

## 2. 初心、目标和边界

这些是从 v2.0 以来的代码取舍里能明确看出的方向，也是后续改动应继续遵守的产品原则。

### 想守住的东西

- **轻量、原生感**：单文件 exe、系统 WebView2、不要求额外装 Node/浏览器；窗口保留原生贴靠、拖动等行为。
- **本地优先、用户可控**：偏好、登录态、日志在用户本机；想便携就在 exe 旁建 `data/`；增强脚本默认关闭，由用户自己打开。
- **宁可保守，不做错事**：下载认不准当前作品就拒绝；偏好损坏不覆盖原件；更新签名不全就拒绝；删除表情要服务端复核。
- **可回退**：更新先备份、失败自动回滚；实验功能先独立验证，不拿主线用户当小白鼠；不为了“更炫”引入高维护成本的大重构。
- **尊重来源**：第三方脚本保留作者、来源、许可证和修改说明；自有代码 MIT，GPL 部分单独遵守。

### 明确不做什么

- 不修改抖音服务器、不接管账号、不提供绕过登录或付费墙的方法。
- 不在日志、仓库或 Release 里保存/暴露私钥、Cookie 明文、API Key。
- 不把下载器的“猜一个作品”当成可用体验；失败必须诚实反馈。
- 不因为想换风格就重写整个 UI；但确认某方案给用户造成真实回归时，要敢于撤回。

## 3. 当前版本与完成度

当前正式版 **v2.3.1**，GitHub `main` 最新提交应为 `release: v2.3.1` 或其后继文档提交。

### 用户已经能用的

- 原生深色标题栏，抖音顶栏同色；标题文字隐藏，应用图标正常。
- F11／右下角按钮进入无边框全屏，覆盖整块显示器与任务栏；退出恢复进入前的最大化或普通窗口。
- 全屏快捷键可在设置里录制自定义，立即生效并持久化。
- 原先一整列的脚本设置改成 340px 分页设置面板：常规、增强、更新、账号。
- 下载当前作品六类资源、可选解析接口、真实成功/失败反馈。
- 表情包管理：虚拟网格、批量删除及核对、下载 PNG/GIF/WebP、长按拖出。
- 签名自动更新：检查、预下载、校验 SHA256 + Ed25519、事务替换、回滚。
- 启动 `[startup]` 阶段日志，支持后续排查偶发慢启动。

### 必须如实告诉后来者的事项

- **AI 喜好自动判断当前是关闭的**。`10-frequenk-enhancer.user.js` 的 `handleAIDetection()` 开头有明确的 `[DISABLED] return false`。设置页只保留开关与配置界面；不要把 README 旧版里的“自动按喜好点赞／跳过”当成现在已工作。要恢复必须重新验证模型调用、错误提示与开关语义。
- **AI 喜好的“想看什么内容”没有默认值**。`loadAiContent()` 未保存时返回空字符串；输入框只显示示例占位。不要好心加回默认推荐词。
- **偶发重开长时间黑屏还没有定论**。现有证据不足以归因于抖音、网络、WebView2 或宿主。v2.3.0 起有常驻阶段日志，但尚未拿到一次覆盖故障的完整 trace；不要宣称已修复。
- **长时间运行内存增长主要来自 WebView2 侧**：已有观测是 JS Heap 平稳而渲染进程涨到数 GB，F5 会回落，但缺少对象级根因证据。不要把它描述成确定性泄漏。
- **v2.3.1 发布 ZIP 里的中文使用说明文件名在 Windows PowerShell 5.1 下可能乱码**。程序、签名、自动更新均不受影响；已发布资产不可覆盖，修复需在后续版本处理构建脚本的 UTF-8 读取方式。

## 4. 架构：谁在做什么

```text
DouyinLaunch.exe (Rust / Win32 主线程)
  ├─ 创建并主题化原生窗口 → 最大化显示
  ├─ 读取 %LOCALAPPDATA% 或便携 data/ 的偏好与日志
  ├─ 异步创建 WebView2 Environment → Controller
  ├─ 读取 app/userscripts/*.js，拼成初始化脚本
  ├─ 把 16-save-video 等脚本通过 AddScriptToExecuteOnDocumentCreated 预装
  └─ Navigate 到 https://www.douyin.com/?recommend=1

页面内 injected scripts
  ├─ window.chrome.webview.postMessage(JSON) → Rust handle_web_message
  ├─ GM_xmlhttpRequest / 文件下载 / 保存目录 / 更新 / 全屏等原生能力
  └─ 页面事件 → 脚本 UI（下载面板、设置、表情管理等）
```

### 源码模块地图

| 位置 | 职责 | 改动时注意 |
|---|---|---|
| `src-launcher/src/main.rs` | Win32 窗口、WebView2 生命周期、脚本注入、消息桥、原生标题栏、无边框全屏、日志 | 单线程 UI；COM 回调是 `!Send`，不要随意跨线程移动 |
| `src-launcher/src/prefs.rs` | 扁平 v1 JSON 偏好、向后兼容、原子写、日志轮转 | 新字段必须可缺省；空数组与“字段缺失”语义不同 |
| `src-launcher/src/downloader.rs` | 解析、并发下载、重试、尺寸/编码校验、`.part` 原子落盘、文件名清理 | 不能破坏“认准作品”“失败清理半成品” |
| `src-launcher/src/updater.rs` | GitHub 查询、预取、SHA256 + Ed25519、事务替换与回滚 | 私钥永不进程序/日志；失败不能删除旧版本备份 |
| `app/userscripts/00-gm-shim.js` | 最早注入；GM_* 兼容层；右下角全屏按钮、齿轮、新设置面板 | 分页、快捷键录制、偏好保存都在这里；它始终加载 |
| `app/userscripts/05-background-manager.js` | 最小化/隐藏时暂停视频 | 小脚本，勿无故扩权 |
| `app/userscripts/10-frequenk-enhancer.user.js` | Frequenk 上游 6.3 桌面修改版，网页体验增强 | GPL-3.0；上游代码量很大，尽量局部修补并记下来源 |
| `app/userscripts/11-akface-fullscreen.user.js` | akface 全屏优化修改版 | GPL-3.0；与原生无边框全屏不是同一层功能 |
| `app/userscripts/16-save-video.js` | ⬇ 下载按钮、下载内容面板、默认下载选项、保存目录、解析接口 | 当前作品锁定策略保守，别为“多下几个”放宽错认 |
| `app/userscripts/17-glass-nav.js` | 隐藏左侧四个入口 | 默认关闭，可选 |
| `app/userscripts/18-hide-assistant.js` | 隐藏智能助手悬浮球 | 默认关闭，可选 |
| `app/userscripts/20-layout-lab.js` | 布局实验 | 默认关闭的历史实验，不在正式脚本开关中 |
| `app/userscripts/21-emoji-manager.js` | 收藏表情管理 v2.2.2 | 大文件；改前读 `docs/emoji-manager/` |
| `scripts/release.ps1` / `build-portable.ps1` / `sign-release.mjs` / `verify-release.mjs` | 唯一允许的发布链路 | 版本必须一致，签名必带，禁止手工传资产 |
| `docs/` | 交接、发布检查、专题设计、历史研发 | 新行为先改事实源文档，别只在聊天里说 |

## 5. 关键运行流程

### 5.1 启动与页面出现

1. `main()` 处理 `--apply-update` / `--rollback-update` 等内部参数，初始化 DPI、COM。
2. 单实例互斥量 `Local\DouyinWebDesktop_SingleInstance_V2`，重复启动只聚焦旧窗口。
3. 恢复中断更新、解析安装/数据/profile 目录、读取偏好，写 `boot vX.Y.Z`。
4. 后台线程预读全部启用脚本并生成初始化 bundle；主线程创建原生窗口。
5. `apply_native_caption_colors` 设置 DWM 深色标题栏、标题文字同底色、原始图标保留。
6. `setup_webview` 创建 WebView2 Environment → Controller，异步完成后注入脚本并 Navigate。
7. `WM_SIZE` 把 WebView2 bounds 跟随客户区；全屏切样式也走同一路径。

**可观测性**：v2.3.0 起，正常启动也会写 `[startup] +Nms ...` 到 `launcher.log`：

- `webview: setup begin / environment requested / environment ready`
- `webview: controller requested / controller ready`
- `webview: navigate accepted / rejected`
- `event NavigationStarting / ContentLoading / DOMContentLoaded / NavigationCompleted success=...`
- 页面注入脚本还会通过 `console: [DouyinSave] ... button mounted` 留下脚本挂载时间。

`DY_STARTUP_TRACE=1` 另开更细的 `[trace]` 和 JS longtask。**NavigationCompleted success 只代表导航成功，不等于首帧已上屏**；抖音页面自身网络、视频缓冲、GPU/渲染状态仍需外部观测。排查慢启动时先看延迟堆在哪一段，再决定查网络、WebView2 profile 还是页面/GPU；不要先清用户缓存或盲目自动重载。

### 5.2 偏好存储（高风险区）

- 磁盘是扁平 JSON，带 `schemaVersion: 1`；支持旧 v0/信封迁移，未知字段保留，损坏原件不覆写。写入走临时文件+改名并串行化。
- 注入时 `Prefs` 被序列化为 `window.__DY_PREFS`。**`disabled_scripts` 即使为空数组也必须序列化**，否则页面回传偏好时缺失字段会被反序列化成默认禁用列表。
- 当前字段：下载类型 `media/music/cover/music_cover/avatar/text`、`saveDir`、`parseApi`、`skippedVersion`、`disabled_scripts`、`fullscreenShortcut`。
- `fullscreenShortcut` 是可缺省 Option；缺省等价 F11。Rust `parse_fullscreen_shortcut` 与页面 `window.__dyShortcut` 负责校验/规范化；`setPrefs` 收到缺失或非法值会保留旧值。
- 任意设置保存都要基于完整 `window.__DY_PREFS` 合并，不能只提交自己关心的几个字段，除非 Rust 端明确保留缺省字段。
- 已有回归测试：`flat_v1_roundtrip_and_rpc_serialization`、`empty_disabled_scripts_survive_shortcut_only_rpc_roundtrip`、快捷键非法组合拒绝。改这块必须跑 `cargo test`。

### 5.3 窗口：原生标题栏与无边框全屏

- **保留原生标题栏**是产品决定。曾实现过自绘悬浮胶囊窗口，但用户觉得割裂；回退后采用 DWM 深色调色 `#161823`，标题文字调成同色隐藏，标题栏仍可拖动/贴靠，原生行为最稳。
- **不要再次用透明 HICON 替换标题栏小图标**。实验证明它会让任务栏应用图标变透明；已删除该逻辑并恢复原始图标源。左上角图标重新可见是允许的取舍。
- 全屏状态不改变分辨率，仅把窗口切成 `WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN`，放在当前 `rcMonitor`、置顶、关闭圆角/边框，覆盖任务栏。进入前保存原样式和 `WINDOWPLACEMENT`；退出按原样恢复。普通窗口和最大化窗口退出都须测试。
- `WM_ACTIVATE`：全屏且失活时去掉置顶，让 Alt+Tab/任务栏能到前台；重新激活恢复置顶。不要删除，否则全屏会一直压住其他应用。
- 快捷键的两条路径：
  - 页面：注入桥 `window.__dyShortcut` 捕获 keydown，忽略录制状态和重复键，调 `window.__dyFullscreen('toggle')`；响应更新 `__DY_FULLSCREEN__` 并派发 `dwd-fullscreen-change`，右下角按钮据此换图标和提示。
  - 原生：顶层收到 `WM_KEYDOWN` 时按 `Prefs.fullscreenShortcut`（默认 F11）+ `GetKeyState` 修饰键判断，覆盖焦点在标题栏等非页面情况。
- 按钮在 `00-gm-shim.js`，位于右下角下载按钮上方；设置里的键位录制在保存时会暂时置 `__DWD_SHORTCUT_RECORDING__`，窗口捕获阶段先拦键，避免触发全局切换。

### 5.4 页面设置面板

- `00-gm-shim.js` 的 `renderPanel()` 每次打开按当前状态重建 DOM；CSS 在 `PANEL_CSS`，前缀 `dwd-set-*`。
- 分页：常规（全屏快捷键、启动脚本）、增强（即时开关/配置入口）、更新、账号（Cookie）。一次只显示一页。
- 普通复选框用于“保存后重启生效”的脚本；即时增强项用拨动开关（CSS `appearance:none` 自己画），不要混用两种语义。
- 更新逻辑保留：检查 GitHub、发现新版本、跳过版本、立即更新；发布说明在 notes 区域。
- Cookie 导出必须保留二次点击确认与 `ev.isTrusted` 校验，不能改成自动或单次点击。明文只写系统剪贴板，日志只记录结果/数量，不记录值。

### 5.5 下载与增强脚本

- 下载先解析当前作品上下文，来源优先级和冲突拒绝逻辑在 `16-save-video.js` 的 `resolveCurrent()`；不要以 DOM 残留或“最新视频”猜测。
- Rust 端负责真正网络请求、文件名安全、类型支持、并发顺序、失败清理。第三方解析 API 会收到作品链接，这是明示的隐私边界。
- 增强脚本由 `10-frequenk-enhancer.user.js` 提供控制接口 `window.__DY_ENHANCER__`（`available/getState/setToggle/setAutoClean/openDialog`）。齿轮面板只是控制它；不要复制一套开关状态绕过它。
- 默认禁用列表在 `prefs.rs::DEFAULT_DISABLED_SCRIPTS`：10/17/18/21。用户启用全部后 `disabled_scripts` 是空数组。
- `AI 喜好` 自动判断关闭，见 §3；恢复前不要改文档宣称已启用。

### 5.6 签名更新与发布

- 更新源固定 GitHub `KaitoEcho/douyin-web-desktop`。客户端内嵌 Ed25519 公钥；发布用离线私钥签名 `Douyin-Web-Desktop-Portable.zip`，生成 `.sig`。
- `.sig` 是 ZIP 原始字节的签名：验证发布者与完整性，不加密、不包含代码。普通用户手动装只需 ZIP；自动更新要求 Release 同时有 zip 与 `.sig`，客户端自己下载两者。
- 更新流程：查询 latest → 下载/复用缓存 → 校验大小/SHA256 → 验签 → 解压到 `.dwd-update/stage` → helper 等旧进程退出 → 备份并替换（exe 最后）→ 新程序启动并创建 WebView2 后确认；失败走回滚。
- **正式发布唯一入口**：提交全部源码并保证除 manifest 外干净 → `scripts\release.ps1 -Publish -NotesFile ...`。它会构建、签名、验签、只提交 `releases/PACKAGE_SHA256.txt`（`release: vX.Y.Z`）、push main、建 tag/Release（zip+sig）、回读校验 latest。
- 禁止手工 `gh release create/upload`、禁止覆盖已发布版本、禁止换私钥或把私钥写进仓库/日志/对话。
- 版本必须同步在 `VERSION`、`src-launcher/Cargo.toml`、`src-launcher/Cargo.lock`、`scripts/build-portable.ps1`；README/CHANGELOG 更新当前版本。发布后要用上一版已安装客户端真实点“检查更新→立即更新”，并核对新 exe 版本与运行状态。
- 发版前自审曾抓到“保存快捷键清空增强脚本启用状态”的真实 P0；以后改偏好往返必须要求独立审查并保留回归测试。

## 6. 踩坑档案（不要重复）

| 坑 | 现象 | 结论／做法 |
|---|---|---|
| 自绘标题栏 | 初版隐藏白条的胶囊方案变复杂、割裂，用户要求回退 | 正常模式用原生标题栏 + DWM 调色，功能按钮放网页界面 |
| 透明小图标 | 标题栏左上角没了，但任务栏应用图标也透明 | Windows 共用图标源；已移除透明 HICON，不再硬藏图标 |
| 全屏按钮重排 | 自定义窗口缩回后控件可能错位/被误点 | 最终只保留网页内按钮与原生快捷键；退出后布局经 CUA/CDP 实测 |
| 全屏仍露边框 | popup 默认圆角、焦点强调色边线 | 全屏设 `DWMWCP_DONOTROUND` 和 `DWMWA_COLOR_NONE`，退出恢复默认再应用原生主题 |
| 空 `disabled_scripts` | 全启用脚本后保存快捷键，重启变回默认禁用 | 空数组必须序列化；`prefs.rs` 已移除 `skip_serializing_if = "Vec::is_empty"` 并有测试 |
| PowerShell 5.1 编码 | build-portable 生成的包内使用说明文件名乱码 | 计划后续修；不要覆盖已发布资产，后续版本换兼容写法并验 zip 内文件名 |
| 第三方解析接口失效 | 下载失败/不识别 | 明确提示，允许在下载设置换接口；不要把失败伪装成成功 |
| 返回整页重载 | 丢推荐流状态 | 已移除旧返回按钮；等有真正 SPA 路由或状态恢复再提供 |

## 7. 测试、构建与验收

### 基础门禁

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\dwd-target"   # 本机工作区 target 的 exe 曾出现 os error 5，可重定向
cargo test --manifest-path src-launcher\Cargo.toml
node --check app\userscripts\00-gm-shim.js
node --check app\userscripts\10-frequenk-enhancer.user.js
node --check app\userscripts\16-save-video.js
```

当前基线：34 个 Rust 测试通过（v2.3.1）。脚本没有传统单测，必须做真实页面验收。

### 改动对应的最低实测

| 改了 | 至少验证 |
|---|---|
| 设置 UI／脚本 | 真实 WebView 加载后逐页截图：常规/增强/更新/账号无溢出；开关、配置、保存、失败提示仍工作 |
| 快捷键／全屏 | 右下角按钮点击进入/退出；默认 F11；自定义组合录制、保存、跨重启；旧默认被替换；恢复默认；普通窗口和最大化都还原 |
| 标题栏／图标 | 正常模式左上角原图标仍可见、文字隐藏、任务栏原始图标可见；全屏无描边、覆盖任务栏；退出后深色原生标题栏回来 |
| 偏好 | 旧 JSON 可读；新字段缺省不覆盖；显式空数组保留；保存一个字段不重置其他字段；损坏文件不覆盖 |
| 更新 | 先预检，发版后旧客户端实际检查→立即更新→确认版本与进程；签名缺失/错误要能拒绝 |

### 发布命令

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -PreflightOnly
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -NotesFile <notes.md> -Publish
```

不要直接运行 `scripts\build-portable.ps1` 后手工发布；它可在无密钥时产出“未签名包”，只适合本地调试。密钥路径由本机 git config `dwd.signingKeyPath`、`-KeyPath` 或环境变量提供，绝不能打印或提交。

## 8. 维护者工作协议

1. **先读** `AGENTS.md` → 本文件 → 任务相关源码/文档；涉及发版再读 `RELEASING.md`。不要凭旧 README 的记忆判断当前状态。
2. **先定义可证伪的验收**：UI 改看真实截图/交互，偏好改做往返测试，性能问题以测量为准，不拿猜测当根因。
3. **最小有效改动**：保持文件布局简单；不无故升级依赖、重构无关模块、加轮询或引入第二套 UI。
4. **证据分层**：写清已实测、静态检查、推断、未知。恢复现象后再谈修复；无法复现就补观测，不盲改。
5. **用户数据优先**：偏好读写兼容、未知字段保留、备份不删、Cookie/密钥不进日志；更新失败优先保住旧版本。
6. **文档跟代码一起走**：功能/快捷键/设置变更更新 README 与 CHANGELOG；架构、决策、坑、未解问题更新本文件；发版规则更新 RELEASING/AGENTS。
7. **不擅自扩大授权**：提交/推送/发版只在用户明确要求时做；发版必须走签名脚本并做旧客户端升级实测。

## 9. 还不确定或待办

- **偶发重开黑屏/久载**：先读最近 `data/launcher.log` 的 `[startup]`。区分 WebView2 Env/Controller 慢、导航失败、DOM 已到但无首帧。若日志停在 controller ready 前，偏宿主/WebView2 启动；若 NavigationCompleted success=false，看 `webErrorStatus` 和网络；若导航成功且 DOM/脚本已挂载但屏幕黑，偏页面渲染/视频/GPU。必要时隔离 profile A/B、收集网络/资源、GPU/CPU 指标或 WPR。清缓存前先备份并征得用户同意，别把它当万能修复。
- **内存**：长时间使用后可 F5；根因未完全定位。
- **返回上一页**：真正 SPA 返回/状态恢复仍未实现。
- **下载解析直连化**：当前仍依赖可配置第三方解析接口。
- **AI 喜好**：界面和配置保留，自动判断待重新启用、测试与安全评审。
- **打包说明文件名**：见 §3/§6，后续维护时修。

## 10. 交接完成检查

- [ ] 能说清用户装到的 ZIP 里实际包含什么，以及 `.sig` 为什么存在。
- [ ] 能画出「Rust 宿主 ↔ WebView2 ↔ 注入脚本 → RPC」的调用方向和偏好存储边界。
- [ ] 知道正常模式为什么保留原生标题栏、为什么不能再用透明小图标。
- [ ] 知道 F11／自定义键在页面与原生两处如何保持一致，以及空 `disabled_scripts` 为什么危险。
- [ ] 知道哪些功能默认关闭、AI 自动判断当前关闭、哪些问题根因未定。
- [ ] 能独立运行测试、预检、签名发布，并用旧客户端实际升级验证。
- [ ] 改动完成后同步了 README / CHANGELOG / 本文件；没有把秘密写进仓库、日志或回复。

做到以上这些，就不需要翻我们的聊天记录也能继续维护这个项目。
