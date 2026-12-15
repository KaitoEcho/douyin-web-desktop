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
| `00-vue.min.js` | Vue 3 min | MIT | https://unpkg.com/vue@3/dist/vue.global.prod.js |
| `experimental/emoji-manager/douyin-emoji-manager.user.js` 内嵌 gifenc | 1.0.3（压缩约 9 KB） | MIT | https://github.com/mattdesl/gifenc |

## 包内 Rust 库（编译进 DouyinLaunch.exe）

直接依赖的许可证与完整依赖树的核对结果见根目录 `LICENSES.md`，版本清单见 `src-launcher/Cargo.lock`。

## 包内用户脚本（第三方）

| 文件 | 版本 | 作者 | 许可 |
|---|---|---|---|
| `10-frequenk-enhancer.user.js` | 6.1 | Frequenk | GPL-3.0 |
| `11-akface-fullscreen.user.js` | 1.2.10 | akace | GPL-3.0 |
| `15-akface-download.user.js` | 22.3 | jw23 | MIT |

## 未打包（许可不明）

| 文件 | 版本 | 来源 |
|---|---|---|
| DouYinPlus | 1.0.1 | https://github.com/isxlan0/DouYinPlus |
| 抖音推荐影响器 | 2.3.5 | https://github.com/baianjo/Douyin-Smart-Feed-Assistant |

## 外部服务

- 下载解析接口 `https://parse.rcuts.com:8443/v1/parse`：第三方服务，非本项目维护，随时可能失效。**这是下载功能的外部依赖，交付包不包含其代码。**
