# 项目交接手册

> 面向下一个维护这个仓库的人，或者下一个 AI。
> 更新基准：**v2.6.3 / 2026-12-19**。行为以源码和实测为准，本文解释“为什么”。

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

当前正式发布版 **v2.6.4**：在 v2.6.3 基础上新增画中画竖屏自适应（竖屏视频自动使用 9:16 原生小窗，横竖方向分别恢复布局，方向归档只认已确认的视频方向，详见 §5.4.3）。v2.6.3 已包含：启动时用户脚本缺失检查（缺 `app/userscripts` 可读 `.js` 时记录 `[userscripts] FAIL`、原生弹窗提示后退出，不再静默失效）；画中画切换期间由宿主固定原生窗口矩形；PiP 切换期间暂停 10 号增强脚本并独占跳过直播卡；宿主吞掉已处理的 PiP 滚轮，避免持续续期原生控件压暗遮罩；便携包改为 UTF-8 BOM 脚本 + 标准正斜杠 UTF-8 zip 条目，修复说明文件名乱码。原生 PiP 控件出现时的约 40% 压暗仍是 Chromium 自带行为，无受支持开关可关闭。悬浮按钮窗口/弹层自适应仍为**实验性（未完成）**（见 README 同名章节）。

### 用户已经能用的

- 原生深色标题栏，抖音顶栏同色；标题文字隐藏，应用图标正常。
- F11／右下角按钮进入无边框全屏，覆盖整块显示器与任务栏；退出恢复进入前的最大化或普通窗口。
- 全屏快捷键可在设置里录制自定义，立即生效并持久化。
- 原先一整列的脚本设置改成 340px 分页设置面板：常规、增强、更新、账号。
- 增强页在「网页体验增强」未启用时仍显示全部 8 个开关和配置入口，但全部置灰禁用，并提示到「常规」启用并重启。
- 右下角 AB 圆钮打开 A-B 循环：可设 A、设 B、清除，播放到 B 自动跳回 A；A=0 可用，切换视频自动清理，独立于 10 号增强。AB 圆钮由「设置 → 增强」中的独立开关控制（默认开），与齿轮一样靠近右下角时渐入、离开后淡出；自定义设置可控制设好循环后是否立即跳到 A 点（默认开）。
- 画中画（实验性，默认关闭）：增强页独立开关开启后，右下角按钮列顶部出现 PiP 图标；真实点击进入 Windows 原生置顶小窗，主窗最小化后 PiP 视频继续播放，退出 PiP 恢复后台暂停。仅原生 PiP 控件，不自绘小窗 UI；详见 §5.4.3。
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
- **18 号「隐藏智能助手」已清理**：它只隐藏未打包的 13 号 SmartFeed 悬浮球，已从 `00-gm-shim.js`、默认禁用列表和安装包删除 `18-hide-assistant.js`。不要因为旧配置的 `disabled_scripts` 里还可能残留该文件名而恢复空开关；旧字段保留不影响加载。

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
| `app/userscripts/05-background-manager.js` | 最小化/隐藏时暂停视频；跳过 PiP 视频，退出 PiP 且仍隐藏时补暂停 | 小脚本，勿无故扩权 |
| `app/userscripts/10-frequenk-enhancer.user.js` | Frequenk 上游 6.3 桌面修改版，网页体验增强 | GPL-3.0；上游代码量很大，尽量局部修补并记下来源 |
| `app/userscripts/11-akface-fullscreen.user.js` | akface 全屏优化修改版 | GPL-3.0；与原生无边框全屏不是同一层功能 |
| `app/userscripts/16-save-video.js` | ⬇ 下载按钮、下载内容面板、默认下载选项、保存目录、解析接口 | 当前作品锁定策略保守，别为“多下几个”放宽错认 |
| `app/userscripts/17-glass-nav.js` | 隐藏左侧四个入口 | 默认关闭，可选 |
| `app/userscripts/20-layout-lab.js` | 布局实验 | 默认关闭的历史实验，不在正式脚本开关中 |
| `app/userscripts/21-emoji-manager.js` | 收藏表情管理 v2.2.2 | 大文件；改前读 `docs/emoji-manager/` |
| `app/userscripts/22-ab-loop.user.js` | A-B 循环基础脚本（自有 MIT，始终加载，不在默认禁用列表；由偏好 `abLoopEnabled` 控制功能开关，默认开；`abLoopAutoJump` 控制设好后自动跳到 A，默认开） | 独立实现，不复制 GPL 的 chimo 代码；用 `requestAnimationFrame` 仅面板开启或循环播放时检查，切视频清状态；按钮与齿轮同用右下角悬停区域（右 110、下 352）渐入淡出 |
| `app/userscripts/23-pip.user.js` | 画中画实验性基础脚本（自有 MIT，始终加载；由 `pipEnabled` 控制，默认关）：原生 `video.requestPictureInPicture()` + 悬浮按钮 + `pipState` 上报 | WebView2 原生 PiP 可用；Document PiP 实测不可用，勿假定自绘窗可开 |
| `scripts/release.ps1` / `build-portable.ps1` / `sign-release.mjs` / `verify-release.mjs` | 唯一允许的发布链路 | 版本必须一致，签名必带，禁止手工传资产 |
| `docs/` | 交接、发布检查、专题设计、历史研发 | 新行为先改事实源文档，别只在聊天里说 |

候选用户脚本（h5player、抖音 Web UI 定制器、chimo-chimo-loop、喜欢收藏管理器）的源码研究与去重名单见 [`docs/USERSCRIPT_RESEARCH.md`](USERSCRIPT_RESEARCH.md)；该文档只记录评估，不代表已经接入。

## 5. 关键运行流程

### 5.1 启动与页面出现

1. `main()` 处理 `--apply-update` / `--rollback-update` 等内部参数，初始化 DPI、COM。
2. 单实例互斥量 `Local\DouyinWebDesktop_SingleInstance_V2`，重复启动只聚焦旧窗口。
3. 恢复中断更新、解析安装/数据/profile 目录、读取偏好，写 `boot vX.Y.Z`。
4. 后台线程预读全部启用脚本并生成初始化 bundle；主线程创建原生窗口。
5. `apply_native_caption_colors` 设置 DWM 深色标题栏、标题文字同底色、原始图标保留。
6. `setup_webview` 创建 WebView2 Environment → Controller，异步完成后注入脚本并 Navigate。
7. `WM_SIZE` 把 WebView2 bounds 跟随客户区；全屏切样式也走同一路径。

