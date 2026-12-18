# 候选用户脚本源码研究与互补功能名单

> 调研日期：2026-12-18。范围：只读源码/公开分发脚本，不安装、不执行候选脚本，不在真实抖音账号上测试。
> 结论用于决定“要不要接、接什么”；本文不是接入实现，也没有改动 `app/userscripts/` 中的候选脚本。

> **接入进展（2026-12-18 后续）**：已按新需求优先接入 A-B 循环，但不是复制 chimo 代码，而是自有 MIT 实现的 `app/userscripts/22-ab-loop.user.js`（右下角 AB 圆钮，设 A/设 B/清除，A=0 可用、暂停不持续占用帧循环、切视频自动清理）。其他候选功能仍未接入。用户随后明确要求接入 A-B 循环，因此第 5 节中“先不接”的建议只针对其余候选；18 号空开关也已清理。

## 0. 结论先行

- 四个候选都**有公开可读源码/公开可读用户脚本**，不需要用 IDA/Ghidra/Frida 做闭源逆向。
- **没有发现应当整包替换现有核心功能的候选**。现有 10 号增强、16 下载、21 表情管理、原生全屏各有针对性实现；候选脚本要么重复且更弱，要么只补一个空白能力。
- 最值得继续评估的互补方向，按优先级：
  1. **抖音喜欢/收藏本地库（只读采集 + 搜索/筛选 + JSON/CSV 导出）**——来自 `抖音喜欢收藏管理器`，填补现有功能空白，但账号接口与批量写操作风险最高，先做只读 MVP。
  2. **当前画面截图/复制**——来自 `h5player` 或 `chimo-chimo-loop`，现有功能没有；实现小，CORS/DRM 与编码需实测。
  3. **画中画 PiP**——来自 `h5player`/`chimo-chimo-loop`，现有功能没有；需验证 WebView2 与抖音播放器兼容性。
  4. **视频画面 CSS 调色/变换**——来自 `h5player`/`chimo-chimo-loop`，低风险低侵入，但价值偏锦上添花。
  5. **任意页面元素拾取与按页隐藏**——来自 `抖音 Web UI 定制器`，比现有 17 号更通用；但该脚本 AGPL-3.0，且自定义 JS/CSS 风险高，只建议借鉴概念或独立重写，不建议整包接入。
  6. **AB 循环**——来自 `chimo-chimo-loop`，对学习/扒舞/扒谱有价值，但源码有 A=0 bug、精度和站点冲突问题，优先级低。
- `h5player` 的倍速、下载、广告跳过、网页全屏与现有功能的关系：倍速是新增但和抖音原生播放器重叠；下载/广告/网页全屏明显不如现有实现或无关，不应引入。

## 1. 来源、版本与许可

