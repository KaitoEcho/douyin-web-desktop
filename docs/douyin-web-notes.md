# 抖音网页端底层逻辑、DOM 特征与 WebView2 适配知识库

本文档沉淀抖音网页端（`www.douyin.com`、`live.douyin.com`）及 Windows WebView2 宿主环境下的实测机制、DOM/CSS/React Fiber 特征、风控边界与常见陷阱，供后续排障、适配与功能迭代直接查阅。

> **维护约定**：排查抖音网页端 UI 或逻辑问题前先读本文档；每次通过 CDP 或实机验证发现新机制、选择器变化或踩坑，顺手补充或修正对应条目。

---

## 1. 总纲与硬性禁区

### 1.1 Argus 风控与全局网络钩子禁区
- **事实**：抖音前端安全 SDK 在页面主世界（page world）自行接管 `XMLHttpRequest` 并为 `/aweme/v1/web/*` 注入签名（含 `uifid`、`webid` 等）。
- **陷阱**：在用户脚本中篡改全局 `window.fetch` 或 `XMLHttpRequest.prototype` 会触发抖音 Argus 软风控（例如个人主页/列表接口返回 `403`）；在隔离上下文直接发未签名 XHR 会返回纯文本 `"blocked"`（非 JSON）。
- **正确做法 / 禁区**：
  - **严禁篡改全局 `fetch` / `XHR`**。
  - 获取作品元数据优先走被动缓存或 React Fiber 读取（`__reactFiber$` / `__reactProps$`）。
  - 确需发起同源已签名请求时（如表情管理分页与删除），通过页面主世界 `<script>` 桥接事件（`CustomEvent`）复用抖音原生 XHR 通道，携带 `withCredentials = true`、`uifid`（来自 `UIFID` / `UIFID_TEMP` Cookie）与 `webid`（来自 `localStorage.user_unique_id`）。

### 1.2 哈希类名漂移与选择器优先级
- **事实**：抖音 React 打包产物大量使用短哈希类名（如 `QXD5_9V5`、`n0uvsS3W`、`ASay5JTn`），发版即可能变化。
- **正确做法**：选择器优先级为 `id` / `data-e2e` 属性 / 稳定语义类（`.xg-right-grid`、`.xgplayer`、`.modalPlayer`、`.messageMessageListlist` 等） > 结构关系 + 几何尺寸校验 > 哈希类名（仅作实测兜底参考，不得作为唯一硬依赖）。

### 1.3 先 CDP 实测取证、再改 UI
- **正确做法**：启动宿主时传入 `DY_REMOTE_DEBUG_PORT=9223`（仅纯数字端口生效），通过 `http://127.0.0.1:9223/json/list` 附着页面，先抓取真实 `getBoundingClientRect()`、`getComputedStyle()`、`elementFromPoint(x, y)` 与祖先链，再做最小改动；禁止凭猜测覆盖抖音原生节点外边距或写宽泛全局样式。

---

## 2. 全屏、弹层与私信层叠

### 2.1 三种全屏模式的本质差异
| 模式 | 触发方式 | DOM / 视口特征 | 适用定位 |
|---|---|---|---|
| 网页全屏（CSS Fullscreen） | 播放器网页全屏按钮 / `Y` 键 | `.isCssFullScreen` / `.xgplayer-is-cssfullscreen` 铺满视口，`document.fullscreenElement === null` | **推荐主力模式**，与侧边弹层、私信抽屉及自定义面板天然兼容 |
| 无边框窗口全屏 | 宿主 `F11` / `#dwd-modal-fs-btn` | Win32 去除窗口边框并铺满屏幕，页面无 Top Layer 遮挡 | **推荐主力模式**，可与网页全屏组合 |
| 浏览器原生全屏 | 播放器 `.xgplayer-fullscreen` / 裸 `H` 键 | `document.fullscreenElement` 非空，浏览器启用 Top Layer 与黑色 `::backdrop` | **已禁用入口**：易与私信弹层、右侧分栏冲突 |

