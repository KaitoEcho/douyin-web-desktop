# Douyin Web Desktop

把抖音网页版（www.douyin.com）封装成 Windows 桌面窗口：**Rust + WebView2，约 2 MB 单文件 exe，解压双击即用**。当前正式版 **v2.2.1**，正式内置表情包管理 v2.2。

不是抖音官方客户端，不修改抖音服务端，仅做本机浏览器外壳与用户脚本增强。

---

## 下载

**[⬇ Douyin-Web-Desktop-Portable.zip](https://github.com/yloong0116-png/douyin-web-desktop/releases/latest)**（约 1.2 MB，最新正式版 v2.2.1）

解压 → 双击 `DouyinLaunch.exe` → 扫码登录。

**依赖**：系统自带的 Microsoft Edge WebView2 Runtime。Win11 自带；Win10 若提示缺失，装一次 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) 即可。

**注意**：2.x 改用 WebView2 内核，从 1.x 升级需重新扫码登录一次；从 2.0 升级到 2.2 保留登录态与配置。

## 功能

- **下载面板**：六类资源（视频/图文、原声、封面、音乐封面、头像、文案），跨页面锁定当前作品——详情页、主页浮层、搜索页、关注页、朋友页都能认；认不出来就明确拒绝，不会下成别的作品
- **播放增强**：跳过直播、去广告、自动最高画质、倍速与画质解锁、播放统计
- **导航精简**：只留 精选 / 推荐 / 关注 / 朋友 / 我的 / 直播，隐藏 AI抖音 / 放映厅 / 短剧 / 小游戏
- **表情包管理 v2.2（正式内置）**：
  - 顶部搜索框左侧「表情管理」按钮，可按住拖动并记住位置，不遮挡抖音原生按钮
  - 虚拟网格流畅滚动，近 600 张收藏表情只挂载约 100 个卡片节点；右上角圆圈勾选、左键拖选、拖到边缘自动滚动选中、全选 / 反选 / 搜索 / 指定序号与 ID 选中
  - 批量删除：逐张请求并显示进度，可停止；删除后重新分页拉取服务端列表逐张核对，不轻信接口回执
  - 大图预览：左右箭头或键盘 ←/→ 切换、复制 ID、单张删除
  - 下载到本地：默认「自动 (PNG/GIF)」，静态表情转无损 PNG、动图转 GIF；可选 WebP 原图 / PNG / JPG / GIF；单张另存为、多张选文件夹、Ctrl/Cmd+S；文件名 `douyin_emoji_<表情ID>.<扩展名>`
  - 长按拖出：卡片上按住左键约 0.32 秒抬起，可拖到桌面、文件夹、聊天窗口；按下已勾选卡片拖出全部已选（按列表顺序、最多 50 张），否则只拖该张；按住 Alt 立即进入可拖状态；选中 1~24 张后台预取
  - 静态图转 PNG/JPG 用 canvas；动图转 GIF 用浏览器 ImageDecoder 逐帧解码 + 内置 gifenc 1.0.3（MIT），保留透明与帧时长
- **悬浮控制**：右下角 ⬇ 下载入口；正下方齿轮为脚本菜单（鼠标靠近右下角才显现，含问题反馈、视频嗅探、并发下载数设置）
- **后台暂停**：窗口最小化或隐藏时暂停正在播放的视频，恢复后等待手动继续
- **快捷键**：F5 刷新当前页面；`=` 开关自动跳过直播
- **单实例**：重复双击不会打开第二个窗口
- **左上角返回箭头已移除**：早期返回按钮会触发整页重载并丢失推荐流状态，源码与便携包已不再包含它和 `nav.js`，详见「已知问题与限制」

## 启动性能优化（v2.2.1）

v2.2.1 针对「双击到首个视频播放」做了实测拆解与优化（WebView2 已登录配置，584 张收藏表情）：

- **后台预读用户脚本**：`main` 启动后立即在后台线程读取并拼接全部用户脚本，与 WebView2 environment/controller 创建并行。实测 controller 就绪到 init 脚本就绪由约 98ms 降到约 1ms，Navigate 调用提前约 100ms。
- **移除未使用的 Vue 运行时**：`00-vue.min.js` 实际是 Vue 2.7.16（107,689 字节），全部内置脚本对它零引用。移除后 document-start 注入从 583,882 字节降到 474,143 字节（-18.6%），早批脚本执行时间 8.6ms → 2.8ms。
- **首帧与启动参数**：窗口加 `WS_CLIPCHILDREN`；窗口背景与 WebView2 默认背景统一为深色 `#0F0F10` 消除白闪；采用 wry 同款 `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`、`--no-first-run`、`--no-default-browser-check`，并在 Navigate 前关闭 SmartScreen 信誉检查。
- **实测占比**：用户脚本执行总耗时约 12ms（早批 2.8ms + 晚批 9.4ms），仅约占总启动 0.2%~0.3%；主要耗时仍是抖音主文档网络（约 1.9~2.8s）、抖音页面自身长任务（约 0.9~1.2s）和首视频缓冲（约 1.0~1.7s）。A/B 禁用 240KB 体验增强或 28KB 嗅探脚本后长任务与首视频时间无明显变化，所以保留这些脚本、不做激进延迟注入。
- 需要排查时可设环境变量 `DY_STARTUP_TRACE=1`，在 `launcher.log` 查看 `[trace]` 分阶段耗时（默认关闭）。完整数据、GitHub 调研来源与未采用方案见 [`docs/STARTUP_OPTIMIZATION.md`](docs/STARTUP_OPTIMIZATION.md)。