| 候选 | 公开源码/分发 | 核对的版本与提交 | 许可证 | 备注 |
|---|---|---|---|---|
| h5player | [xxxily/h5player](https://github.com/xxxily/h5player) | `HEAD e5a7d2b33b950e014f041ff74c44cb615392a3e5`（2026-08-22）；manifest/package `4.3.5`，`src/h5player/version.js` 内嵌 `4.2.7` | GPLv3（根 `LICENSE`；manifest 写 `GPL`） | 3809 stars（抓取时）；跨站通用脚本 |
| 抖音 Web UI 定制器 | [sutchan/douyin-ui-customizer](https://github.com/sutchan/douyin-ui-customizer) | `HEAD 483bd7774c7e73fe9f592ec0469d2a86df6b7486`（2026-12-08）；`VERSION`/`package.json`/build 均为 `2.3.5` | AGPL-3.0-only（`package.json:31`、`LICENSE`） | 4 stars（抓取时）；TypeScript 源码 + esbuild 产物 + 13 个 Jest/jsdom 测试文件（未执行） |
| chimo-chimo-loop | [ryu-dayo/chimo-chimo-loop](https://github.com/ryu-dayo/chimo-chimo-loop) | `HEAD 4f076842f8b41ca523f18ab12926563b715218b1`（2026-05-25）；`chimo-chimo-loop.user.js` `1.6.1` | GPL-3.0 | 2 stars（抓取时）；主要在 macOS Safari 测试 |
| 抖音喜欢收藏管理器 | [GreasyFork 606577](https://greasyfork.org/zh-CN/scripts/606577)；上游 [Hannah2227/douyin-favorite-MyLike](https://github.com/Hannah2227/douyin-favorite-MyLike) | 移植脚本 `1.2.0`（页面更新 2026-12-03，SHA256 `A278046E80D9C615E533FD97AE58D5E7D3EDF4194E83165CCB45716E4D95C6E3`）；上游 `HEAD 26e7c3b49855c2b7c8002138f821f18f8af70584`（2026-12-04） | MIT（脚本头与 GreasyFork 页面；上游 `LICENSE` 也是 MIT） | 移植版公开可读（GreasyFork 页面抓取时 43 次安装）；上游桌面版 877 stars；移植版未见到独立 GitHub 仓库 |

> `h5player` 的 `4.3.5` 与运行时 `version.js` 的 `4.2.7` 不一致，说明版本号维护有漂移；评估/接入时应记录实际产物版本，不只看 manifest。

## 2. 现有功能基线（用于去重）

| 现有模块 | 能力 |
|---|---|
| `00-gm-shim.js` | 右下角全屏按钮、齿轮设置、四页设置面板（常规/增强/更新/账号）、快捷键录制、Cookie 导出二次确认 |
| `05-background-manager.js` | 最小化/隐藏时暂停视频 |
| `10-frequenk-enhancer.user.js` | 可选网页增强：跳直播、跳广告、内容/关键词屏蔽、最高清、分辨率筛选、定时切换（到时间自动切下一条，不是倍速）、自动清屏；`AI 喜好` 自动判断当前 `[DISABLED]` |
| `11-akface-fullscreen.user.js` | 可选全屏优化（与原生无边框全屏不是同一层） |
| `16-save-video.js` | 当前作品六类资源下载（视频/图文、音乐、封面、音乐封面、头像、文案）、解析接口、保存目录 |
| `17-glass-nav.js` | 精确隐藏左侧四个入口（AI 抖音/放映厅/短剧/小游戏） |
| `20-layout-lab.js` | 布局实验，默认关闭 |
| `21-emoji-manager.js` | 收藏表情虚拟网格、批量删除与服务端核对、PNG/GIF/WebP 导出、长按拖出 |
| `src-launcher` | 原生深色标题栏、无边框全屏覆盖任务栏、自定义快捷键、签名更新、单实例 |

## 3. 候选逐一拆解

### 3.1 h5player（跨站视频播放器增强，GPLv3）

**定位**：通用 HTML5 视频增强脚本，`@match *://*/*`，支持 B 站、抖音、YouTube 等；对抖音只少量使用 `.xgplayer-*` 控件和 feed-item DOM。**不是抖音专用增强脚本**。

**权限与依赖**：manifest 申请 `unsafeWindow`、GM 存储、菜单、Tab、剪贴板等 15 项（`src/h5player/comment.js:23-42`），`document-start`。旧 WXT 扩展 manifest 还申请 `<all_urls>`/`webRequest`；新版 WXT 为 `storage/activeTab/scripting` + 可选 `<all_urls>`。核心 API 是 `HTMLMediaElement`、MediaSource、Canvas、PiP、Fullscreen、CSS。源码还有隐藏 iframe 访问 `h5player.anzz.site/h5p-helper` 回传版本/同步推荐列表（`remoteHelper.js:13-61,64-102`、`h5player.js:2820-2828`），不能随功能带入。

**功能地图**：

| 功能 | 实现与证据 | 对抖音/现有功能判断 |
|---|---|---|
| 倍速控制 | 0.1–16x、一位小数、记忆；代理/锁 `HTMLMediaElement.setPlaybackRate`，`playing` 重施；C/X ±0.1、Z 切 1/上次、1–4 连按递增；`src/h5player/h5player.js:662-785`、`configManager.js:162-226` | 新增能力；但抖音原生播放器已有倍速 UI，代理原生媒体对象有互搏风险；现有 10 号「定时切换」不是倍速，不重复 |
| 画中画 PiP | 原生 `requestPictureInPicture/exitPictureInPicture`，GM 值变更监听做跨 Tab 控制（`h5player.js:319-332,1448-1465,2570-2613`；`crossTabCtl.js:38-92`） | 现有无 PiP；互补但需实测 WebView2/抖音播放器 |
| 当前帧截图 | canvas 按 `videoWidth×Height` 画帧；PNG 写剪贴板，再下载 JPEG 0.99（`src/libs/videoCapturer/index.js:32-52,70-98`）；Shift+S | 现有无截图；互补，但 CORS 画布污染/DRM/编码有风险 |
| 调色 | 仅改 `video.style` 的 CSS filter：亮度/对比/饱和/色相/模糊（`h5player.js:1269-1320`） | 现有无；低风险、可做小功能 |
| 画面变换 | CSS transform：缩放/位移/旋转/镜像（`h5player.js:1759-1810`）；单字母快捷键 | 现有无；低风险、优先级低 |
| 播放进度记忆 | key=`href+duration`，2 秒存一次，仅 duration≥120 秒、留 10 条；恢复需≥10 秒且差值≥2，seek 至记录-1.5 秒（`h5player.js:2329-2440`） | 抖音短视频多低于 120 秒，基本不适用；不建议为它引入 |
| 视频下载 | `currentSrc` 直链、`<5 分钟 fetch→blob`、实验开关 Hook `MediaSource.appendBuffer`（`mediaDownload.js:7-94`、`mediaSource.js:79-155`）；不解析作品 API、不合并音视频 | 远弱于现有 16 号六类资源下载，不重复接入 |
| 广告 | 只针对 YouTube 自动点跳过、爱奇艺 CSS 隐藏；无抖音广告逻辑（`h5PlayerTccInit.js:74-114,328-339`） | 不是现有 10 号抖音广告跳过的替代 |
| 音量/长按/逐帧 | WebAudio 增益最多 6x（`h5player.js:1106-1139`）、长按 600ms 临时 3x（`mouseEvent.js:9-59`）、±1 帧按 30fps 估算（`h5player.js:1415-1428`） | 现有无；价值较低、风险中高（WebAudio 路由、手势冲突） |
| 网页全屏 | CSS `position:fixed` 覆盖（`src/libs/FullScreen/index.js:13-35,109-158`） | 现有原生无边框全屏更好，不重复 |
| 快捷键/设置 UI | HotkeysRunner 支持配置数组、双组合、`when`；设置分散在 Shoelace 悬浮菜单、GM 菜单、官网 JSON 编辑器 | 不优于现有自定义全屏与四页设置；不引入整套 UI |

**与现有实现比较**：h5player 的下载、广告、网页全屏都弱于或不属于现有方案；没有跳直播、分辨率筛选、内容屏蔽、自动清屏、表情管理、左侧入口隐藏。它的真正增量是截图、PiP、CSS 调色/变换、倍速/音量辅助。

**许可提示**：根 `LICENSE` 为 GPLv3；若把代码并入项目，需按 GPLv3 处理源代码、许可与修改声明，不能只复制进 MIT 核心。更稳妥的是独立 GPL 兼容模块或按行为独立重写。

### 3.2 抖音 Web UI 定制器（AGPL-3.0）

**定位**：抖音 Web 的任意元素显隐/样式定制器，TypeScript 源码，esbuild 构建到 `build/douyin_ui_customizer.user.js`。`@match` 四个抖音 HTTPS 域名，`document-end`；manifest 申请 6 个 GM API、自动更新/下载指向 raw.githubusercontent；源码未发现 `GM_*` 调用或 fetch/XHR/beacon/WebSocket，实际是 localStorage 降级存储（`src/utils/storageBackend.ts:28-39`）。有 13 个 Jest/jsdom 单测文件（未执行）。

**功能地图**：

| 功能 | 实现与证据 | 判断 |
|---|---|---|
| 元素拾取/隐藏/恢复 | 捕获事件取元素（`src/visibility/picker.ts:24-147`），生成 CSS selector（`selectorGenerate.ts:85-135`），按页写单个 style（`engine.ts:61-75`、`css.ts:27-41`），SPA 路由变化刷新（`pages.ts:153-170`） | **真正互补**：现有 17 号只精确隐藏固定四入口；本工具可隐藏任意 UI。但选择器自动生成可能误命中父级，需预览/撤销/命中数 |
| 视频/直播净化 | 只切换显隐规则（`videoTab.ts:24-41`、`liveTab.ts:25-34`）；“广告”仅隐藏三类选择器（`global.ts:53-60`） | 不等同于 10 号的语义跳过/关键词/画质；只补 UI 隐藏 |
| 播放/音量偏好 | 视频详情页改 `video.autoplay/muted` 并按需 `play()`；直播间只调音量（`src/ui/customizations/playback.ts`） | 现有无；可作低优先级选项，但与抖音自动播放策略/用户手势可能冲突 |
| 弹幕样式 | 字号 12–36、颜色、透明度、动画时长（`themeApplier.ts:51-82`）；`maxLines` 保存但未生效 | 低优先级；仅三组猜测选择器，先实测是否命中抖音弹幕 |
| 主题 | 浅/深色切 `:root` CSS 变量，面板跟随；主题导入导出仅库接口未接 UI（`themeOperations.ts:15-27`） | 现有原生标题栏主题已足够；重复/低价值 |
| 配置导入导出 | `advancedTab.ts:51-74`、`configCore.ts:102-126`、`transfer.ts:15-27`；导入后立即应用 | 只建议导出/导入“规则 JSON”；全配置会带出脚本/CSS |
| 自定义 CSS/JS | CSS 原样注入，未禁 `@import/url()`（`customAsset.ts:14-31`）；自定义 JS 把每行内联代码或 http(s) URL 写成 `<script>`，仅黑名单 `eval/Function/innerHTML/document.write/execScript`（`customAsset.ts:34-84`） | **高风险，不建议接入**：可读页面数据、以登录态同源请求或外传；无隔离、无完整性校验、删除节点不能撤销已执行副作用 |
| 远程更新 | manifest 指向 raw.githubusercontent 的 `.user.js/.meta.js`，未固定哈希 | 不应随功能引入；若未来借鉴，需固定版本/来源与人工审核 |

**与现有实现比较**：在“任意页面元素隐藏”上比 17 号更灵活；但对已知四入口，17 号的精确选择器更稳，不替换。10 号真正实现跳直播/广告/关键词/画质/定时/清屏，本工具只做 CSS 显隐，不能替代。没有下载、表情、原生全屏。它的按钮 `right:20;bottom:32;z:99998` 与现有最高层设置/FAB（`00-gm-shim.js`）会重叠，且再增加一个面板会让设置更臃肿。

**许可提示**：`AGPL-3.0-only` 是最强 copyleft 之一；若将其并入或修改后通过网络分发，需评估 AGPL 源代码提供义务。建议不复制其代码，最多按“拾取 + 按页规则 + 可撤销”概念独立实现。

### 3.3 chimo-chimo-loop（轻量 HTML5 视频增强，GPL-3.0）

**定位**：单文件 1.6.1，46KB，无构建/依赖；支持抖音、Facebook、Instagram、Threads、X、小红书、YouTube 七个站点。`@grant GM_registerMenuCommand/GM_openInTab` 仅用于 GitHub/反馈链接；无网络、存储、eval，纯 DOM/媒体 API。主要在 macOS Safari 测试。

**功能与问题**：

| 功能 | 实现与证据 | 判断 |
|---|---|---|
| 画中画 PiP | Safari `webkitSetPresentationMode`；其他 `requestPictureInPicture`（`chimo-chimo-loop.user.js:333-354`） | 现有无；但和 h5player 重复，需 WebView2 实测 |
| A-B 循环 | 先开 `video.loop` 记 A（L624-627）；Alt+B 记 B，`timeupdate` 到 B 回 A（L408-431）；`startTime` 真值判断导致 A=0 失效（L412）；无持久化，精度受 `timeupdate` | 唯一差异价值；需修 bug、评估抖音播放器 seek 干扰；适合吉他/舞蹈学习，受众较窄 |
| 倍速 | 0.5–2x 五档，Alt+`=`/`-` 步进、Alt+0 复位（L93,673-675,975,1001-1028） | 和 h5player 重叠且范围更窄；和抖音原生倍速重叠 |
| 截图 | canvas `videoWidth×Height` 绘帧，`toDataURL('image/png')` 下载（L454-484）；仅 PNG 编码无损，非原始码流；CORS/DRM 会抛错；不含 DOM 叠加层 | 和 h5player 重复；轻量版可作备选 |
| 镜像/旋转 | CSS transform（L288-314,494-619） | 和 h5player 重复；低价值 |
| 媒体统计 | rVFC FPS、分辨率、VideoFrame 色彩/源类型（L712-852） | 低优先级；可选调试面板 |
| 快捷键 | Alt/Option 组合，document 捕获跳过输入框；Alt+←→/Alt+Space 易与浏览器/系统冲突（L953-1028） | 不引入整套全局快捷键；可只保留少量用户主动触发入口 |
| 自动隐藏控制条 | 3 秒无操作隐藏自身条（L1115-1153） | 无必要独立接入 |

**与现有比较**：没有全屏窗口管理、下载、表情、跳直播/广告/画质/关键词/清屏/左侧隐藏；PiP、截图、倍速、镜像/旋转与 h5player 重复且后者更完整；A-B 循环唯一。其轻量 46KB 比 h5player 更易隔离，但维护/测试面小（2 stars、主要 Safari）。不建议整包接入。

### 3.4 抖音喜欢收藏管理器（MIT，最值得评估的新增模块）

**定位**：将抖音「喜欢」「收藏」及收藏夹同步到浏览器本地 IndexedDB 的个人内容库，支持检索、回看、导出和批量取消；网页移植版 v1.2.0（Momomo），上游是 Electron + SQLite 的 Windows 桌面应用（Hannah2227）。脚本自身包含所需逻辑，**不依赖上游桌面应用或本地服务**；`@match https://www.douyin.com/*`，`@grant none`，`document-idle`。

**功能地图**：

| 功能 | 实现与证据 | 判断 |
|---|---|---|
| 本地库 | IndexedDB `mylike-web`：likes/favorites/folders/folderItems/meta 五类（脚本 L38-39,197-261） | 与现有下载/表情库互补；数据在 `douyin.com` 源下，页面脚本可读；需评估账号分区与隐私 |
| 喜欢/收藏/收藏夹采集 | 增量更新顶部、继续采集更早、收藏夹列表/夹内同步；游标存 meta，单轮上限 200/50 页，去重、退避、停止、停滞保护（L842-1102） | 现有无；核心价值。依赖抖音站内接口；大量自动翻页可能触发限流/验证，需保守节奏 |
| 搜索/筛选/排序 | 标题/作者关键词、视频/图集、发布年月；按发布时间/作者/默认顺序排序（L749-797） | 现有无；高价值本地检索 |
| 洗牌/时间范围回看 | 按全部时间或发布年月随机打乱播放（L2750-2874） | 现有无；可后置，需稳定播放器 |
| 自定义播放页 | 详情取流、视频/图集、原声、倍速、音量、清屏、连播、评论、单条点赞收藏、复制链接（L2460-3338） | 部分与抖音原生播放器/现有全屏重叠；风险高，MVP 可不做，保留“打开原视频/复制链接” |
| 批量取消点赞/收藏 | 勾选后批量请求，仅按 `status_code=0` 删本地记录（L2336-2407） | **不可逆账号操作，先不做**；超时可能远端已成功而本地失真；RATE 不中止整批，间隔固定 650–1250ms；选中项跨筛选保留，确认框只报数量 |
| 单条点赞/收藏 | 播放页回读详情核验；二次确认失败仍会改本地（L3172-3202） | 不纳入只读 MVP |
| 导出 | JSON 四类库/CSV 当前池（L3410-3448）；无导入、无自动备份/加密 | 只读导出有高价值；JSON 明文，提醒妥善保管；导出路径/Blob 保存需实测 |
| 快捷键/悬浮球/设置 | Alt+M 开关；可拖动悬浮球 `right:24;bottom:150;z:2147483000`（L1398,1485）；页大小/主题/采集节奏/导出/清空（L2227-2285,3340-3407） | 悬浮球与现有下载按钮 `right:16;bottom:150;z:2147483646` 重叠，不能直接共存；Alt+M 可能与自定义全屏键冲突 |

**接口/签名实情**：脚本在主世界用同源 `fetch` 请求 `www.douyin.com`，带 Cookie、`msToken`、通用浏览器指纹；收藏列表带 `x-secsdk-csrf-token`、Referer；写操作使用 form。静态未发现 `a_bogus`/`X-Bogus`/`_signature` 或页面 SDK 调用。所谓“网页自身签名通道”实际只是复用已登录页面的 fetch，现网接口/签名是否仍可用未实测。请求包括 `aweme/favorite`、`aweme/detail`、`collects/list`、`collects/video/list`、`comment/list`、`aweme/listcollection`、`commit/item/digg`、`aweme/collect` 等（L49-59,283-352,565-649）。

**兼容性**：使用 DOM/fetch/IndexedDB/Blob，不用 GM_*、Node 或 Electron；静态上可在 WebView2 主世界注入，但晚注入发生在 DOMContentLoaded、脚本 `document-idle`，且依赖站点同源接口，需实测。若新增为 `22-*.user.js`，**必须加入默认禁用列表/迁移**，否则现有用户配置里没有该文件名会被自动启用（违反“增强默认关闭”）。

**与现有比较**：这是四个候选里唯一大面积填补现有空白（喜欢/收藏归档、检索、导出）的模块；不替代 16 下载、21 表情、10 增强、原生全屏。最大风险在账号写操作、批量取消、接口稳定性和隐私；因此建议先做**只读 MVP**，不要原样启用。

## 4. 互补功能总名单（按建议优先级）

| # | 功能 | 来源 | 与现有功能的关系 | 价值/成本/风险 | 建议 |
|---|---|---|---|---|---|
| 1 | 喜欢/收藏/收藏夹本地归档 + 搜索/筛选/排序 + JSON/CSV 导出（只读） | 喜欢收藏管理器 | 现有无；与下载器（当前作品导出）互补 | 高价值；中高成本；账号接口/隐私风险高 | **先做可选只读 MVP**，默认关闭，独立数据源，限制采集节奏；先验证接口与 IndexedDB/导出在 WebView2 可用 |
| 2 | 当前画面截图/复制到剪贴板 | h5player（chimo 备选） | 现有无；不是视频下载 | 中价值；低成本；CORS/DRM/编码风险 | 可做小功能：只作用于当前 video，失败明确提示；不要照搬全站脚本；独立实现或 GPL 合规 |
| 3 | 画中画 PiP | h5player / chimo | 现有无；与原生全屏不同（浮窗） | 中价值；低成本；WebView2/站点兼容风险 | 先做实验开关；验证 `requestPictureInPicture` 在抖音 WebView2 是否可用，再决定 |
| 4 | 视频画面 CSS 调色（亮度/对比/饱和/色相/模糊） | h5player / chimo | 现有无；只作用于 video，不改变网页主题 | 低中价值；低成本；低风险 | 可作为播放器小面板，提供一键恢复；不要搬全局快捷键 |
| 5 | 画面旋转/镜像/缩放（CSS transform） | h5player / chimo | 现有无 | 低价值；低成本；低风险 | 后置，和调色一起做可选“画面”区 |
| 6 | 任意页面元素拾取 + 按页隐藏/恢复（只保留规则，不要自定义 JS/CSS） | UI 定制器 | 现有 17 号只精确隐藏四个固定入口；本项补任意 UI | 中高价值；中高成本；AGPL/误隐藏风险 | **不复制其代码**；若用户强烈需要，独立重写选择器/预览/撤销/规则导入导出；先不接 |
| 7 | 弹幕外观（字号/颜色/透明度） | UI 定制器 | 现有 10 号不调弹幕样式 | 低中价值；低成本；选择器/实测不确定 | 暂缓；源码只有三组猜测选择器、maxLines 未实现；需真实页面验证后再考虑 |
| 8 | A-B 循环 | chimo | 现有无；适合学习/扒舞/扒谱 | 窄众价值；中成本；源码有 A=0 bug、精度/冲突问题 | **已按用户要求以独立原创脚本接入**（`22-ab-loop.user.js`）；未复制 chimo 代码，未引入 Alt 快捷键 |
| 9 | 倍速控制/记忆（0.1–16x） | h5player（chimo 更弱） | 现有 10 号“定时切换”不是倍速；但与抖音原生倍速重叠 | 中价值；中高风险；原型劫持/站点互搏 | 不优先；先验证抖音原生倍速是否已满足；若需要，只做有限 0.5–2x 用户主动控制，不劫持 MediaElement |
| 10 | 音频增益 / 长按临时 3x / 逐帧 | h5player | 现有无 | 低价值；中高风险（WebAudio 路由/手势） | 仅列备选，不建议近期接 |
| 11 | 播放进度记忆 | h5player | 现有无；但抖音短视频通常不满足 ≥120 秒门槛 | 低价值；中成本 | 不接；不适合当前内容形态 |
| 12 | 播放/音量偏好（自动播放/静音/直播音量） | UI 定制器 | 现有无 | 低价值；低中风险 | 可观察；与抖音自动播放策略/手势可能冲突，优先级低于 1–4 |
| 13 | 洗牌/时间范围回看、自定义播放页、批量取消点赞/收藏 | 喜欢收藏管理器 | 洗牌/回看为新增；自定义播放页与原生播放器重叠；批量取消是账号写操作 | 洗牌中等价值；批量取消高风险；播放页成本高 | 只读 MVP 先不做；洗牌可二期；批量取消/点赞收藏暂缓，待接口与风控验证 |
| 14 | 弹幕/播放控制条位置与自动隐藏、媒体 FPS/色彩统计 | UI 定制器 / chimo | 现有无或价值低 | 低价值；低成本 | 不纳入首轮 |

### 明确不建议带入的模块/代码

- **h5player 全站脚本/旧 WXT 扩展、`unsafeWindow`、GM Tab/剪贴板/跨 Tab 广播、MediaElement 原型劫持、MediaSource 下载钩子、YouTube/爱奇艺站点逻辑、隐藏 iframe 访问 `h5player.anzz.site`、官网 JSON 配置编辑器**：权限过宽或与抖音无关；其中远程 helper 会访问第三方站点。
- **UI 定制器的自定义 JS/远程脚本注入、自定义 CSS `@import/url()`、整套配置导入、自动更新 URL、第二个悬浮设置面板**：可执行页面上下文代码、外链或未固定哈希；与现有面板层级冲突。
- **chimo 整套 Alt 快捷键与自动控制条**：容易和系统/浏览器/抖音快捷键冲突；只取需要的媒体功能。
- **喜欢收藏管理器的批量取消点赞/收藏、内嵌播放页的点赞/收藏写操作**：先只读；需要单独账号安全评审和可回滚策略。

## 5. 建议的下一步（尚未接入）

1. **先验收本次清理**：18 号脚本与「隐藏智能助手」开关已从源码/安装目录删除，默认禁用列表变为 10/17/21；新增回归测试。
2. **若决定做喜欢/收藏库**：先写独立实验脚本/隔离 profile，只读采集 1–2 页、IndexedDB 检索、JSON/CSV 导出；确认抖音当前接口、WebView2 IndexedDB/下载路径、切号与退出行为，再讨论是否加入设置与默认关闭迁移。
3. **若决定做播放增强**：优先做“截图 + PiP + CSS 调色”小集合，独立模块、默认关闭、用户主动触发；先验证 WebView2 的 PiP/CORS/Canvas；不要直接引入 h5player 整包。
4. **UI 任意隐藏**：先评估是否真的需要；如需要，按概念独立实现，不复制 AGPL 代码，先做预览/撤销/按页规则/导出，禁用自定义 JS/CSS。
5. 以上所有候选在接入前都需真实抖音页面与 WebView2 实测；本文所有判断均为静态源码审查，不是现网功能验证。