**脚本缺失保护**：写 `boot` 日志后同步执行 `probe_userscripts`，确认 `app/userscripts` 可读且至少读到一个可读、未被偏好禁用的 `.js`（`readable>0` 且 `enabled>0`）。成功写 `[userscripts] dir="..." readable=N enabled=M`；失败写 `[userscripts] FAIL 原因`，弹出原生 `MessageBoxW`（标题「抖音桌面版 · 缺少脚本文件」，说明查找路径与完整解压要求），用户确认后直接退出，不再创建窗口或静默注入空脚本集。仅解决“缺失被看见”；把脚本内置进 exe / 自解压仍属于后续方案。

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
- A-B 设置是平铺偏好 `abLoopEnabled`、`abLoopAutoJump`（布尔，缺失/类型错误回退 `true`）；旧 JSON 没有这两字段时默认开启，保留未知字段与其他字段独立解析。`00-gm-shim.js` 的 `saveAbPrefs` 通过 `__dySetPrefs` 立即保存并广播 `dwd-ab-settings`；`22-ab-loop.user.js` 监听后即时启用/停用、清理循环并更新按钮显示。不要只写 localStorage 绕过偏好。画中画偏好 `pipEnabled` 默认 `false`，由 `savePipPref` 保存并广播 `dwd-pip-settings`。
- 当前字段：下载类型 `media/music/cover/music_cover/avatar/text`、`saveDir`、`parseApi`、`skippedVersion`、`disabled_scripts`、`fullscreenShortcut`、`abLoopEnabled`、`abLoopAutoJump`、`pipEnabled`。
- 启动注入的偏好是进程启动时快照；`00-gm-shim.js` / `bridge` 新增 `__dyGetPrefs` RPC，文档加载后向宿主取最新 `Prefs` 并广播 `dwd-prefs-refreshed`，避免保存设置后 F5 回到旧快照。`16-save-video.js::collectSettings` 已改为基于完整 `window.__DY_PREFS` 合并，保存下载默认项不再重置 `pipEnabled`/`abLoop*`。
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
- 面板统一固定尺寸：`width: 360px; height: 500px;`（视口不足时由 `max-width: calc(100vw - 96px)`、`max-height: calc(100vh - 120px)` 收缩）；`.dwd-set-body`/`.dwd-set-subcontent` 为 `flex:1; min-height:0; overflow-y:auto`，超出用鼠标滚轮垂直滚动，不要改回随内容无限增高。
- 分页：常规（全屏快捷键、启动脚本）、增强（即时开关/配置入口）、更新、账号（Cookie）。一次只显示一页。
- 普通复选框用于“保存后重启生效”的脚本；即时增强项用拨动开关（CSS `appearance:none` 自己画），不要混用两种语义。
- `window.__DY_ENHANCER__` 不可用/`available()` 为 false 时，增强页仍渲染 `ENH_ROWS` 与「自动清屏」全部 8 行和底部工具，但统一 `is-disabled`、输入和按钮 `disabled`、行 `aria-disabled=true`，提示先启用网页体验增强并重启；不要恢复成空白页。
- 设置面板与 A-B 面板通过 `dwd-popup-open` 事件互斥：打开一个会关闭另一个，避免两个浮层叠在一起。
- 增强页二级设置不再调用 `window.__DY_ENHANCER__.openDialog()`：`openSubpage(title, builder)` 在面板内切换出带「‹ 返回」的子页（隐藏 tabs/body，显示 `.dwd-set-subpage`）；内容屏蔽、分辨率筛选、AI 喜好、定时切换、统计全部用自有 DOM 与 CSS 渲染。原作者的 `showKeywordDialog`/`showResolutionDialog`/`showAIPreferenceDialog`/`showSpeedDialog`/`showDefaultStatesDialog`/`showStatsDialog` 不应再从齿轮面板触发；旧 `openDialog` 仅保留兼容，不再使用。
- 重复的「按钮与目录」入口已移除；增强页底部只保留自绘的「统计」。如果以后想恢复原作者的按钮/目录设置，先确认是否真的和现有主设置不重复。
- 自绘子页数据：增强脚本暴露 `getSettings()`、`saveBlockKeywords(data)`、`saveTargetResolution(res)`、`saveSpeedMode(data)`、`saveAiPreference(data)`、`getStatsData()`。AI 喜好的自动判断仍 `[DISABLED]`，子页顶部必须保留提示：只保存配置，不启用自动判断/点赞，也不提供连接测试。统计子页只展示本地每日统计汇总（今日/本月/今年/全部 8 项），不恢复原作者的大盘弹窗。
- 更新逻辑保留：检查 GitHub、发现新版本、跳过版本、立即更新；发布说明在 notes 区域。
- Cookie 导出必须保留二次点击确认与 `ev.isTrusted` 校验，不能改成自动或单次点击。明文只写系统剪贴板，日志只记录结果/数量，不记录值。

### 5.4.1 A-B 循环（22-ab-loop.user.js）

- 独立基础脚本，文件名在 `00-*` 之后，`build_init_script` 会像其他脚本一样注入；不需要启用 10 号。功能由 `window.__DY_PREFS.abLoopEnabled` 控制（默认 true）：关闭时立即停止并清空循环、关闭面板、隐藏 AB 圆钮（`display:none`）；开启时恢复按钮。UI 是右下角 `AB` 圆钮 + 固定面板（`#dwd-ab-panel`），与现有按钮同一列。
- 「设置 → 增强」页的 A-B 循环行由 `00-gm-shim.js` 直接渲染，**不受 10 号增强 `enhState` 可用性影响**；当 10 号未启用时，其他 8 行仍置灰，但 A-B 行可独立开关，页面提示也注明 A-B 可独立使用。行内「设置…」展开内联选项「设置好循环后自动跳到 A 点」，绑定 `abLoopAutoJump`。
- 选活动视频：遍历 `video`，按可见面积 + 是否在 `feed-active-video` 容器 + 正在播放 + `readyState` 打分；优先当前播放且可见的视频。
- 状态：`a`/`b` 使用 `null` 判断，**必须允许 A=0**；`MIN_GAP=0.12` 秒，B 必须晚于 A。设置 A 会清空旧 B；B 接近视频结尾时收敛到 `duration-0.02`；直播/无限时长（duration 非有限）不允许。
- 时间显示/输入：不足 1 小时用 `MM:SS`，`duration >= 3600` 时切到 `HH:MM:SS`；A/B 两个 `<input class="dwd-ab-time-input">` 可点击输入数字，按秒位从右往左填充（`130` → `01:30`，`10203` → `01:02:03`），回车/失焦提交，Esc 取消，空值清除该点；超出 duration、B<=A+MIN_GAP 时恢复原值并提示。输入解析在 `parseDigits`/`formatDigits`，提交在 `applyTyped`；不要把 `0` 当假值。
- 回跳：只在 active 时用 `requestAnimationFrame`；每帧若 `video.currentTime >= b - 0.004` 或 `ended` 时 `currentTime=a`（暂停时不算循环，播放/ended 才动）；`seeking` 时跳过避免重入。暂停后不再持续调度 rAF，通过捕获 `play` 事件重新启动；面板打开时也会持续刷新当前时间。
- 自动跳转：`setB` 或直接输入使循环成立后，若 `settings.autoJump` 为真立即 `jumpToA(v)`；为假则不主动 seek，保持当前播放位置，等播到 B 时再按循环规则回 A。若设置从关切到开且循环已 active，立即跳 A。直播/无视频时不影响其他状态。
- 按钮显隐：`22-ab-loop` 自己监听 document `mousemove`，区域 `clientX > innerWidth-110 && clientY > innerHeight-352`；`00-gm-shim.js` 的 `isInZone()`/齿轮 `ZONE_B` 与 `21-emoji-manager.js::FAB_ZONE_B` 同步为 352（为顶部画中画按钮让出热区），因此悬停在按钮列区域时一起渐入，移出 1200ms 后一起淡出；A-B 面板打开时按钮保持可见，面板关闭且鼠标不在区域时重新计时淡出。禁用功能时按钮 `display:none`。
- 视频切换：watch 发现 `activeVideo()` 或 `videoKey`（aweme id + currentSrc/src）变化时清空 A/B/active，防止旧片段带到新视频。清空/关闭面板不是停止 10 号增强，只有停止循环本身。
- 面板互斥：打开设置会关 A-B 面板，打开 A-B 会关设置；点击外部/Esc 关闭面板但保留正在进行的循环，点「清除标记」才停止。关闭 A-B 功能开关会立即停止并清空循环。
- 测试基线：必须覆盖 A=0、B<=A 的错误提示、播放中从约 B 回 A、暂停不跳、恢复播放后回跳、清除标记、切换视频清空，以及设置页增强开启/禁用两种状态；还要覆盖 A-B 开关即时隐藏/恢复按钮并清理循环、自动跳 A 开关开/关和持久化、按钮与齿轮同步渐入淡出。

### 5.4.2 悬浮按钮列跟随原生视频切换（实验性，未完成；全文件共用）

