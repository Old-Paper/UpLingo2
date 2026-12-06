<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inchwise-icon-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inchwise-icon.png">
    <img src="docs/assets/inchwise-icon.png" alt="Inchwise icon" width="128" height="128">
  </picture>
</p>

<h1 align="center">UpLingo2 · Inchwise for Windows</h1>

<p align="center"><b>The Windows-optimized branch of the original Inchwise. This page documents only what this branch adds, fixes and adapts relative to upstream.</b></p>

<p align="center">
  <a href="https://github.com/Moyang1412/inchwise">Upstream Inchwise</a> ·
  <a href="FORK_GUIDE.md">Branch Notes</a> ·
  <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/Old-Paper/UpLingo2"><img alt="UpLingo2 Windows branch" src="https://img.shields.io/badge/Branch-UpLingo2-Windows-111?style=flat-square"></a>
  <a href="https://github.com/Moyang1412/inchwise/releases/latest"><img alt="Upstream Release v1.1.2" src="https://img.shields.io/badge/Upstream-v1.1.2-111?style=flat-square"></a>
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Windows%20x64-111?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-111?style=flat-square"></a>
</p>

> **This is UpLingo2 — the Windows-optimized branch of the original Inchwise.**
>
> For the product itself — the six pages, 8-platform data sources, BYOK credential model and Sidecar protocol — read the [upstream README](https://github.com/Moyang1412/inchwise). This repository documents one thing only: **what changed here relative to upstream.**

## What this branch is

| Principle | Meaning |
| --- | --- |
| **Faithful to the original** | No second product. Page structure, interactions, data directory and the `state.json` v2 contract stay identical, the brand and visuals are untouched, and existing workspaces open as-is. |
| **Follows Windows-targeting upstream updates** | We track upstream commits and turn macOS-only or Windows-unsound implementations into ones that build, run and ship on Windows. |
| **Adds what upstream lacks** | Windows-side conveniences the original does not offer yet, without changing its product shape. |

Unless requested, this branch does not change the product shape of the original.

---

## Changes relative to upstream

### 1. Windows process and file safety

- **[Process tree](desktop/src-tauri/src/process_tree.rs)**: external tools are bound to a Job Object and run without a console window before their first execution. Environment checks, `yt-dlp`, `ffmpeg` and the Sidecar all go through this entry point, and the whole tree is reaped on exit. The interactive `login` Node stays in the Job with silent breakaway so the dedicated browser survives it, while collection and download trees are terminated on stop or exit.
- **[State persistence](desktop/src-tauri/src/state/persistence.rs), [backups](desktop/src-tauri/src/state/backups.rs) and [credentials](desktop/src-tauri/src/credentials/local_file.rs)**: same-directory staging plus synchronous writes, with short retries on Windows sharing conflicts. When a file stays locked, the previously readable copy is preserved and an error is returned instead of corrupting the workspace.
- **[Media protocol](desktop/src-tauri/src/media/protocol.rs)**: metadata and content are read through the same file handle, so a single response's Range, length and bytes all come from one version — no torn reads during replacement.

### 2. Tray and theme

- **Tray card placement ([win_popup.rs](desktop/src-tauri/src/tray/win_popup.rs))**: the card is anchored to the notification-area icon's screen coordinates plus its monitor's DPI and work area, and shown only after the WebView's first frame to avoid a white flash. Left click opens the card; the right-click menu opens the main window or quits. With the tray enabled, closing the main window hides it.
- **System theme sync ([win_theme.rs](desktop/src-tauri/src/tray/win_theme.rs))**: light/dark tray icons and card colors follow `AppsUseLightTheme`, and duplicate theme notification registrations are fixed.
- **Shortcut hints ([shortcuts.ts](desktop/src/domain/shortcuts.ts))**: the command palette and other hints hardcoded `⌘`; they now render per platform (`Ctrl` on Windows).

### 3. Browser helper, login and collection

- **Login checks on all 8 platforms**: upstream only had a native implementation for TikTok; the other seven returned "external publishing plugin does not support this platform" even though no plugin is ever installed, so no platform could be checked at all. This branch adds `loginCheck` (`sessionCookies` / `domains` / `loggedOutUrlRegex` / `loggedOutTextRegex` / `loggedInSelector`) for all eight in [platform-rules.json](sidecar/src/platform-rules.json), plus a domain-filtered `sessionCookieHits` and a never-throwing `checkPlatformLogin`. The Xiaohongshu collector no longer throws `TypeError` when logged out, and the X collector no longer depends on a `xHandle` field nothing ever writes. Measured collection time: 147.7s → 39.9s.
- **Login windows are no longer stolen or closed**: login and background collection shared one brand Chrome without knowing about each other — login never took the lease, and collection's `shutdownIfStarted` called `Browser.close` on the whole browser, replacing or closing the window the user was scanning a QR code in. Login now takes the lease (waiting up to 30s) and writes a 5-minute login-window marker (`loginWindowMinutes` configurable); collection and health checks skip with a stated reason while a login window is alive, and the marker clears via port probing once the user closes the browser.
- **Verifiable navigation and refresh ([chrome-shim.mjs](sidecar/src/chrome-shim.mjs))**: navigation is executed explicitly, and connection failures, navigation timeouts and Chromium network errors are reported separately. Single-account refresh opens only that platform.
- **CDP no longer hangs**: a bare `JSON.parse` in `ws.onmessage` threw on any non-JSON frame, killed the listener, and left every in-flight command waiting for its 180-second timeout. Non-JSON frames are now dropped.
- **Follower counts and login state**: `^([\d.]+)` parsed a half-rendered placeholder `.` into `NaN`, which `NaN != null` let through into the snapshot; and `querySelector('body')` was always true when no `loggedInSelector` was configured, marking unconfigured platforms as logged in. Both are now validated explicitly.
- **Widget install script**: `replaceAll` with a string replacement expands `$&`, `` $` `` and `$$`, so a token or `publicUrl` containing `$` produced broken source and every refresh returned 401 with only "unreachable" on the phone. It now passes a replacer function.
- **`account import`**: restores the three documented capabilities — the JSON import path, `--mapping` looked up by saved mapping name, and a working `--source` override.
- **Corrupt config reporting**: no more bare `Unexpected token } in JSON at position 812`; the message names the full path and the original error.

### 4. Robustness and security

These defects also exist upstream and are fixed here:

- **Bilibili paging overflow**: `pn * ps` and `pn + 1` used upstream JSON as i64 directly. On overflow, release builds wrapped silently to a negative product, `negative < count` stayed true, and the fetch spun forever without updating the works list or logging anything. Replaced with `checked_mul` / `checked_add`.
- **Multibyte URL panic**: `https_upgrade_url` used `raw.len() >= 7` plus `&raw[7..]` to strip `http://`; Chinese text within the first seven bytes panicked with `end byte index 7 is not a char boundary`. Replaced with `strip_ascii_prefix_ci` using `get(..7)`.
- **IPv6 SSRF bypass**: `is_blocked_ipv6` claimed to cover "4 embedded IPv4 forms" but missed 6to4 (`2002::/16`) and Teredo (`2001:0::/32`), so `2002:a9fe:a9fe::` passed as a "safe CDN URL" straight to `169.254.169.254`.
- **Timecode overflow**: `parse_clock_token_secs` multiplied and added as u64, so a transcript containing `[18446744073709551:00:00]` wrapped to a wrong seek position in release and panicked in debug.
- **Comment insight capacity**: a renderer-supplied `keywordLimit` was passed straight to `Vec::with_capacity`, so `usize::MAX` aborted the process, and a limit of 0 still emitted one keyword.
- **Fabricated benchmark URLs**: when a blogger's work had no URL, the frontend invented `https://example.com/...`; the entry then failed to download forever with no explanation. It now returns an actionable message.
- **English text on upstream 400s**: the "find homepage" path bypassed the friendly-message rewrite, so users saw raw English and assumed they had typed something wrong. Added `friendly_upstream_failure()` and a preserved `request_id` for support.

