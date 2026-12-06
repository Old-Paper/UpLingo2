<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inchwise-icon-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inchwise-icon.png">
    <img src="docs/assets/inchwise-icon.png" alt="积微 Inchwise 图标" width="128" height="128">
  </picture>
</p>

<h1 align="center">UpLingo2 · 积微 Inchwise Windows 优化分支</h1>

<p align="center"><b>原版积微（Inchwise）的 Windows 优化分支。本页只记录本分支相对原版新增、修复与适配的内容。</b></p>

<p align="center">
  <a href="https://github.com/Moyang1412/inchwise">上游原版 Inchwise</a> ·
  <a href="FORK_GUIDE.md">分支说明与验证记录</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/Old-Paper/UpLingo2"><img alt="UpLingo2 Windows 分支" src="https://img.shields.io/badge/Branch-UpLingo2-Windows%20%E4%BC%98%E5%8C%96-111?style=flat-square"></a>
  <a href="https://github.com/Moyang1412/inchwise/releases/latest"><img alt="Upstream Release v1.1.2" src="https://img.shields.io/badge/Upstream-v1.1.2-111?style=flat-square"></a>
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Windows%20x64-111?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-111?style=flat-square"></a>
</p>

> **这是 UpLingo2 —— 忠于原版积微（Inchwise）的 Windows 优化分支。**
>
> 原版的产品介绍、六大页面、8 平台数据源、BYOK 凭据体系与 Sidecar 协议，请看 [上游 README](https://github.com/Moyang1412/inchwise)。本仓库只讲一件事：**相对原版，这个分支改了什么、补了什么。**

## 分支定位

| 原则 | 具体含义 |
| --- | --- |
| **忠于原版** | 不另起一套产品。页面结构、交互、数据目录与 `state.json` v2 协议沿用原版，品牌与视觉不重做，原版用户的工作区可直接打开。 |
| **自动适配 Windows 版本更新** | 持续跟随上游提交，把只为 macOS 写死、或在 Windows 上行为不对的实现改成 Windows 可用、可构建、可发布的版本。 |
| **补充原版没有的功能** | 在不动原版形态的前提下，增加原版尚未提供的 Windows 侧便利能力。 |

未经用户要求，本分支不改变原版的产品形态。

---

## 本分支相对原版的改动

### 一、Windows 进程与文件安全

Windows 上最影响可用性的四类问题：外部工具弹出黑色控制台、退出后子进程变成孤儿、文件被占用导致写入失败、媒体文件在替换期间读到半新半旧的内容。

- **[进程树统一入口](desktop/src-tauri/src/process_tree.rs)**：外部工具在首次执行前绑定 Job Object 并隐藏控制台窗口；环境检查、`yt-dlp`、`ffmpeg` 与 Sidecar 全部改走这个入口，退出时回收整棵进程树。交互式 `login` 的 Node 留在 Job 中但允许静默 breakaway，专用浏览器可在 Node 退出后继续存活；采集与下载的进程树则在停止或退出时全部回收。
- **[状态持久化](desktop/src-tauri/src/state/persistence.rs)、[备份](desktop/src-tauri/src/state/backups.rs)与[凭据](desktop/src-tauri/src/credentials/local_file.rs)**：改为同目录暂存 + 同步写入，并对 Windows 共享冲突做短时重试。持续被占用时保留此前可读的文件并返回错误，而不是写坏工作区。
- **[媒体协议](desktop/src-tauri/src/media/protocol.rs)**：用同一个文件句柄读取元数据与内容，确保单次响应的 Range、长度与字节来自同一版本，消除替换期间的撕裂读。

### 二、托盘与主题

- **速览卡定位（[win_popup.rs](desktop/src-tauri/src/tray/win_popup.rs)）**：使用通知区图标的屏幕坐标、所在显示器的 DPI 与工作区定位悬浮卡片，并等 WebView 首帧后再显示，避免闪白。左键显示速览卡，右键菜单打开主窗口或退出；托盘启用时关闭主窗口变为隐藏。
- **系统主题联动（[win_theme.rs](desktop/src-tauri/src/tray/win_theme.rs)）**：通过 `AppsUseLightTheme` 实时切换深浅托盘图标与托盘卡配色，修掉主题通知重复注册的问题。
- **快捷键提示（[shortcuts.ts](desktop/src/domain/shortcuts.ts)）**：命令面板与各处快捷键提示原本写死 `⌘`，Windows 上按平台显示 `Ctrl`。

### 三、浏览器助手、登录与采集

- **8 平台登录体检**：原版只对 TikTok 有原生实现，其余平台一律返回「外部发布插件暂不支持」，而应用并未安装任何插件，等于全部平台都体检不了。本分支在 [platform-rules.json](sidecar/src/platform-rules.json) 为 8 个平台补齐 `loginCheck`（`sessionCookies` / `domains` / `loggedOutUrlRegex` / `loggedOutTextRegex` / `loggedInSelector`），并新增按域过滤的 `sessionCookieHits` 与永不抛错的 `checkPlatformLogin`。小红书采集器未登录时抛 `TypeError`、X 采集器依赖一个从不写入的 `xHandle` 字段，一并修复。采集耗时实测 147.7s → 39.9s。
- **登录窗口不再被顶掉**：登录与后台采集共用同一个品牌 Chrome 却互不知情——登录不拿租约，采集的收尾 `shutdownIfStarted` 会 `Browser.close` 整个浏览器，把用户正在扫码的窗口换掉或关掉。现在登录先拿租约（最多等 30s）、写入 5 分钟登录窗口标记（`loginWindowMinutes` 可配），采集/体检看到活着的登录窗口就跳过并说明原因；标记配合端口探活，用户关掉浏览器后自动清零。
- **导航与刷新可验证（[chrome-shim.mjs](sidecar/src/chrome-shim.mjs)）**：明确执行网页导航，并分别报告连接失败、导航超时与 Chromium 网络错误；单账号刷新只打开该平台。
- **CDP 不再整体卡死**：`ws.onmessage` 里裸 `JSON.parse` 一旦收到非 JSON 帧就抛异常、监听器失效，在途命令全部干等到 180 秒超时。改为 try/catch 丢弃非法帧。
- **粉丝数与登录态解析**：`^([\d.]+)` 会把占位符 `.` 解析成 `NaN` 写进快照（`NaN != null` 为真）；未配置 `loggedInSelector` 时 `querySelector('body')` 恒真导致「默认已登录」。两处都改为显式校验。
- **小组件安装脚本**：`replaceAll` 传字符串替换串会展开 `$&`、`` $` ``、`$$`，token 或 `publicUrl` 含 `$` 时生成的源码被拼坏，手机端每次刷新 401 只显示「暂不可达」。改为传替换函数。
- **账号导入（`account import`）**：恢复文档承诺的三项能力——JSON 导入路径、`--mapping` 按工作台保存的映射名称查找、`--source` 覆盖生效。
- **配置文件损坏提示**：不再抛裸 `Unexpected token } in JSON at position 812`，改为指明完整路径与原始错误。

### 四、健壮性与安全

以下缺陷原版同样存在，本分支一并修掉：

- **B站翻页游标溢出**：`pn * ps` 与 `pn + 1` 直接使用上游 JSON 的 i64，溢出后 release 静默回绕成负数，`负数 < count` 恒成立，导致无限空转、作品列表不再更新且日志无异常。改用 `checked_mul` / `checked_add`。
- **多字节 URL 导致 panic**：`https_upgrade_url` 用 `raw.len() >= 7` + `&raw[7..]` 剥离 `http://`，前 7 字节含中文即 `end byte index 7 is not a char boundary`。改为 `strip_ascii_prefix_ci`，用 `get(..7)`。
- **IPv6 SSRF 绕过**：`is_blocked_ipv6` 号称覆盖「4 种内嵌 IPv4」，漏了 6to4（`2002::/16`）与 Teredo（`2001:0::/32`），`2002:a9fe:a9fe::` 可作为「安全 CDN URL」直通 `169.254.169.254`。
- **时间码解析溢出**：`parse_clock_token_secs` 用 u64 直接乘加，逐字稿出现 `[18446744073709551:00:00]` 时 release 回绕到错误视频位置、debug 直接 panic。
- **评论洞察容量溢出**：渲染层传入的 `keywordLimit` 直接作为 `Vec::with_capacity` 参数，`usize::MAX` 会中止进程；limit 为 0 时仍输出一个关键词。
- **伪造对标链接**：博主作品没有 URL 时前端伪造 `https://example.com/...`，该条目此后永久下载失败且无任何解释。改为返回可操作的提示。
- **上游 400 的英文原文**：查找主页遇到 TikHub 400 时绕过了友好文案改写，用户看到英文原文以为是自己填错。新增 `friendly_upstream_failure()` 并保留 `request_id` 供排查。

