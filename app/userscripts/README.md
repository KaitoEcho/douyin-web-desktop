
# userscripts 目录

只有 `.js` 会被加载，按文件名排序；`00-*` 恒为早批（document-start）。

| 文件 | 作用 | 许可 |
|---|---|---|
| 05-background-manager.js | 最小化/隐藏时暂停正在播放的视频；恢复后等待用户手动继续 | 自有 |
| 00-gm-shim.js | GM_* 兼容层 + 右下角齿轮「功能开关」面板 | 自有 |
| 10-frequenk-enhancer.user.js | 网页抖音体验增强：Frequenk 上游 6.3 的桌面修改版（含 6.2 的购物标签／关键字列表更新与 6.3 的 AI 喜好多提供商、BASALT／自定义视觉模型、连接测试；桌面端隐藏工具栏并暴露齿轮控制接口；保留 v2.2.7 连续跳直播修补，v2.2.8-test 隔离 R&D 加固广告直播独立跳过、普通直播识别及自动最高清确认／降级，待验收） | GPL-3.0 |
| 11-akface-fullscreen.user.js | 全屏优化 1.2.10（修改版：移除问题反馈菜单） | GPL-3.0 |
| 16-save-video.js | 下载按钮与面板 | 自有 |
| 17-glass-nav.js | 左侧导航隐藏 4 项 | 自有 |
| 18-hide-assistant.js | 隐藏智能助手悬浮球 | 自有 |
| 20-layout-lab.js | 布局实验（默认关闭） | 自有 |
| 21-emoji-manager.js | 抖音收藏表情包批量管理 v2.2.2（正式内置；v2.2.1 并发预取 + 首屏渐进渲染 + 缓存；v2.2.2 入口移至右下角齿轮下方并渐入渐出）：虚拟网格流畅滚动、图片调度、圆圈勾选、拖选、全选、指定与批量删除、删后服务端核对、圆形笑脸入口跟随鼠标靠近右下角淡入淡出、下载选中（默认自动转 PNG/GIF，可选 WebP 原图 / PNG / JPG / GIF；单张另存为 / 多张选文件夹 / Ctrl+S）、长按拖出到其他应用；详见 `docs/emoji-manager/` | 自有 |

**未包含**：12-douyinplus、13-smartfeed —— 文件头无许可证声明，请按 docs/THIRD_PARTY_DEPENDENCIES.md 自行获取。v2.2.1 起移除了未被引用的历史 `00-vue.min.js`（实为 Vue 2.7.16），v2.2.4 起移除了视频嗅探脚本 `15-akface-download.user.js`。
停用脚本：增强类脚本（10/17/18/21）在右下角齿轮「功能开关」中勾选并重启生效；也可以把后缀改成 `.disabled`。

10 号脚本保留原作者 Frequenk、GPL-3.0 声明、上游来源与修改说明；当前基线为上游 6.3，修改后的完整对应源码即本目录文件，不是 6.1 或上游原版。`v2.2.8-test` 是未发布隔离测试候选，项目自有代码仍按 MIT 授权；完整改动与许可边界见根目录 `LICENSES.md`、`docs/THIRD_PARTY_DEPENDENCIES.md` 与 `docs/RND_v2.2.8-test.md`。
