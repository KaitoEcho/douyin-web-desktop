# Douyin Web Desktop

把抖音网页版（www.douyin.com）封装成 Windows 桌面窗口：**Rust + WebView2，约 2 MB 单文件 exe，解压双击即用**。

不是抖音官方客户端，不修改抖音服务端，仅做本机浏览器外壳与用户脚本增强。

---

## 下载

**[⬇ Douyin-Web-Desktop-Portable.zip](https://github.com/yloong0116-png/douyin-web-desktop/releases/latest)**（约 1.2 MB）

解压 → 双击 `DouyinLaunch.exe` → 扫码登录。

**依赖**：系统自带的 Microsoft Edge WebView2 Runtime。Win11 自带；Win10 若提示缺失，装一次 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) 即可。

**注意**：2.x 改用 WebView2 内核，从 1.x 升级需重新扫码登录一次。当前 Release 为 v2.0.0 稳定基线；仓库主线的后续界面调整与实验模块默认不在该安装包内，需要时可拉取源码自行构建。

## 功能

- **下载面板**：六类资源（视频/图文、原声、封面、音乐封面、头像、文案），跨页面锁定当前作品——详情页、主页浮层、搜索页、关注页、朋友页都能认；认不出来就明确拒绝，不会下成别的作品
- **播放增强**：跳过直播、去广告、自动最高画质、倍速与画质解锁、播放统计
- **导航精简**：只留 精选 / 推荐 / 关注 / 朋友 / 我的 / 直播，隐藏 AI抖音 / 放映厅 / 短剧 / 小游戏
- **悬浮控制**：右下角 ⬇ 下载入口；正下方齿轮为脚本菜单（鼠标靠近右下角才显现，含问题反馈、视频嗅探、并发下载数设置）
- **后台暂停**：窗口最小化或隐藏时暂停正在播放的视频，恢复后等待手动继续
- **快捷键**：F5 刷新当前页面；`=` 开关自动跳过直播
- **单实例**：重复双击不会打开第二个窗口
- **左上角返回箭头已移除**：早期返回按钮会触发整页重载并丢失推荐流状态，源码与后续便携包已不再包含它和 `nav.js`，详见下方「已知问题与限制」

## 实验性模块：表情包管理 v2.2

目录：[`experimental/emoji-manager/`](experimental/emoji-manager/)（独立实验区，与主项目稳定代码分开维护，界面与接口可能变化）。

- 读取全部抖音收藏表情，虚拟网格流畅滚动；支持右上角圆圈勾选、左键拖选、全选 / 反选 / 搜索 / 指定选中、大图预览左右切换
- 批量删除后重新分页拉取服务端列表逐张核对，不轻信接口回执
- 下载到本地：默认自动转通用格式（静图 → PNG，动图 → GIF），可选 WebP 原图 / PNG / JPG / GIF；单张另存为、多张选文件夹、Ctrl+S；文件名 `douyin_emoji_<ID>.<扩展名>`
- 长按卡片约 0.32 秒可拖出到桌面、文件夹或聊天窗口（单张或全部已选，最多 50 张；按住 Alt 可立即进入拖拽准备）
- 该模块不随主仓库默认构建注入，可直接作为油猴脚本安装，或把脚本复制为 `app/userscripts/21-emoji-manager.js` 后再运行打包脚本；详见该目录 `README.md`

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

抖音主文档带 `Cache-Control: no-store`，WebView2 跨文档返回必然重新请求，推荐流位置与播放进度丢失。早期版本放在左上角的返回箭头触发的正是这种整页重载，体验等于把上一页刷掉，因此已从源码与后续便携包移除（`app/launcher/nav.js` 一并删除）。彻底解决需要把站内跳转改成 SPA 路由或先保存再恢复推荐流状态，暂未实现。当前回到上一页请使用抖音页面自身入口或重新打开目标页。

### 刚滑动就点下载会提示「视频切换中」

新视频的播放器和地址还没就位时无法锁定作品，脚本会在 400 ms 后自动重试一次。这是有意的保守策略——宁可等 400 ms，也不下错作品。

### 实验模块相关

- 表情包管理属实验性功能，不保证与稳定版同步；GIF 转换依赖 Chromium 的 `ImageDecoder`，动图转 GIF 后体积明显大于 WebP，详见 `experimental/emoji-manager/README.md`。

## 版本演进（1.x → 2.x）

1.x 使用 Node + Playwright 拉起 Google Chrome：启动要握手，宿主常驻约 190 MB，包体约 242 MB。

2.x 改为 Rust + WebView2：

- 宿主进程约 7 MB，便携包约 1.2 MB（单个 `DouyinLaunch.exe` 约 2 MB）
- 不再经过 Playwright，也就没有它强制开启的 CDP 网络记录
- 用户脚本原样注入（`app/userscripts/` 下按文件名排序，`00-*` 为 document-start 早批）
- `GM_xmlhttpRequest` 与二进制请求由 Rust 侧跨域桥接
- 2.0 发布后的主线调整：脚本菜单从左上角移到右下角下载按钮正下方；移除左上角返回箭头与 `nav.js`；清理 1.x 遗留文档、报告、备份与旧 Node 启动文件；新增独立实验目录 `experimental/emoji-manager/`

代价：依赖系统 WebView2、换内核需重新登录一次、没有 Chrome CDP 方便调试。

## 源码结构

| 路径 | 内容 |
|---|---|
| `src-launcher/` | Rust 启动器：WebView2 宿主、脚本注入、下载、GM 跨域桥接 |
| `app/userscripts/` | 默认注入的用户脚本（按文件名排序；`00-*` 走早批） |
| `experimental/emoji-manager/` | 实验性表情包管理模块（不随默认构建注入） |
| `scripts/build-portable.ps1` | 一键编译 + 打包便携目录 + 生成 SHA256 清单 |
| `releases/PACKAGE_SHA256.txt` | 发布包校验清单 |
| `docs/THIRD_PARTY_DEPENDENCIES.md`、`LICENSES.md` | 第三方依赖与许可说明 |

```powershell
cargo build --release --manifest-path src-launcher\Cargo.toml
powershell -File scripts\build-portable.ps1
```

需要 Rust 工具链与系统 WebView2 运行时。打包产物位于 `dist/`（已被 git 忽略）。

## 许可与第三方

- 仓库根目录 `LICENSE` 为 MIT 文本；内置第三方用户脚本（frequenk、akface、Universal Video Sniffer）、Vue、gifenc 与 Rust 依赖的清单见 `LICENSES.md` 与 `docs/THIRD_PARTY_DEPENDENCIES.md`。
- 内置第三方用户脚本各自保留原许可证与作者信息；实验模块内嵌的 gifenc 1.0.3（MIT）声明见 `experimental/emoji-manager/THIRD_PARTY_NOTICES.md`。