### 五、前端状态与测试基建

- **懒加载分块落地后清空草稿（Critical）**：[usePreloadableLazy.ts](desktop/src/hooks/usePreloadableLazy.ts) 在分块加载完成、`resolved` 赋值后，同一位置返回的元素类型从 `Suspense > LazyComp` 变为页面组件本身，React 因此卸载旧子树重挂新子树——用户已输入的草稿、已选的行、已开的面板被静默清空且无任何报错。改为元素类型恒定的两级结构。
- **Windows 上「插时间码」撑破控制栏**：`Ctrl+T` 比 `⌘T` 宽约 38px，把右侧按钮挤出 `flex-wrap: nowrap` 的边界。可见文案改为纯「插时间码」，快捷键保留在 `title` 与 `?` 弹层里。
- **e2e 从未被类型检查**：`tsconfig.json` 的 include 只有 `["src", "vite.config.ts"]`，`desktop/e2e/` 潜伏 8 个类型错误，其中 `mockHarness.ts` 调用了不存在的 `nextSeq()`，走到该分支必抛 `ReferenceError`。新增 `tsconfig.e2e.json` 并纳入 `npm run typecheck` 与 CI。
- **快照更新导致的偶发失败**：vitest 约 1/8 概率随机失败，根因是懒加载页面在「查询」与「点击」之间被快照更新替换了渲染树，`fireEvent.click` 落在 detached 节点上什么都没做。改为 `waitFor` 重试循环，25 次连续全量运行 0 失败。