## 设计理念

- **轻量便携**：单文件 exe，解压即用，不依赖 Node、Playwright 或额外浏览器；登录态/配置/日志默认放本机 `%LOCALAPPDATA%`，升级不丢；在 exe 同级建空 `data` 文件夹即可整套数据随包携带。
- **原样增强，不篡改**：只做本机 WebView2 外壳与用户脚本注入，不碰抖音服务端、不导出 Cookie；内置用户脚本原样注入并保留原作者与许可证信息。
- **流畅优先**：表情包网格使用定步长虚拟网格 + DOM 池复用 + 图片并发调度（并发 8、可见优先、滚动暂停过渡）；框选使用内容坐标数学命中，不在滚动热路径读写布局；实测 587 张列表滚动 70px/帧 × 90 帧平均 4.23 ms、p95 7.80 ms（60fps 预算 16.7 ms）。
- **克制的审美**：深色 zinc 近黑画布、1px 微边框、单一强调色 `#ff3b5c`、150~180 ms 微动效；入口可拖动并记忆位置，避免遮挡抖音自己的导航与设置。
- **安全可逆**：删除前弹窗确认，删除后重拉服务端列表核对；下载转换优先无损或保留透明（PNG/GIF），转换失败自动保存原文件并明确提示；不在后台偷偷修改账号数据。
- **实验先行，成熟转正**：新功能先在独立目录验证再并入主线；表情包管理经历 v2.1（下载与长按拖出）→ v2.2（下载格式转换）实验期后，在本正式版转正并进入默认便携包（实验期提交保留在 git 历史中）。
- **借鉴开源，不重复造轮子**：虚拟网格与交互参考 TanStack Virtual、Immich、Lychee、react-cool-virtual、vue-virtual-scroller、Ente 的公开实现；GIF 编码使用 MIT 许可的 gifenc；界面参考 Vercel / Linear / shadcn 的克制深色体系。

## 想实现的功能（路线图 · 设想）

以下是明确想做、但当前版本还没完成的能力，按大致优先级列出，不构成时间承诺：

- **真正的「回到上一页」**：不触发整页重载，改成抖音站内 SPA 路由切换，或在跳转前保存推荐流位置与播放进度、返回后恢复。当前为避免刷掉视频已移除左上角返回箭头，条件成熟后再重新提供。
- **下载解析直连化**：目前视频解析仍依赖第三方解析接口，后续希望改成本地/直连解析，减少外部依赖与失效风险。
- **表情包管理继续深化**：批量导出打包 ZIP、更多输出格式（如动态 WebP / APNG）、备份导入导出、自定义快捷键与批量重命名。
- **自动更新与版本自检**：在保持单文件便携的前提下提供可选更新提示，不强制更新、不破坏 `data` 便携目录。
- **内存占用优化**：继续缓解 WebView2 长时间运行后的渲染进程内存增长（当前可按 F5 回收 1.5–2.5 GB）。
- **更完整的无障碍与键盘操作**：更好的焦点管理、读屏标签与全键盘图库操作。

## 数据和下载位置

| 内容 | 位置 |
|---|---|
| 登录态 / 配置 / 日志 | `%LOCALAPPDATA%\DouyinWebDesktop` |
| 视频 / 图片 / 音频 | 默认 `D:\Media\Douyin`（存在 D 盘时）；否则 `%USERPROFILE%\Downloads\Douyin`；下载面板里可改 |

想让数据跟着程序走：在 `DouyinLaunch.exe` 同级新建一个空的 `data` 文件夹即可。

**分享给他人前，确认包内没有 `data` 文件夹**，否则会把你的登录态一起发出去。

## 已知问题与限制

### 长时间运行内存高（Chromium/WebView2 侧，不是本工具的泄漏）

连续用几小时后渲染进程会涨到数 GB。按 F5 刷一次页面能回收 1.5–2.5 GB，登录态不受影响。

已测到的证据：JS Heap 稳定在 230–280 MB（连刷 50 个视频无累积）、DOM 节点一次性跃升后恒定、F5 后大幅回落。高度疑似 Chromium 内部网络记录随请求累积（SPA 主 frame 不导航的场景），但**未取得对象级证据**，所以只写「高度疑似」。

实际建议：长时间用之后按一次 F5，或每 2–3 小时重启一次。

