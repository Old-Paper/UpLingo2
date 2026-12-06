<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inchwise-icon-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inchwise-icon.png">
    <img src="docs/assets/inchwise-icon.png" alt="Inchwise icon" width="128" height="128">
  </picture>
</p>

<h1 align="center">UpLingo2 · Inchwise for Windows</h1>

<p align="center"><b>A Windows-focused branch that stays faithful to the original Inchwise: the same local-first creator data workbench built with Tauri v2 + Rust + React 19, made to feel native on Windows, plus capabilities the original does not have yet.</b></p>

<p align="center">
  <a href="https://github.com/Old-Paper/UpLingo2">UpLingo2 Branch</a> ·
  <a href="https://github.com/Moyang1412/inchwise/releases/latest">Upstream v1.1.2</a> ·
  <a href="FORK_GUIDE.md">Branch Notes</a> ·
  <a href="#six-pages--split-studio-workbenches">Six Pages</a> ·
  <a href="#8-platforms--dual-data-gateways">8 Platforms & Gateways</a> ·
  <a href="#byok-onboarding--credential-security">BYOK & Security</a> ·
  <a href="#browser-helper-sidecar">Sidecar</a> ·
  <a href="#local-build--installation">Local Build</a> ·
  <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/Old-Paper/UpLingo2"><img alt="UpLingo2 Windows branch" src="https://img.shields.io/badge/Branch-UpLingo2-Windows-111?style=flat-square"></a>
  <a href="https://github.com/Moyang1412/inchwise/releases/latest"><img alt="Upstream Release v1.1.2" src="https://img.shields.io/badge/Upstream-v1.1.2-111?style=flat-square"></a>
  <img alt="Tauri v2 + Rust + React 19" src="https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React%2019-111?style=flat-square">
  <img alt="Windows x64 (primary) & macOS Universal (upstream)" src="https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20macOS%20Universal-111?style=flat-square">
  <img alt="Light & Dark Theme" src="https://img.shields.io/badge/Theme-Light%20%2F%20Dark-111?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-111?style=flat-square"></a>
</p>