- `00-gm-shim.js` 顶部的 `installFloatLayout()` 定义 `window.__DWD_FLOAT_LAYOUT__`：查找可见的 `.xgplayer-playswitch`（缺失时回退 `video-switch-prev-arrow`/`video-switch-next-arrow` 的可见父组），优先读取原生元素的 `getComputedStyle().right + 1px`（36px 原生按钮与 34px 悬浮按钮中心对齐），没有 px 值时用 rect 中心兜底，并夹在视口内；无原生按钮时回退 `16px`。**禁止恢复 60ms rAF/定时轮询**：它会在原生 `#douyin-right-container { transition: padding-right .2s }` 动画期间反复强制布局、写入 CSS 变量，导致原生切换按钮和按钮列都卡顿。
- 跟随动画必须由事件驱动：`MutationObserver` 只观察原生切换按钮、`#douyin-right-container`、`.parent-route-container` 的 `style/class`；`transitionrun/start/end/cancel` 监听 `#douyin-right-container` 与原生切换按钮；`ResizeObserver` 观察 `body` 与右容器作为兜底；另有 800ms 低频 watchdog 只做漏事件恢复（原生动画期间跳过）。只在目标变化时写 CSS 变量。
- 动画参数从 `#douyin-right-container` 的 computed `transitionDuration` / `transitionTimingFunction` 读取（当前官方为 `0.2s ease`），仅在前后都能找到原生按钮且目标改变时把 `--dwd-float-duration` 设为该时长；首次对齐、无原生按钮、窗口 resize 使用 `0s` 直接吸附。按钮/面板 CSS 的 `transition` 必须包含 `right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease)`；实测模拟目标 16→372px 时按钮在约 200ms 内产生 59 个连续位置而非跳格，终点中心与原生一致。
- **私信打开/关闭丝滑的关键**：官方抽屉动画实际是 `ASIDE` 的 `width` + 外层 `DIV` 的 `transform`（0.2s ease），不是右容器 padding；`onTransition` 必须接受 `ASIDE`/`aside` 后代，ResizeObserver 也要观察所有 `aside`。之前只监听右容器/切换按钮，导致只能等 800ms watchdog，表现就是“已经切完还留在原地”。实测修复后点击私信：首帧 api.right 已更新、按钮立刻起步，约 190ms 与视频宽度过渡同时到位。
- **分享视频弹层（私信里打开的视频）与抖音原生窗口/网页全屏**：两者都由 `.modalPlayer` 承载，统一优先用 `findModalBar()` 检测可见的 `.modalPlayer`（>200×150 且裁切比≥0.25，选裁切率最高且最接近视口中心者），一旦命中就 `placement:'modal'`，**优先级高于 `.xgplayer-playswitch`**（底层 feed 的切换按钮可能仍 computed 可见，但已被弹层遮挡；`.filter-bg` 装饰副本也必须排除）。切换视频时 slide 从 y=±997 滑入滑出，`lastModalBar` 缓存保证：当前 slide 未稳定（top 偏离>12、裁切<0.85、无 modal 候选）时沿用上一套坐标，避免五个按钮掉回右下角或跟着 slide 上下漂移。`app.set` 里 AB 同时清状态停表。
- **弹层按钮位置（空位方案，禁止改原生 margin）**：不再给 `.xg-right-grid` 加 margin；AB/画中画/齿轮/表情 `display:none`，只保留 32×32 透明无底圆的无边框全屏与下载（`dwd-placement-modal` 下 CSS `!important` 覆写）。`findModalBar()` 遍历 active modal 的 `.xg-left-grid` 可见子元素，取弹幕区最右缘 `contentRight`（实测 `.danmakuContainer` 右缘 835），原生 `.xg-right-grid` 左缘为 `rect.left`（实测 1315）；空位 `[contentRight+8, rect.left-8]` 宽 472px，两个 32px 按钮 + 8px 间距总宽 72px，右对齐紧贴原生右组：`start = gapEnd - 72`（gapEnd=rect.left-8），下载在 `start..start+32`、无边框全屏在 `start+40..start+72`，y=`vh-38`（958）对齐原生图标行。换算 `fsRight = vw-(fsLeft+32)`、`dlRight = vw-(dlLeft+32)`。若空位不足 80px 才回退到原生栏上方 40px（不挤占原生）。实测全宽弹层：下载 x1235..1267、无边框全屏 x1275..1307，两者右缘距原右组左缘 1315 为 8px；原生右组仍为 x1315.5..1691.3、margin-right 16px 未动。切换视频时需保持同一坐标，不能因为新 slide 的弹幕区短暂未挂载就按 `leftGrid.left` 重新右对齐（无可见左内容时沿用 lastModalBar）。
- 防闪现：在捕获 `pointerdown` 时若目标在 `aside/[data-e2e="im-dialog"]` 内，先给 root 加 `dwd-opening-modal`（CSS 隐藏全部自有按钮并隐藏 emoji host），并立即 `scheduleSync()`；弹层被识别后同步逻辑自动移除该类并显示两个底栏按钮，最长 500ms 后兜底移除。
- 弹层自动隐藏：`dwd-modal-ui-active` 由自有 **3s** 空闲计时器管理（`showModalUi`/`hideModalUi`）：进入 modal、`pointermove`（90ms 节流）、`pointerdown`、`keydown` 显示并重置计时，超时淡出；`dwd-modal-hover` 在指针悬停于两个按钮时保持可见。CSS 仅在 `html.dwd-placement-modal.dwd-modal-ui-active` 或 `.dwd-modal-hover` 下让 fs/dl `opacity:.9/1; pointer-events:auto`，否则 opacity0 且不可点；过渡显式覆写为与原生 `.xgplayer-controls` 一致的 `opacity .5s ease, visibility .5s ease`（原生实测 `transition: opacity 0.5s, visibility 0.5s`）。离开 modal 时清除计时与 hover 类。上下切换视频额外在 keydown 后 80/260ms 各重算一次；旧 slide 暂留 `.modalPlayer` 时 `players.length>0` 沿用 lastModalBar，只有 `.modalPlayer` 全部移除才退出 modal。
- 下载子菜单适配：`modalBar.actionLeft` 取 active modal 内可见的 `video-player-digg`/`feed-comment-icon`/`video-player-collect`/`video-player-share`/`video-avatar` 最小 left（无可见时回退 `playerRect.right-77`）。弹层模式把 `--dwd-panel-dl-right` 设为 `vw-(actionLeft-12)`，使 250px 的「选择下载内容」面板停到原生互动列左侧 12px（实测原互动列 left 1147，面板 x882.9..1132.9，间距14px）；其内部设置面板继续用 `right:calc(var(--dwd-panel-dl-right)+266px)` 排在更左侧，不遮挡原生互动按钮。
- 其他唤醒：捕获阶段 `play`/`pause`/`loadedmetadata` 与 `pointerdown`（40/180ms 两次）用于弹层打开、关闭后尽快重算；不要恢复持续 rAF。
- **不要在任何按钮上写死 `right:16px/17px`**：齿轮、全屏、下载、表情（21 号 Shadow DOM 内 `.fab` 也继承 CSS 变量）、AB、画中画都必须使用 `var(--dwd-float-right, 16px)`（32px 的齿轮/表情为 `calc(... + 1px)` 保持中心对齐）。
- 面板通过 `api.panelRight` / `panelAbRight` / `panelDlRight` 自动放在按钮列左侧或右侧（有空间的一侧，优先左侧，10px 间距），CSS 使用 `var(--dwd-panel-right)`、`var(--dwd-panel-ab-right)`、`var(--dwd-panel-dl-right)`；下载二级设置用 `calc(var(--dwd-panel-dl-right, 16px) + 266px)`，别改回固定 `right:58px/16px/282px`。
- 显隐热区也必须跟随：`00`、`22`、`21`、`23` 的 mousemove 用 `__DWD_FLOAT_LAYOUT__.isInZone(clientX, clientY)`（按钮列左右各外扩 60px、底部 352px，覆盖顶部 294px 的画中画按钮），否则按钮移到原生切换按钮旁边后，鼠标靠近不会淡入。实测：私信浮层打开时原生中心约 1317，按钮列中心 1318；关闭浮层后原生移回 1673，按钮自动跟到 1674；模拟移到 823/623 时按钮同步到 824/624。

### 5.4.3 画中画（实验性，23-pip.user.js）