### 返回上一页会整页重载（左上角返回箭头已移除）

抖音主文档带 `Cache-Control: no-store`，WebView2 跨文档返回必然重新请求，推荐流位置与播放进度丢失。早期版本放在左上角的返回箭头触发的正是这种整页重载，体验等于把上一页刷掉，因此已从源码与便携包移除（`app/launcher/nav.js` 一并删除）。彻底解决需要把站内跳转改成 SPA 路由或先保存再恢复推荐流状态，暂未实现。当前回到上一页请使用抖音页面自身入口或重新打开目标页。

### 刚滑动就点下载会提示「视频切换中」

新视频的播放器和地址还没就位时无法锁定作品，脚本会在 400 ms 后自动重试一次。这是有意的保守策略——宁可等 400 ms，也不下错作品。

### 表情包管理与格式转换

- 动图转 GIF 依赖 Chromium 的 `ImageDecoder`；缺少该能力的环境下静图仍可转 PNG/JPG，动图会回退保存原 WebP 并提示原因。
- GIF 无帧间压缩，体积通常明显大于 WebP 原图（例如 640×640×21 帧原 WebP 约 231 KB，GIF 约 2.1 MB）；动图最长边超过 960px 会等比缩到 960px 以内控制体积。
- 长按拖出依赖系统与目标应用接受文件拖放；无法在自动化环境模拟真实跨应用拖放，实际拖到桌面或聊天窗口由目标应用决定是否接收。
- 更完整的实测与设计记录见 [`docs/emoji-manager/README.md`](docs/emoji-manager/README.md) 与 `OPTIMIZATION_NOTES.md`。

## 更新记录与版本演进

- **v2.2.1（2026-12-16，正式版）**：启动优化。后台预读并构建用户脚本 bundle（Navigate 提前约 100ms）；移除未使用的 Vue 2.7.16 运行时（注入体积 -18.6%，早批执行 8.6ms → 2.8ms）；窗口 `WS_CLIPCHILDREN` + 深色默认背景消除白闪；wry 同款浏览器启动参数并关闭 SmartScreen 信誉检查；新增 `DY_STARTUP_TRACE` 启动打点与 `docs/STARTUP_OPTIMIZATION.md`。
- **v2.2.0（2026-12-16，正式版）**：表情包管理 v2.2 转正并正式内置进便携包（虚拟网格、批量删除核对、下载自动转 PNG/GIF、长按拖出）；脚本菜单移到右下角下载按钮下方；移除左上角返回箭头与 `nav.js`；清理 1.x 遗留文档、报告、备份与旧 Node 启动文件；README 补充设计理念与路线图。
- **v2.0.0（2026-12-08）**：从 1.x（Node + Playwright + Chrome，包体约 242 MB、宿主约 190 MB）重构为 Rust + WebView2：宿主约 7 MB、单 exe 约 2 MB、包体约 1.2 MB；不再经过 Playwright/CDP 记录；用户脚本原样注入（`app/userscripts/` 按文件名排序，`00-*` 为早批）；`GM_xmlhttpRequest` 与二进制请求由 Rust 侧跨域桥接；最小化暂停并切低内存。
- **v1.x**：早期 Node + Playwright 版本，代码与发布包保留在 git 历史与 GitHub Releases 中。

## 源码结构

| 路径 | 内容 |
|---|---|
| `src-launcher/` | Rust 启动器：WebView2 宿主、脚本注入、下载、GM 跨域桥接 |
| `app/userscripts/` | 默认注入的用户脚本（按文件名排序；`00-*` 走早批；含 `21-emoji-manager.js` v2.2） |
| `docs/emoji-manager/` | 表情包管理详细说明、优化笔记与第三方声明 |
| `docs/STARTUP_OPTIMIZATION.md` | v2.2.1 启动慢实测拆解、GitHub 调研结论与优化记录 |
| `scripts/build-portable.ps1` | 一键编译 + 打包便携目录 + 生成 SHA256 清单 |
| `releases/PACKAGE_SHA256.txt` | 当前发布包校验清单 |
| `docs/THIRD_PARTY_DEPENDENCIES.md`、`LICENSES.md` | 第三方依赖与许可说明 |

```powershell
cargo build --release --manifest-path src-launcher\Cargo.toml
powershell -File scripts\build-portable.ps1
```

需要 Rust 工具链与系统 WebView2 运行时。打包产物位于 `dist/`（已被 git 忽略）。

## 许可与第三方

- 仓库根目录 `LICENSE` 为 MIT 文本；内置第三方用户脚本（frequenk、akface、Universal Video Sniffer）、gifenc 与 Rust 依赖的清单见 `LICENSES.md` 与 `docs/THIRD_PARTY_DEPENDENCIES.md`。
- 内置第三方用户脚本各自保留原许可证与作者信息；表情包管理脚本内嵌的 gifenc 1.0.3（MIT）声明见 `docs/emoji-manager/THIRD_PARTY_NOTICES.md`。