### 2.2 原生全屏下的私信与 `#slidelist` 层叠陷阱
- **私信入口弹层挂载位置**：推荐页右上角私信抽屉 `[data-e2e="im-dialog"]` 挂载在 `#root > #im-entry-vmok-popup-portal` 下，**不在**播放器 `document.fullscreenElement` 内；一旦进入原生全屏，浏览器 Top Layer 的黑色 `::backdrop` 会将其完全挡黑。
- **私信分栏视频 `#slidelist` 结构**：私信内点开视频进入原生全屏时，`document.fullscreenElement` 为 `#slidelist`（`display: flex; flex-direction: column; position: fixed`），其直接子节点包含：
  - `div[data-e2e="slideList"]`（`position: absolute`，宽度为 `视口宽 - 336px`）；
  - `div#layoutSideCard`（`position: absolute; width: 336px`，位于 `fullscreenElement` 内部）；
  - `div.fullscreen_capture`（`position: static; height: 0; flex: 0 1 auto`）。
- **两类高危陷阱（禁区）**：
  1. **禁止对 `#slidelist > div.fullscreen_capture` 设置 `flex: 1 1 100%`**：父容器为纵向 `flex-direction: column`，设置 `flex-basis: 100%` 会将该 `height: 0` 节点纵向撑满整屏，形成透明点击遮罩，吞掉底栏全部点击。
  2. **禁止在捕获阶段 `pointerdown` 中同步调用 `document.exitFullscreen()`**：会导致视口切变打断后续 `pointerup` / `click`，使抖音 React `onClick`（如 `[data-e2e="im-entry"]`）完全失效。
  3. **禁止给播放器祖先注入 `data-dwd-fs-*` 强制重排属性**：会破坏抖音虚拟滑动（swiper）切视频过渡并引起闪烁。

### 2.3 现行原生全屏禁用策略
- **隐藏入口**：纯 CSS 隐藏推荐页与私信/弹层播放器中的原生全屏按钮：`.xgplayer-fullscreen { display: none !important; }`。
- **防误触拦截**：在捕获阶段 `keydown` 仅拦截无修饰键（`!ctrlKey && !altKey && !metaKey && !shiftKey`）、非输入法组合态（`!isComposing`）、非输入元素（排除 `INPUT`、`TEXTAREA`、`isContentEditable`、`[contenteditable="true"]`）的裸 `H` / `h` 键，不拦截 `Y` 键。
- **极简退出兜底**：`#dwd-modal-fs-btn` 正常切换无边框窗口全屏；若意外处于 `document.fullscreenElement` 非空态，点击时先调用 `document.exitFullscreen().catch(() => {})`。

---

## 3. DOM、控制栏与图文弹层陷阱

### 3.1 推荐页常驻 `0×0` 空占位 `[data-e2e="im-dialog"]`
- **事实**：推荐页（`https://www.douyin.com/?recommend=1`）默认在 `#im-entry-vmok-popup-portal` 内常驻一个空节点 `<div data-e2e="im-dialog">`，其 `display: block`、`visibility: visible`，但 `getBoundingClientRect()` 为 `0×0`。
- **陷阱**：仅用 `document.querySelector('[data-e2e="im-dialog"]')` 判断“是否打开私信”会 100% 误判，导致按需脚本（IM 三件套）在推荐页被提前注入。
- **正确做法**：检测 IM 容器可见性必须同时校验 `cs.display !== 'none' && cs.visibility !== 'hidden'` 且 `rect.width > 0 && rect.height > 0`。

