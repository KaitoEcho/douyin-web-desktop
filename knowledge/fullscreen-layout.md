# 风控、全屏与页面布局定理

## 风控与取证前提
- **全局网络钩子** → 抖音安全 SDK 在 page world 接管 `XMLHttpRequest` 自动签名 `/aweme/v1/web/*`；篡改全局 `fetch`/`XHR` 触发 Argus 403，隔离上下文直发未签名 XHR 返回纯文本 `"blocked"` → **严禁篡改全局 `fetch`/`XHR`**；元数据优先读 React Fiber，确需同源签名请求须通过 page world `<script>` + `CustomEvent` 桥接并带 `withCredentials=true`、`uifid`（`UIFID`/`UIFID_TEMP` Cookie）与 `webid`（`localStorage.user_unique_id`）。
- **选择器稳定性** → 短哈希类名随发版漂移 → 优先级固定为 `id` / `data-e2e` / 稳定语义类（`.xg-right-grid`、`.xgplayer`、`.modalPlayer`、`.messageMessageListlist`） > 结构+几何校验 > 哈希类（禁作唯一依赖）。
- **UI 取证** → `DY_REMOTE_DEBUG_PORT=9223`（仅纯数字）暴露 `http://127.0.0.1:9223/json/list` → UI 改动前必须先抓 `getBoundingClientRect()`、`getComputedStyle()`、`elementFromPoint()` 与祖先链，禁凭猜测覆盖原生外边距。

## 全屏三态与层叠
- **网页全屏（CSS）** → `.isCssFullScreen` / `.xgplayer-is-cssfullscreen` 铺满视口，`document.fullscreenElement === null` → 无 Top Layer 遮挡，与私信/弹层完全兼容（推荐主力模式）。
- **无边框窗口全屏** → Win32 去边框铺满屏幕，`document.fullscreenElement === null` → 与网页全屏可组合（推荐主力模式）。
- **原生全屏（Top Layer）** → `document.fullscreenElement !== null` 时浏览器用黑色 `::backdrop` 遮挡全部外部节点；`[data-e2e="im-dialog"]` 位于 `#root > #im-entry-vmok-popup-portal`（在 `fullscreenElement` 外），原生全屏下打开私信必被挡黑 → **禁用原生全屏入口**。
- **原生全屏禁用策略** → `.xgplayer-fullscreen { display: none !important; }`；捕获阶段 `keydown` 仅在 `!isComposing && !ctrlKey && !altKey && !metaKey && !shiftKey` 且非 `INPUT`/`TEXTAREA`/`isContentEditable`/`[contenteditable="true"]` 时拦截裸 `H`/`h`（放行 `Y`）；`#dwd-modal-fs-btn` 遇意外 `document.fullscreenElement` 时先 `exitFullscreen().catch(()=>{})` 再切换无边框。
- **`#slidelist` 与 `fullscreen_capture` 禁区** → `#slidelist` 为纵向 `flex-direction: column`，直接子节点 `div.fullscreen_capture` 原为 `height: 0; position: static` → **严禁**对其设 `flex: 1 1 100%`（会纵向撑满全屏吞掉底栏全部点击）；**严禁**在 `pointerdown` 捕获阶段同步调用 `exitFullscreen()`（视口切变会打断 `click`）；**严禁**注入 `data-dwd-fs-*` 强制重排属性（破坏 swiper 切视频）。

## 控制栏、弹层与伴侣胶囊
- **空占位 IM 节点** → 推荐页常驻 `<div data-e2e="im-dialog">`（`display: block; visibility: visible`，rect `0×0`）→ 判定 IM 可见必须同时满足 `display !== 'none' && visibility !== 'hidden' && rect.width > 0 && rect.height > 0`。
- **`.xg-right-grid` 顺序** → `display: flex; flex-direction: row-reverse`（DOM `0..N` 视觉从右向左：全屏、网页全屏、音量、PiP、稍后再看、倍速、清晰度、清屏、连播）→ `#dwd-modal-btn-group`（自身 `row`）统一 `grid.appendChild(group)` 置末尾，视觉稳定在 `连播`/`清屏` 最左侧，不改原生边距。
- **私信图文窄底栏** → 图文 `.modalPlayer` 底栏仅含音量（`32px`）+ 清屏（`68px`），隐藏全屏后 `.xg-right-grid` 实测宽 **`94px`** → `visibleGridRect()` 宽度下限必须 **`>= 48`**（`height` `22..68`，`left >= vw*0.15`，`|gr.bottom - or.bottom| <= 40`），否则误退回 `drawer` 态致 `#dwd-dock` 遮挡互动列且底栏无按钮组。
- **原生切换列对齐** → `.xgplayer-playswitch` 须排除 `.filter-bg` 克隆且含 `video-switch-prev/next-arrow`，`width >= 20 && height >= 30 && clippedRatio >= 0.6` 且经 `elementsFromPoint` 确认未遮挡，取 `computedStyle.right + 1px`。
- **详情页 `<aside>`** → `/video/`、`/note/` 右侧静态推荐栏为 `<aside>` → 详情页抽屉避让仅匹配 `[data-e2e="im-dialog"]` 且跳过 `findNativeSwitchRect`。
- **动画同步** → 高频 `rAF` 轮询导致回流卡顿 → 仅用 `MutationObserver`（`WeakSet` 防泄漏）+ `ResizeObserver`（`WeakSet` 去重）+ `transition*`（含 `ASIDE` 后代）+ 800ms 看门狗（`document.hidden` 或动画期跳过）。
- **全屏遮罩判定** → `elementsFromPoint` 采样 `(0.5vw, 0.5vh)` 与 `(0.15vw, 0.5vh)` 向上 14 层，`fixed` + `pointerEvents !== 'none'` + `zIndex >= 50` + 覆盖 `>= 85%` 视口视为遮罩；须豁免 `.modalPlayer`、`.isCssFullScreen`、`.xgplayer-is-cssfullscreen` 与 `/chat` 下 `z-index: 503` 的 `.chatDark`/`.chatLight`（聊天灯箱 `z-index: 1000` 正常触发隐藏）。
