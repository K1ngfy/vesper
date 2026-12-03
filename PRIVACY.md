# Vesper Privacy Policy

**Last Updated:** 2026-12-03

Vesper is a local-first browser extension that detects and redacts sensitive information directly on your device before text is pasted into AI platforms, search engines, or other websites.

---

## 1. Core Privacy Commitment

- **100% Local Processing**: All sensitive data detection, rule matching, redaction, and restoration happen strictly on your device inside browser memory or the extension's offline Web Worker.
- **No Remote Data Collection**: Vesper operates no backend servers and **never collects, stores remotely, uploads, or transmits** your pasted text, workbench content, custom redaction rules, restoration mappings, or usage statistics.
- **No Analytics or Tracking**: Vesper contains no third-party analytics SDKs, advertising SDKs, telemetry, or remote logging. It never reads website cookies, account credentials, or browsing history, and never uses `chrome.storage.sync`.

---

## 2. Data Stored Locally

Vesper uses only browser-local and session storage (`chrome.storage.local` and `chrome.storage.session`):

1. **Core Configuration (`chrome.storage.local`)**
   - Redaction schemes and rules (`vesper:schemes`), site interception rules (`vesper:sites`), extension settings including language preference (`vesper:settings`), daily redaction counter (`vesper:dailyCount`), and schema migration metadata (`vesper:meta`).
   - Stored strictly on your local device and never synced or uploaded.

2. **Optional Mapping Persistence (`chrome.storage.local`, Off by Default)**
   - By default, placeholder-to-original mappings remain only in memory/session for the most recent batch (`vesper:lastMapping`) or inside session-scoped ephemeral storage (`chrome.storage.session`, expiring after 30 minutes of inactivity).
   - If you explicitly enable **"Persist 'Placeholder ↔ Original' mappings locally"** in Settings, up to the 20 most recent batches (`vesper:mappings`) are stored locally and can be cleared at any time with one click.

3. **Optional Local Statistics (`chrome.storage.local`, Off by Default)**
   - Disabled by default. When explicitly enabled, Vesper records anonymous daily counts locally for up to 30 rolling days (`vesper:stats`: date, site domain, built-in detector ID, or a generic custom-rule category).
   - **Never stores any original text, matched snippets, or custom keywords/patterns**, and is excluded from JSON configuration exports.

4. **Ephemeral Session State (`chrome.storage.session`)**
   - Used for passing context-menu selections (`vesper:pendingInput`, `vesper:pendingRestore`), session-scoped random token mappings (`vesper:stableVault`), and Workbench/Side Panel window state. Automatically cleared when the browser session ends or expires.

---

## 3. Network Requests

- **Zero Outbound Network Requests**: Vesper initiates no external network connections of its own. All 10 UI languages are bundled locally and loaded offline. Extension updates are handled natively by Chrome and the Chrome Web Store (`chrome.runtime.onUpdateAvailable` / `chrome.runtime.requestUpdateCheck`).

---

## 4. Permissions Justification

Vesper follows the principle of least privilege and requests zero host permissions by default (`host_permissions` is empty):

| Permission | Purpose |
|---|---|
| `storage` | Store schemes, site rules, preferences, and local counters in `chrome.storage.local` and `chrome.storage.session`. |
| `contextMenus` | Provide right-click actions ("Open Vesper Workbench", "Open Vesper Side Panel", "Redact Selection with Vesper", "Restore Selection with Vesper"). |
| `sidePanel` | Open the Vesper Workbench inside the browser Side Panel. |
| `scripting` | Dynamically register/unregister paste-interception content scripts only on domains you explicitly enable and authorize. |
| `activeTab` | Inspect the active tab's site status when opening the Popup so you can view interception status or authorize the current domain. |
| `clipboardWrite` | Copy redacted/restored results in the Workbench and provide a safe clipboard fallback when a rich-text editor blocks direct insertion. |
| `offscreen` | Run an isolated offline Web Worker inside the extension origin for large text and custom regex redaction without blocking pages or hitting host CSP limits. |
| `alarms` | Periodically sweep expired (30-minute idle) session random-token mappings. |
| `optional_host_permissions` (`*://*/*`) | Granted only with your explicit consent via the browser permission prompt when enabling a specific domain or switching to Global Mode. |

---

## 5. Chrome Web Store User Data Policy

The use of information processed by Vesper adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-privacy/), including the Limited Use requirements. All user text and configuration stay exclusively on your device and are never transferred, sold, or used for advertising, profiling, or AI model training.

---

## 6. Data Control and Deletion

You can inspect, export, or delete all locally stored data at any time via **Settings & Data → Clear All Local Data**, which removes all schemes, site rules, counters, and caches and revokes granted optional host permissions. Uninstalling Vesper automatically removes all associated `chrome.storage.local` and `chrome.storage.session` data.

---

## 7. Contact

For privacy inquiries or security feedback, please open an issue at:
https://github.com/K1ngfy/vesper/issues