### 3.2 `.xg-right-grid` 布局方向与按钮挂载顺序
- **事实**：抖音播放器右侧底栏 `.xg-right-grid` 为 `display: flex; flex-direction: row-reverse;`。DOM 顺序从索引 `0` 到末尾在视觉上是从右向左排列（依次为全屏、网页全屏、音量、画中画、稍后再看、倍速、清晰度、清屏、连播）。
- **陷阱**：若将自定义按钮组插入 `.xgplayer-immersive-switch-setting`（清屏）的 `nextSibling`，在 `row-reverse` 下会把按钮组夹在 `连播` 与 `清屏` 中间，易受负边距影响错位。
- **正确做法**：自定义按钮组（`#dwd-modal-btn-group`，自身 `flex-direction: row`）统一 `grid.appendChild(group)` 置为末尾子节点，视觉上稳定位于 `连播` / `清屏` 最左侧，且不改写原生按钮外边距。

### 3.3 私信图文弹层窄控制栏阈值（`~94px`）
- **事实**：私信中打开图文作品（`.modalPlayer`）时，底栏 `.xg-right-grid` 仅显示音量（`32px`）与清屏（`68px`），隐藏全屏按钮后整个 `.xg-right-grid` 实测宽度仅 **`94px`**（`height: 40px`）。
- **陷阱**：`visibleGridRect()` 若设置 `r.width >= 100`，会过滤掉该 `94px` 窄底栏，导致布局判定退回 `drawer` 态，右侧悬浮条 `#dwd-dock` 不隐藏并挡住原生点赞/评论/收藏列，同时底栏也不挂载 `#dwd-modal-btn-group`。
- **正确做法**：`visibleGridRect()` 最小宽度阈值设为 **`r.width >= 48`**（兼顾过滤 `0px` 折叠态与命中仅含 1–2 个控件的图文窄底栏），同时保持 `height` 在 `22..68px`、`left >= vw * 0.15`、底部贴合误差 `|gr.bottom - or.bottom| <= 40`。

### 3.4 伴侣胶囊布局、抽屉与全屏遮罩判定
- **原生切换列对齐**：优先定位 `.xgplayer-playswitch`（必须排除装饰性克隆 `.filter-bg`，且内部含 `[data-e2e="video-switch-prev-arrow"]` 或 `[data-e2e="video-switch-next-arrow"]`），要求 `width >= 20 && height >= 30 && clippedRatio >= 0.6` 且经 `elementsFromPoint` 校验未被遮挡；读取 `getComputedStyle(el).right + 1px`。
- **详情页 `<aside>` 误判**：`/video/` 与 `/note/` 详情页右侧静态相关推荐栏也是 `<aside>`，不可当作私信抽屉避让；详情页仅匹配 `[data-e2e="im-dialog"]` 计算抽屉偏移，且跳过 `findNativeSwitchRect`。
- **动画同步禁区**：切勿用 `60ms` 高频 `rAF` 轮询同步 `#douyin-right-container` 过渡动画（会引发回流卡顿）。改用事件驱动：`MutationObserver`（`WeakSet` 防 detached 泄漏）+ `ResizeObserver`（`WeakSet` 去重）+ `transitionrun/start/end/cancel`（需同时捕获 `ASIDE` 后代，因私信抽屉动画作用于 `aside` 宽度/变换而非 `#douyin-right-container`）+ 800ms 低频看门狗（`document.hidden` 或动画期内跳过）。
- **全屏遮罩判定（`hasBlockingOverlay`）**：在 `(0.5*vw, 0.5*vh)` 与 `(0.15*vw, 0.5*vh)` 用 `elementsFromPoint` 向上检查 14 层；`position: fixed`、`pointerEvents !== 'none'`、`zIndex >= 50` 且面积覆盖 `>= 85%` 视口视为遮罩（需豁免 `.modalPlayer`、`.isCssFullScreen`、`.xgplayer-is-cssfullscreen` 及 `/chat` 路由下 `z-index: 503` 的 `.chatDark`/`.chatLight` 主壳；聊天内大图灯箱通常 `z-index: 1000` 正常触发隐藏）。