---

## Windows 构建

**本分支以源码构建为主，不随原版发布安装包。** 想要开箱即用的安装包请去 [原版 Releases](https://github.com/Moyang1412/inchwise/releases/latest)。

### 环境前置

- **Node.js `>= 22.5`**、**Rust stable (`rustup` / `cargo`)**
- **Visual Studio C++ Build Tools + Windows SDK**、**WebView2 Runtime**（Windows 10/11 通常已内置）
- **可选媒体工具**：`yt-dlp` 与 `ffmpeg`（对标无水印直链兜底与转写音频抽取）

### 构建

```powershell
cd desktop
npm ci
npm run build
npx tauri build --bundles nsis,msi
```

产物位于 `desktop/src-tauri/target/release/bundle/nsis/*.exe` 与 `msi/*.msi`。应用内置多尺寸 `.ico`（16–256px），运行时通过 `RegNotifyChangeKeyValue` 监听 `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize\AppsUseLightTheme` 实时切换托盘图标。

### 隔离启动

```powershell
$env:INCHWISE_ROOT = Join-Path $env:TEMP ('inchwise-win-' + [guid]::NewGuid().ToString('N'))
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:INCHWISE_ROOT 'webview2'
npm.cmd --prefix desktop run tauri -- dev --no-watch
```

`INCHWISE_ROOT` 指向仓库外的独立目录时，系统钥匙串与定时刷新会自动禁用，适合验证而不污染真实工作区。

---

## 验证记录

- `cargo check --locked --offline`、`cargo test --locked --offline` 全部通过；`cargo clippy --all-targets` 零 warning。
- 桌面端 `tsc --noEmit`（含 `tsconfig.e2e.json`）0 错误；`npm test` 23 文件 157 项通过；`playwright` 20 项通过。
- Sidecar `npm test` 111 项：107 通过、4 跳过（环境守卫）、0 失败。
- 实机验证：真实 WebView2 播放中文路径下 13,133,419 字节的 H.264 视频（7 次 HTTP 206、成功跳到第 12 秒）；DPAPI 写入 / 重启读取 / 删除，核对状态响应、保存文件与捕获日志均无明文；Windows Job Object 覆盖控制台隐藏、超时清理、Node 派生进程、登录浏览器保留；托盘在单屏 100% 缩放下验证 `Ctrl+K`、托盘点击、深色图标采样；混合 DPI 与系统主题的实体多显示器复核见 [FORK_GUIDE.md](FORK_GUIDE.md)。

更细的分领域验证步骤与合入上游时的冲突取舍，见 [FORK_GUIDE.md](FORK_GUIDE.md)。

---

## 与上游的关系

- 上游：[Moyang1412/inchwise](https://github.com/Moyang1412/inchwise)，当前基线 v1.1.2（`3fde97b`）。
- 数据兼容：继续使用 `%APPDATA%\Inchwise\state.json` v2 协议，新特性优先用独立存储或带默认值的可选字段，原版工作区可直接打开。
- 合并上游时优先保留本分支的 Windows 进程树与托盘实现：上游自 `a4797cc` 起也有 `WindowsJobGuard` / `HubJobRegistry` / `kill_child_tree`，与之职责重叠，合并以上游的 `WindowsJobPolicy` 语义（只有 `login` 脱离 Job）为准，执行体继续走 `process_tree`。

---

## 开源协议

本项目采用 [MIT License](LICENSE)。UpLingo2 是忠于原版 [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise) 的 Windows 优化分支，同样以 MIT 协议分发；原版版权归原作者所有。
