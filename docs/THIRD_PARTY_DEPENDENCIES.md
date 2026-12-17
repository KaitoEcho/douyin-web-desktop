# 第三方依赖

## 运行时

| 依赖 | 版本 | 许可 | 获取 |
|---|---|---|---|
| Microsoft Edge WebView2 Runtime | 系统自带（Win11 预装） | 专有免费软件 | https://developer.microsoft.com/microsoft-edge/webview2/ |

## 编译期依赖（不随包分发）

| 依赖 | 版本 | 许可 | 获取 |
|---|---|---|---|
| Rust 工具链 | stable（本机 cargo 1.100.0） | 见 rust-lang.org 许可页 | https://rustup.rs |
| `src-launcher` 直接依赖的 crate | 见 `src-launcher/Cargo.lock` | 见根目录 `LICENSES.md` | `cargo build` 自动获取 |

## 包内 JS 库

| 文件 | 版本 | 许可 | 来源 |
|---|---|---|---|
| `21-emoji-manager.js` 内嵌 gifenc | 1.0.3（压缩约 9 KB） | MIT | https://github.com/mattdesl/gifenc |

> 历史版本曾包含 `00-vue.min.js`（Vue 2.7.16，MIT），但当前内置脚本未引用，v2.2.1 已移除且不再随包分发。

## 包内 Rust 库（编译进 DouyinLaunch.exe）

直接依赖的许可证与完整依赖树的核对结果见根目录 `LICENSES.md`，版本清单见 `src-launcher/Cargo.lock`。

## 包内用户脚本（第三方）

| 文件 | 版本 | 作者 | 许可 | 说明 |
|---|---|---|---|---|
| `10-frequenk-enhancer.user.js` | 上游 6.3 + 桌面修改 | Frequenk | GPL-3.0 | 完整 GPL-3.0 文本见 `licenses/GPL-3.0.txt`；保留上游作者、来源与许可声明，桌面修改、v2.2.7 与隔离 R&D 改动见下；修改后的对应源码即本仓库该文件；上游 greasyfork.org/scripts/539942 |
| `11-akface-fullscreen.user.js` | 1.2.10（修改版） | akace | GPL-3.0 | 完整 GPL-3.0 文本见 `licenses/GPL-3.0.txt`；2026-12-16 移除问题反馈菜单命令，修改后的源码即本仓库该文件；上游 github.com/akFace/userScript |

> 自带许可证的第三方脚本不随项目自有代码的 MIT 许可变更；本测试候选的修改也不改变该边界，详见 `LICENSES.md` 的 GPL-3.0 合规说明。v2.2.4 起已移除原先随包分发的 `15-akface-download.user.js`（MIT）。

### 10-frequenk 上游 6.3 与桌面修改

- 上游基线为 Frequenk「网页抖音体验增强」**6.3**（`Frequenk/douyin-enhancer-userscript` commit `8c2ad86f8f9d8e9accbf2c1c891d64cd23778feb`，greasyfork.org/scripts/539942），许可证为 **GPL-3.0**。文件头保留原 `@author Frequenk`、`@license GPL-3.0 License`、来源／更新 URL 及修改说明；旧记载中的 6.1 不再适用。
- **桌面修改（2026-12-16）**：隐藏脚本自带工具栏；增加 `window.__DY_ENHANCER__` 接口，由统一齿轮面板读取／应用同一组开关。
- **桌面稳定性修补（v2.2.7，2026-12-17）**：连续直播预告跳过优先点击可见原生下一条按钮，确认卡片变化或消失后计数，按卡片签名有界重试并保留 `ArrowDown` 回退。
- **隔离 R&D 修补（v2.2.8-test，未发布，2026-12-17）**：广告标记直播走独立受控跳过路径；普通直播识别限定在 `feed-live` 容器内的可见入口提示或明确标识；自动最高清确认目标档已选中且媒体源有效，有界重试／退避，并在真实媒体错误时尝试按兼容档降级。该候选仍为 GPL-3.0，实际页面效果尚未由本交付环节验收；详见 [`RND_v2.2.8-test.md`](RND_v2.2.8-test.md)。
- 上游 6.2 的购物标签／关键字 UI 更新与 6.3 的 AI 喜好多提供商更新均包含在 6.3 基线中，概述见根目录 `README.md`。项目自有代码仍按 MIT 授权，不因修改 10 号 GPL 脚本而改为 GPL-3.0。

## 未打包（许可不明）

| 文件 | 版本 | 来源 |
|---|---|---|
| DouYinPlus | 1.0.1 | https://github.com/isxlan0/DouYinPlus |
| 抖音推荐影响器 | 2.3.5 | https://github.com/baianjo/Douyin-Smart-Feed-Assistant |

## 外部服务

- 下载解析接口默认 `https://parse.rcuts.com:8443/v1/parse`：第三方服务，非本项目维护，随时可能失效。**这是下载功能的外部依赖，交付包不包含其代码。**
- 使用下载功能时，作品链接（形如 `https://www.douyin.com/video/<id>`）以及质量参数会发送给该接口；响应中的文件地址随后由本机下载。该服务的可用性、隐私处理与内容合法性由第三方运营者负责。
- 用户可在右下角 ⬇ → 齿轮设置 →「下载解析接口」填写自备的 http(s) 地址，留空则使用默认值；启动器只接受 http:// 或 https:// 开头的地址，其他值自动回退默认接口。