### 5. Frontend state and test infrastructure

- **Drafts cleared when a lazy chunk lands (Critical)**: [usePreloadableLazy.ts](desktop/src/hooks/usePreloadableLazy.ts) returned a different element type from the same position once the chunk resolved — `Suspense > LazyComp` became the page component itself — so React unmounted the old subtree and remounted a new one. Drafts already typed, rows already selected and panels already open were silently cleared with no error. It now uses a two-level structure with a stable element type.
- **"Insert timecode" overflowing the control bar on Windows**: `Ctrl+T` is about 38px wider than `⌘T` and pushed the right-hand buttons past the `flex-wrap: nowrap` boundary. The visible label is now plain "insert timecode"; the shortcut stays in the `title` and the `?` popover.
- **e2e was never type-checked**: `tsconfig.json` only included `["src", "vite.config.ts"]`, leaving eight type errors latent in `desktop/e2e/`, one of which — a call to a non-existent `nextSeq()` in `mockHarness.ts` — guaranteed a `ReferenceError`. Added `tsconfig.e2e.json`, wired into `npm run typecheck` and CI.
- **Flaky tests from snapshot updates**: vitest failed roughly one run in eight because a lazily loaded page could be replaced between a query resolving and the following `fireEvent.click`, leaving the click on a detached node. Replaced with `waitFor` retry loops; 25 consecutive full runs passed.

