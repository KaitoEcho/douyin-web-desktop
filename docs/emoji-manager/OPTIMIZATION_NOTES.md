# 项目经验总结与 v2.0.0 → v2.2.0 优化记录

本文件汇总 v1.0 → v2.2 的全部踩坑、上网与 GitHub 研究结论、落地代码与实测数据。

## 1. 接口与数据层（逆向抖音网页版 bundle）

来源：本机 WebView2 缓存与 CDN 下载的抖音网页版 JS chunk（模块 808019、599090、20923、64190）。

- 拉取收藏表情：`GET /aweme/v1/web/im/resource/list/aggregation`，参数 `scenes=CUSTOM_STICKER_PAGE&custom_cursor=<cursor>&custom_page_size=20`；响应 `custom_sticker_page_list.resources[0].stickers[]`、`next_cursor`、`is_completed`。
- 删除收藏表情：`POST /aweme/v1/web/im/resource/sticker/collect`，参数 `sticker_type=2&action=0&sticker_ids=[<id_str>]&sticker_uri=<animate_url.uri>&sticker_url=<animate_url.url_list[0]>`。
- 请求走页面上下文 XHR，由页面安全 SDK（bdms / byted_acrawler）自动追加签名参数；未签名的独立世界 XHR 返回纯文本 `blocked`。

### 关键坑与实测结论

| 坑 | 实测证据 | 对策 |
|---|---|---|
| `success_items` 只是回执 | 传不存在的假 ID，action=0 仍返回 `status_code=0` 且回显该 ID | 删除后重拉全部分页逐张核对，以服务端列表为准 |
| `id` 数值被 JSON 四舍五入 | 596 张中 544 张 `id` 与 `id_str` 不一致（6810738029376831492 → 6810738029376831000） | 删除/搜索/展示统一用 `id_str` |
| `sticker_ids` 格式 | `["123"]` 返回 `status_code=5 参数不合法` | 拼 `'['+idStr+']'` 不带引号 |
| action 语义 | 0 移除收藏，1 添加收藏 | 删除固定 `action:'0'` |
| 未签名被拦截 | iframe 独立世界 XHR 返回 `blocked` 文本；主世界 XHR 正常 | 解析失败时注入页面脚本 + CustomEvent 桥接重发 |
| 图片 CDN 不能改尺寸 | `:0:0.webp` 改 `:240:240.webp` 等全部加载失败（签名覆盖路径） | 不改 URL，靠虚拟化 + 并发队列控制解码 |
| 官方表情面板内存缓存 | 脚本绕过页面 store，外部删除后官方面板可能仍显示旧列表 | 提示刷新页面；脚本自身每次打开超 15s 重新拉取并带 no-cache 头 |

## 2. 性能：全量 DOM → 虚拟网格 + 图片调度

### 2.1 v1 卡顿根因

- 587 张卡片全量常驻（约 3000 节点）；每卡 2 处 `backdrop-filter: blur`，每卡 2 层渐变背景与 hover 过渡。
- 所有图片同时懒加载，滚动时几十张大 WebP 同时解码。
- 框选每次 pointermove 遍历全部卡片读取 `getBoundingClientRect()`，触发强制回流。

### 2.2 v2 落地优化

1. 定步长虚拟网格：1707 宽窗口下 12 列、124px 方形卡、行高 138px、overscan 1 行；只挂载可视区约 84 + overscan 12 = 96~120 个卡片；元素池复用；滚动帧内只处理进出视区的行，不给已有卡片重复写属性/样式。
2. 卡片 DOM 瘦身到 3 个节点（`div.card` + `button.circle` + `img.card-img`）：序号徽标改 CSS `::before { content: attr(data-idx) }`，勾号改 CSS `::after` 边框绘制；每卡去掉 backdrop-filter 与渐变，加 `contain: layout style paint`。
3. 滚动调度：passive scroll 监听 + 单 rAF 守卫；`.body { overflow-anchor: none }`；`.vcanvas { contain: layout style }`；滚动时给 body 加 `.is-scrolling` 禁用卡片/图片过渡与 hover 提升，停止 150ms 后恢复（参考 TanStack Virtual isScrolling 重置 150ms 与 Immich suspendTransitions）。
4. 图片加载管理器（8 并发上限）：
   - 优先级：当前视口卡片进高优队列；overscan 卡片进预取队列，滚动中不启动，停止 150ms 后才加载。
   - 每张图独立 `load/error` 监听 + token 校验；卸载/回收/重绑时取消监听、`removeAttribute('src')`、释放并发计数；旧事件不会写入新卡片。
   - 失败沿 `url_list` 回退，全部失败标记 `broken`；`fetchPriority` 区分 high/low。