---

## 4. 私信（IM）消息流与导出逻辑

### 4.1 列表容器与 `column-reverse` 滚动方向
- **容器选择器**：外层 `.messageMessageListwrapper`，内层可滚列表 `.messageMessageListlist`（`clientHeight > 100`，兜底找首个 `scrollHeight > clientHeight + 24` 的后代/祖先）。
- **反向滚动陷阱**：当 `getComputedStyle(el).flexDirection === 'column-reverse'` 时，`scrollTop = 0` 为最新消息，向历史消息滚动时 `scrollTop` 向**负值**移动，历史边界为 `-Math.max(0, el.scrollHeight - el.clientHeight)`（正向流边界为 `0`）。
- **虚拟列表采集要点**：
  - 单步步长取 `0.75 * clientHeight`（保留 25% 视口重叠，防止虚拟化跳漏行）；边界容差 `2px`。
  - DOM 回收可能导致 `scrollHeight` 反而缩小，仅 `scrollHeight > prevH + 4` 计为真实历史加载增长。
  - 采集结束后还原位置：`el.scrollTop = savedScrollTop + (isRev ? 0 : Math.max(0, el.scrollHeight - savedScrollHeight))`。
  - 防死循环终止条件：边界连续 `5` 轮无新增且高度未涨且无加载态；或连续 `15` 轮无新增（抗数像素 `scrollHeight` 抖动）；或卡片内 loading 占位连续卡住 `15` 轮；最大翻页 `2000`；采集期间轮询 Fiber `curConversation.coreInfo.conversationId`，切换会话立即中止。

### 4.2 会话对象、`myUserId` 与 `isSelf` 识别
- **`peerName` 解析链**：`.RightPanelHeadertitle, .StackLayoutStackChatHeadertitle` → 活跃会话项 `.conversationConversationItemcurConversation, .conversationConversationItemactive` 标题 → `.messageMessageListwrapper` Fiber（向上 24 跳）`memoizedProps.opponentUserProfile`（`remarkName || remark || nickname || name`）。
- **`myUserId` 解析链**：
  1. `window.__INITIAL_STATE__.user.userId`；
  2. 从 `conversationId`（格式 `0:1:<u1>:<u2>`，取末尾两段数字）剔除 `peerUid` 得出本端 UID；
  3. `localStorage` 键 `/^im_pref2:imsdk_preferences_(\d+):/`（优先匹配在 `convId` 中且不等于 `peerUid` 的 UID）；
  4. 扫描列表子节点中 `msg.isMyMessage === true && msg.sender`。
- **`isSelf` 陷阱**：`rawMsg.isMyMessage` 在部分对方消息上可能错误返回 `true`；必须优先以 `myUserId && senderId ? senderId === myUserId` 为准，仅在缺失 UID 时回退 `isFromMe` / `isMyMessage`。

### 4.3 React Fiber 消息对象结构与类型
- **读取路径**：DOM 行 `[data-message-server-id]` 上查找 `__reactFiber$`，沿 `.return` 向上最多 24–28 跳读取 `memoizedProps.message || memoizedProps.messageInfo || memoizedProps.msg`。
- **时间戳归一化**：`createdAt || createTime || sendTime` 可能是秒（`< 1e11`）、毫秒、ISO/数字字符串、`Date`、protobufjs Long `{ low, high }`（`high * 4294967296 + (low >>> 0)`）或 `{ seconds, nanos }`。
- **常见消息类型**：
  - 撤回：`isRecalled || recalled || recallStatus === 1`；
  - `type === 1`：系统提示，`content.tips` 中 `{{key}}` 模板由 `content.template[]` 填充（`extra.use_peer_user_name === '1'` 替换为 `peerName`）；
  - `type === 2 / 5 / 111`：图片 / 表情；
  - `type === 7`：纯文本（`content.text`）；
  - `type === 8`（视频分享）/ `type === 77`（图文分享，或 `Number(content.image_count || 0) > 0`）：作品 ID 取 `itemId | aweme_id | awemeId | group_id`，封面字段为 `cover_url_v2` / `cover_url`，作者头像为 `content_thumb`；
  - `type === 105`：引用/评论分享；
  - `type === 168`：非视频卡片（类型 8 封面兜底必须忽略）。