> **This is UpLingo2 — the Windows-optimized branch of the original Inchwise, faithful to it by design.**
>
> - **Faithful to the original**: the six pages, interactions, data directory and `state.json` v2 contract stay identical, so existing workspaces open as-is and nothing needs re-learning.
> - **Follows upstream automatically**: we track upstream releases and turn macOS-only or Windows-unsound implementations into ones that build, run and ship on Windows. Anywhere Windows behaves wrong is exactly what this branch fixes.
> - **Adds what upstream lacks**: Windows-side conveniences the original does not offer yet, kept behind `desktop/src/extensions/` and `desktop/src-tauri/src/extensions/` with `[FORK-EXT]` mount points.
>
> Upstream: [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise)｜This branch: [Old-Paper/UpLingo2](https://github.com/Old-Paper/UpLingo2)

<p align="center">
  <img src="docs/screenshots/today-light.png" alt="Inchwise 1.1 Today page in Light theme" width="100%">
</p>

Inchwise brings multi-account, multi-platform creator metrics into one local-first desktop workbench. **Version 1.1 (v1.1.2 · UI 2.0)** is powered by **Tauri v2 + Rust + TypeScript / React 19** for both **macOS** (Universal) and **Windows** (`.exe` / `.msi`), preserving full compatibility with the `state.json` v2 contract. It ships with a refined **4-level Light/Dark surface system**, **non-blocking cold start & isolated Demo Mode**, **Honest Growth Chart & Bento growth/review Share Cards**, **full-window Split-Screen Theater Mode** (with timed ASR transcripts, video covers, and click-to-mute hover volume capsule), **natural-language `⌘K` quick commands**, **Monid + TikHub dual data gateways**, **Bring Your Own Key (BYOK)** setup, and a **cross-platform Chrome / Edge Sidecar helper**.

> All brands, accounts, posts, and numbers shown in the screenshots are sanitized demo data. At runtime, workspace data stays locally on your machine (`~/Library/Application Support/Inchwise/` on macOS, `%APPDATA%\Inchwise\` on Windows). Outbound requests are sent only to the data gateway or AI endpoint you configure. (The UI copy is currently in Simplified Chinese.)

---

## Quick Download

**This branch (UpLingo2) is currently source-build only** — it does not publish installers alongside upstream. If you just want a ready-made dmg / exe / msi, use upstream:

- **Upstream installers**: [**Moyang1412/inchwise Releases**](https://github.com/Moyang1412/inchwise/releases/latest) — `Inchwise_1.1.2_universal.dmg` (macOS), `Inchwise_1.1.2_x64-setup.exe` or `Inchwise_1.1.2_x64_en-US.msi` (Windows x64).
- **This branch's Windows build**: follow [Windows build](#windows-build-exe-nsis--msi-wix) below; artifacts land in `desktop/src-tauri/target/release/bundle/`.
- For unsigned macOS builds, allow the app via **System Settings → Privacy & Security → Open Anyway**, or run `xattr -cr /Applications/Inchwise.app`.

---

## Dual Themes, Global `⌘K` Palette & Pre-warmed Tray Card

Inchwise 1.1 (UI 2.0) uses a 4-level neutral surface hierarchy and restrained, native-feeling desktop design system: crisp hairline borders, brand-blue light-mode primary accents, official platform chart colors (with adaptive dark/light Douyin lines), tabular monospace numbers (`tabular-nums`), an A5 minimalist phyllotaxis brand mark, collapsible sidebar, resizable **100vh split studios**, and live **Light / Dark / System** switching that also syncs native macOS window appearance and the Dock icon.

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/today-light.png" alt="Today page - Light theme" width="100%">
      <p align="center"><sub>Today Overview, Brand Roster & Smart Refresh (Light)</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/today-dark.png" alt="Today page - Dark theme" width="100%">
      <p align="center"><sub>Today Overview, Brand Roster & Smart Refresh (Dark)</sub></p>
    </td>
  </tr>
</table>

### Global `⌘K` Command Palette & Pre-warmed Tray Card (`tray-card`)

- **Global `⌘K` / `Ctrl+K` Command & Link-Drop Palette**: Instantly search accounts, published works, benchmark videos, and workspace commands; supports natural-language quick commands (`记粉` / `jf`, `排期` / `pq`, `战报`) with multi-account disambiguation and recent-visits history; or paste any Douyin / Bilibili / Xiaohongshu / YouTube / TikTok / WeChat Channels video URL to parse and drop it straight into your Benchmark library. Combined with `⌘1–⌘5`, `⌘,`, and `⌘R` for keyboard-first workflows.
- **Pre-warmed System Tray Card (`344×460`)**: Pre-loaded hidden at startup for **zero first-open white flash**. Clicking the menu bar / tray icon reveals a compact brand switcher, total followers, daily delta, 30-day per-platform Sparklines, today's scheduled post reminder strip, clip-free multi-platform list, and one-click jump to the account detail view. On Windows, a background registry watcher listens to `AppsUseLightTheme` to swap Light/Dark tray icons live.

<table>
  <tr>
    <td width="58%" align="center">
      <img src="docs/screenshots/command-palette-light.png" alt="Global Cmd+K command and link palette" width="100%">
      <p align="center"><sub>Global <code>⌘K</code> search & paste-URL quick benchmark drop</sub></p>
    </td>
    <td width="21%" align="center">
      <img src="docs/screenshots/tray-card-light.png" alt="Tray card - Light theme" width="100%">
      <p align="center"><sub>Tray Card (Light)</sub></p>
    </td>
    <td width="21%" align="center">
      <img src="docs/screenshots/tray-card-dark.png" alt="Tray card - Dark theme" width="100%">
      <p align="center"><sub>Tray Card (Dark)</sub></p>
    </td>
  </tr>
</table>

---

## Six Pages & Split Studio Workbenches

Schedule, Review, Accounts, and Benchmark run in independently scrollable split-pane workspaces with draggable, persistent column widths.

| Page | Shortcut | Capabilities |
| --- | --- | --- |
| **今天 (Today)** | `⌘1` | Total followers & milestone progress (with celebration confetti), multi-brand roster pills & cached creator avatars, 7/30/90-day **Honest Growth Chart** (unrecorded-period band + gain / relative `%` / total modes + dedicated right-side platform panel with hover highlight), daily gain bars, platform cards & **Portal-rendered peek popovers** clamped cleanly inside the main viewport, **Creator Growth Share Cards** (showing your own channel identity & avatar with 2x PNG export & copy image/text), one-click **isolated Demo Mode** on empty states, health bar, and a consolidated **Smart Sync ▾** menu (auto-skips works already synced today / followers-only / Sidecar browser sync). |
| **排期 (Schedule)** | `⌘2` | Master-Topic Chips with dynamic week row heights, monthly calendar & 2-week list views, month-over-month comparison, publishing Streak & 5-day gap rhythm hints, unscheduled benchmark inspiration pool with one-click/drag scheduling, indexed `±1` day automatic reconciliation, and side-panel CRUD. |
| **复盘 (Review)** | `⌘3` | `1→2→3` co-screen review flow with ramp-up/small-sample badges & account median comparison, age-matched growth curve, `inchwise-media://` HTTP 206 Range local video playback, comment fetching + local word frequency + PII-scrubbed AI insight, auto-saving review notes, `↑/↓` keyboard navigation, plus **Work Review Share Cards** (with privacy redaction toggle for raw views/followers) and **weekly Bento PNG export**. |
| **账号 (Accounts)** | `⌘4` | Brand & platform matrix tree, streamlined `≤3`-action header + `···` overflow menu, unified 8-platform binding modal, single-platform QR quick entry for WeChat Channels / X / Instagram, structured Sidecar session expiry badges & 24h TTL health check with global Toast feedback, pending conflict review & `±30%` slope warning, manual entry (`万/w/千/k`) with atomic cross-date editing, CSV bulk import, `⌘Z` undo, and **per-platform QR login** in the browser auto-sync (Sidecar) panel. |
| **对标 (Benchmark)** | `⌘5` | 3-column studio + full-window **Split-Screen Theater Mode** (hides sidebar & list while keeping right-pane notes, transcript, and AI breakdown interactive side-by-side, `Esc` to exit; native video fullscreen available in menu): paste-link watermark-free download (direct CDN stream first with `yt-dlp` + `ffmpeg` fallback), pre-play video cover (`no-referrer`) & duration readout, clip library (up to 200) & **enhanced benchmark creator search** (avatars, follower counts, unique IDs, direct profile link `↗`, follower-ranked tie-breaking, double-click quick add, and sticky footer), single-row director bar (speed / `±3s` / `J/K/L` / frame-step `,/.` / `⌘T` notes), **click-to-mute speaker icon with hover-revealed vertical frosted volume capsule** (`%`, `+`/`−` steps, draggable blue track, scroll wheel, `M`/`↑`/`↓` shortcuts, persisted locally), 0ms scrubber preview bubbles + AI 5-segment progress color bands, **Timed ASR sentence timestamps** with centered auto-follow, and a selection floating toolbar (`+ 记入笔记` with timestamp + actionable Toast `查看笔记` link, `转为排期钩子 →`, `复制金句`). |
| **设置 (Settings)** | `⌘,` | De-engineered settings UI, daily auto-refresh scheduler & workspace backups, Light/Dark theme & delta colors, BYOK gateway routing (live Monid wallet balance & TikHub monthly budget guard with remaining-days forecast), and local dependency readiness checks (`yt-dlp`, `ffmpeg`, Node.js, Chrome/Edge). |

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/review-light.png" alt="Review page - Light theme" width="100%">
      <p align="center"><sub>Post Review: Median Strip, Notes & Playback (Light)</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/review-dark.png" alt="Review page - Dark theme" width="100%">
      <p align="center"><sub>Post Review: Median Strip, Notes & Playback (Dark)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/accounts-light.png" alt="Accounts page - Light theme" width="100%">
      <p align="center"><sub>Accounts Matrix & Built-in Sidecar Helper (Light)</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/accounts-dark.png" alt="Accounts page - Dark theme" width="100%">
      <p align="center"><sub>Accounts Matrix & Built-in Sidecar Helper (Dark)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/schedule-light.png" alt="Schedule page - Light theme" width="100%">
      <p align="center"><sub>Publish Schedule Calendar & Day Panel (Light)</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/schedule-dark.png" alt="Schedule page - Dark theme" width="100%">
      <p align="center"><sub>Publish Schedule Calendar & Day Panel (Dark)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/benchmark-light.png" alt="Benchmark page - Light theme" width="100%">
      <p align="center"><sub>Benchmark 3-Column Studio & ⌘T Notes (Light)</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/benchmark-dark.png" alt="Benchmark page - Dark theme" width="100%">
      <p align="center"><sub>Benchmark 3-Column Studio & ⌘T Notes (Dark)</sub></p>
    </td>
  </tr>
</table>

---

## 8 Platforms & Dual Data Gateways

### 8-Platform Coverage

| Platform | API Gateway (Monid / TikHub) | Platform-Specific Enhancements |
| --- | --- | --- |
| **Bilibili (B站)** | Supported | Follower counts, full/incremental post pagination, comments, avatar & cover caching |
| **Xiaohongshu (小红书)** | Supported | Profile inspection, notes feed, likes/collects, comment insights & Sidecar logged-in fallback |
| **Douyin (抖音)** | Supported | `sec_uid` resolution, paginated work cursors, engagement metrics & v3 integer input parity |
| **WeChat Channels (视频号)** | Supported | `v2_...@finder` filtering, 0-follower placeholder rejection, `cover_url_token` resolution & Sidecar QR quick login |
| **YouTube** | Supported | View counts (`number_of_views`) + **zero-quota official Atom RSS enrichment** for the latest 15 uploads (including `/shorts/<id>`) with exact timestamps |
| **TikTok** | Supported | 16-host regional CDN allowlist, HTTPS upgrade & 403 Referer retry |
| **X (Twitter) / Instagram** | Sidecar / Manual | Managed through the unified binding modal, Sidecar browser profile collection, manual `万/w/千/k` entry & CSV import |

### Monid vs TikHub Comparison & Resilient Refresh

| Dimension | Monid (`https://api.monid.ai`) | TikHub (`https://api.tikhub.io`) |
| --- | --- | --- |
| **Authentication** | `Authorization: Bearer <MONID_API_KEY>` | `TIKHUB_API_KEY` |
| **Billing & Quota** | Single pay-as-you-go wallet with live USD balance via `/v1/wallet/balance` | Per-request billing with an atomic local safety guard of 5,000 calls (~US$50) / calendar month |
| **Protocol & Retries** | `/v1/discover`, `/v1/inspect`, async HTTP 202 `/v1/run` + `/v1/runs/{runId}` polling; strictly retries only confirmed zero-cost transient errors (never double-bills on timeouts) | Direct 6-platform 32 business routes + 1 diagnostic route with readable upstream error & Request ID parsing |
| **Routing & Concurrency (`INCHWISE_DATA_SOURCE`)** | `auto` / `monid` / `tikhub`: in `auto` mode, Monid is preferred and safely falls back to TikHub on gateway errors; per-account refresh locks + **smart same-day works skip** save API quota while preserving follower updates | — |

---

## BYOK Onboarding & Credential Security

### Non-Blocking Cold Start & 2-Step BYOK Wizard

On first launch, Inchwise 1.1 opens straight into a clean empty **Today** workspace without modal interruption. You can open the **2-step BYOK setup wizard** anytime from the top inline prompt or **Settings → Data Sources & Keys**:
1. **Step 1 (Data Gateway)**: Compares **Monid (Recommended)**, **TikHub**, and **Skip keys for now** (free local Sidecar + manual/CSV mode) with direct key links, cost estimates, and connection testing.
2. **Step 2 (AI Model · Optional)**: Configures DeepSeek or any OpenAI-Compatible `Base URL`, `Model`, and `API Key` for comment insights and 5-module benchmark breakdowns.

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/byok-wizard-light.png" alt="First-launch 2-step BYOK wizard" width="100%">
      <p align="center"><sub>First-Launch 2-Step BYOK Onboarding Wizard</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/settings-light.png" alt="Settings page: Data sources, BYOK & balance" width="100%">
      <p align="center"><sub>Settings: Gateway Routing, Live Balance & Monthly Guard</sub></p>
    </td>
  </tr>
</table>

### Layered `CredentialStore` Precedence

The Rust backend resolves credentials in strict priority order and scrubs secrets from every IPC response, log, and error message (UI receives masked previews only):
1. **Environment variables**: `MONID_API_KEY`, `TIKHUB_API_KEY`, `DEEPSEEK_API_KEY` (falls back to `OPENAI_API_KEY`), `INCHWISE_AI_BASE_URL`, `INCHWISE_AI_MODEL`, `INCHWISE_DATA_SOURCE` (see [`.env.example`](.env.example)).
2. **Local secure storage**: `0600` private `credentials.json` on macOS (`O_NOFOLLOW`, owner & size verified — automatically migrates legacy Keychain secrets on first read and clears old entries to eliminate repeated password prompts); Windows **DPAPI**-encrypted `%APPDATA%\Inchwise\credentials.json`.
3. **Optional OS Keychain**: Available in standard mode; **always disabled** alongside the background scheduler when running with `--root <dir>` or `INCHWISE_ROOT`.

```bash
cp .env.example .env
# Fill in MONID_API_KEY / TIKHUB_API_KEY / DEEPSEEK_API_KEY locally (never commit .env)
```

---

## Browser Helper (`sidecar/`)

`sidecar/` runs on Node.js (`>= 22.5`, zero third-party npm dependencies) over the Chrome DevTools Protocol (CDP) using isolated per-brand browser profiles. It is strictly **read-only** (reads follower counts & comments; never posts or sends DMs) and includes an optional read-only HTTP Widget gateway:

- **Cross-platform browser detection**: Detects Google Chrome / Chromium on macOS, and both Google Chrome and built-in **Microsoft Edge** on Windows (using `Get-CimInstance` / `Get-NetTCPConnection` for process & port checks).
- **Profile directories**:
  - macOS: `~/Library/Application Support/Inchwise/sidecar/profiles/<key>`
  - Windows: `%APPDATA%\Inchwise\sidecar\profiles\<key>`
- **CLI workflow** (or trigger directly from the **Today** and **Accounts** UI):

```bash
cd sidecar
cp config.example.json config.json
# Edit config.json: configure profiles, leave chromeBin empty for auto-detection, set a random web.widgetToken

node src/hub.mjs doctor --brand example              # Verify Node, Chrome/Edge, and profile readiness
node src/hub.mjs login --brand example               # Open login tabs for all added platforms of a brand
node src/hub.mjs login --brand example --only xhs    # Open only the requested platform(s) for QR login
node src/hub.mjs collect --brand example             # Collect follower counts into Inchwise workspace
node src/hub.mjs comments --brand example            # Fetch post comments (supports --work platform:workId)
node src/widget-server.mjs                           # Start read-only Widget HTTP gateway (default 127.0.0.1:8787)
```

> See [`sidecar/README.md`](sidecar/README.md) and [`.env.example`](.env.example) for full options.

---

## Local Build & Installation

### Prerequisites

- **Node.js `>= 22.5`**, **Rust stable (`rustup` / `cargo`)**
- **macOS**: Xcode Command Line Tools (full Xcode required locally if compiling adaptive `Assets.car`)
- **Windows**: Visual Studio C++ Build Tools + WebView2 Runtime (preinstalled on Windows 10/11)
- **Optional media tools**: `yt-dlp` and `ffmpeg` (fallback for watermark-free benchmark downloads & audio extraction; copyable `brew`/`winget` install commands are provided in **Settings**)

### macOS Build (Tauri Desktop)

```bash
cd desktop
npm ci
npm run build:mac-bundle
```

`npm run build:mac-bundle` invokes `desktop/scripts/prepare-macos-icon.sh` before `tauri build`:
- **Full Xcode environment (including GitHub Actions `macos-15`)**: Runs `xcrun actool` on `desktop/src-tauri/icons/macos-assets/AppIcon-1024.png` and `AppIcon-Dark-1024.png` to compile `Assets.car` with `CFBundleIconName = AppIcon` for system-wide Light/Dark adaptive icons.
- **Command Line Tools only (no `Xcode.app`)**: Automatically selects the static `AppIcon.icns` or `AppIcon-Dark.icns` matching host `AppleInterfaceStyle` (override with `INCHWISE_STATIC_ICON=auto|light|dark`) so local builds never ship without an icon.

### Windows Build (`.exe` NSIS & `.msi` WiX)

```powershell
cd desktop
npm ci
npm run build
npx tauri build --bundles nsis,msi
```

Installers are written to `desktop/src-tauri/target/release/bundle/nsis/*.exe` and `msi/*.msi`. The app bundles a multi-size `.ico` (16–256px) and monitors `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize\AppsUseLightTheme` via `RegNotifyChangeKeyValue` to switch Light/Dark tray icons live.

### Legacy Native `macos/` Swift Build (Archived)

The earlier AppKit native macOS app (`macos/`) is archived in full under the git tag `archive/macos-native`. From v1.0 onward, `main` is exclusively powered by Tauri v2 (`desktop/`) while maintaining full compatibility with the `state.json` v2 contract.

---

## GitHub Actions CI/CD & Releases

- **CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))** runs on `push` / `pull_request`:
  1. `hygiene`: scans for leaked secrets, personal home paths, and tracked personal backups;
  2. `frontend`: TypeScript check, Vite build, and Vitest unit tests;
  3. `sidecar`: runs `npm test` on `ubuntu-latest`, `macos-15`, and `windows-latest`;
  4. `rust`: runs `cargo clippy --all-targets -- -D warnings` and `cargo test` on all three OSes.