5. 框选改为内容坐标数学命中：拖拽开始记录 content 起点，命中只用列数/行高/gap/padding 与行列公式计算，不读卡片 DOM rect；滚动时起点在内容坐标固定，自动滚动持续累积选中；4px 启动阈值；停止时终算一次。
6. 删除/核对后记录并恢复滚动锚点（首个可见卡片 ID + 视口偏移），列表更新不跳位。
7. 搜索缓存 `state.visible`、统计 O(1)；`clearMounted`/`unmountCard` 取消图片并清空 token/队列。

### 2.3 最终实测数据（WebView2，登录测试配置，587 张）

| 指标 | 结果 |
|---|---|
| 网格布局 | 12 列，卡宽 124px，49 行，总高 6802px |
| 常驻 DOM 卡片 | 初始 96，滚动峰值 120（优化前 587） |
| 滚动 70px/帧 × 90 帧 | 平均 4.23ms，p95 7.80ms，max 10.70ms（60fps 预算 16.7ms） |
| 空闲图片加载 | 初始 96/96 ok，0 broken；滚到底空闲后 83/83 ok，0 broken |
| 快速跳到底 300ms | 52/83 已加载（滚动中可见优先、8 并发） |
| 自动滚动拖选 | 550ms 内 scrollTop 0 → 2426，累积选中 24 张，包含 194~254 等后续行 |
| 单行拖选 2..12 | 精确选中 11 张；已选起拖取消精确 |
| 大图预览导航 | 首张左箭头禁用；下一张 / → / ← 切换正确 |

> 说明：早期使用未加并发队列的版本在并行任务下测得 avg 6.56~16.47ms、p95 16~34ms、max 23~98ms，波动来自图片解码突发与系统负载；加图片调度与滚动禁用过渡后，空载稳定在 4.23ms avg / 10.7ms max。

### 2.4 调试中发现并修复的 bug

- `dragTick` 调用了旧函数名 `updateMarqueeAndSelection`（实际为 `updateDragSelection`），导致自动滚动 rAF 循环第一帧抛错终止；修正后自动滚动正常（由拖选自动滚动测试发现）。
- 视口坐标框选在自动滚动时会把滚出上边缘的选中项还原；改为内容坐标框选后累积选中正常。
- 卡片回收未清 `co.src` 会导致同 URL 重挂载不重新加载；已在 `clearMounted` / `unmountCard` 清空。
- 图片池复用后旧 load/error 事件可能串写新卡片；改为 per-job 监听 + token + cancel。

## 3. UI 重设计（v2）

参考：Vercel Geist Minimal（纯黑、8px 网格、极低对比边框、排版对比）；Linear/Raycast（zinc 表面、微边框、单强调色、tabular 数字）；shadcn/ui 与 cal.com 的 CSS 变量/边框/选区规范；Immich/Photoview 图库卡片与勾选交互。

### 3.1 Design tokens

