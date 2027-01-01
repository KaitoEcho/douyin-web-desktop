# Knowledge — 抖音网页端与 WebView2 定理库

纯定理索引，按需只读相关分卷；条目格式统一为 `对象/条件 → 规律/数值 → 约束/用法`。

| 分卷 | 检索关键词 |
|---|---|
| [fullscreen-layout.md](fullscreen-layout.md) | Argus / `fetch` / XHR、CDP `9223`、全屏三态、Top Layer、`#slidelist`、`fullscreen_capture`、`.xgplayer-fullscreen`、`H` 键、`0×0` `[data-e2e="im-dialog"]`、`.xg-right-grid` `row-reverse`、`94px` 图文底栏、伴侣胶囊 / 遮罩 / 抽屉 |
| [im-chat.md](im-chat.md) | 私信、`.messageMessageListlist` `column-reverse`、虚拟列表翻页、`peerName` / `myUserId` / `isSelf`、Fiber 消息类型（1/2/5/7/8/77/105/111/168）、表态 `status=1/2`、右键菜单捕获、类型 8 封面兜底 |
| [live-media.md](live-media.md) | `live.douyin.com`、FLV 三级提取 / 清晰度降级、礼物栏 `#BottomLayout`、录制 `.part` / 3s 退出、`aweme_id` 9 级链、`downloader.rs`（`.no_proxy()` / 206 / gzip / 30s 滑窗）、截图 CORS、PiP（426px / 滚轮 / 返回标签页）、表情 `custom_limit=200` / GIF `dispose: 2`、增强 / AB / 归档 |
| [webview-runtime.md](webview-runtime.md) | 脚本一次性读盘需重启、TTFB 2.3–2.4s、暗色过渡层、T0/T1/T2 注入与 `nav_generation`、单实例互斥体、Origin 白名单 / 崩溃恢复、多账号 `dwd_` Profile、500 MB 缓存阈值与白名单、偏好 flat v1 |

## 协作铁律
- **任务前**：按上表关键词只读相关分卷，直接套用定理，不重复踩坑。
- **任务后**：实测发现新通用底层规律则提炼为去语境化纯定理写入对应分卷并同步本索引；无新规律则不写；未实测项标 `[待核实]`。