- 目标与边界：提供类似浏览器原生 PiP 的 OS 级置顶小窗；**不使用 Document Picture-in-Picture 自绘窗**（本机 WebView2 159 实测 `documentPictureInPicture.requestWindow()` 报 `InvalidStateError: Internal error: no window`；且要兼容跨域视频/站点媒体管理复杂度）。播放/暂停等控件由浏览器提供，不自造自定义进度条或窗内按钮；切上一条/下一条由宿主捕获 PiP 窗口滚轮后驱动。B 站网页的 Mini 模式是页内 fixed 自绘小窗，其 Pip 模式才调用原生 video PiP；不要混淆两者。
- 启用与按钮：`23-pip.user.js` 始终加载、默认 `pipEnabled=false`，由「设置 → 增强 → 画中画（实验性）」独立开关控制（不受 10 号增强 `enhReady` 限制；`00-gm-shim.js::savePipPref` 保存并广播 `dwd-pip-settings`）。按钮 `#dwd-pip-btn` 位于悬浮列顶部 `bottom:294px`，34×34、right 用 `--dwd-float-right`；仅 `state.enabled` 时 `display:flex`，`.is-visible` 悬停显现，`html.dwd-placement-modal`/`dwd-opening-modal` 下隐藏。热区底边统一 352px。
- 进入/退出：真实点击事件（`ev.isTrusted`）内同步调用选中的 `video.requestPictureInPicture()`（必须在用户手势里，不能定时自动调用）；先解除抖音 xgplayer 默认设置的 `disablepictureinpicture` 属性/属性值（实测可见 video 带有 `disablepictureinpicture="true"`，直接 request 会失败；置 false 并 removeAttribute 后原生 PiP 可用）。已在 PiP 时点击调用 `document.exitPictureInPicture()`；不支持或错误（NotAllowed/NotSupported/InvalidState）显示轻量 toast，不静默失败。监听捕获阶段 `enterpictureinpicture`/`leavepictureinpicture` 更新按钮状态，并用 `{type:'pipState', payload:true/false}` 通知 Rust 宿主。
- 选视频：`pickVideo()` 遍历所有 `video`，过滤 connected/ended、`readyState<1`、display/visibility/opacity=0、祖先 overflow 裁切后的可见面积<1600 或不足原面积 8% 的候选（`document.hidden` 时改用完整 rect，见下条）。**优先级：`[data-e2e="feed-active-video"]` 候选 > 可见 `.modalPlayer`（多个时选最接近视口中心的） > 其余候选**；池内按可见面积 + 播放中 150k + readyState≥2 20k + active slide 80k 计分，防止小预览/旧播放器因 playing 加分压过暂停中的主视频。只返回元素引用，**不复制 src，不接管站点 MediaSession**。多视频/快速切换时以实际 `document.pictureInPictureElement` 为准。
- 宿主与后台暂停：`05-background-manager.js::pauseForBackground` 跳过 `video === document.pictureInPictureElement`，监听 `leavepictureinpicture` 在仍 hidden 时强制补暂停；Rust `AppState` 新增 `pip_active/minimized` Cell，`handle_web_message("pipState")` 记录状态，`WM_SIZE(SIZE_MINIMIZED)` 时若 `pip_active` 保持 `set_memory_target_low(NORMAL)` 并且暂停脚本跳过 PiP 视频；离开 PiP 且主窗仍最小化时补下 LOW 并暂停剩余视频。恢复/最大化时清 minimized 并恢复 NORMAL。**不要改成无条件暂停所有 video，否则最小化主窗会杀掉 PiP。** `NavigationStarting` 必须把 `pip_active` 复位 false；`23-pip.user.js` boot 也 `notifyHost(false)`，防止 F5/崩溃/导航后残留 true 导致最小化不降载。
- 偏好：`prefs.rs` 新增 `pipEnabled`（默认 false，类型错误独立回退 false，KNOWN_PREF_KEYS 14 项；写入根键含 schemaVersion 共 15 项）。`main.rs` bridge 新增 `__dyGetPrefs` RPC；`00-gm-shim.js::refreshLivePrefs` 在文档加载后拉取宿主最新 Prefs 并广播 `dwd-prefs-refreshed`，23 号监听后 apply，解决 F5 回到启动快照的问题。`16-save-video.js` 订阅刷新事件更新本地/可见面板，打开面板与 `collectSettings` 都基于实时 `window.__DY_PREFS` 合并，保存下载默认项不会重置 `pipEnabled`/`abLoop*`，也不会被旧闭包快照覆盖；`22-ab-loop.user.js` 同样订阅 `dwd-prefs-refreshed`，F5 后异步刷新也能让 A-B 状态与宿主一致。
- 实测基线（隔离数据目录、新构建 exe、WebView2 159，2026-12-18）：默认 `pipEnabled=false`、脚本已挂载但按钮 `display:none`；开关开启即时 `display:flex`；真实鼠标点击 `#dwd-pip-btn` → `document.pictureInPictureElement` 非空、`paused=false`、`currentTime` 推进、按钮 title 变「退出画中画」且 `is-active`；主窗最小化后 `document.visibilityState=hidden` 时 PiP 仍 active、time 从 34.43→37.61s 继续增长，宿主日志 `[pip] active=true`；退出 PiP 且仍最小化后全部 video paused、currentTime 不再增长、宿主 `[pip] active=false`；设置开关关闭即时退出并隐藏按钮，重新开启后 F5 仍保持启用；保存下载默认选项后 `pipEnabled/abLoopEnabled/abLoopAutoJump` 保持 true。未覆盖：不同视频源/DRM、浏览器自身 PiP 窗口 UI 在所有 DPI 的观感、开 10 号增强自动跳转时同时进入 PiP（需后续实测并可能加保护）。
- **PiP 窗口内刷视频（v2.6.0）**：原生 video PiP 窗口属于 Chromium 浏览器进程 UI，页面收不到它的 wheel/pointer 事件，也不能在窗内注入自绘按钮（Document PiP 在 WebView2 159 实测不可用）。做法：① Rust 在 `main()` 创建主窗后调用 `install_pip_wheel_hook()` 安装进程级 `WH_MOUSE_LL`（`pip_mouse_hook`），始终安装、仅在 `PIP_MAIN_HWND != 0`（页面 `pipState=true`）时生效；钩子用 `FindWindowW("Chrome_WidgetWin_1","画中画")`（英文系统回退 `"Picture in picture"`）+ `GetWindowThreadProcessId` + Toolhelp32 进程祖先校验，只接受本应用 WebView2 进程树拥有的 PiP 窗口；再用 `GetWindowRect` 判断滚轮坐标是否落在窗内，650ms 节流后 `PostMessageW(main_hwnd, WM_APP_PIP_WHEEL, dir)`（`dir=1` 向上→prev，`usize::MAX` 向下→next）。`pipState` 消息用 `set_pip_wheel_active()` 开关；`NavigationStarting` 复位为 0。② `WM_APP_PIP_WHEEL` 先检查 `state.pip_active.get()`，再调用 `call_pip_cmd(wv, cmd)`：通过 `ICoreWebView2::CallDevToolsProtocolMethod("Runtime.evaluate", {"expression":"window.__DWD_PIP_CMD__&&window.__DWD_PIP_CMD__('<cmd>')","userGesture":true,"awaitPromise":true})` 执行。**必须带 `userGesture:true`**：普通 `ExecuteScript` 直接调用 `requestPictureInPicture()` 会抛 `NotAllowedError`（实测 `Must be handling a user gesture`）。**安全边界**：不提供 `pipSwitch` 等页面 web 消息触发 `userGesture` 的路径，不接管站点 MediaSession；`__DWD_PIP_CMD__` 用 `Object.defineProperty` 设为不可写不可配置，只接受固定 `next/prev`；仅真实滚轮命中本应用 PiP 窗口且 PiP 活跃时才由宿主授予激活。③ 页面 `23-pip.user.js::switchVideo(dir)`：`state.switching` 单飞 + `lastSwitchAt` 1.5s 冷却（滚轮惯性/重复消息直接忽略）；切换前先检查 `findSwitchArrow(dir)`，精选等无原生切换箭头的页面 toast「当前页面不支持切换视频」并保持当前 PiP 播放；有箭头才退出旧 PiP，点击 `.xgplayer-playswitch` 内 `[data-e2e="video-switch-next-arrow"]`/`prev-arrow`（排除 `.filter-bg`，失败回退合成 ArrowDown/ArrowUp），最多等 6s 轮询 `pickVideo(oldVideo, true)`——**严格模式只接受 `[data-e2e="feed-active-video"]` 新候选或当前可见弹层候选，不把离屏预加载/相邻视频当当前视频**；找到后解除 `disablepictureinpicture`、`await next.play()`、`await next.requestPictureInPicture()`，请求完成后再次校验 token/enabled，成功则 `notifyHost(true)`、renderButton；若 `next.paused` 再 `play()` 一次。`window.__DWD_PIP_CMD__('next'|'prev')` 暴露给宿主。④ 主窗最小化（页面 hidden）时抖音不排版：切换后新活跃视频可能仍停在 `top:991` 且全部 paused。`pickVideo` 在 `document.hidden` 时改用完整 rect 面积但严格模式仍只取 feed-active/弹层池，找到后 `play()` + 进入 PiP 可恢复播放；实测 hidden 下 `next` 成功，PiP 新视频 `paused=false`、currentTime 1.1→6.1s 持续增长。⑤ 切换中关闭开关/禁用：`applySettings(false)` 递增 token、清状态、退出 PiP 并总是 `notifyHost(false)`；`switchVideo` 在 `await requestPictureInPicture()` 后再次校验 token/enabled，失效立即退出并上报 false；`enterpictureinpicture` 在禁用时直接退出，不 notifyHost(true)。⑥ `05-background-manager.js` 的 `pauseForBackground` 与 `leavepictureinpicture` 在 `window.__DWD_PIP_SWITCHING__` 为真时跳过，避免切换瞬间把新视频暂停或触发宿主 `pipState=false`。⑦ 限制：原生 PiP 窗口 UI 在 WebView2 159 只显示 ±10s 与播放/暂停；每次切换会短暂关闭并重建 PiP 窗口（约数百毫秒），不是无缝换源；若目标视频直播/无可用视频/切换被站点拦截会显示 toast 并退出 PiP（v2.6.3 起直播卡先由 PiP 脚本自动跳过，见下条）。实测基线：可见状态下在真实 PiP 窗口上滚轮向下，Rust 日志 `[pip] wheel cmd=next`，PiP 切到新 `currentSrc` 并继续播放；连续两次滚轮均成功切换并重新进入 PiP；隐藏状态下 CDP `userGesture` 的 `next` 切换成功且新 PiP 视频持续播放。
- **画中画切换稳定性与直播协调（v2.6.3，2026-12-19）**：
  - 根因实测：切条时抖音会暂停旧 video 并清空/复用预加载 video，浏览器随旧播放器离开 PiP；曾尝试保留旧 PiP、先对下一条预加载 video `requestPictureInPicture()` 再点原生下一条，目标 video 被站点 `emptied` 后 PiP 仍退出，因此保留“退出→原生切条→重新进入”。Chromium 每次收到新视频自然尺寸会按纵横比重算原生窗口；未固定前连续切换实测窗口从 `363x204@(1323,794)` 变为 `285x507@(1107,493)`、`921x518@(774,483)`，横竖屏混合时宽 285–921px、位置在 x1015–1305 / y493–783 间跳动。
  - 修复：Rust `AppState` 新增 `pip_pin: Cell<Option<PipPin>>`。宿主收到滚轮时先只缓存候选矩形、不启用定时器；页面确认真正开始切条（通过启用/单飞/冷却/箭头检查）后发送 `{type:'pipPin',payload:true}`，`arm_pip_pin()` 优先读当前可见矩形、若确认消息晚于 `exitPictureInPicture()` 则回退候选矩形，并启动 25ms `WM_TIMER`（`until: Instant` 单调时钟，切换期间最长 8s 安全上限）；`enforce_pip_pin()` 发现 Chromium 改写矩形就用 `SetWindowPos(SWP_NOZORDER|SWP_NOACTIVATE)` 恢复。页面进入新 PiP 上报 `pipState=true` 后 `release_pip_pin()` 只再保留 1.2s 布局宽限期；`pipState=false` 或 `NavigationStarting` 立即 `stop_pip_pin()` 并写 `[pip] pin end`；被冷却/无箭头忽略的滚轮不会 arm，非切换期间用户可自由移动/缩放，下一次真正切换以新矩形为准。日志 `[pip] pin start rect=...` / `pin restore seen=[...] -> ... ok=true` / `pin end`。实测 10 次连续宿主滚轮命令覆盖 1048x720、1280x720、720x1280 等，Chromium 曾把窗口改成 `1986,743 426x758`（竖屏）与 `1985,1191 545x306`，宿主均恢复到 `1986,1191 543x306`；可见几何只在 362↔363px 间有 1px 瞬态，最终回到 `1324,794 362x204`；固定窗内竖屏视频正确左右留黑、不变形。
  - 直播协调：`10-frequenk-enhancer.user.js` 的 `mainLoop()`、`handleLiveSkip()` 以及 `VideoController.startSkipCheck()` 的 500ms 重试回调在 `window.__DWD_PIP_SWITCHING__` 为真时直接返回，不仅停新任务，也暂停已排队的 `ArrowDown` 重试。`23-pip.user.js::visibleLiveCard()` 只认 `[data-e2e='feed-live']` 且文本含「进入直播间/直播中/LIVE」、窗口可见时要求实质可见面积≥75%、最小化时只接受停在信息流顶部（top -10..140）的当前卡，并在多个候选中取离顶部最近者；滑入/滑出中的相邻/残留卡不再误判。`switchVideo` 每次 `await wait(120)` 后先复核 token；首次切条时把 `lastLiveActionAt` 初始化为当前时间，最早 700ms 后才允许补点跳过直播（最多 3 次，每次延长等待窗口），主窗最小化时也能继续；超过仍失败才 toast「连续遇到直播，未找到可播放的视频」并退出。桥接 console 转发加入 `[DouyinPip]`，日志含 `switch start dir=...` / `live card detected, skip attempt=N` / `switch ok WxH liveSkips=N` / `switch fail ...`。实测（隔离实例、真实宿主 `WM_APP_PIP_WHEEL`）：切换中注入 650ms 的 `feed-live` 假卡，日志出现 `live card detected, skip attempt=1` → `switch ok ... liveSkips=1`，箭头点击记录恰好两次且 `switching=true`（无 10 号脚本抢点），最终 PiP 与 `feed-active-video` 同一 src 且继续播放；主窗最小化下宿主滚轮 `switch ok` 且 PiP 保持 `paused=false`。**未直接复现真实线上直播卡**：匿名推荐流连续抽样 85 条未遇到 `feed-live`，真实直播路径依赖站点 DOM 是否与 `feed-live`/「进入直播间」一致，后续拿到真实直播样本需复验。
  - 原生控件压暗（问题 3）：本机 WebView2 159 截取原生 PiP 窗口静止帧与悬停帧，悬停出现 `douyin.com`/播放/进度/音量控件时整幅画面明显变暗、上下边最暗；Chromium `VideoOverlayWindowViews` 的 `controls_scrim_view_` 为全窗纯黑 alpha `0x66`（约 40%），另有上下各 160px 渐变（边缘 `0xCD`≈80% 到透明），与控件同步淡入淡出。核对 Chromium 源码：颜色/计时（硬编码 2500ms）无 Feature、命令行 switch、企业策略或网页 API 可改；鼠标移入/移动/键盘/触摸会显示控件，任何送到 PiP 的鼠标事件（含滚轮）都会重置隐藏计时，滚轮本身不会从隐藏态唤出控件。网页 CSS/`xgplayer` 类/脚本都无法关闭；不要再花时间找站点暗化选择器。缓解：`pip_mouse_hook` 只对可见、进程归属本应用且 `WindowFromPoint→GetAncestor(GA_ROOT)` 命中该 PiP 窗口的滚轮返回 `LRESULT(1)` 吞掉，不再 `CallNextHookEx`，防止连续滚动不断续期；鼠标进入/移动造成的首次控件显示与约 2.5 秒压暗仍属原生行为，停止操作后自动淡出。若要彻底自定义观感需自建非原生置顶窗口或实测 Document PiP（WebView2 159 先前实测不可用），当前未做。
  - 验证：`cargo test` 36 项通过、`cargo build --release` 成功；修改的两个用户脚本 `node --check` 通过；运行期证据见上（均为隔离数据目录与临时复制包，不触碰已安装实例数据）。

