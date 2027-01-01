# Douyin Web Desktop

[![release](https://img.shields.io/github/v/release/KaitoEcho/douyin-web-desktop?display_name=tag&label=release)](https://github.com/KaitoEcho/douyin-web-desktop/releases/latest)
[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-1677ff)](https://github.com/KaitoEcho/douyin-web-desktop/releases/latest)
[![Rust + WebView2](https://img.shields.io/badge/Rust-WebView2-dea584)](#源码与开发)
[![MIT + GPL-3.0](https://img.shields.io/badge/license-MIT%20%2B%20GPL--3.0-lightgrey)](LICENSES.md)

Windows 下的抖音网页版桌面封装。基于 Rust + 系统 WebView2，单壳体约 3.2 MB，不捆绑 Chromium 或 Node.js。

当前版本 **v2.9.15**。非抖音官方客户端，不修改服务端，不做账号接管或风控绕过；所有增强功能默认关闭，按需启用。

## 为什么用它

- 独立窗口运行，单实例，可固定到任务栏；不用为刷抖音常开整个浏览器。
- 最小化后自动暂停视频并通知 WebView2 降低内存目标（画中画播放中除外）。
- 原生深色标题栏与无边框全屏（覆盖任务栏），退出自动还原原窗口状态。
- 内置下载（直连优先、失败回退解析接口）、画面截图、A-B 循环、画中画、画面调色、表情包管理、只读收藏归档、私信批量表情回应、私信聊天记录导出与安全清理缓存。
- 数据全部留在本地，支持便携目录；自动更新强制校验 SHA256 与 Ed25519 签名，失败自动回滚。

## 下载与运行

1. 前往 [Releases](https://github.com/KaitoEcho/douyin-web-desktop/releases/latest) 下载 `Douyin-Web-Desktop-Portable-Folder.zip`（推荐手动下载）。
2. 完整解压后会得到单层文件夹 `DouyinWebDesktop/`（不要在压缩包内直接双击，也不要单独拖出 exe，也不要放进 `Program Files`），进入后即可看到 `DouyinLaunch.exe` 与同级 `app\userscripts`。
   （`Douyin-Web-Desktop-Portable.zip` 为平铺结构，专供应用内自动更新兼容旧版客户端使用。）
3. 运行 `DouyinLaunch.exe`，按页面提示扫码登录。需要系统已安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 默认自带）。

说明：
- 发布页中的 `.sig` 是自动更新校验用的 Ed25519 签名文件，手动安装只需下载 ZIP。
- 如需便携模式（登录态、配置、日志随目录带走），在 `DouyinLaunch.exe` 同级新建空文件夹 `data`。分享程序包前请勿附带 `data`。

## 界面与快捷键

所有非官方辅助入口收拢在右侧一条深色毛玻璃工具栏（伴侣胶囊）中：
- 静默时低透明度驻留，悬停或打开面板时清晰显示，图标悬停展示功能提示。
- 在推荐流等视频页显示「视频工具组 + 全局工具组」，私信等右侧抽屉展开时自动左移避让。
- 在精选、搜索、主页等无播放器浏览页自动隐藏视频工具组，仅保留全局入口并避开原生按钮。
- 在私信分享视频和网页全屏弹层中隐藏侧边胶囊，直接将「下载」和「无边框全屏」内联挂载到原生底栏 `.xg-right-grid`（「清屏」左侧），与官方底栏 100% 同步显隐。

| 快捷键 | 作用 |
|---|---|
| `F5` | 刷新当前页面 |
| `F11` | 切换无边框全屏（可在「设置 → 常规」自定义） |
| `=` | 开关「自动跳过直播」（需启用网页体验增强） |

自定义全屏键支持 `F1–F24`，或搭配 `Ctrl` / `Alt` 的字母、数字、`Enter`、`Space`（`Alt+F4` 除外）。

## 功能说明

### 窗口与全屏

- 正常模式保留 Windows 原生标题栏（深色匹配抖音顶栏、隐藏标题文字），拖动与分屏贴靠与系统应用一致。
- 无边框全屏只覆盖当前显示器，不改分辨率，退出恢复原窗口尺寸或最大化状态。
- 支持多显示器与高 DPI 切换，从最小化恢复或 GPU 进程重置时自动重建绘制表面。

### 下载与画面截图

- 点击工具栏下载图标可按需勾选：视频/图文、背景音乐、视频封面、音乐封面、作者头像、视频文案，最多 4 路并发，`.part` 临时文件原子落盘。
- 严格锁定当前作品，无法确定作品 ID 时直接拒绝，避免下错视频。
- 优先使用页面被动缓存直连抖音 CDN 下载，不经过第三方服务器；缓存未命中或直连失败时自动回退第三方解析接口（默认 `https://parse.rcuts.com:8443/v1/parse`，可在下载设置中替换）。
- 下载面板内提供「截取当前画面（复制 PNG）」，剪贴板受限时自动回退为下载 PNG；遇到跨域或 DRM 限制会明确提示。

### A-B 循环

- 独立基础功能，默认开启（可在「设置 → 增强」关闭，不依赖网页体验增强）。
- 支持点击「设 A / 设 B」或直接在时间框输入数字（从秒位右对齐填入，如 `130` 即 `01:30`，超过 1 小时自动切换 `HH:MM:SS`）。
- 支持 `A=0`，暂停时不空转，切换视频自动清空；可在设置中控制设好循环后是否立即跳回 A 点。

### 画中画（实验性）

- 默认关闭，在「设置 → 增强」开启后显示于视频工具组。
- 调用系统 WebView2 原生置顶小窗，主窗最小化时小窗继续播放；点击小窗「返回标签页」会自动还原并聚焦抖音主窗口且保持播放，点击右上角叉号则保持后台并暂停。
- 鼠标在画中画小窗上滚轮可刷下一条/上一条，自动区分并记忆横屏与 9:16 竖屏小窗布局；遇到直播卡或直播流会自动识别并跳过。
- 仅支持带原生上下切换箭头的推荐流页面；原生控件唤出时的压暗遮罩为 Chromium 默认行为，无开关可关闭。

### 画面调色与变换

- 默认关闭，在「设置 → 增强」开启。
- 支持调节当前视频的亮度、对比度、饱和度、色相、模糊、缩放、90° 旋转、水平/垂直镜像与一键恢复，切换视频自动同步，不绑定全局快捷键。

### 设置面板

点击工具栏齿轮打开固定 360×500 的四页设置面板：

| 分页 | 内容 |
|---|---|
| 常规 | 录制无边框全屏快捷键；开关 7 项启动脚本（4 项默认禁用 + 3 项私信工具，保存后重启生效）；缓存管理（展示可清理缓存与 `data/` 总大小，重启并安全清理） |
| 增强 | 网页体验增强 8 项即时开关及面板内二级配置、A-B 循环、画中画、画面调色与变换、私信工具参数设置 |
| 更新 | 当前版本、手动检查/立即更新、跳过此版本、项目仓库链接 |
| 账号 | 本机登录 Cookie JSON 导出（带风险提示与二次点击确认） |

### 私信工具（默认启用，可在「设置 → 常规」关闭）

- **私信批量表情回应**：右键消息菜单内联扩展栏点击「批量表情」，支持搜索、拖选、批量添加与取消（`status=2` 完整读取已贴表情，记住勾选顺序与间隔可调）。
- **私信聊天记录导出**：私信页通过左侧/右侧工具栏入口打开，支持全量 / 时间段 / 双消息区间导出（Markdown / TXT / JSON / HTML）、步进滚动防漏采与早停分页、起止点常亮/取消、筛选与选项记忆；不篡改全局 `fetch`/`XHR`。
- **私信视频卡片兜底**（`28-im-video8-fallback.user.js`）：当私信类型 `8` 视频分享卡片原生详情返回空体导致无封面时，从消息内嵌封面字段补全封面并保留原生点击打开沉浸式弹窗（右侧保留私信栏），原生封面恢复后自动让位；零侵入、不篡改全局 `fetch`/`XHR`。

### 可选增强脚本（默认禁用）

需在「设置 → 常规」手动勾选并重启生效：

- **网页体验增强**：跳直播、跳广告、关键词与购物标签屏蔽、自动最高清、分辨率筛选、定时切换、自动清屏、本地统计（基于 Frequenk 上游 6.3 GPL-3.0 修改）。其中「AI 喜好」自动判断入口在源码中为 `[DISABLED]`，仅保留配置界面。
- **隐藏左侧入口**：收起左侧导航中的 AI 抖音、放映厅、短剧、小游戏。
- **表情包管理**：虚拟滚动网格、圈选与批量删除（带服务端核对）、导出 PNG/GIF/WebP、长按拖出。详见 [docs/emoji-manager/README.md](docs/emoji-manager/README.md)。
- **喜欢/收藏本地归档（只读）**：在浏览「我的 → 喜欢 / 收藏」时被动写入本机 IndexedDB，支持离线搜索、筛选、排序及导出 JSON / UTF-8 BOM CSV；不主动发请求，不做取消点赞或取消收藏写操作。

### 签名自动更新

- 每 24 小时后台检查一次 GitHub Release，也可在设置中手动检查。
- 下载 ZIP 与 `.sig` 后先校验 SHA256 与内置 Ed25519 公钥，再通过事务备份替换程序文件；新进程启动并成功创建 WebView2 后确认完成，失败自动回滚。
- 更新过程保留 `data/` 与个人配置。

## 数据与隐私

| 数据 | 默认位置 |
|---|---|
| 登录态、偏好、日志、WebView2 缓存 | `%LOCALAPPDATA%\DouyinWebDesktop`（存在同级 `data/` 时改用 `data/`） |
| 偏好配置文件 | 上述目录下的 `download-preferences.json` |
| 下载媒体默认目录 | 可写 `D:\` 时为 `D:\Media\Douyin`，否则为 `%USERPROFILE%\Downloads\Douyin` |

- Cookie 导出仅通过系统原生剪贴板写入，不落盘、不写日志、不上传；用完建议清空剪贴板。
- 直连下载失败回退第三方解析接口时，会将作品链接发往你配置的解析地址。
- 本程序无内置遥测、广告或推广模块。

## 常见问题

- **启动提示缺少脚本或右侧按钮不显示**：确认 ZIP 已完整解压，且 `DouyinLaunch.exe` 旁边有 `app\userscripts` 目录；若目录完整仍报错，检查杀毒软件是否拦截了脚本文件。
- **长时间运行内存占用升高**：WebView2 长期播放视频会累积渲染缓存，按 `F5` 刷新页面可回收大部分内存且不掉登录态。
- **旧版（v2.6.1 及更早）更新提示“检测到未完成的更新”**：完全退出客户端，删除安装目录中的 `.dwd-update` 文件夹（不要删 `data`），重新打开后再试，或直接下载最新便携包覆盖程序文件。
- **下载失败**：直连缓存未命中且第三方解析接口不可用时会如实报错，不留残缺文件；可在下载设置中更换解析接口。
- **偶发重开黑屏或加载慢**：请保留 `launcher.log` 中的 `[startup]` 阶段日志用于定位，不必直接清空缓存。

## 源码与开发

```text
src-launcher/        Rust + Win32 + WebView2 宿主（main / prefs / downloader / updater）
app/userscripts/     按序注入的页面脚本（00 伴侣胶囊与设置、16 下载、21 表情、22 AB、23 PiP、24 调色、25 归档、26 私信批量表情、27 私信导出、28 私信视频兜底等）
app/assets/          应用图标
scripts/             构建、Ed25519 签名、验签、正式发布脚本与单元测试
docs/                交接手册、发布检查、专题研发与依赖说明
knowledge/           抖音网页端与 WebView2 纯定理知识库（按领域分卷）
releases/            PACKAGE_SHA256.txt（由发布脚本维护）
```

常用命令（需要 Rust、Node.js、GitHub CLI 与 Windows PowerShell）：

```powershell
# 运行 Rust 与用户脚本测试
cargo test --manifest-path src-launcher\Cargo.toml
node --test scripts/rnd-tests/userscript-all.test.mjs

# 编译 Release
cargo build --release --manifest-path src-launcher\Cargo.toml

# 发布预检（不构建不发布）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -PreflightOnly

# 正式签名发布（唯一允许的发布入口）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -NotesFile <notes.md> -Publish
```

接手维护请先阅读 [AGENTS.md](AGENTS.md)、[docs/HANDOVER.md](docs/HANDOVER.md)、[knowledge/README.md](knowledge/README.md) 与 [RELEASING.md](RELEASING.md)；完整变更历史见 [CHANGELOG.md](CHANGELOG.md)。

## 知识库（抖音网页端定理）

[knowledge/README.md](knowledge/README.md) 汇总了本项目实测沉淀的抖音网页端与 WebView2 底层定理（去语境化、按领域拆卷），覆盖风控与全屏布局、私信消息流、直播与下载/PiP、WebView2 启动与缓存规则；排障前按关键词只读相关分卷，实测发现新规律后同步增补。

## 实验性适配与后续候选

### 页面布局运行时适配（持续完善）

右侧伴侣胶囊与弹层底栏按钮依赖对抖音网页 DOM（`.modalPlayer`、`.xg-right-grid`、`.xg-left-grid`、`.xgplayer-playswitch`、`aside`、`data-e2e` 等）的运行时适配，不修改抖音原生节点或外边距。抖音网页改版、极窄窗口或特殊作品形态下仍可能出现偏差，欢迎附场景截图反馈。

### 候选功能清单（尚未实现）

以下条目整理自社区脚本调研（[docs/USERSCRIPT_RESEARCH.md](docs/USERSCRIPT_RESEARCH.md)），仅作为后续评估方向，不构成功能承诺：

| 优先级 | 方向 | 边界说明 |
|---|---|---|
| P2 | 可视化元素拾取与按页隐藏规则 | 仅保留选择器规则、预览与撤销；不接入自定义 JS/CSS 或远程脚本 |
| P2 | 弹幕字号、颜色与透明度 | 需实测抖音当前弹幕渲染层后再评估 |
| P2 | 收藏归档二期（按时间随机回看） | 保持只读，不引入批量取消点赞或收藏 |
| P3 | 站内无刷新返回上一页 | 避免整页重载丢失推荐流位置 |
| P3 | 音频增益、逐帧步进等媒体工具 | 小众且易与播放器内部状态冲突，暂缓 |

## 许可与声明

- 自有代码采用 MIT 许可，见 [LICENSE](LICENSE)。
- `app/userscripts/10-frequenk-enhancer.user.js` 与 `11-akface-fullscreen.user.js` 采用 GPL-3.0 许可，完整文本见 [licenses/GPL-3.0.txt](licenses/GPL-3.0.txt)。
- 第三方脚本与 Rust 依赖声明见 [LICENSES.md](LICENSES.md) 和 [docs/THIRD_PARTY_DEPENDENCIES.md](docs/THIRD_PARTY_DEPENDENCIES.md)。
- 本项目与抖音、字节跳动及其关联公司无任何关联，未获其授权或背书。使用前请阅读 [DISCLAIMER.md](DISCLAIMER.md)。