- **Release ([`.github/workflows/release.yml`](.github/workflows/release.yml))** triggers on `v*` tags or `workflow_dispatch`:
  - `macos-15`: compiles `Assets.car` via `xcrun actool` and builds a `universal-apple-darwin` `.dmg`;
  - `windows-latest`: builds NSIS `.exe` and WiX `.msi` installers;
  - Conditional code signing & notarization (gracefully produces unsigned artifacts when Secrets are unset; automatically signs when the **11 repository Secrets** below are configured):
    - **macOS (9 Secrets)**: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH`
    - **Windows (2 Secrets)**: `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`

---

## Testing & Isolation Guarantees

All test suites use deterministic mock fixtures or isolated `--root <mktemp -d>` workspaces and never touch your real user data or Keychain:

```bash
# Desktop frontend typecheck, build & Vitest
cd desktop && npx tsc --noEmit && npm run build && npm test

# Desktop Playwright E2E suite
cd desktop && npm run test:e2e

# Desktop Rust Clippy, unit & integration tests
cargo clippy --manifest-path desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path desktop/src-tauri/Cargo.toml

# Cross-platform Sidecar tests
cd sidecar && npm test
```

---

## License

This project is open-sourced under the [MIT License](LICENSE). UpLingo2 is the Windows-optimized branch of the original [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise) and is distributed under the same MIT license; the original copyright belongs to its author.