- **竖屏 PiP 自适应（v2.6.4，2026-12-19）**：
  - 目标：竖屏视频自动使用 9:16 原生 PiP 竖屏小窗，横竖切换恢复各自布局；不再沿用 v2.6.3「所有方向都固定成同一横屏矩形」。W3C 只给 `PictureInPictureWindow` 只读 `width/height`，Chromium `VideoOverlayWindowViews::UpdateNaturalSize()` 按视频自然尺寸重排原生窗，网页 CSS 不能控制；因此只在 Rust 宿主窗口层做方向适配。
  - 页面协议：`23-pip.user.js::notifyOrientation(video)` 读取 `videoWidth/videoHeight`，仅当两者 >0 且高>宽为竖屏，发送 `{type:'pipOrientation',payload:{portrait,width,height}}`。调用点：`switchVideo` 找到新视频并 `play()` 后、`requestPictureInPicture()` 前；`togglePip` 手动请求前；捕获阶段 `enterpictureinpicture` 中 `notifyHost(true)` 前兜底元数据晚到。宿主 `handle_web_message("pipOrientation")` 更新方向，未知/缺字段回退 `false`。
  - 状态与策略：`AppState` 新增 `pip_portrait: Cell<bool>`（初值 false）与 `pip_layout_landscape/pip_layout_portrait: Cell<Option<PipRect>>`；`PipPin { rect, until, adopt_native, pending_seen }`。`pip_portrait` 只由进入/激活时上报的视频自然尺寸更新；`arm_pip_pin` 按这个已确认方向归档当前可见旧窗的实际矩形（含手动移动/缩放），不再用窗口宽高猜方向，避免竖屏视频被用户拉宽后污染横屏记忆。同方向切换保持当前矩形；方向变化且该方向有记忆则立即切到记忆矩形。该方向从未见过时进入 `adopt_native`：暂不恢复旧方向，等可见 PiP 窗方向与新方向一致、连续两个 25ms tick 读到同一个原生矩形后采纳；竖屏走 `fit_portrait_9_16()`，横屏原样采纳。`pipState=true` 仍只保留 1.2s 宽限期后 `pin end`。手动进入（无切条 pin）由 `manual_pip_layout()` 优先沿用该方向已记住布局；首次才采纳原生矩形并记住，竖屏先拟合；原生与目标不同则安装 1.2s pin 恢复。`pipState=false`/导航仍停止 pin。日志：`[pip] layout portrait=true adopt-native`、`native=... target=...`、`portrait=false target=...`、`restore native=... target=...`、`normalize native=... target=...`、`rect=...`。
  - 尺寸与踩坑（依据 Chromium 源码 + 本机实测）：Chromium 用纵横比而非固定 720/1280 像素；生产最小窗 284×160 DIP，150% DPI 即至少 426×240 物理像素，原生竖屏实测还会受最小宽度约束。旧思路把横屏 542×305 简单转置成 305×542，或把原生竖屏缩成更窄的 9:16，会低于最小宽度：实测旧稿对原生 `426x625` 目标 `352x625`，1.2s 宽限期内出现 37 次 `pin restore seen=[2176,871 426x625] -> ...352x625`，pin 结束 Chromium 立刻弹回，**不要恢复缩窄方案**。现策略不缩小 Chromium 原生宽高：若原生比 9:16 宽（如 3:4 的 `426x664`），保持宽、高度取 `max(原生高, round(宽×16/9))` 并向上扩展，右下角不变（`426x757`）；原生已是 9:16（误差 ≤0.01）原样保留。横屏非 16:9 源仍按原策略保持横屏矩形。3:4 等非 9:16 竖屏放进 9:16 窗仍会有上下边带，这是按需求统一 9:16 的结果，不是横屏窗那种左右大黑边。
  - 验证（最新源码 `cargo test` 40 项通过、`cargo build --release` 成功、`node --check 23-pip.user.js` 通过）：隔离 lab 仅将临时 exe 的单实例互斥名 `..._V2` 改成 `..._X2` 以便与用户正在运行的实例并存，产品源码/正式构建不含此改动；其余用真实 WebView2 + `WM_APP_PIP_WHEEL`，150% DPI 物理像素由 Rust 日志给出。最新构建手动进入横屏记 `layout portrait=false rect=2070,1191 458x305`；退出后再次手动进入 `restore native=2069,1190 459x306 target=2070,1191 458x305`，pin 结束后保持。连续宿主滚轮切到竖屏 `720x1280`：`pin start rect=2070,1191 458x305` → `layout portrait=true adopt-native` → `switch ok 720x1280` → `layout portrait=true native=2070,743 426x758 target=2070,743 426x758`，无 `pin restore`；之后 10s、约 318 次 25ms 采样始终为逻辑 `1380,495 284x505`（×1.5≈物理 `2070,743 426x758`），无回弹/漂移。再滚下一条到横屏 `1280x720`：`pin start rect=2070,743 426x758` → `layout portrait=false target=2070,1191 458x305` → 仅 1 次 `pin restore seen=[1193,743 1349x759] -> 2070,1191 458x305 ok=true`，2.6s 采样稳定逻辑 `1380,794 305x203`。前一版相同切换逻辑还实测 `576x1024`、`540x960` 原生竖屏稳定 9:16，以及从手动竖屏切到另一竖屏 `720x1280` 保持该方向布局；旧稿实测原生 `720x960` 提议约 `428x570`，被既有 9:16 记忆目标 `429x762` 一次恢复后未再出现恢复日志，随后该短视频自然结束退出。截取静止窗确认 `426x757` 满幅竖屏画面、无左右黑边；原生控件出现时仍有 Chromium 自带压暗。**已知边界（未直接端到端覆盖）**：首条即手动进入 3:4 竖屏触发 `normalize` 分支（仅几何/策略单测与上述已归一目标的实际 pin 恢复佐证）；仅首次采纳/`adopt_native` 以当前原生实测宽高为下限，已记住的物理像素跨 DPI 或换显示器恢复时不重验，可能被 Chromium 夹回或落到旧屏位置，未逐一实测；手动移动/缩放后的布局在下次真正切条开始时归档，若调整后直接退出并再次手动进入，可能沿用退出前已记住的布局（正常横竖切换路径不受影响）。

