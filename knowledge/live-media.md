# 直播、媒体下载、PiP 与增强脚本定理

## 直播间（`live.douyin.com`）与录制
- **路由识别** → `live.douyin.com`：`/^\/\d{4,}/` 或 `[data-e2e="living-container"], #BottomLayout, .OperatingBarPluginContainer`；`www.douyin.com`：`[?&]live_web_rid=\d+`、`/live` 或 `.LivePlayer_LivingPlayer video, .xgplayer-live video` / 活跃视频含 `[data-e2e='feed-live']`。
- **只读 FLV 提取** → 仅认 `\.flv$` 或 `[?&]biz_protocol=flv(&|$)`，忽略 HLS（`m3u8`）。三级顺序：① Fiber（35 跳）读 `roomInfo.stream_url.live_core_sdk_data.pull_data.stream_data`（`data[tier].main.flv` + `sdk_params`）与 `flv_pull_url`；② `window.__pace_f` / `<script>`（上限 `600,000` 字符、`40` 命中，反转义 `\u0026`/`\/`）；③ `performance.getEntriesByType('resource')` 倒序。
- **清晰度降级** → `['origin', 'uhd', 'hd', 'sd', 'ld']`，缺失目标时先向下、再向上搜索；同档位取最高 `vbitrate`。
- **隐藏礼物栏（`html.dwd-hide-live-gift`）** → 隐藏 `#BottomLayout`、`[id*="BottomLayout"]`、`.OperatingBarPluginContainer`、`#PlayerLayout + div:not(#BottomLayout):not(#RightPanelLayout)`，并清零 `#LeftBackgroundLayout` 下边距且置 `#LeftBackgroundLayout > #PlayerLayout { flex: 1 1 auto; min-height: 0 }`。
- **录制落盘与退出** → 写 `<final>.part`（256 KiB 缓冲、每秒 flush、`STALL_TIMEOUT = 30s`），拒绝 `text/html`，结束时 `flush + sync_all + rename`（0 字节删 `.part`）；应用退出（`WM_DESTROY`）所有录制任务共享 `3s` 优雅收尾期限。

## 下载引擎与 `aweme_id` 解析
- **`aweme_id`（`/^\d{8,}$/`）9 级链** → `url:path`(100) > `url:modal_id`(96) > `url:vid`(94) > 含 `<video>` 可见弹层/全屏(92) > `[data-e2e="feed-active-video"][data-e2e-vid]`(85) > 祖先 `<a href>`(70，**高于 DOM 属性**，防 React 复用滞留旧 `data-e2e-vid`) > Fiber `resolveFromFiber`(68，12 层 DOM × 20 跳) > DOM 属性(65) > 30s 同路由点击(30)。非权威多 ID 冲突直接拒绝猜测。
- **被动缓存与无水印** → `__DWD_AWEME_CACHE__` LRU 上限 `300`；视频按 `bit_rate` 降序且优先不含 `playwm`；图文判定 `medias.length > 0 && (!video || aweme_type === 68 || aweme_type === 2)`。
- **`downloader.rs` 边界** → 媒体下载客户端独立 `.no_proxy()`（连接超时 `15s`）；仅认 `HTTP 200`，拒收未请求的 `206`、`text/html` 与 0 字节；不发 `Range`，重试（最多 2 次、间隔 `400ms`）从 0 截断 `.part`；带 `Content-Encoding`（仅 `gzip`/`x-gzip`/`identity`）时禁拿 `Content-Length` 校验解码后字节数；速率守卫为 **30s 滑动窗（`>= 20 KiB/s`）**，仅限 headers 超时 `45s`、无整文件总时长上限；`PartFile` RAII 异常清 `.part`，Windows 保留名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`）加 `_` 后缀，并发上限 `4`。
- **截图** → 需 `video.readyState >= 2 && videoWidth > 0`；CORS/DRM 画面 `toBlob` 抛 `SecurityError` 须捕获，剪贴板失败回退 `<a download>`。

## 画中画（PiP）、表情与增强脚本
- **WebView2 PiP** → `documentPictureInPicture.requestWindow()` 报 `InvalidStateError` → 必须用原生 `video.requestPictureInPicture()`；xgplayer 默认加 `disablepictureinpicture="true"`，须在用户手势内同步移除。
- **PiP 滚轮与黑罩** → 原生 PiP 窗（`Chrome_WidgetWin_1`，标题 `"画中画"`/`"Picture in picture"`）属浏览器进程；仅 PiP 活跃时挂 `WH_MOUSE_LL`，用缓存 `BrowserProcessId()` O(1) 校验，650ms 节流并**返回 `LRESULT(1)` 吞掉滚轮**（防重置 Chromium 硬编码 2.5s 约 40% 黑罩），通过 CDP `Runtime.evaluate(userGesture: true)` 调不可写入口 `__DWD_PIP_CMD__`。
- **竖屏 9:16 最小宽** → Chromium 强制最小 `284×160 DIP`（150% DPI 下 **`426×240` 物理像素**）→ 竖屏拟合禁缩窄原生宽度，否则与 25ms `pin` 互相拉扯。
- **返回标签页 vs 叉号** → 播放中点叉暂停、返回标签页保持播放（`leavepictureinpicture` 后 `45ms` 判定）；暂停态辅以 `WM_LBUTTONUP` 是否落于右上角关闭区（`700ms` 窗口）。主窗最小化时滑块可能位于视口外，切条仅认 `[data-e2e='feed-active-video']` / `.modalPlayer`。
- **表情管理** → `/aweme/v1/web/im/resource/list/aggregation` 忽略 `custom_page_size`，`custom_limit` 上限 **`200`**，首包确认步长后可 4 路并发；WebCodecs 解码透明动图 WebP 转 GIF 时，含透明像素帧须用 `rgba4444` + `transparent: true` + **`dispose: 2`**（防残影），帧延迟按 10ms 对齐且 `>= 20ms`。
- **推荐流增强 / AB / 归档** → 直播跳过要求 `[data-e2e='feed-live']` 可见 `>= 75%`，签名归一化数字防人数抖动，单卡最多 3 次；`=` 键必须校验无修饰键（防冲突 `Ctrl+=`）；PiP 切条期（`__DWD_PIP_SWITCHING__`）暂停 `10` 与 `05`；AB 循环仅在打开或循环态跑单 `rAF`（250ms 重探视频，允许 `A = 0`）；收藏归档严格只读 IndexedDB，按被动 URL 区分喜欢/收藏，CSV 带 UTF-8 BOM。