- 画布 `#0a0b0f` + 顶部极淡径向强调光 `rgba(255,59,92,.07)`；头部 `#0b0c11`；工具栏 `rgba(255,255,255,.015)`
- 卡片 `#11131a`，边框 `rgba(255,255,255,.055)`，hover `#141722` + `rgba(255,255,255,.17)`
- 主文字 `#f3f4f6`，次 `rgba(243,244,246,.55)`，弱 `.34`；强调色唯一 `#ff3b5c`
- 圆角：卡片 16、输入框 11、按钮 9~10、勾选圆与胶囊 999
- 阴影克制：hover 卡片 `0 12px 28px rgba(0,0,0,.42)`；弹窗 `0 30px 90px rgba(0,0,0,.65)`；toast `0 14px 40px rgba(0,0,0,.55)`
- 动效 150~180ms `cubic-bezier(.2,.8,.2,1)`，只动 transform/opacity/border-color/background；滚动中禁用过渡

### 3.2 布局与组件

- 头部 60px 三栏 Grid：品牌 Logo + 数量 chip 左；搜索框居中（max 440px）；刷新/关闭图标按钮右。
- 工具栏单行：统计、幽灵按钮（全选/反选/清空）、指定输入框 + 「选中指定」、右侧主按钮「删除选中 N」（0 选中禁用变暗）。
- 卡片：26px 右上角圆圈（半透明底无模糊，选中填充强调色 + CSS 勾号弹入），左上角 10px 序号；选中态 1.5px 强调描边 + 卡片内图片缩放 0.955 微反馈。
- 大图预览：居中舞台 + 元信息 + 复制 ID/选择/删除/关闭；两侧圆箭头 + 键盘 ←/→ 切换；背景模糊。
- 确认弹窗：最多 16 张缩略图 + 剩余计数、模糊遮罩、主按钮带数量；加载/错误/空态居中卡片；toast 底部胶囊。

## 4. 上网查询与 GitHub 进修成果

### 4.1 派出的研究子 agent

已创建名为「GitHub Frontend Researcher」的子 agent，实际查阅了以下仓库源码与文档，并产出 P0/P1/P2 改造清单（未改本地文件）：

- TanStack Virtual：`packages/virtual-core/src/index.ts`、`scroll-classifier.ts`、`react-virtual/src/index.tsx`
  - 默认 `overscan=1`；passive scroll；`isScrolling` 重置延迟 150ms；rAF 单守卫；directDomUpdates 支持 transform/position 两种写入模式；scroll-classifier 避免写 scrollTop 回显触发多余重渲染。
- bvaughn/react-virtualized：`Grid/defaultCellRangeRenderer.ts` 滚动期间缓存复用 cell、滚动结束丢弃。
- wellyshen/react-cool-virtual：`src/useVirtual.ts` overscanCount=1、passive + rAF、debounce 重置 isScrolling。
- Akryum/vue-virtual-scroller：`useRecycleScroller.ts`、`utils/viewStyle.ts`、`RecycleScroller.vue` 池化复用，position 默认 -999999 隐藏，transform 与 position 两种样式模式。
- immich-app/immich：`VirtualScrollManager`（suspendTransitions）、`Thumbnail.svelte`（勾选按钮 stopPropagation/preventDefault、role=checkbox、aria-checked、滚动中清除长按、视口外加载 skipFade、GIF 仅 hover 加载动态）、`image-loader.svelte.ts`（destroy 时移除监听/取消/remove）、`AdaptiveImageLoader`（highestLoadedQualityIndex 防旧图覆盖）、`AssetMultiSelectManager`（anchor + candidates）。
- ente-io/ente：`PhotoSelectionGrid.tsx` react-window FixedSizeList（tileSize 148、gap 10、padding 24、overscanCount 2、useIsScrolling）。
- LycheeOrg/Lychee：`dragAndSelect.ts`（4px 阈值、交互元素黑名单、缓存几何框 O(1) 命中、snapshot 旧选择、swallowNextClick、100ms 节流 + pointerup 终算）、`virtualAlbumRows.ts`（7000+ 项 O(1) 查表几何）、`thumb-asset-service.ts`（LRU、refCount、AbortController、失败重试一次后占位）。
- photoview/photoview：缩略图 300ms 透明度、4px 轮廓、IntersectionObserver rootMargin。
- 设计系统：shadcn/ui `apps/v4/app/globals.css`、cal.com `apps/web/styles/globals.css`、immich `web/src/app.css`，以及公开的 Vercel Geist / Linear 暗色规范文章。