### 5.5 下载与增强脚本

- 下载先解析当前作品上下文，来源优先级和冲突拒绝逻辑在 `16-save-video.js` 的 `resolveCurrent()`；不要以 DOM 残留或“最新视频”猜测。
- Rust 端负责真正网络请求、文件名安全、类型支持、并发顺序、失败清理。第三方解析 API 会收到作品链接，这是明示的隐私边界。
- 增强脚本由 `10-frequenk-enhancer.user.js` 提供控制接口 `window.__DY_ENHANCER__`（`available/getState/setToggle/setAutoClean/openDialog`）。齿轮面板只是控制它；不要复制一套开关状态绕过它。
- 默认禁用列表在 `prefs.rs::DEFAULT_DISABLED_SCRIPTS`：10/17/21。用户启用全部后 `disabled_scripts` 是空数组。
- `AI 喜好` 自动判断关闭，见 §3；恢复前不要改文档宣称已启用。

### 5.6 签名更新与发布

- 更新源固定 GitHub `KaitoEcho/douyin-web-desktop`。客户端内嵌 Ed25519 公钥；发布用离线私钥签名 `Douyin-Web-Desktop-Portable.zip`，生成 `.sig`。
- `.sig` 是 ZIP 原始字节的签名：验证发布者与完整性，不加密、不包含代码。普通用户手动装只需 ZIP；自动更新要求 Release 同时有 zip 与 `.sig`，客户端自己下载两者。
- 更新流程：查询 latest → 下载/复用缓存 → 校验大小/SHA256 → 验签 → 解压到 `.dwd-update/stage` → helper 等旧进程退出 → 备份并替换（exe 最后）→ 新程序启动并创建 WebView2 后确认；失败走回滚。
- 下载重试（v2.6.1）：`download_with_retry_opts(url, expected_size, timeout_secs, attempts, base_delay_ms)` 统一重试；更新包 `download_with_retry` 为 3 次、120 秒超时、600ms 起指数退避；`.sig` 用 `download_signature` 4 次、30 秒超时、800ms 起指数退避。此前 `.sig` 只尝试一次 20 秒，网络连接超时会直接报“下载更新签名失败”。重试只处理下载阶段，SHA256 与 Ed25519 验签保持不变，校验失败仍取消更新。后台预取与 `prepare_update` 都走相同函数。
- 失败残留清理（v2.6.2）：下载/校验阶段失败后 `prepare_update` 会 `cleanup_dir(&dir)`，但 Windows 下偶尔留下空 `.dwd-update`；旧逻辑看到目录存在就报“检测到未完成的更新，请重启程序后再试”，导致重试永远失败。现在若 `.dwd-update` 存在但 `state.json` 不存在，自动清理后继续；存在 `state.json` 的未完成事务仍按恢复流程处理，不误删 backup/stage。`recover_on_startup` 对无状态文件的残留目录也清理。
- 旧版用户引导：v2.6.1 及更早的旧二进制无法通过服务端改写其本地错误提示，但旧客户端检查更新时会显示 GitHub latest Release 正文。`scripts/release.ps1` 现在强制在每条 Release 说明最前面加入 `$ManualUpdateNotice`（旧版残留 `.dwd-update` 的手动处理步骤），README 同步有排查条目；v2.6.2 Release 正文已补该提示。维护时不要删除此段；脚本必须保持 UTF-8 BOM。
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
| 仅拖出 exe / 压缩包内双击 | 抖音页面能正常加载，但右下角按钮全消失、所有脚本不生效 | 悬浮按钮和增强都来自外部 `app/userscripts`；缺目录时原先静默得到空脚本集。现在启动检查失败会写 `[userscripts] FAIL ...` 并弹窗，确认后退出；不要改回静默继续 |
| PowerShell 5.1 编码 | build-portable 生成的包内使用说明文件名乱码 | v2.6.3 起脚本保存为 UTF-8 BOM，zip 用 `ZipArchive` 写正斜杠 UTF-8 条目；发版前必须检查 zip 内文件名与条目分隔符，禁止覆盖已发布资产 |
| 第三方解析接口失效 | 下载失败/不识别 | 明确提示，允许在下载设置换接口；不要把失败伪装成成功 |
| 返回整页重载 | 丢推荐流状态 | 已移除旧返回按钮；等有真正 SPA 路由或状态恢复再提供 |

