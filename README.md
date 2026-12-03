# Vesper

> **Your words pass. Your secrets don't.**

Vesper is a local-first Chrome & Edge (Manifest V3) extension that redacts sensitive information in your browser before anything reaches AI platforms, search engines, or web translators.

**Zero servers. Zero uploads. Zero tracking.** All detection, redaction, rule storage, and statistics happen strictly on your device.

## Key Features

- **Paste & Drop Interception**: Automatically detects and redacts sensitive data when pasting or dropping text into configured websites (`Preview & Confirm`, `Auto Replace`, or `Warn Only` mode).
- **33 Built-in Detectors**: Covers API keys & cloud credentials (OpenAI, AWS, GitHub, GitLab, Google, Slack, JWT, PEM private keys, connection strings, Bearer tokens, crypto keys & seed phrases), PII & financial data (email, phone, IBAN, US SSN, passport, date of birth, China ID, Luhn bank cards), and network/infrastructure identifiers (IPv4, public IPv4, IPv6, MAC, SSH `user@host`, home usernames, cloud storage buckets).
- **Flexible Custom Rules**: Create Keyword, Regex (with live ReDoS timeout protection & preview), and Quick Word rules with four replacement modes: `Fixed`, `Numbered` (`[EMAIL_1]`), `Mask` (preserve head/tail/domain), and `Random Token` (`{{VSP_TERM_…}}` session-scoped restoration).
- **Local Workbench & Side Panel**: Edit, redact, diff, fold unchanged lines, add session-only temporary rules, toggle individual redactions, and restore placeholders back to original values locally.
- **Granular Site Permissions**: Starts in **Allowlist Mode** using optional host permissions — you decide which sites Vesper can access, with optional **Global Mode** and wildcard/CIDR exclusions.
- **10 Built-in Languages (Local & Offline)**: Defaults to **English**, with instant, reload-free switching across **English**, **简体中文**, **繁體中文**, **日本語**, **한국어**, **Français**, **Deutsch**, **Español**, **Português**, and **Русский**, plus `dir="auto"` / RTL-safe mixed-text handling.
- **Optional Local Statistics**: Opt-in daily redaction dashboard stored locally for 30 days without ever saving original text or custom keywords.

## Privacy Architecture

- **100% Local Processing**: No remote API calls, no analytics, no telemetry, no third-party SDKs, and no `chrome.storage.sync` (preventing sensitive rule leakage across devices).
- **Optional Permissions**: Uses `optional_host_permissions` (`*://*/*`) so no website can be read until you explicitly enable it.
- See [PRIVACY.md](./PRIVACY.md) for the full privacy policy.

## Development

```bash
npm install
npm run dev          # Start WXT development server
npm run build        # Build Chrome MV3 bundle into .output/chrome-mv3
npm run zip          # Package distributable zip in .output/
```

### Verification Commands

```bash
npm run format:check # Prettier check
npm run compile      # TypeScript check
npm run lint         # ESLint check
npm run i18n:check   # Locale completeness, placeholder parity & hardcoded string scan
npm test             # Vitest unit tests
npm run e2e          # Playwright extension E2E suite (run npm run build first)
```

## Contributing & i18n Guidelines

- **English** (`en`) is the default, base, and final fallback language. Never auto-switch based on browser or OS locale.
- All extension manifest metadata and external listings are standardized in English.
- See [docs/i18n.md](./docs/i18n.md) and [AGENTS.md](./AGENTS.md) for guidelines on adding or updating localized strings.

## License

[MIT](./LICENSE)
