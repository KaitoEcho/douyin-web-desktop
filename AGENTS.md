# AGENTS.md — 先读这里

这个仓库是个人维护的 Windows 桌面封装：Rust + WebView2 宿主、可选的页面增强脚本、签名自动更新。适用于 DSH、Codex、Claude、Cursor 以及任何接手的人。

## 📖 入场顺序

1. 想了解用户-facing 功能：读 [README.md](README.md)。
2. 准备改代码：读 [docs/HANDOVER.md](docs/HANDOVER.md)（初心、架构、偏好边界、踩坑、未解问题、验收入口）。
3. 涉及抖音网页端 UI、DOM、播放器、私信、直播、下载或启动注入：先按 [knowledge/README.md](knowledge/README.md) 关键词只读相关分卷。
4. 涉及版本号、构建、签名、Release：必须先读 [RELEASING.md](RELEASING.md)。
5. 查历史决策：先看 [CHANGELOG.md](CHANGELOG.md) 与 `docs/`；不要从旧聊天或过期注释猜现状。

## 🧭 产品底线

- 轻量、本地优先、用户可控；增强脚本默认关闭；不要擅自扩权或加入绕过平台限制的能力。
- 不破坏用户数据：偏好兼容旧文件、保留未知字段；Cookie/密钥/私钥绝不明文进入日志、仓库或回复。
- 下载宁可不做也不认错作品；更新必须校验 SHA256 与 Ed25519 签名，失败可回滚。
- 正常窗口保留原生标题栏；不要恢复“透明小图标”或已撤回的自绘胶囊方案。细节见 HANDOVER 的踩坑档案。
- 提交、推送、发版只在用户明确要求时执行。未实测的事写“未验证”，不凭静态阅读宣称通过。

## 🚦 改动与验证

- 小步、最小有效改动；先看相关代码和测试，不为凑提交升级依赖或重构无关模块。
- 修改 Rust 后运行 `cargo test --manifest-path src-launcher\Cargo.toml`；修改注入脚本运行 `node --check` 并真实加载 WebView 验收关键交互。
- 偏好存储、全屏状态、更新路径属于高风险区：至少覆盖 HANDOVER §7 对应实测；必要时请独立子代理只读审查。
- **知识库铁律（任务前检索 / 盲区外部查证 / 任务后沉淀）**：
  - 任务前：涉及抖音网页端 UI、DOM、播放器、私信、直播、下载或启动注入时，先按关键词检索 `knowledge/`（只读相关分卷），直接套用已有定理。
  - 盲区外部查证：当 `knowledge/` 未覆盖当前问题时，允许联网检索 GitHub、油猴社区及同类开源项目经验；**外部结论一律只作假设，严禁直接写入 `knowledge/`**，必须经本机 WebView2 / CDP `9223` 实测验真且确认无副作用后，再提炼为去语境化定理入库。
  - 任务后：每次更新/修复验证完成后，检查是否发现了新的通用底层规律；有则提炼为去语境化的纯定理写入对应分卷并同步 [knowledge/README.md](knowledge/README.md) 索引，无则不加。
- 新功能/设置/快捷键同步 README 与 CHANGELOG；架构、设计取舍、踩坑、未解问题同步 `docs/HANDOVER.md`。不要把长篇细节堆回 README 首页。
- README 主页必须按受众分区：主要面向准备下载、安装和使用的普通用户，靠前只放产品定位、下载与运行、界面与快捷键、稳定用户功能、隐私与常见问题等 user-facing 内容；实验性/未完成项目、研究记录、候选功能清单、架构取舍、内部验收标准等面向开发者或 AI 的内容统一放到 README 偏下位置（「源码与开发」之后、许可声明之前）或链接到 `docs/`，不得夹在用户功能之间或堆在首页上半部分。新增或移动板块前先判断受众。

## 📦 Releases（强制，无例外）

- 所有正式发布都走 `scripts/release.ps1 -Publish`；可先 `scripts/release.ps1 -PreflightOnly`。禁止手工 `gh release create` / `gh release upload`，禁止覆盖已发布资产或跳过 `.sig`。
- 版本号必须一致：`VERSION`、`src-launcher/Cargo.toml`、`src-launcher/Cargo.lock`、`scripts/build-portable.ps1`；同步更新 README、CHANGELOG 与发布说明。发布前提交全部源码，工作区只允许发布脚本修改 `releases/PACKAGE_SHA256.txt`。
- 脚本会构建、Ed25519 签名、用客户端内嵌公钥验签、仅提交 manifest、推送 main，创建同时含 `Douyin-Web-Desktop-Portable.zip` 与 `.sig` 的 GitHub Release，并回读摘要/tag/latest。
- 私钥只从 `-KeyPath`、`DWD_SIGNING_KEY` 或本机 local git config `dwd.signingKeyPath` 解析。绝不提交、打印、上传或更换；新克隆缺少密钥时问项目所有者。绝不能放进仓库。
- 发布后必须验证：资产齐全、`.sig` 能验证 ZIP、latest/tag/main 一致，并用上一版已安装客户端实际完成“检查更新 → 立即更新”。
- 只在用户明确要求发版时发布；未签名构建只能本地调试，不可当正式包上传。