### 4.4 消息表态（Reactions）、右键菜单扩展与类型 8 封面兜底
- **表态状态陷阱（`msg.property`）**：键前缀为 `"se:"` 或 `"e:"`；判定生效必须检查 `deleted !== true && Number(deleted) !== 1 && Number(status) !== 0`（`status === 1` 与 `status === 2` **均为生效态**）。按 `myUserId` 过滤前需先确认 `myUserId` 确实存在于 `entry.userId` 空间中，避免 ID 空间不一致漏判。单条消息实测上限约 97 个（软护栏 100）。
- **表态面板点击**：弹层 `.MessageOperatePopWindowwrapper`，展开按钮 `.PopBodyEmojiQuickReplytoggleButton`（展开全部 214 个表情），格子 `.PopBodyEmojiQuickReplyemojiCell > img.PopBodyEmojiQuickReplyemojiImg`。不可按 DOM 索引二次匹配表情（“最近使用”会改变顺序），必须按 `title:<alt>` 或去查询串后的图片 URL 严格匹配；调用 `__reactProps$.onClick` 传入含 `preventDefault`/`stopPropagation`/`persist`/`nativeEvent` 的合成事件对象。
- **右键菜单扩展防关闭**：挂载到 `.MessageOperatePopWindowwrapper > .MessageOperatePopBodycontainer` 的自定义按钮，必须在 **window 捕获阶段**拦截 `pointerdown`/`mousedown`/`click` 并 `stopPropagation + stopImmediatePropagation`，否则抖音的 document 监听会先关闭菜单导致点击丢失。
- **类型 8 视频卡片封面兜底（`28-im-video8-fallback.user.js`）**：
  - 仅匹配 `Number(raw.type) === 8` 且数字 `itemId`（`/^\d{1,32}$/`），容器 `.MessageItemShareAwemecontainer > .MessageItemShareAwemeawemeContainer`。
  - 候选封面**只取** `cover_url_v2` / `cover_url`（仅 `https:`、去重），严禁把 `content_thumb`（作者头像）当封面。
  - 原生已有 `IMG/VIDEO/CANVAS/PICTURE` 或 `backgroundImage: url(...)` 时立即让位并移除兜底图；兜底 `<img>` 必须 `pointer-events: none` 且**不绑定任何点击监听**，避免劫持私信视频原生弹窗点击；用 `WeakMap` 记录失败 `(container -> itemId)` 防止 MutationObserver 重试风暴。

---

## 5. 直播间（`live.douyin.com`）与媒体下载/增强

### 5.1 直播间识别、FLV 流提取与礼物栏隐藏
- **直播间识别**：
  - `live.douyin.com`：路径 `/^\/\d{4,}/` 或存在 `[data-e2e="living-container"], #BottomLayout, .OperatingBarPluginContainer`。
  - `www.douyin.com`：查询串 `[?&]live_web_rid=\d+`、路径 `/^\/live(\/|$)/` 或存在 `.LivePlayer_LivingPlayer video, .xgplayer-live video` / `[data-e2e="feed-active-video"]` 内含 `[data-e2e='feed-live']`。