### 4.2 根据研究实际落地的改动

- 图片加载队列（并发 8、可见高优、overscan 滚动停止 150ms 后加载、卸载取消、token 防串写、失败回退）——对应研究 P0-1。
- `isScrolling` + 150ms 空闲重置 + 滚动时禁用过渡——对应 P0-2。
- 固定槽位复用、区间未变不写 DOM、左/上定位不使用长期 will-change/translate3d（避免 100+ 合成层）——对应 P0-3。
- 框选内容坐标 O(1) 数学命中 + 自动滚动 + 4px 阈值 + 终算——对应 P0-4。
- 删除后滚动锚点恢复——对应 P0-5。
- 卡片 DOM 降到 3 节点、CSS 勾号/序号、圆点视觉与点击隔离、大图键盘 ←/→ 与箭头——对应 P1。
- 不采用/留作 P2：Shift 范围选、静态首帧动图分离（CDN 只提供同一动态 WebP URL）、可访问性全量增强。v2.1.0 因下载与拖出需要已引入有界 File 缓存（160 张 LRU）、请求去重与选中项后台预取。

### 4.3 网查参考链接

- web.dev: Virtualize large lists with react-window — https://web.dev/articles/virtualize-long-lists-react-window
- TanStack Virtual — https://github.com/TanStack/virtual
- react-virtualized — https://github.com/bvaughn/react-virtualized
- react-cool-virtual — https://github.com/wellyshen/react-cool-virtual
- vue-virtual-scroller — https://github.com/Akryum/vue-virtual-scroller
- Immich — https://github.com/immich-app/immich
- Ente — https://github.com/ente-io/ente
- Lychee — https://github.com/LycheeOrg/Lychee
- Photoview — https://github.com/photoview/photoview
- shadcn/ui — https://github.com/shadcn-ui/ui
- cal.com — https://github.com/calcom/cal.com
- Vercel Design System / Geist Minimal — https://www.getdesignsystem.io/catalog/vercel 、https://designmd.app/library/vercel-geist-minimal
- Linear dark UI 规则 — https://agenttaste.dev/blog/linear-dark-ui-design-rules-for-claude-code
- GreasyFork 抖音私信表情包导出器（早期交互参考）— https://greasyfork.org/zh-CN/scripts/580229

## 5. 后续可选优化（P2）

- Shift + 点击范围选中（anchor + 当前筛选列表区间）。
- 图片解码并发从 8 做 4/6/10 A/B 并配合 PerformanceObserver('longtask') 观测。
- 有界 LRU blob 缓存（若 CDN 响应不能稳定命中 HTTP 缓存）。
- 可访问性：卡片键盘焦点、aria-live 计数、弹窗初始焦点放取消。

## 6. v2.1.0：下载到本地与长按拖出

### 6.1 目标与交互设计

- 下载单张：大图预览内「下载」按钮，或只选中 1 张时点「下载选中」/ Ctrl+S，调用系统「另存为」对话框。
- 批量下载：选中多张后点「下载选中」/ Ctrl+S，调用文件夹选择器（mode: readwrite），逐张写入所选文件夹并显示进度条与「停止」；不打包 zip，避免重复加载整份内容到内存。
- 长按拖出：按下卡片即开始准备文件，320ms 后卡片抬起并显示悬浮提示；按住已勾选卡片拖出全部已选，按住未勾选卡片只拖该张；Alt+按下立即进入可拖状态。最多 50 张，超出时提示改用下载。

### 6.2 文件获取与缓存

