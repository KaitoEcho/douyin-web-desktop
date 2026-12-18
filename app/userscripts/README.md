# 页面注入脚本

`src-launcher` 会读取本目录的 `.js`，按文件名顺序拼进启动注入包；`00-*` 是 document-start 早批。脚本里的原生桥和偏好见 [交接手册](../../docs/HANDOVER.md)。

| 文件 | 做什么 | 许可 |
|---|---|---|
| `00-gm-shim.js` | 最早注入。`GM_*` 兼容层、右下角全屏按钮与齿轮、四页设置面板（常规／增强／更新／账号）、全屏快捷键录制 | MIT |
| `05-background-manager.js` | 窗口最小化／隐藏时暂停正在播放的视频 | MIT |
| `10-frequenk-enhancer.user.js` | 网页体验增强，Frequenk 上游 6.3 的桌面修改版。保留跳直播、跳广告、屏蔽、画质等；暴露 `getSettings/saveBlockKeywords/saveTargetResolution/saveSpeedMode/saveAiPreference/getStatsData` 给设置面板自绘子页；**`handleAIDetection()` 当前标记 `[DISABLED] return false`，AI 喜好只有开关/配置入口** | GPL-3.0 |
| `11-akface-fullscreen.user.js` | akface 全屏优化修改版（移除问题反馈菜单）；与原生无边框全屏不是同一功能 | GPL-3.0 |
| `16-save-video.js` | 下载按钮、当前作品识别与下载选项、默认下载类型、保存目录、解析接口 | MIT |
| `17-glass-nav.js` | 隐藏左侧四个入口；默认关闭 | MIT |
| `20-layout-lab.js` | 布局实验，默认关闭 | MIT |
| `21-emoji-manager.js` | 收藏表情管理：虚拟网格、批量删除核对、格式转换与下载、长按拖出；默认关闭，详情见 [说明](../../docs/emoji-manager/README.md) | MIT |
| `22-ab-loop.user.js` | A-B 片段循环：右下角 AB 圆钮，设 A/设 B/清除，可输入时间；由增强页独立开关 `abLoopEnabled` 控制显隐（默认开），`abLoopAutoJump` 控制设好后自动跳 A（默认开）；A=0 可用，切换视频自动清理，不依赖 10 号增强 | MIT |

- 默认禁用：`10`、`17`、`21`，由 `src-launcher/src/prefs.rs::DEFAULT_DISABLED_SCRIPTS` 决定。用户在设置里启用全部后 `disabled_scripts` 是空数组，必须原样保留。
- `22-ab-loop.user.js` 是始终加载的基础功能脚本；不要加入默认禁用列表，也不要把它当作 10 号的子模块。它的启用状态由偏好 `abLoopEnabled` 决定，不要在脚本文件名层面过滤。
- 增强脚本的即时开关与配置通过 `window.__DY_ENHANCER__` 操作；不要另存一份开关状态。设置页的二级配置是 `00-gm-shim.js` 自绘子页，不要再调用 `openDialog()` 弹原作者居中窗口；`openDialog` 仅留兼容。
- 悬浮按钮（AB／全屏／下载／齿轮／表情）的 `right` 统一用 `var(--dwd-float-right, 16px)`，由 `00-gm-shim.js` 的 `__DWD_FLOAT_LAYOUT__` 事件驱动跟随原生视频切换按钮更新；切换按钮被分享视频弹层遮挡时进入 `modal` 模式：隐藏 AB/齿轮/表情，只保留 32px 无边框全屏与下载，放在底部「发送弹幕」与原生 `.xg-right-grid` 之间的空位里，并紧贴右组左缘 8px（不改原生 margin/节点），约 2.8s 无操作后淡出。找不到原生切换按钮或弹层底栏才回退右下角。按钮/面板的 `transition` 必须带 `right var(--dwd-float-duration, 200ms) var(--dwd-float-ease, ease)`。面板用对应 `--dwd-panel-*` 变量，悬停热区用 `isInZone()`，不要写死右下角像素或恢复持续 rAF 轮询。
- 上游脚本作者、来源和修改边界见 [LICENSES.md](../../LICENSES.md)、[第三方依赖](../../docs/THIRD_PARTY_DEPENDENCIES.md) 与 [v2.2.8 研发记录](../../docs/RND_v2.2.8-test.md)。不要把上游版本误写成当前桌面修改版的真实状态。