---

## Building on Windows

**This branch is source-build only and does not ship installers.** For a ready-made installer, use [upstream Releases](https://github.com/Moyang1412/inchwise/releases/latest).

### Prerequisites

- **Node.js `>= 22.5`**, **Rust stable (`rustup` / `cargo`)**
- **Visual Studio C++ Build Tools + Windows SDK**, **WebView2 Runtime** (usually present on Windows 10/11)
- **Optional media tools**: `yt-dlp` and `ffmpeg`

### Build

```powershell
cd desktop
npm ci
npm run build
npx tauri build --bundles nsis,msi
```

Artifacts land in `desktop/src-tauri/target/release/bundle/nsis/*.exe` and `msi/*.msi`. The app bundles multi-size `.ico` assets (16–256px) and listens on `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize\AppsUseLightTheme` via `RegNotifyChangeKeyValue` to switch tray icons at runtime.

### Isolated start

```powershell
$env:INCHWISE_ROOT = Join-Path $env:TEMP ('inchwise-win-' + [guid]::NewGuid().ToString('N'))
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:INCHWISE_ROOT 'webview2'
npm.cmd --prefix desktop run tauri -- dev --no-watch
```

Pointing `INCHWISE_ROOT` at a directory outside the repo disables the system keychain and scheduled refresh, so verification never touches a real workspace.

---

## Verification

- `cargo check --locked --offline` and `cargo test --locked --offline` pass; `cargo clippy --all-targets` is warning-free.
- Desktop `tsc --noEmit` (including `tsconfig.e2e.json`) is clean; `npm test` passes 157 tests across 23 files; `playwright` passes 20.
- Sidecar `npm test`: 111 tests — 107 pass, 4 skip (environment guards), 0 fail.
- On real hardware: a 13,133,419-byte H.264 video in a Chinese path played through real WebView2 (seven HTTP 206 responses, seek to 12s succeeded); DPAPI write / read-after-restart / delete left no plaintext in responses, files or captured logs; Job Object behavior covered console hiding, timeout cleanup, Node-spawned children and the surviving login browser; the tray was verified at 100% scale on a single monitor for `Ctrl+K`, card opening and dark icon sampling. Physical multi-monitor mixed-DPI checks are recorded in [FORK_GUIDE.md](FORK_GUIDE.md).

Per-area verification steps and the conflict decisions made when merging upstream are in [FORK_GUIDE.md](FORK_GUIDE.md).

---

## Relationship to upstream

- Upstream: [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise), currently at v1.1.2 (`3fde97b`).
- Data compatibility: still the `%APPDATA%\Inchwise\state.json` v2 contract; new features prefer separate storage or optional fields with defaults, so upstream workspaces open unchanged.
- When merging upstream, this branch keeps its own Windows process-tree and tray implementation. Upstream has shipped `WindowsJobGuard` / `HubJobRegistry` / `kill_child_tree` since `a4797cc`, which overlaps; merges adopt upstream's `WindowsJobPolicy` semantics (only `login` leaves the Job) while the execution path stays in `process_tree`.

---

## License

[MIT License](LICENSE). UpLingo2 is the Windows-optimized branch of the original [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise), distributed under the same MIT terms; copyright of the original work belongs to its author.