1. 拉取顺序：对 item.urls 逐个尝试，每个 URL 依次尝试 fetch(mode:cors, credentials:omit, cache:force-cache) → XHR responseType=blob → GM_xmlhttpRequest(responseType:blob) → window.__dyHttp(base64 blob)。正常场景第一步即可成功，且命中的是网格已加载的 HTTP 缓存。
2. 实测：页面直接 fetch 抖音 CDN 成功（status 200，image/webp，34220 B）；GM_xmlhttpRequest 也成功（blob 34220 B，但 shim 构造的 Blob 无 type，已按 URL 扩展名补 MIME）。
3. 缓存：idStr → File 使用 Map 做 LRU（上限 160，命中时移到队尾）；idStr → Promise 做并发去重，settle 后清理；File 名称格式 douyin_emoji_<idStr>.<ext>，扩展名按 blob.type 判定，缺失时取 URL 后缀，默认 webp。
4. 预取：选中变化 350ms 防抖后，对 1~24 张已选项后台预取；长按按下瞬间也会对当前单张或选中组开始准备，通常 320ms 抬起时文件已就绪。

### 6.3 长按拖出实现

- 状态机 longPress：{ items, idSet, x, y, timer, cancelTimer, ready, nativeStarted, errors }。指针按下时创建并绑定 prepareDragFiles；320ms 定时到且未进入框选则 ready + showLift；Alt 按下直接 ready。
- 抬升视觉：给已挂载且属于 idSet 的卡片加 .lifting（缩放、强调描边、阴影、z-index），同时显示 drag-hint 胶囊，跟随指针并夹在视口内；文案随缓存进度变化（正在准备文件 x/N → 按住拖动到其他应用 · N 张 / 超过上限提示）。
- 框选互斥：指针移动超过 4px 且尚未 ready 时取消长按定时器并进入原有框选；ready 后 pointermove 只更新提示，不再进入框选，让浏览器正常发起原生拖拽。
- dragstart 闸门：只有 longPress.ready 且非忙碌才放行，否则 preventDefault；文件未全部缓存则拦截并提示（准备中 x/N 或失败数），加 drag.blocked 阻止误框选；超过 50 张直接拦截并提示改用下载。放行时 effectAllowed='copy'，dt.items.add(File) 逐个加入文件，setDragImage 使用离屏 96px 缩略图（首张图 + 多选时右上角「N 张」徽标，带 data-dq-drag-ghost 标记）。
- 生命周期：拖出开始后浏览器会先派发 pointercancel，此时保留 longPress（抬起/提示/缩略图不消失）直到 dragend；dragend 清理缩略图、抬升类、提示、拖拽状态并抑制随后的 click。另有 20s 拖动兜底定时器、1.5s pointercancel 后未进入原生拖拽的兜底清理，window blur 也会在未开始原生拖拽时清理。
- 实测：合成 DragEvent + DataTransfer 在 WebView2 中验证单张 1 个 File、多选 3 个 File（顺序与名称正确、类型 image/webp、大小与 CDN 一致），缩略图与徽标存在，pointercancel 后保持、dragend 后清理；快速 dragstart 被拦截且框选仍选中 11 张；超过 50 张被拦截；长按后松手不拖则清理并允许正常点击打开大图。

### 6.4 下载实现

- 必须在用户手势同步栈内先调用 showSaveFilePicker / showDirectoryPicker（不能 await 之后才调用），之后才 await 句柄与文件获取。
- 单张：showSaveFilePicker 传 suggestedName 与图片类型 accept 列表 → 获取 File → handle.createWritable() → write(file) → close()；AbortError（用户取消）静默复位；其它拒绝（SecurityError/NotAllowedError 等）或 API 缺失时回退 blob URL + <a download> 触发浏览器下载。
- 多张：showDirectoryPicker({mode:'readwrite'}) → 对每张 getFileHandle(file.name, {create:true}) → createWritable / write / close，逐张更新进度与失败计数，支持停止；取消选择静默复位；API 缺失或被拒时逐张 160ms 间隔触发浏览器下载回退。
- 单张走 downloadOne（含「下载选中」只选 1 张的情况）；多张走 downloadSelected。进度 UI 仅批量下载或删除时显示，单张下载不隐藏主按钮，避免闪烁。
- 实测：WebView2 中 showSaveFilePicker / showDirectoryPicker 均存在，带用户手势调用会进入原生对话框并保持 pending（自动化环境未实际点击对话框，落盘写入路径用假句柄校验字节数与文件名）；取消、回退、批量 3 张写入与取消均已覆盖。

