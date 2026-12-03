# Vesper

**粘贴之前，先过一遍 Vesper。** · *Your words pass. Your secrets don't.*

![license](https://img.shields.io/badge/license-MIT-black)
![platform](https://img.shields.io/badge/Chrome%20%2F%20Edge-MV3-black)
![privacy](https://img.shields.io/badge/privacy-100%25%20local-black)

Vesper 是一款本地优先的浏览器扩展（Chrome / Edge，Manifest V3）：在文本粘贴进 AI 平台（ChatGPT、Claude、Gemini、DeepSeek 等）之前，先在**本机**把敏感信息（邮箱、手机号、身份证、IP、API 密钥、助记词等）按用户自定规则替换为占位符。**全程本地处理，零服务器、零上传、零追踪。**

## 核心功能

- **站点拦截与渐进授权**：
  - 支持**黑名单模式**（默认，内置 28 个 AI / 搜索 / 翻译预置站点，按域名逐个申请权限）与**全局模式**（覆盖所有站点，默认排除 `127.0.0.1`、`192.168.0.0/16`、`[::1]`、`localhost` 等内网与回环主机）。
  - 提供**预览确认 / 自动替换 / 仅提醒**三种拦截模式，并支持自定义 CSS 输入框选择器与剪贴板读写守卫（防止富文本编辑器绕过读取未脱敏剪贴板）。
- **33 个内置检测器**（8 个默认启用 + 25 个按需启用）：
  - **密钥与凭据**：OpenAI Key、AWS Access Key、GitHub / GitLab / Google / Slack Token、多平台开发与云密钥（Stripe / HuggingFace / Groq / npm / PyPI / Cloudflare / 火山方舟等）、JWT、私钥块、数据库连接串、Bearer Token、Cookie 与认证头、加密货币私钥与钱包助记词、中文语境密码/口令、通用密钥赋值。
  - **个人与金融隐私**：邮箱、中国手机号、中国身份证号（含 18 位地区/日期/校验位严格校验）、Luhn 校验银行卡号、IBAN、美国 SSN、护照号、生日、设备序列号。
  - **网络与环境信息**：IPv4（含仅公网 IPv4 选项）、IPv6、MAC 地址、云存储桶（S3 / OSS / COS / GCS）、主目录用户名、终端 `user@host`。
- **4 类规则与 4 种替换方式**：
  - 支持**内置检测器 / 关键词 / 正则 / 快速脱敏词**四类规则；规则编辑器提供多行样本**即时测试预览**与灾难性回溯提示。
  - 支持**固定替换 / 编号占位 / 掩码 / 稳定随机令牌**四种替换方式：编号模式支持同值一致（同一敏感值全文共用一个编号）；稳定随机令牌（`{{VSP_TERM_…}}`）按浏览器会话范围维护映射，闲置 30 分钟自动过期清理。
- **工作台与侧边栏**：
  - 双栏实时脱敏（侧边栏与窄屏自动切换上下布局）、默认折叠未变更行、右侧 Gutter 红/蓝/混合位置指示条、悬停高亮弹出「撤销/恢复脱敏」、绿/灰规则状态标签、以及刷新即清的**会话级临时脱敏规则**。
  - 支持基于真实换行位置的双向同步滚动、文件导入（`.txt` / `.log` / `.md` / `.json` / `.csv`，上限 10MB，长文本与自定义正则通过扩展隔离 Offscreen Web Worker 执行）。
- **占位符还原**：支持按会话范围（工作台 / 侧边栏 / 来源页面）或最近映射将可逆占位符（编号 / 固定 / 稳定随机令牌）还原回原文；掩码模式不可逆。
- **隐私优先的高级选项（默认关闭）**：
  - **本地脱敏统计看板**：仅在本机按天滚动保留 30 天匿名计数（日期、站点域名、内置检测器类型），绝不保存任何原文或自定义词，导出配置 JSON 时也不包含统计数据。
  - **粘贴预览全文对照**、**跨会话本地保存对照表**均默认关闭，按需显式开启。

## 审阅脱敏结果

- 网页粘贴预览、工作台和侧边栏均可逐条撤销或恢复单次替换。工作台和侧边栏悬停高亮即可操作，网页预览每页显示 50 条完整匹配文本。
- 规则标签点击可整组暂停或恢复当前文本中该规则的所有命中；重新启用规则会保留此前单独撤销的条目。
- 多条规则命中同一范围时，保留仍然有效的替换，必要时由重叠规则接替；接替范围被分割时，露出的重叠片段使用 `[MASKED]` 保护。确认粘贴和复制均使用当前审阅结果。

## 安装

### 方式一：Chrome 应用商店安装（推荐）

前往 Chrome Web Store 搜索 **Vesper** 安装。由 Chrome 应用商店托管自动更新；当后台下载完新版本后，扩展图标与设置页会显示红点提示，点击「立即重启更新」即可生效，无需任何手动下载或命令行操作。

### 方式二：GitHub Releases 手动加载

到 [Releases](https://github.com/K1ngfy/vesper/releases) 下载最新 `vesper-x.x.x-chrome.zip`，解压后在 `chrome://extensions` 打开「开发者模式」→「加载已解压的扩展程序」→ 选择解压目录（Edge 同样支持）。

### 方式三：从源码构建（开发者）

```bash
# 需要 Node.js 22.12 或更新的 22.x 版本
npm ci
npm run dev        # 开发模式（自动打开浏览器加载未打包扩展）
npm run build      # 产出 .output/chrome-mv3（可加载 / 上传商店）
npm run zip        # 打包商店上传 zip
npm test           # Vitest 单测（引擎 / 检测器 / 统计 / 审阅）
npm run compile    # TypeScript 类型检查
npm run lint       # ESLint 检查
npm run format:check # Prettier 格式检查
npm run e2e        # Playwright E2E（先 npm run build + npx playwright install chromium；需图形界面，CI 用 xvfb-run）
```

> E2E 使用 Playwright 自带 Chromium：品牌 Chrome 137+ 会屏蔽 `--load-extension`，无法用于扩展自动化测试。

本地加载：`chrome://extensions` → 开发者模式 → 「加载已解压的扩展程序」→ 选择 `.output/chrome-mv3`。

## 架构

```text
entrypoints/
├─ background.ts              快捷键、右键菜单、消息路由、站点 content script 动态注册、会话令牌清理
├─ content.ts                 站点拦截入口（registration: 'runtime'，按站点授权动态生效）
├─ clipboard-guard.content.ts MAIN world 剪贴板读取守卫，防富文本编辑器绕过读取原剪贴板
├─ engine/                    Offscreen 文档宿主（隔离运行脱敏 Web Worker）
├─ popup/                     Popup（总开关 / 方案切换 / 站点状态 / 一键授权 / 入口导航）
├─ options/                   配置页（方案管理 | 站点拦截 | 脱敏统计 | 设置与数据）
├─ workbench/                 工作台（双栏实时脱敏 / 折叠审阅 / Gutter 指示 / 临时规则 / 文件导入 / 还原）
└─ sidepanel/                 侧边栏（复用工作台组件，支持 Arc 浏览器独立窗口兜底）
src/
├─ brand.ts                   Vesper「半阖之瞳（Veiled Eye）」纯矢量徽标定义（零 innerHTML）
├─ core/                      纯 TS 引擎（零浏览器依赖）：engine / detectors / redaction-review / restore / tokenization / stats / presets
├─ content/                   paste & drop 拦截、insertText 回填、adapters/（chatgpt·claude·generic）、Shadow DOM UI
├─ storage/                   chrome.storage.local 与 chrome.storage.session 封装（禁用 sync）
├─ ui/                        共享组件（工作台、折叠与同步滚动、Gutter、规则编辑器、统计与设置）
└─ i18n/                      zh-CN 文案集中管理
tests/                        Vitest 单测
e2e/                          Playwright 扩展 E2E
```

## 关键设计决策

- **防二次替换**：替换产物先置入私用区令牌（`\uE000..\uE001`），全部规则执行完统一回填；替换回调遇令牌即跳过。
- **同值一致**：`numbered` 模式按规则维护 `原值→占位符` Map，`stable` 模式按会话范围维护 `原值→随机令牌`，同一敏感值共用同一占位符。
- **顺序即优先级**：规则按数组顺序执行，具体规则在前、宽泛规则在后（默认方案已按此排序）。
- **最小权限（D5）**：manifest 不含任何默认 `host_permissions`；用户在配置页或 Popup 启用站点时按域名逐个申请（`optional_host_permissions`）。content script 由 background 用 `chrome.scripting` 运行时注册，停用即注销。
- **回填与 CSP 安全**：按原光标或选区插入，保留已有草稿与换行缩进；富文本框分批回填；注入 UI 零 `innerHTML` 拼接，兼容严格 Trusted Types CSP 站点；较长文本与自定义正则在扩展隔离的 Offscreen Web Worker 中处理。
- **站点适配抗漂移**：选择器集中在 `src/content/adapters/`，只用语义 ID/稳定类名（`#prompt-textarea`、`.ProseMirror`）；识别不到自动降级 `generic`。

## 权限清单（备商店审核）

| 权限 | 用途 |
|---|---|
| `storage` | 用户方案/站点/设置保存到 `chrome.storage.local`，会话令牌与右键暂存使用 `chrome.storage.session` |
| `contextMenus` | 右键「打开 Vesper 工作台 / 侧边栏」「用 Vesper 脱敏 / 还原选中文本」 |
| `sidePanel` | 侧边栏形态工作台 |
| `scripting` | 按已授权站点动态注册/注销 content script（最小权限的实现手段） |
| `offscreen` | 启动扩展隔离的脱敏 Web Worker，用于较长文本和自定义正则 |
| `clipboardWrite` | 工作台复制结果，及富文本回填失败时将脱敏结果写入剪贴板兜底 |
| `activeTab` | Popup 读取当前活动标签页的站点状态与发起一键授权 |
| `alarms` | 定时清理闲置超过 30 分钟的会话稳定令牌映射 |
| `optional_host_permissions` | 默认不申请任何主机权限；用户启用站点时按域名逐个申请，或主动切换全局模式时授权 |

## 隐私政策

Vesper processes all text locally on your device. It collects, stores remotely, and transmits no user data. Your rules and texts never leave your browser.

完整中英双语隐私政策请参阅 [PRIVACY.md](./PRIVACY.md)。

- **零网络请求**：Vesper 不会主动发起任何外部网络请求；扩展自动更新完全由 Chrome 应用商店原生机制托管。
- 不含任何统计分析 SDK，不读取 Cookie，不使用 `chrome.storage.sync`。

## 配色与视觉规范

**极简黑白主框架 + 语义高亮**：界面主背景 `#ffffff`，文本 `#111111`，次级文本 `#6b7280`，边框 `#e5e5e5`，主色（按钮/强调/品牌徽标）`#111111` 黑；工作台与侧边栏中脱敏占位符采用淡蓝色高亮，撤销条目采用淡琥珀色标记，还原敏感原文采用淡红色警示高亮。品牌标志采用「半阖之瞳（Veiled Eye）」纯矢量图形。所有颜色集中在 `src/ui/global.css` 的 CSS 变量。

## 能力边界与合规说明

- 还原功能只对 `numbered` / `fixed` / `stable` 可逆规则生效，`mask` 模式不可逆（UI 已明示）。
- 只处理 `text/plain` 粘贴与拖拽文本；不做截图脱敏、不做云端 AI 语义识别（NER）。
- 只在用户已启用并授权的站点上拦截粘贴事件；无命中时不干预任何默认行为。
- 用户自定义正则是用户责任：保存前会通过隔离 Worker 试跑校验，编辑器有灾难性回溯风险提示。

## 图标与商店素材

品牌矢量源文件位于 `assets/logo.svg`（纯图形）与 `assets/icon.svg`（圆角图标）。扩展图标（`public/icon/` 下 16/32/48/96/128 PNG）、高分图标（`assets/icon_512.png`）、社媒海报（`assets/poster_1080.png`）与 Chrome 应用商店宣传图（`assets/store_promo_440x280.png`、`assets/store_marquee_1400x560.png`）均由 `assets/make_assets.py` 统一生成：

```bash
python3 assets/make_assets.py
```

## 贡献

欢迎提 Issue / PR。提交前请跑 `npm run lint && npm run compile && npm run format:check && npm test`。

## 许可证

MIT License — 见 [LICENSE](./LICENSE)。
