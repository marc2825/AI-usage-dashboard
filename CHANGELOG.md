# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/), versioning: [SemVer](https://semver.org/).

## [Unreleased]

### Changed

- New interface ("instrument list") on every surface, Japanese UI, dark theme by default (light / auto selectable):
  - Accounts grouped into **使える / 回復待ち / 取得できない**; the lead value is the usable amount (the tighter of the 5-hour and weekly windows) or, when waiting, the recovery time.
  - 20-segment meters per window, inline account detail, filter tabs, search and keyboard shortcuts (`/ R ↑↓ Enter T Esc`).
  - Self-hosted fonts (Archivo, M PLUS 2; OFL).
- Windows widget and Scriptable widget redesigned to match (lead value + 5-hour / weekly meters); Japanese messages and tray menu.
- `@aiusage/core` view model: effective remaining for nested pools (a model share is capped by its parent), column slots, account category, binding window, next reset, `board` sort, Japanese labels and time formatting.
- Codex model-specific limits are tagged with their model so they are kept out of the main 5-hour column.

### Added

- **Clock view**: a 12-hour dial with arcs from now to each account's 5-hour reset (waiting accounts emphasised) and an 8-day strip of weekly resets — in the dashboard (`T`), the Windows widget (◷), and the iPhone widget (`dial` parameter, lock-screen circular).
- Widget API: `sort=board`.

## [0.1.0] - 2026-11-29 (unreleased)

### Added

- Research: competitive analysis of existing OSS/services and per-provider feasibility study (`docs/`).
- `@aiusage/core`: provider-agnostic data model (strict zod schemas), quota math (unknown ≠ zero), freshness and reset-passed detection, shared widget view model, formatting, secret/PII redaction.
- `@aiusage/collector` (`aiusage` CLI/daemon):
  - Adapters: Codex app-server, Claude Code status line (+ opt-in `/usage` probe), Antigravity status line (+ opt-in `/usage` probe), Grok Build ACP billing, manual entry, CodexBar import, OpenRouter.
  - Multi-account via `CODEX_HOME` / `CLAUDE_CONFIG_DIR`, HMAC account fingerprints, duplicate-identity detection.
  - Local store + offline outbox, idempotent cloud sync with backoff, device pairing.
  - Daemon with per-account schedules, exponential backoff, sleep/resume and crash detection, graceful shutdown.
  - Loopback widget API (token, Host/Origin checks), status-line installers, autostart (Task Scheduler / systemd / launchd), `doctor`.
- `@aiusage/web` (Next.js):
  - API: auth (setup token, sessions, rate limits), pairing, device/widget tokens, sync ingest (dedupe, newest-wins, clock-skew correction), latest/history/widget (ETag), account/subscription/settings/notification rules, retention cron.
  - Dashboard: grouped/compact/quota views, sorting, favorites, ordering, hidden accounts, details, history charts, devices, settings, dark/light, PWA.
  - Postgres (Neon) and embedded PGlite; Dockerfile and docker-compose for self-hosting; Vercel config.
- `@aiusage/widget-windows` (Tauri v2): frameless desktop widget, tray, autostart, always-on-top, opacity, window state, notifications, keyring token storage, cloud/local modes.
- `@aiusage/scriptable`: iPhone home/lock screen widget (small/medium/large/accessory) with Keychain storage, offline cache and parameters.
- Tests: 168 automated tests (unit, integration with PGlite and fake CLIs, Playwright E2E on desktop and iPhone viewports, Rust unit tests, Scriptable mock runtime with layout measurement).
- CI (GitHub Actions), release workflow, Dependabot, gitleaks configuration.