### 6.5 自动化验证记录与边界

- 全量探针（WebView2，584 张）：lightbox 单张下载、Ctrl+S、下载选中单张、取消、回退、批量 3 张、批量取消、单张长按拖出、多选 3 张拖出、快速拖动+框选、超过 50 张、长按取消、拖拽缩略图生命周期、单行/自动滚动框选、大图导航、搜索空态、合成删除核对全部通过；无 console error / window error。
- CDP 可信鼠标测试：Input.dispatchMouseEvent 在 WebView2 中按下 520ms 可触发抬起与提示（lifting=1、hint 正确）；但 CDP 的鼠标坐标为屏幕/视口混合映射，连续 move 会产生偏移指针事件，简单 draggable 对照元素同样未触发 dragstart，因此无法用 CDP 在本环境自动完成原生拖拽起手；改用标准 DragEvent + DataTransfer 合成事件验证数据填充与清理。真实跨应用拖放（拖到桌面/聊天窗口）需人工确认。
- 快捷键：下载为 Ctrl/Cmd+S（预览打开时下载当前张，否则下载选中）；拖出为长按 320ms，或按住 Alt 立即进入可拖状态。

## 7. 后续可选优化（续）

- 拖出成功后可在 toast 或状态栏给一次性轻微反馈（当前拖放由操作系统接管，不做 toast 避免拖拽结束后突兀）。
- 如后续需要一次拖出超过 50 张，可改为先打包或限制扩大并测试系统拖放性能。

## 8. v2.2.0：下载格式转换（PNG / JPG / GIF）

### 8.1 需求与交互

- 抖音 CDN 返回的表情原文件是 WebP，旧软件、旧版 Photoshop 与部分聊天工具不识别，下载下来不能直接用。
- 工具栏与大图预览各放一个格式下拉框，双向同步并持久化到 localStorage（key `dq_emoji_dl_format_v1`），选项：自动 (PNG/GIF)、WebP 原图、PNG、JPG、GIF。
- 默认 auto：静图 → PNG（无损保留透明），动图 → GIF（保留动画与透明）；这样默认下载结果一定不是 WebP。
- 显式选择：WebP 原图保持原文件不动；PNG/JPG 对动图取第一帧；GIF 对静图输出 1 帧；JPG 透明处先铺白底（#fff），质量 0.92。
- 格式设置只影响下载，长按拖出仍走 File 缓存中的原文件，避免 24 张动图在后台预取时逐张编码拖慢准备。
- 文件命名 `douyin_emoji_<idStr>.<ext>`，扩展名与实际内容一致；转换失败自动回退原 WebP 并在 toast 中标注「转换失败，已保存原 WebP」及原因。

### 8.2 解码：WebCodecs ImageDecoder

- WebView2（Chromium 158）与 Chrome/Edge 94+ 提供全局 ImageDecoder，`ImageDecoder.isTypeSupported('image/webp')` 为 true。
- 实测 `new ImageDecoder({ data: arrayBuffer, type, preferAnimation: true })` → await `decoder.tracks.ready` → `selectedTrack` 得到 `animated`、`frameCount`；`decoder.decode({ frameIndex: i })` 返回 VideoFrame；`duration` 单位为微秒（100000 = 100ms），首帧偶有 0（编码时按 100ms 默认值处理）。
- 实测样本尺寸比卡片显示的 240 缩略图大：静图 504×493、504×504、571×576、1196×1260；动图 534×400×20 帧（100ms/帧）、640×640×21 帧（90ms/帧）、398×450×22 帧、429×500×17 帧、520×520×21 帧。
- 无 ImageDecoder 或类型不支持（如 SVG）时回退 HTMLImageElement + canvas：
  - 通过 RIFF/WEBP 头解析 VP8X 的 animation 位或 ANIM/ANMF chunk 判断 WebP 是否动图。
  - 静图/首帧继续转 PNG/JPG；动图转 GIF 需要逐帧解码，缺少 ImageDecoder 时抛出错误并回退保存原 WebP。