- **只读 FLV 提取链路（严禁 Hook `fetch`/`XHR`）**：
  - 严格只认 FLV（路径 `\.flv$` 或 `[?&]biz_protocol=flv(&|$)`），忽略 HLS（`m3u8` / `hls_pull_url_map`）。
  - 三级来源：① React Fiber（向上 35 跳读 `roomInfo.stream_url.live_core_sdk_data.pull_data.stream_data` JSON 中的 `data[tier].main.flv` 与 `sdk_params`，以及 `flv_pull_url`、`playerInstance.src`）；② 内联 `window.__pace_f` / `<script>` 文本（上限 600,000 字符、最多 40 命中，反转义 `\u0026` 与 `\/`）；③ `performance.getEntriesByType('resource')` 倒序扫描。
  - 清晰度优先级 `['origin', 'uhd', 'hd', 'sd', 'ld']`，缺失目标档位时先向下、再向上自动降级；同档位按 `vbitrate` 选最高。
- **隐藏直播礼物栏（`html.dwd-hide-live-gift`）**：隐藏 `#BottomLayout`、`[id*="BottomLayout"]`、`.OperatingBarPluginContainer`、`#PlayerLayout + div:not(#BottomLayout):not(#RightPanelLayout)`，并置 `#LeftBackgroundLayout { padding-bottom: 0; margin-bottom: 0; }` 与 `#LeftBackgroundLayout > #PlayerLayout { flex: 1 1 auto; min-height: 0; }` 让播放器撑满。
- **直播录制宿主退出**：写入 `<final>.part`（256 KiB 缓冲、每秒 flush、`STALL_TIMEOUT = 30s`），停止时 `flush + sync_all + rename`（0 字节删 `.part`）；应用退出（`WM_DESTROY`）通过 `AtomicBool + Condvar` 共享最多 `3s` 优雅收尾期限。

