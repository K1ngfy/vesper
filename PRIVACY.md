# Vesper 隐私政策 / Privacy Policy

**最后更新 / Last Updated:** 2026-12-02

Vesper 是一款本地优先（Local-First）的浏览器扩展，用于在用户将文本粘贴到 AI 平台或其他网页前，于用户设备本机对敏感信息进行检测与脱敏处理。

Vesper is a local-first browser extension that detects and redacts sensitive information directly on your device before text is pasted into AI platforms or other websites.

---

## 1. 核心隐私承诺 / Core Privacy Commitment

- **全程本地处理**：所有敏感信息检测、规则匹配、脱敏替换与占位符还原均在用户浏览器本机内存中或扩展自带的离线 Web Worker 中完成。
- **零数据上传**：Vesper 不拥有也不连接任何自有后端服务器，**绝不收集、存储、上传或传输**用户的粘贴文本、工作台输入文本、自定义脱敏规则、还原映射或统计数据。
- **零统计与零追踪**：不含任何第三方统计 SDK、广告 SDK、遥测上报或远程日志；不读取网页 Cookie、账号凭据或浏览历史；不使用 `chrome.storage.sync` 同步用户数据。

- **100% Local Processing**: All sensitive data detection, rule matching, redaction, and restoration happen strictly on your device inside browser memory or the extension's offline Web Worker.
- **No Remote Data Collection**: Vesper operates no backend servers and **never collects, stores remotely, uploads, or transmits** your pasted text, workbench content, custom redaction rules, restoration mappings, or usage statistics.
- **No Analytics or Tracking**: Vesper contains no analytics SDKs, telemetry, or remote logging. It never reads website cookies, account credentials, or browsing history, and never uses `chrome.storage.sync`.

---

## 2. 本地存储的数据 / Data Stored Locally

Vesper 仅使用浏览器的本地存储与会话存储 API（`chrome.storage.local` 与 `chrome.storage.session`）保存必要配置与会话状态：

Vesper uses only browser-local and session storage (`chrome.storage.local` and `chrome.storage.session`):

1. **核心配置（`chrome.storage.local`） / Core Configuration**
   - 脱敏方案与规则（`vesper:schemes`）、站点拦截规则（`vesper:sites`）、扩展设置（`vesper:settings`）、每日脱敏次数计数（`vesper:dailyCount`）与数据结构版本号（`vesper:meta`）。
   - 仅保存于您的设备本机，不会上传或跨账号同步。

2. **可选的映射保留（`chrome.storage.local`，默认关闭） / Optional Mapping Persistence (Off by Default)**
   - 默认情况下，「占位符 ↔ 原文」还原映射仅在当前浏览器会话中保留最近一批（`vesper:lastMapping`）或会话作用域内的稳定随机令牌映射（`chrome.storage.session`，闲置 30 分钟后自动过期清理）。
   - 若您主动在设置中开启「保存"占位符 ↔ 原文"对照表到本地」，最近 20 批对照表（`vesper:mappings`）会保存在本机，并可随时在设置中一键清理。

3. **可选的本地脱敏统计看板（`chrome.storage.local`，默认关闭） / Optional Local Statistics (Off by Default)**
   - 默认关闭。仅当您主动开启后，才会按天在本机滚动记录最多 30 天的匿名计数（`vesper:stats`：日期、站点域名、内置检测器类型或通用的自定义规则类别）。
   - **绝不记录任何原文、脱敏前后的敏感片段或自定义关键词/正则内容**，且在导出配置 JSON 时不会包含统计数据。

4. **会话临时状态（`chrome.storage.session`） / Ephemeral Session State**
   - 用于右键菜单「脱敏/还原选中文本」的临时文本传递（`vesper:pendingInput`、`vesper:pendingRestore`）、稳定随机令牌会话映射（`vesper:stableVault`）以及工作台/侧边栏窗口状态。关闭浏览器会话或超时后自动销毁。

---

## 3. 网络请求说明 / Network Requests

- **全程零网络请求**：Vesper 不主动发起任何外部网络请求。扩展自动更新完全由 Chrome 应用商店（或浏览器自带扩展商店机制，`chrome.runtime.onUpdateAvailable` / `chrome.runtime.requestUpdateCheck`）托管处理。

- **Zero Outbound Network Requests**: Vesper makes zero outbound network requests. Extension updates are handled natively by Chrome / Chrome Web Store (`chrome.runtime.onUpdateAvailable` / `chrome.runtime.requestUpdateCheck`).

---

## 4. 权限使用说明 / Permissions Justification

Vesper 严格遵循最小权限原则，默认不请求任何网站主机权限（`host_permissions` 为空）：

Vesper follows the principle of least privilege and requests zero host permissions by default:

| 权限 / Permission | 用途 / Purpose |
|---|---|
| `storage` | 在 `chrome.storage.local` 与 `chrome.storage.session` 中本机保存脱敏方案、站点配置与设置。 |
| `contextMenus` | 提供右键菜单「打开 Vesper 工作台」「打开 Vesper 侧边栏」「用 Vesper 脱敏选中文本」「用 Vesper 还原选中文本」。 |
| `sidePanel` | 在浏览器侧边栏中打开 Vesper 工作台。 |
| `scripting` | 仅在用户主动启用并授权的域名上动态注册/注销粘贴拦截内容脚本（避免声明全站默认主机权限）。 |
| `activeTab` | 打开 Popup 时读取当前活动标签页的站点状态，以便展示拦截状态或一键发起当前域名授权。 |
| `clipboardWrite` | 在工作台复制脱敏/还原结果，以及网页富文本编辑器无法自动回填时将脱敏结果写入剪贴板兜底，防止用户文本丢失。 |
| `offscreen` | 启动扩展隔离页面内的离线 Web Worker，用于大文本与自定义正则的后台脱敏计算，避免阻塞网页主线程或受宿主 CSP 限制。 |
| `alarms` | 每分钟清理已闲置超过 30 分钟的会话稳定令牌映射。 |
| `optional_host_permissions` (`*://*/*`) | 仅在用户主动启用具体站点（按域名逐个授权）或主动切换到「全局模式」时由浏览器弹窗征得用户明确同意后授予。 |

---

## 5. Chrome 应用商店用户数据政策合规声明 / Chrome Web Store User Data Policy

The use of information processed by Vesper adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-privacy/), including the Limited Use requirements. All user text and configuration stay exclusively on the user's device and are never transferred, sold, or used for advertising, profiling, or AI model training.

---

## 6. 数据控制与清除 / Data Control and Deletion

您可以随时完全控制并清除所有本地数据：
- 在「配置 → 设置与数据」中点击 **清除全部本地数据**，即可删除全部方案、站点规则、计数与缓存，并回收已授予的可选站点权限；
- 卸载 Vesper 扩展后，浏览器会自动移除其关联的所有 `chrome.storage.local` 与 `chrome.storage.session` 数据。

You can inspect, export, or delete all locally stored data at any time via **Options → Settings & Data → Clear All Local Data**, or by uninstalling the extension, which removes all local and session storage associated with Vesper.

---

## 7. 联系方式 / Contact

如有隐私相关问题或安全反馈，请通过 GitHub 仓库提交 Issue：
For privacy inquiries or security feedback, please open an issue at:
https://github.com/K1ngfy/vesper/issues