- 资源释放：每帧 drawImage 后立即 frame.close()；转换完成在 finally 中 decoder.close()。

### 8.3 编码：PNG/JPG 用 canvas，GIF 用内置 gifenc 1.0.3

- PNG：canvas.toBlob('image/png')，保留 alpha 透明；JPG：先填白底再 drawImage，canvas.toBlob('image/jpeg', 0.92)。
- GIF 编码选用 GitHub 上成熟的 gifenc（mattdesl/gifenc v1.0.3，MIT，minified ESM 约 9 KB），转换为内部 IIFE 嵌入用户脚本，保留 MIT 声明；无外部运行时依赖、无 Worker，直接在 WebView2 主线程编码。
- 逐帧流程：getImageData → quantize(256) → applyPalette → GIFEncoder.writeFrame(index, w, h, { palette, delay, repeat: 0, transparent, transparentIndex, dispose })。
  - 无 alpha 帧用 rgb565 调色板（更高色彩精度）；含 alpha 帧用 rgba4444 + oneBitAlpha: true + clearAlpha，使透明像素映射到 palette 中 alpha=0 的索引，并开启 1-bit 透明。
  - 透明帧 dispose=2，避免透明动画帧间残影；每帧传 palette 写局部色表换取更准确的逐帧颜色（首帧同时成为全局色表）。
  - 帧延迟 delay 取 VideoFrame.duration/1000 毫秒，最低 20ms，缺失按 100ms；repeat: 0 无限循环（实测 gifenc 多帧传 repeat 只写一次 NETSCAPE2.0 扩展）。
  - 动图最长边超过 960px 时等比缩到 960px 以控制体积；帧数上限 1000；每 6 帧 await sleep(0) 让出主线程，进度 UI 可刷新。
- 性能实测（WebView2）：534×400×20 帧 670ms，生成 1166557 B（1.11 MB）GIF，回读 20 帧、首帧 100ms；640×640×21 帧 652ms，生成 2103236 B（2.10 MB）GIF，回读 21 帧、首帧 90ms。静图 PNG/JPG 为数十毫秒级。
- GIF 体积显著大于 WebP 是格式无帧间压缩导致（如 640×640×21 帧 WebP 231 KB → GIF 2.1 MB），文档与 README 已说明。

### 8.4 下载与文件选择器的配合

- 单张下载：若格式为 WebP 原图，仍在用户点击同步栈内先调用 showSaveFilePicker；若需要转换，先 await prepareDownloadFile(item, fmt) 得到最终扩展名与内容，再以实际文件名调用 showSaveFilePicker，避免出现「.png 句柄写入 WebP 内容」的错配。
- 用户激活验证：WebView2 中通过 CDP Runtime.evaluate(userGesture: true) 在 await 600ms 后调用 showSaveFilePicker，Promise 保持 pending（原生对话框打开），说明切换为「先转换再弹窗」仍在 transient activation 有效期内；若极慢动画超过激活窗口，showSaveFilePicker 拒绝（SecurityError）后自动回退 anchor 下载，文件名仍正确。
- AbortError（用户取消另存为）静默返回并复位状态；其他拒绝或 API 不存在走 blob anchor 下载。
- 批量下载：选文件夹后逐张 prepareDownloadFile → getFileHandle → createWritable/write/close；每张后 await sleep(0) 刷新进度；汇总 fallbackCount 与 fail 并分别提示；取消文件夹选择不写任何文件并复位；目录写入路径与无目录 API 的 anchor 回退路径都支持格式转换。
- 单张快捷键 Ctrl/Cmd+S、大图下载按钮、工具栏「下载选中」（1 张时路由到 downloadOne）全部走同一套格式转换逻辑。