## 7. 测试、构建与验收

### 基础门禁

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\dwd-target"   # 本机工作区 target 的 exe 曾出现 os error 5，可重定向
cargo test --manifest-path src-launcher\Cargo.toml
node --check app\userscripts\00-gm-shim.js
node --check app\userscripts\22-ab-loop.user.js
node --check app\userscripts\10-frequenk-enhancer.user.js
node --check app\userscripts\16-save-video.js
```

当前基线：36 个 Rust 测试通过（v2.6.3 本地工作树）。脚本没有传统单测，必须做真实页面验收。

### 改动对应的最低实测

| 改了 | 至少验证 |
|---|---|
| 设置 UI／脚本 | 真实 WebView 加载后逐页截图：常规/增强/更新/账号无溢出；开关、配置、保存、失败提示仍工作 |
| 增强页状态 | 启用 10 号时 8 行可用；隔离配置禁用 10 号重启后仍显示 8 行，开关/配置/底部工具全部 disabled、置灰、`aria-disabled`，提示先启用并重启 |
| A-B 循环 | A=0 可用；A/B 设置后播放到 B 自动回 A；暂停不跳、恢复播放继续循环；清除标记生效；切换视频/关闭面板符合预期 |
| A-B 设置 | 增强页 A-B 行可独立于 10 号开关；关闭后按钮消失且循环清理；`abLoopAutoJump` 关闭时 set 后不主动跳、开启时立即跳 A；旧偏好缺字段默认 true |
| 快捷键／全屏 | 右下角按钮点击进入/退出；默认 F11；自定义组合录制、保存、跨重启；旧默认被替换；恢复默认；普通窗口和最大化都还原 |
| 标题栏／图标 | 正常模式左上角原图标仍可见、文字隐藏、任务栏原始图标可见；全屏无描边、覆盖任务栏；退出后深色原生标题栏回来 |
| 偏好 | 旧 JSON 可读；新字段缺省不覆盖；显式空数组保留；保存一个字段不重置其他字段；损坏文件不覆盖 |
| 启动脚本检查 | `cargo test` 覆盖缺失/空目录/不可读/仅非脚本/计数；真实 release exe：完整解压正常启动且日志 `readable/enabled` 正确、按钮挂载；仅 exe 或空脚本目录时弹窗文案正确、日志 `FAIL`、确认后进程退出且不创建窗口 |
| 画中画 | 默认关闭；增强页独立开关即时显示/隐藏按钮；真实点击进入原生 PiP；主窗最小化后 PiP 视频 currentTime 仍增长；退出 PiP 且仍隐藏时暂停并降载；F5/重开保持 `pipEnabled`；保存下载默认项不重置 `pipEnabled`/`abLoop*` |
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

## 9.1 本地重构与优化记录（v2.7.0）

- **Rust 宿主 HTTP 与依赖收敛**：移除 `ureq`、`webpki-roots 0.26`、`Win32_System_Diagnostics_ToolHelp`；`sha2` 统一到 `0.10`（复用 `ed25519-dalek` 依赖树），消除 `sha2/digest/block-buffer/crypto-common/cpufeatures` 双份编译。`downloader.rs` 暴露共享 `shared_runtime()` 与 `shared_http_client()`，供 `parse_once`、`updater.rs`、`main.rs::execute_http` 复用。Release 体积从 README 记录的约 3.48 MB 降至 3.23 MB（3,385,856 字节）。
- **PiP 滚轮钩子重构**：改用 `ICoreWebView2::BrowserProcessId()` 缓存 PID 做 O(1) 校验，移除钩子内 `CreateToolhelp32Snapshot` 全进程枚举；钩子改为仅在 `pipState=true` 时安装、`pipState=false`/导航/`WM_DESTROY` 卸载；节流时间戳改单调时钟；记忆的 PiP 矩形恢复时增加 `clamp_to_nearest_monitor` 防止跨屏/DPI 失踪；忽略 `0x0` 视频尺寸上报。
- **稳定性加固**：接入 `add_ProcessFailed`（渲染进程退出带 30 秒冷却自动 `Reload`，浏览器进程退出弹窗提示）；单实例互斥量改为 `InstanceGuard` RAII 释放并仅在 `IsIconic` 时 `SW_RESTORE`；`prefs.rs` 写入增加 `sync_all` 与 3 次 rename 短重试；`setPrefs` 缺失 `parseApi` 时保留旧值；`updater.rs` 统一大小写不敏感比较 `DouyinLaunch.exe`，状态文件损坏且无备份时清理残留目录。
- **用户脚本修复与补齐**：
  - `00-gm-shim.js`：修复 `findNativeSwitchRect` 多候选分支返回 `rect` 而非 `{el, rect}` 导致 `hit.el` 丢失的 bug；`findModalBar` 改为相对 `rect.top/bottom` 动态判断左侧弹幕内容；`aside` `ResizeObserver` 用 `WeakSet` 去重；`GM_xmlhttpRequest` 补 `ontimeout`、`AbortController` 与安全 `atob`；齿轮按钮补键盘可访问性；移除死函数 `activePlayingVideo`；允许 AI 喜好保存空内容。
  - `10-frequenk-enhancer.user.js`：`checkAd`/`checkBlockedAccount` 增加单视频去重；`onlyResolution` 等选项挂载后再判断，菜单已挂载但没有目标档位时只跳过一次，不再无限等待；`showKeywordDialog` 补空值守卫；`loadAiProviders` 与 `LiveEnhancer` 配置读取补 `JSON.parse` 容错；`liveSkipSignature` 优先 `textContent` 避免强制回流；直播文案扫描收敛到可见 `feed-live` 卡内部；`startSkipCheck` 在 `document.hidden` 时暂停；`UIFactory.createDialog` 退出时清理 `document` 点击监听；`LiveEnhancer` 净化面板补空值保护；`postChat` 校验 HTTP 状态码范围；`saveAiPreference` 复用 `validateProvider` 并允许空偏好文案；统一 `maxSeconds` 默认值为 10。
  - `11-akface-fullscreen.user.js`：修复 `[4K|...]` 字符类正则与大小写排序错误、重复 `mousemove` 绑定、重复 CSS。
  - `16-save-video.js`：新增「截取当前画面（复制 PNG）」（失败或剪贴板受限时回退下载或诚实提示 CORS/DRM 错误），下载按钮补键盘可访问性。
  - `21-emoji-manager.js`：修正打开管理界面时 Host `z-index` 被其他悬浮控件压住的问题并接入 `dwd-popup-open` 互斥；补齐下载/加载/删除并发互斥与 `lbDelete` 禁用；关闭及回收卡片时释放 `img.src` 并清理已删除项的 `fileCache`；静态图转 GIF 也遵守 `GIF_MAX_SIDE` 并使用 `gif.bytesView()`；避免 `dragTick`/`updateDragSelection` 同帧双读 rect；避免重复绑定全局监听与 `ResizeObserver` 泄漏；有 `__dyHttp` 时跳过重复 `gmFetchBlob` 调用。
- **未做与待实测**：以上改动已通过 `cargo test` 41/41、`cargo build --release`、`node --check` 10/10 与 `node --test scripts/rnd-tests/userscript-all.test.mjs` 26/26；尚未做真实 WebView2 端到端交互/截图/PiP/更新回滚实测，也未提交、未推送、未发版。

## 9.2 架构优化与 P1 功能补全记录（本地工作区，未发版）

基于全仓静态审计、本机 `launcher.log` 启动遥测及开源生态调研（WebView2Feedback、Tauri/wry、Pake、h5player、Douyin Player Toolkit、DouyinDataReview）完成以下改进：

- **Rust 宿主启动、安全与稳定性加固**：
  - `main.rs`：`probe_and_load_userscripts()` 单次读盘并直接把已加载脚本内容传递给后台 `build_init_script()`，消除启动期主线程 + 后台线程双倍同步读盘；修复 `build_init_script` 脚本名原始字符串拼接，改用 `serde_json::to_string` 转义；`WebMessageReceivedEventHandler` 校验 `args.Source()` 来源白名单，阻断非抖音源调用特权 RPC（`http`/`copyLoginCookies`/`setDir`/`setPrefs`/`save`/`startUpdate`）；启用 `SetAreHostObjectsAllowed(false)`；WebView2 环境/控制器初始化失败改为原生 `MessageBoxW` 报错而非静默黑窗；接入 `std::panic::set_hook` 写盘；`WM_SIZE` 从最小化恢复时调用 `SetIsVisible(true)` + `SetBounds` + `NotifyParentWindowPositionChanged` 修复偶发恢复黑屏；补齐 `WM_DPICHANGED` 与 `GPU_PROCESS_EXITED` 表面恢复；`NewWindowRequested` 仅拦截 `http(s)` 不吞 `blob:`/`about:blank`；`startUpdate` 增加 `UPDATE_IN_PROGRESS` 并发锁。
  - `prefs.rs`：新增 `videoFilterEnabled`（默认 `false`）与默认禁用脚本 `25-favorites-archive.user.js`；新增 `merge_prefs_patch()`，支持显式 `null`/空串清空 `saveDir`/`parseApi`/`skippedVersion`/`fullscreenShortcut` 且单字段非法不整包失败；`default_save_dir()` 校验 `D:\` 可读且非只读再回退 `D:\Media\Douyin`。
  - `downloader.rs`：共享 Tokio 运行时增至 4 worker；修复 `download_stream_with_policy` 重试循环上限逻辑；`STEM_LOCK` + 全选中扩展名与 `.part` 碰撞检测修复并发保存同名覆盖；`SaveRequest` 新增可选 `directData`，支持页面被动捕获直连下载，失败（0 文件）自动回退第三方 `parseApi`。
  - `updater.rs`：`DouyinLaunch.exe` 替换增加 6×200ms 重试抵御杀软扫描锁；`background_check_and_prefetch` 复用已拉取的 `ReleaseInfo` 消除双倍 GitHub API 请求。
  - `build.rs` / `scripts/build-portable.ps1`：补齐 `cargo:rerun-if-changed=../app/assets/douyin.ico`；便携包构建改为动态读取 `VERSION` 文件，消除硬编码版本漂移。
- **用户脚本内存泄漏、重排与冲突修复**：
  - `00-gm-shim.js`：`observedNodes` 改用 `WeakSet`，根治长会话滚动后离屏 `.xgplayer` DOM 节点持续泄漏；`findModalBar` 收缩为 `.danmakuContainer` 与直接子节点遍历，消除 `querySelectorAll('*')` 重排；`GM_xmlhttpRequest` 回退分支补齐 `arraybuffer` 与 `responseHeaders`；`GM_setClipboard` 捕获拒绝 Promise；文档起始阶段安装有界 LRU（上限 300）被动网络捕获器 `window.__DWD_AWEME_CACHE__`（仅监听页面自身 `/aweme/v1/web/` 响应 + React Fiber 兜底，不主动发起签名请求）。
  - `16-save-video.js`：接入 `window.__DWD_AWEME_CACHE__` 直连解析，补齐 `snap.bestEl` 引用与 `dwd-popup-open` 浮层互斥。
  - `22-ab-loop.user.js`：`watch()` 改为缓存已绑定视频并按 250ms 节流重探，消除 60fps 全量 `querySelectorAll('video')` + `getBoundingClientRect()` 强制回流。
  - `11-akface-fullscreen.user.js`：10 号增强启用时自动让渡清晰度控制避免抢点，过滤「登录即享/VIP」选项，对 `mousemove` 做 150ms 节流并兼容已加载的 `readyState`。
  - `17-glass-nav.js`：跳过 `live.douyin.com`，无左侧导航路由 15s 后自动断开 `body` `MutationObserver`，并接入 `pushState`/`replaceState` SPA 恢复。
  - `10-frequenk-enhancer.user.js`：`=` 快捷键忽略 `Ctrl`/`Alt`/`Meta` 修饰键，不再与 `Ctrl+=` 缩放冲突。
- **P1 候选功能落地**：
  - `app/userscripts/24-video-filter.user.js`（MIT，默认关闭，设置 → 增强独立开关 `videoFilterEnabled`）：亮度/对比度/饱和度/色相/模糊/缩放/旋转/水平与垂直镜像、一键恢复、无全局快捷键、自动跟随切条与浮层互斥。
  - `app/userscripts/25-favorites-archive.user.js`（MIT，默认禁用脚本，设置 → 常规开启）：严格只读的喜欢/收藏本地 IndexedDB 归档库，被动采集用户浏览的喜欢与收藏接口，提供离线搜索/筛选/排序与 UTF-8 BOM CSV / JSON 导出，零服务端写操作。
- **验证基线（本轮已实测，尚未真实 WebView2 交互验收、未提交/未推送/未发版）**：`cargo test` 43/43 通过、`node --check` 12/12 通过、`node --test scripts/rnd-tests/userscript-all.test.mjs` 29/29 通过、`cargo build --release` 通过。

## 10. 交接完成检查

- [ ] 能说清用户装到的 ZIP 里实际包含什么，以及 `.sig` 为什么存在。
- [ ] 能画出「Rust 宿主 ↔ WebView2 ↔ 注入脚本 → RPC」的调用方向和偏好存储边界。
- [ ] 知道正常模式为什么保留原生标题栏、为什么不能再用透明小图标。
- [ ] 知道 F11／自定义键在页面与原生两处如何保持一致，以及空 `disabled_scripts` 为什么危险。
- [ ] 知道哪些功能默认关闭、AI 自动判断当前关闭、哪些问题根因未定。
- [ ] 能独立运行测试、预检、签名发布，并用旧客户端实际升级验证。
- [ ] 改动完成后同步了 README / CHANGELOG / 本文件；没有把秘密写进仓库、日志或回复。

做到以上这些，就不需要翻我们的聊天记录也能继续维护这个项目。
