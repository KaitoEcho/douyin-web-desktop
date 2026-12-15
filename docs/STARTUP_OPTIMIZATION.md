# 启动速度优化记录（v2.2.1）

目标：缩短「双击快捷方式 → 抖音页面加载完成 → 第一个视频开始播放」的耗时。基线约 4.2~5.4 秒（随抖音主文档网络波动明显）。本文件记录 GitHub 调研、实测拆解、已落地改动与未采用方案，供后续继续优化参考。

## 1. 调研来源

由子 agent「GitHub Startup Researcher」查阅并汇总：

- tauri-apps/wry `src/webview2/mod.rs`（v0.57.x）：`create_environment` 默认浏览器参数、`create_controller` 提前设置 `CoreWebView2ControllerOptions3` 背景色、`add_script_to_execute_on_document_created` 流程。
- microsoft/WebView2Samples 与 MicrosoftDocs/edge-developer 的 `microsoft-edge/webview2/concepts/performance.md`、`webview-features-flags.md`、`browser-features.md`。
- MicrosoftEdge/WebView2Feedback：#850（SmartScreen/购物等外围网络调用拖慢 controller 创建）、#1598（autoplay flag）、#1910/#2555/#5830（controller 创建耗时分布）、#5716（AddScript 完成回调延迟）、#5321（各类 flags 对 Speedometer 无明显变化）等。
- Electron command-line switches 文档与 Chromium 启动参数说明。

结论要点：WebView2 的 environment/controller 创建是生态固定成本；宿主可控收益主要来自「不要在 UI 线程同步读脚本/拼字符串/写日志」「不要注入未使用的重脚本」「少量成熟 flags + 深色默认背景」；不应使用 `--disable-gpu`、后台节流类激进的 flag 或实验性 flags。

## 2. 基线实测拆解（WebView2，已登录测试配置，584 张收藏表情）

通过 `DY_STARTUP_TRACE=1` 在启动路径打点（launcher.log 中 `[trace] +xxxxms ...` 相对进程 main 入口），并用 CDP 轮询页面与首个 video 状态。3 次较早基线：从进程启动到首个视频 `playing` 为 4236 / 4559 / 4572 ms；后续测试时抖音主文档响应变慢（responseStart 从约 0.45s 变为 0.7~1.6s），总耗时升到 5000~5400 ms，证明网络波动是最大噪声源。

| 阶段 | 实测 | 说明 |
|---|---|---|
| main → 窗口创建并显示 | +2~3ms → +28~36ms | 读取目录/偏好与 boot 日志约 3ms，CreateWindow + ShowWindow 约 26ms |
| environment 回调 | +35~44ms | `CreateCoreWebView2EnvironmentWithOptions` 回调很快 |
| controller 就绪 | +227~360ms | 相对 controller 请求约 184~320ms，WebView2 浏览器/渲染进程启动固定成本 |
| controller ready → init 脚本构建完 → AddScript/Navigate | +234~333ms（构建占 5~98ms）；Navigate +242~336ms | 旧实现同步读取 12 个脚本文件、拼 58 万字节并写日志，冷盘/杀软环境可达约 100ms |
| NavigationStarting → ContentLoading | +257~361ms → +674~957ms | 页面主文档网络：responseStart 0.44~0.7s（慢时 1.6s） |
| 主文档 responseEnd / DOMContentLoaded | page 时间约 1.9~2.8s | 抖音 HTML 带 `Cache-Control: no-store`，无法靠缓存消除；波动最大 |
| DOMContentLoaded → 首个 video 元素 | 约 1.1~1.8s（典型 1.1~1.3s） | 抖音自身 JS 长任务，PerformanceObserver 实测累计约 0.9~1.2s |
| 首个 video 元素 → playing | 约 1.0~1.7s | 视频流缓冲与网络 |
| 用户脚本执行 | 旧版早批 8.6ms + 晚批 7.4ms | 移除 Vue 后早批 2.8ms，晚批约 9.4ms |

微基准（同一已优化构建）：A/B 禁用 240 KB 的 `10-frequenk-enhancer.user.js` 或 28 KB 的 `15-akface-download.user.js` 后，页面长任务累计仍在约 900~1200ms，DOMContentLoaded→首个 video 仍约 1.1s，未观察到收益；因此保留这些功能脚本，不做延迟/删减。

## 3. 已落地改动（v2.2.1）