### 8.5 实测记录（WebView2，584 张测试列表）

- 静态自动：34220 B WebP → 300948 B PNG（504×493，89504e47），toast「已保存：…png（293.9 KB）」
- 动图自动：133998 B WebP → 1166557 B GIF（20 帧，534×400，100ms/帧，670ms）
- 640×640×21 帧直调 prepare：652ms，2103236 B GIF，21 帧，首帧 90ms
- 显式 WebP：34220 B 原文件；显式 JPG：76633 B、504×493；显式 PNG（动图）：182570 B、1 帧；显式 GIF（静图）：62612 B、504×504、1 帧
- 批量 3 张自动：756ms 写出 png+gif+png，toast「已保存 3 张（自动 PNG/GIF）到文件夹「fmt-dir」」；取消无写入且状态复位
- 透明 SVG 64×64 → PNG 892 B、GIF 260 B，回读角落像素 alpha 均为 0（透明保留）
- 模拟 ImageDecoder 缺失：静图仍经 img/canvas 转 PNG；动图回退原 .webp 且 fallback=true、error=当前环境不支持动图转 GIF
- picker 被拒（SecurityError）：回退 anchor，download 文件名 douyin_emoji_<id>.png
- 回归：长按拖出 1 个 File（原 .webp）、缩略图与清理正常；格式下拉框 toolbar/lightbox 同步并写入 localStorage；无 console error / window error
- 自动化边界：真实系统「另存为/选择文件夹」对话框的点击落盘与真实 OS 跨应用拖放未自动操作，已用假句柄校验写入文件名/字节、用 ImageDecoder 回读校验格式/帧数/尺寸，并在 WebView2 中验证 API 会进入原生对话框。

### 8.6 第三方许可

- gifenc v1.0.3，MIT License，Copyright (c) 2017 Matt DesLauriers，https://github.com/mattdesl/gifenc ；已嵌入 `douyin-emoji-manager.user.js` 与 `21-emoji-manager.js`，源码头部保留归属与许可注释，并登记在 `douyin-web-desktop/docs/THIRD_PARTY_DEPENDENCIES.md`。

## 6. 列表读取优化（v2.2.1，2026-12-16 实测）

- 参数探测：`custom_page_size` 传 20/50/100/200 均返回固定 79 条（`next_cursor=79`、`total_counts=474`），该参数被服务端忽略；GitHub 项目 ZhangYukwiver/DouyinDataReview 使用的是 `custom_limit`，实测 `custom_limit` 传 50/100/200 分别返回 50/100/200 条，传 500 封顶返回 200 条。
- 顺序拉取：`custom_limit=200` 分 3 页（游标 0/200/400，页大小 248/242/221ms，合计 474 条，第 3 页 `is_completed=true`）；此前 79 条/页顺序 6 页含人为间隔 1573ms。
- 并发验证：游标 0/200/400 三页并发实测 258ms，返回条目与顺序拉取逐条一致（474 个唯一 ID）；越界游标 474/600 返回 `code=0, count=0, is_completed=true`，不会报错。
- 实现：改用 `custom_limit=200`；先请求首页并确认步长，再按 `total_counts` 与固定步长推导剩余页游标，最多 4 页并发预取；缺少 `total_counts` 或游标步长异常时自动回退顺序拉取，单页失败仍按原有错误处理。
- 渐进渲染：首页到达后经定时器延后一帧再渲染（同批内全量完成则取消，只做一次最终渲染）；加载中允许浏览/滚动，删除/全选/下载仍禁用；全量完成后保持滚动位置。
- 应用内实测（`custom_limit=200`）：首屏 200 张 238ms，全量 474 张 465ms，缓存重开 4ms；改前为 79 张 208ms / 全量 586ms。
- 缓存：列表仅保存在页面内存；15 秒内重开直接显示，超时先显示缓存再后台静默刷新，刷新失败保留旧列表。