### 5.2 作品 ID 解析、下载引擎与截图边界
- **`aweme_id` 优先级（`/^\d{8,}$/`）**：`url:path`（100） > `url:modal_id`（96） > `url:vid`（94） > 含 `<video>` 的可见弹层/全屏容器（92） > `[data-e2e="feed-active-video"][data-e2e-vid]`（85） > 祖先 `<a href>`（70，**高于 DOM 属性**，因 React 节点复用会导致 `data-e2e-vid` 滞留旧值） > React Fiber `resolveFromFiber`（68，12 层 DOM × 20 跳 Fiber） > DOM 属性（65） > 30s 内同路由最近点击（30）。非权威来源出现多 ID 冲突时宁可拒绝也不猜错。
- **下载引擎（`downloader.rs`）关键防坑**：
  - 媒体下载客户端独立启用 `.no_proxy()`（连接超时 15s），与解析接口/更新客户端（跟随系统代理）隔离。
  - 只接受 `HTTP 200`，拒绝未请求的 `206 Partial Content`、`text/html`（防 200 风控页）与 0 字节响应；不发 `Range`，重试始终从 0 字节截断 `.part`。
  - 响应携带 `Content-Encoding`（仅接受 `gzip`/`x-gzip`/`identity`）时不可拿 `Content-Length`（压缩体积）校验解压后的写入字节数。
  - 速率守卫使用 **30s 滑动窗口（下限 20 KiB/s）**，不用累计均速（防“前快后卡死”逃逸）；仅限制 headers 超时（45s），不设整文件固定总时长上限。
  - `PartFile` RAII `Drop` 在异常/取消/panic 时自动清理 `.part`；文件名清洗过滤 Windows 保留名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`）并加并发锁。
- **截图限制**：`captureCurrentFrame()` 要求 `video.readyState >= 2 && videoWidth > 0`，CORS 污染或 DRM 画面会抛出 `SecurityError` 需如实捕获；剪贴板受限时回退 `<a download>` 保存 PNG。

### 5.3 画中画（PiP）、表情管理、推荐流增强与 AB 循环
- **画中画（`23-pip.user.js` + `main.rs`）**：
  - WebView2 不支持 Document PiP（`InvalidStateError: Internal error: no window`），必须走原生 `video.requestPictureInPicture()`。
  - xgplayer 会给 `<video>` 设 `disablepictureinpicture="true"`，需在用户手势内同步解除后再调用 `requestPictureInPicture()`。
  - 原生 PiP 窗口属 Chromium 浏览器进程（`Chrome_WidgetWin_1`，标题 `"画中画"` / `"Picture in picture"`）：宿主仅在 PiP 活跃时挂 `WH_MOUSE_LL`，用缓存的 `BrowserProcessId()` O(1) 校验归属，650ms 节流并**返回 `LRESULT(1)` 吞掉滚轮**（防止不断重置 Chromium 硬编码的 2.5s 约 40% 黑色控件遮罩），再通过 CDP `Runtime.evaluate`（`userGesture: true`）触发不可写入口 `window.__DWD_PIP_CMD__`。
  - **竖屏 9:16 最小宽度陷阱**：Chromium `VideoOverlayWindowViews` 强制最小 `284×160 DIP`（150% DPI 下 `426×240` 物理像素），竖屏拟合不可缩窄原生宽度，否则与 25ms `pin` 互相拉扯。
  - **返回标签页 vs 叉号关闭**：播放中关闭（X）会暂停视频，返回标签页保持播放（`leavepictureinpicture` 后 45ms 判断）；暂停态辅以 `WM_LBUTTONUP` 落点是否在右上角关闭区（700ms 窗口）。
  - 主窗最小化时 `document.hidden` 下抖音会停止重排滑块，新视频可能位于视口外（如 `top: 991`），选视频需放宽裁切并仅认 `[data-e2e='feed-active-video']` / `.modalPlayer`。
- **表情管理（`21-emoji-manager.js`）**：
  - `/aweme/v1/web/im/resource/list/aggregation` 忽略 `custom_page_size`，`custom_limit` 上限为 `200`；首包确认固定步长后可 4 路并发预取。
  - 透明动图 WebP 用 WebCodecs `ImageDecoder` 解码转 GIF 时，含透明像素帧必须使用 `rgba4444` + `transparent: true` + **`dispose: 2`**（防帧间残影），帧延迟按 10ms 对齐且不低于 20ms。
- **推荐流增强与快捷键（`10-frequenk-enhancer.user.js`、`22-ab-loop.user.js`、`24`/`25`）**：
  - 直播跳过判定要求卡片 `>= 75%` 可见，签名归一化数字（`/\d[\d.,+万亿]*/g -> "#"`）避免在线人数波动误判换卡，单卡最多重试 3 次；`=` 键切换跳过直播必须校验无 `Ctrl/Alt/Meta` 修饰键（防冲突 `Ctrl+=` 缩放）；PiP 切条期间（`window.__DWD_PIP_SWITCHING__`）暂停 `10` 与 `05` 后台暂停逻辑。
  - AB 循环（`22`）仅在面板打开或循环播放时跑单个 `rAF`，每 250ms 重探活跃视频避免 60fps 回流；允许 `A = 0`（严禁 falsy 判空）。
  - 收藏归档（`25`）严格只读 IndexedDB，按被动事件 URL 区分喜欢（`/aweme/v1/web/aweme/favorite/`）与收藏（`/listcollection/`、`/collect/`、`/collects/video/list/`），导出 CSV 带 UTF-8 BOM。

---

## 6. WebView2 启动、注入、多账号与缓存规律

### 6.1 脚本生命周期与启动耗时结构
- **一次性读盘**：宿主启动时 `probe_and_load_userscripts()` 将 `app/userscripts/*.js` 一次性读入内存；修改脚本后 `F5` 不会重读磁盘，**必须完全退出并重启 `DouyinLaunch.exe`** 才生效。
- **冷启动耗时规律（实测 `DY_STARTUP_TRACE=1`）**：
  - 本地窗口创建 + WebView2 Environment/Controller 初始化 + 发起导航合计仅 **`~270–390ms`**。
  - 首屏纯深黑屏（`#0F0F10`）的主耗时在 `NavigationStarting → ContentLoading`，稳定占 **`~2.3–2.4s`**（抖音主文档带 `Cache-Control: no-store`，HTML 传输本身仅 ~23ms，其余为网络/TLS/服务端 TTFB 等待）。
  - 原生暗色启动过渡层通过延迟 `ctrl.SetIsVisible(true)` + 窗口 `WM_PAINT` 居中绘制图标与「正在连接抖音…」，在 `ContentLoading + 120ms` / `DOMContentLoaded` / `NavigationCompleted`（及 6s 兜底）立即撤销，零额外依赖、不增加冷启动耗时。

### 6.2 T0 / T1 / T2 分层按需注入
- **T0（`AddScriptToExecuteOnDocumentCreated`，后台线程预构建）**：仅 `00-gm-shim.js` + `11-akface-fullscreen.user.js`（同步解析体积减少约 78%，执行耗时 `~1.4ms`）。
- **T1（`ExecuteScript` 分 3 片、片间 25ms）**：首帧 `<video> loadeddata` 或 500ms 定时器（加宿主 `NavigationCompleted + 600ms` 兜底 `WM_DWD_FALLBACK_T1`）触发：`[16, 22, 23]` → `[10]`（已核实异步 `scriptData.restore()` 初始化，无强 `document-start` 依赖）→ 其余启用脚本。
- **T2（严格按需）**：`21-emoji-manager.js` 由轻量占位按钮首次点击触发并自动接管打开；`26/27/28` 在 `/chat` 或可见 IM 容器时触发；`29` 仅在直播间路由触发。
- **并发与跨页防重**：宿主维护 `nav_generation`（丢弃过期导航的队列注入）与 `injected_groups`（单次导航幂等防重，`NavigationStarting` 与切号时清空）。

### 6.3 单实例、安全边界、多账号与缓存清理
- **单实例互斥体**：`Local\DouyinWebDesktop_SingleInstance_V2`（RAII `InstanceGuard`）；不随 `DY_DATA_DIR` 隔离，运行中无法并行起第二个 `DouyinLaunch.exe`。
- **宿主安全与恢复**：`SetAreHostObjectsAllowed(false)`、`SetIsReputationCheckingRequired(false)`；`WebMessageReceived` 校验 `is_douyin_url(source)` 白名单；渲染进程崩溃 30s 冷却自动 `Reload()`，GPU 进程崩溃重设 `SetBounds + NotifyParentWindowPositionChanged()`，最小化恢复重绘防黑屏。
- **多账号 Profile 边界**：通过 `ICoreWebView2Environment10::CreateCoreWebView2ControllerWithOptions` + `SetProfileName` 热重建；默认账号使用空名（对应 `Default`，不可删）；新建/待清理 Profile 名必须通过严格白名单（非空、`<= 48`、非 `default`、无 `..`、仅 `dwd_` 前缀的 ASCII 字母/数字/`_`/`-`）。
- **缓存白名单与 500 MB 阈值**：
  - 统计阈值：`EBWebView/Default/{Cache, Code Cache} > 500 MB` 异步推送 `cacheAlert` 角标；可选开关 `autoCleanCacheOver500MB`（默认 `false`）在下次 WebView2 创建前自动清理。
  - 允许清理目录仅限可再生缓存：`Cache`、`Code Cache`、`GPUCache`、`DawnGraphiteCache`、`DawnWebGPUCache`、`Media Cache`、`Service Worker/CacheStorage`、`Service Worker/ScriptCache` 与 `launcher.log.old`；**严禁触碰** `Cookies`、`Local Storage`、`Session Storage`、`IndexedDB`、`Preferences`、`Login Data`、`Web Data`。
  - 偏好文件（flat v1 JSON）写入须原子落盘并**始终序列化 `disabled_scripts`**（即使是空数组 `[]`），保留未知字段，损坏 JSON 不覆写原文件。
