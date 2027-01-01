# WebView2 启动、注入与宿主运行时定理

## 启动耗时与脚本生命周期
- **脚本一次性读盘** → 启动时 `probe_and_load_userscripts()` 将 `app/userscripts/*.js` 一次性读入内存 → 修改 JS 后 `F5` 不生效，**必须完全退出并重启 `DouyinLaunch.exe`**。
- **冷启动耗时分布（`DY_STARTUP_TRACE=1`）** → 建窗 + WebView2 Env/Controller + 导航约 `270–390ms`；`NavigationStarting → ContentLoading` 稳定占 **`2.3–2.4s`**（抖音主文档带 `Cache-Control: no-store`，HTML 传输仅 ~23ms，其余为网络/TLS/服务端 TTFB）。
- **暗色启动过渡层** → 背景 `#0F0F10`（`WEBVIEW2_DEFAULT_BACKGROUND_COLOR=FF0F0F10` + `SetDefaultBackgroundColor`）；初始 `ctrl.SetIsVisible(false)` 由主窗 `WM_PAINT` 居中绘图标与文案，`ContentLoading + 120ms` / `DOMContentLoaded` / `NavigationCompleted`（及 `6000ms` 兜底）立即撤销，`WM_DESTROY` 清理定时器。

## T0 / T1 / T2 分层按需注入
- **T0（`AddScriptToExecuteOnDocumentCreated`，后台线程构建）** → 仅 `00-gm-shim.js` + `11-akface-fullscreen.user.js`（纯执行 `~1.4ms`）。
- **T1（`ExecuteScript` 分 3 片、片间 `25ms`）** → 首帧 `<video> loadeddata` 或 `500ms` 定时器（+ 宿主 `NavigationCompleted + 600ms` `WM_DWD_FALLBACK_T1` 兜底）触发：`[16, 22, 23]` → `[10]`（异步 `scriptData.restore()` 初始化，无强 `document-start` 依赖）→ 其余启用脚本。
- **T2（按需）** → `emoji`（`21` 由占位按钮首点触发并经 `__DWD_PENDING_EMOJI_OPEN__` 自动打开）；`im`（`26/27/28` 在 `/chat` 或可见 IM 容器触发）；`live`（`29` 仅在直播间路由触发）。
- **并发防重** → `nav_generation` 丢弃过期导航注入；`injected_groups` 保证单次导航幂等（`NavigationStarting` 与切号时清空）。

## 单实例、安全、多账号与缓存
- **单实例互斥体** → `Local\DouyinWebDesktop_SingleInstance_V2`（RAII `InstanceGuard`），不随 `DY_DATA_DIR` 隔离 → 运行中无法并行起第二实例。
- **安全与崩溃恢复** → `SetAreHostObjectsAllowed(false)`、`SetIsReputationCheckingRequired(false)`；`WebMessageReceived` 校验 `is_douyin_url(source)` 白名单；渲染进程崩溃 `30s` 冷却自动 `Reload()`；GPU 崩溃重设 `SetBounds + NotifyParentWindowPositionChanged()`；最小化恢复重绘防黑屏。
- **多账号 Profile** → `ICoreWebView2Environment10::CreateCoreWebView2ControllerWithOptions` + `SetProfileName` 热重建；默认账号为空名（`Default`，不可删）；可删/新建 Profile 名须满足非空、`<= 48`、非 `default`、无 `..`、仅 `dwd_` 前缀 ASCII 字母/数字/`_`/`-`。
- **500 MB 缓存阈值与白名单** → 仅统计 `EBWebView/Default/{Cache, Code Cache}`，超过 `500 MB` 推送 `cacheAlert` 角标；开启 `autoCleanCacheOver500MB` 时在 WebView2 创建前自动清理。允许清理目录仅限 `Cache`、`Code Cache`、`GPUCache`、`DawnGraphiteCache`、`DawnWebGPUCache`、`Media Cache`、`Service Worker/CacheStorage`、`Service Worker/ScriptCache` 与 `launcher.log.old`；**严禁触碰** `Cookies`、`Local Storage`、`Session Storage`、`IndexedDB`、`Preferences`、`Login Data`、`Web Data`。
- **偏好持久化（flat v1 JSON）** → 原子写（`.tmp` + `sync_all` + 3×25ms `rename`）；`disabled_scripts` 即使为 `[]` 也必须序列化（省略会回退默认禁用）；保留未知字段，损坏 JSON 不覆写原文件。