1. **后台预读并构建 init 脚本**（`src-launcher/src/main.rs`）：
   - `main` 解析目录与偏好后立即 `std::thread::spawn` 执行 `build_init_script`，与 WebView2 环境/controller 创建重叠；controller 回调中 `JoinHandle::join` 取结果。
   - 实测 controller ready +227ms → 等待预读 +228ms → init 脚本就绪 +228ms（旧版同一时刻 +328ms），Navigate 从 +331ms 提前到 +231ms，确定性减少约 100ms。
2. **移除未使用的 `00-vue.min.js`**：
   - 该文件实际是 Vue.js v2.7.16 完整构建（107,689 字节），全部内置脚本检索 `Vue` 为零引用（12/13 脚本并未打包）。v2.2.1 直接删除该文件。
   - document-start 注入体积 583,882 → 474,143 字节（-18.6%，production 关闭 trace 时）；早批脚本执行时间 8.6ms → 2.8ms。
3. **窗口与 WebView2 首帧细节**：
   - 窗口 style 增加 `WS_CLIPCHILDREN`，避免父窗口重绘覆盖子 WebView。
   - 设置 `WEBVIEW2_DEFAULT_BACKGROUND_COLOR=FF0F0F10`（与窗口深色背景 `#0F0F10` 一致），并通过 `ICoreWebView2Controller2::SetDefaultBackgroundColor` 设置同色，消除白闪（不影响加载速度，但减少白屏观感）。
4. **浏览器参数与信誉检查**：
   - 采用 wry 同类参数：`--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --no-first-run --no-default-browser-check`，保留原有 `--disable-background-networking`。
   - 在 `Navigate` 前通过 `ICoreWebView2Settings8::SetIsReputationCheckingRequired(false)` 关闭 SmartScreen 信誉查询，减少启动期外围网络等待。
5. **启动追踪开关**：`DY_STARTUP_TRACE=1` 启用 `[trace]` 宿主分阶段日志与 `[trace-js]` 脚本执行/长任务日志（含 `add_DOMContentLoaded`、`NavigationStarting/ContentLoading/NavigationCompleted` 事件回调），默认关闭，对正式运行无日志负担；仍保留 `DY_REMOTE_DEBUG_PORT` 供自动化测试使用。

优化后单次 trace 示例（抖音主文档较慢的一次，responseStart 710ms / responseEnd 2760ms）：controller ready +227ms → init ready +228ms → AddScript +231ms → Navigate +231ms → NavigationStarting +242ms → DOMContentLoaded +3041ms → 首个 video playing（进程内）约 4998ms；其中脚本仅早批 2.8ms + 晚批 9.4ms。宿主可确定收回约 100ms，其余主要取决于抖音网络与页面自身 JS/视频缓冲。

## 4. 未采用的方案与原因

- **延迟注入 late 脚本/10-frequenk/15-sniffer**：实测晚批总执行 7.4~9.4ms，早批 2.8~8.6ms；A/B 禁用 10 或 15 后长任务累计与首视频时间无明显改善，延迟注入还会影响跳过直播/广告与视频嗅探，收益不抵风险，未采用。
- **autoplay flag、后台节流 flag、禁 GPU、遮挡计算 flag**：测试被网络波动淹没，且官方文档/wry 不建议正式版使用节流或禁 GPU；未加入。
- **等待 AddScript 完成再 Navigate**：实测 `NavigationStarting` 与 `AddScriptToExecuteOnDocumentCreated completed` 几乎同时（甚至先于完成回调出现），改为等待可能增加延迟，保持现有顺序。
- **实验性 `msWebView2CancelInitialNavigation` 等 flags**：官方标注实验性、随 Runtime 版本变化，正式版不启用。
- **常驻托盘/预热 WebView2、提高进程优先级、WebResourceRequested 缓存主文档**：复杂度或资源代价大，且可能与单实例/便携目录语义冲突，未采用。

## 5. 验证

- `cargo build --release` 成功；最终便携包 exe 文件版本 2.2.1，dist 内用户脚本 10 个（已无 Vue）。
- 便携包副本冷启动冒烟：日志 `boot v2.2.1`，注入列表含 `21-emoji-manager.js`，表情包管理透明图转 PNG/GIF、回退下载、长按拖出、单张自动转 PNG 全部通过，无 window error / console error。
- `scripts/build-portable.ps1` 重新生成 `releases/PACKAGE_SHA256.txt` 与 `dist/Douyin-Web-Desktop-Portable.zip`，校验 0 不一致。
