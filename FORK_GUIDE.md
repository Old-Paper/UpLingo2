# UpLingo2 · 积微 Inchwise Windows 优化分支说明

## 分支定位

UpLingo2 是 [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise) 的忠实分支，仓库地址为 [Old-Paper/UpLingo2](https://github.com/Old-Paper/UpLingo2)。三条原则：

1. **忠于原版**：页面结构、交互、数据目录与 `state.json` v2 协议沿用原版，品牌与视觉不重做，原版用户的工作区可直接打开。
2. **自动适配上游更新**：持续跟随上游提交，把只为 macOS 写死或在 Windows 上行为不对的实现改成 Windows 可用、可构建、可发布的版本。Windows 行为不对的地方就是本分支要修的地方。
3. **补充原版没有的功能**：在不动原版形态的前提下，增加原版尚未提供的 Windows 侧便利能力。

未经用户要求，本分支不改变原版的产品形态。

## 工作副本与上游

- 本地开发分支为 `fork/windows-stabilization`，跟踪 `upstream/main`。上游是 [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise)，基线提交为 `19810fb699ec034efee1a50227ccf7aa8f948c80`，当前已合入上游 `3fde97b`（v1.1.2）。
- 当前副本的历史从上述基线开始。需要更早的提交或完整历史时，从 `upstream` 补取历史后再操作。
- 开始每次任务先读本指南。Windows 修复在原入口做最小修改，用 `// [FORK-FIX]:` 标注，更新指南并通过验证后作独立的语义化提交。未经用户要求，保持 `macos/` 原生实现。
- Fork 自定义功能放在 `desktop/src/extensions/<feature-name>/` 和 `desktop/src-tauri/src/extensions/<feature-name>/`，在既有入口用 `// [FORK-EXT]:` 标注挂载点。新增或重构的代码文件最多 300 行。
- 合并上游时优先保留本仓库的 Windows 进程树与托盘实现。上游在 `a4797cc` 自行实现了一版 Job Object 与托盘菜单（`WindowsJobGuard`、`HubJobRegistry`、`kill_child_tree`、`decide_main_close_action`），与本地 `process_tree` 职责重叠，合并时以上游的 `WindowsJobPolicy` 语义（只有 `login` 脱离 Job）为准，但执行体继续走 `process_tree`。

## Windows 修复

| 领域 | 修改与入口 |
| --- | --- |
| 外部工具与 Sidecar | [进程树](desktop/src-tauri/src/process_tree.rs) 为 Windows 工具隐藏控制台，在首次执行前绑定 Job Object。环境检查、FFmpeg、yt-dlp 和 [Sidecar](desktop/src-tauri/src/sidecar/mod.rs) 复用该入口。交互式 `login` 的 Node 保留在 Job 中，专用浏览器可独立运行。采集、下载和 Widget 的进程树在停止或退出时回收。 |
| 浏览器助手 | [Chrome 连接](sidecar/src/chrome-shim.mjs) 明确执行网页导航，报告连接、导航超时或 Chromium 网络错误。登录和采集按品牌与平台筛选，单账号刷新只打开该平台。账号列表读取失败、网页打不开和确实未登录分别反馈，采集失败保留具体原因。 |
| 工作区文件替换 | [状态持久化](desktop/src-tauri/src/state/persistence.rs)、[备份](desktop/src-tauri/src/state/backups.rs) 和 [凭据](desktop/src-tauri/src/credentials/local_file.rs) 同目录暂存并同步写入，短时间重试 Windows 共享冲突。持续占用时保留此前可读文件并返回错误。 |
| 媒体协议 | [协议实现](desktop/src-tauri/src/media/protocol.rs) 用同一文件句柄读取元数据和内容，确保替换期间单个响应的 Range、长度和字节来自同一版本。 |
| 托盘与主题 | [托盘](desktop/src-tauri/src/tray/mod.rs) 和 [Windows 定位](desktop/src-tauri/src/tray/win_popup.rs) 使用通知区图标的屏幕坐标、所在显示器的 DPI 与工作区，等待 WebView 首帧后显示速览卡。Windows 下左键显示速览卡，右键菜单可打开主窗口或退出积微。托盘启用时，关闭主窗口会隐藏它。托盘和应用通过 [Windows 主题监听](desktop/src-tauri/src/tray/win_theme.rs) 跟随 `AppsUseLightTheme`。 |
| 快捷键与凭据 | [快捷键](desktop/src/domain/shortcuts.ts) 按平台显示和处理主修饰键。凭据通过 Windows DPAPI 加密，文件与返回状态继续使用已有协议。 |

## 自定义功能清单

目前暂无独立的 Fork 产品扩展。上表记录的是 Windows 兼容性修复。

## Windows 开发与验证

- 构建需要 Rust MSVC、Visual Studio C++ 构建工具、Windows SDK、Node 和 WebView2。Sidecar 要求 Node 22.5 以上和 Chrome 或 Edge，视频下载与转写还需要 `yt-dlp` 和 `ffmpeg`。
- 自动化运行前，将 `INCHWISE_ROOT` 设为仓库外的独立绝对路径。保持系统钥匙串和定时任务禁用，清除供应商凭据。Monid、TikHub 及其它服务的测试走本地 mock。发布前分别验证前端、Rust、Sidecar 和实际 WebView2。
- Windows `inchwise-media://` 在 WebView2 内显示为 `http://inchwise-media.localhost/…`。协议路径使用 `/` 分隔并逐段做 UTF-8 百分号编码，磁盘路径用原生路径 API。验证视频时要覆盖文件体积大于单个分片、非 ASCII 文件名和跳转到后段。
- 独占打开文件的外部程序可阻止原子替换。重试结束仍被占用时，关闭占用者再发起新的写入。继续保持 `%APPDATA%\Inchwise\state.json` v2 兼容，新特性优先用独立存储或带默认值的可选字段。
- 生产 Windows 凭据使用当前用户 DPAPI。在缺少当前用户 DPAPI 会话的非交互测试中，隔离工作区可以使用应用原有的机器范围封装兼容分支。验证加密时同时检查磁盘、返回值和捕获的应用输出。
- 托盘混合 DPI 验收需要连接多台显示器。观察各显示器上的通知区图标、弹窗尺寸与工作区边界，并切换焦点和 Windows 应用主题验证收起与图标更新。

### 隔离启动

在仓库根目录打开 PowerShell。首次运行先执行 `npm.cmd --prefix desktop ci`，然后启动。

```powershell
$env:INCHWISE_ROOT = Join-Path $env:TEMP ('inchwise-win-' + [guid]::NewGuid().ToString('N')); $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:INCHWISE_ROOT 'webview2'; npm.cmd --prefix desktop run tauri -- dev --no-watch
```

1. 在「账号」手动添加并启用一个测试平台账号，再从浏览器助手打开该品牌的登录页。等操作返回后确认专用 Chrome 或 Edge 仍能交互。使用测试账号扫码可以继续验证登录保留。
2. 点主窗口的 ×，确认窗口隐藏。左键点击通知区图标打开速览卡，右键选择「打开主窗口」，确认主窗口恢复并获焦、速览卡收起。主窗口最小化后重复右键恢复。
3. 启动本地 Widget 网关，再从托盘选择「退出积微」。确认积微进程、该实例的 Widget Node 进程和托盘图标消失，登录浏览器仍可使用。重新启动后，也可关闭「系统托盘图标」设置，用主窗口的 × 验证直接退出。

### Windows 登录与托盘回归验证

- 本轮 `cargo check --locked --offline`、`cargo test --locked --offline --quiet` 和桌面端 `npm.cmd run build` 通过。Rust 共 125 项，新增用例验证交互式 `login` 的子进程可在 Node 失败退出后存活，采集命令的子进程会被回收。桌面端 `npm.cmd test` 共 94 项通过，有既有的 jsdom 媒体和 React `act(...)` 提示。
- 隔离开发实例已在 Windows 上启动。实测主窗口的 × 将窗口隐藏，左键点击通知区图标打开速览卡。右键菜单的交互、带活跃 Widget 的退出及真实扫码按上方步骤验收。

### 合入上游 v1.1.2（`3fde97b`）

- 合并范围：`19810fb..3fde97b`，共 20 个提交。上游同期自行修复了 Windows 进程树与托盘（`a4797cc`），因此 13 个文件出现冲突：`sidecar/mod.rs`、`tray/mod.rs`、`lib.rs`、`ai/asr.rs`、`media/downloader.rs`、`state/persistence.rs`、`commands/sidecar.rs` 及 6 个前端文件。
- 冲突取舍：进程启动、超时与退出回收继续由 [进程树](desktop/src-tauri/src/process_tree.rs) 承担，上游的 `WindowsJobGuard`、`HubJobRegistry`、`kill_child_tree` 被移除，仅保留其 `WindowsJobPolicy`（只有 `login` 脱离 Job）与 `terminate_active_hub_jobs_blocking` 的调用契约。托盘保留上游统一的 `decide_main_close_action` 分支，[退出入口](desktop/src-tauri/src/tray/mod.rs) 合并为单个 `quit_application`，先做 fork 的 `process_tree::terminate_all_jobs` 清理再退出。
- 前端冲突均按“上游新增 + fork 的平台快捷键”合并：`AppShell` 的系统主题订阅改用 [desktopSystemTheme.ts](desktop/src/styles/desktopSystemTheme.ts) 的 `startDesktopSystemThemeSync`（已覆盖上游的订阅加回读逻辑），快捷键提示统一走 [shortcuts.ts](desktop/src/domain/shortcuts.ts)，`BenchmarkVideoStage` 采用上游的快捷键与更多菜单并保留 `TIMESTAMP_SHORTCUT`。
- 顺带修复两个与本合并无关的既有缺陷：`state/mutations.rs` 的排期对齐用例把日期写死为 `2026-12-03`，与 `Utc::now()` 的作品时间只在三天窗口内吻合，改为取当天；`sidecar/test/m15-cdp-and-rules.test.mjs` 在 Windows 上断言 POSIX 权限位，改为仅在非 Windows 校验（与 `m7-comments.test.mjs` 一致）。
- 验证：`cargo check --locked --offline` 通过；`cargo test --locked --offline --quiet` 全部通过（lib 85 项及集成测试）；桌面端 `npx tsc --noEmit`、`npm.cmd run build`、`npm.cmd test` 通过（22 个文件 155 项）；Sidecar `npm test` 91 项，87 通过、4 跳过、0 失败。

### 第一阶段验证记录

- 构建环境为 Visual Studio 2022 MSVC、Rust 1.100.0、Node 24.19.0、WebView2 158.0.4370.45。原生环境检查识别到 Node、Chrome、`yt-dlp` 2026.08.19 和 FFmpeg 8.1.1。机器同时安装 Edge，浏览器使用顺序由既有 Chrome/Edge 探测逻辑决定。
- `cargo check --locked`、`cargo test --locked --offline --quiet`、桌面端 `npm.cmd test`、Sidecar `npm.cmd test` 以及 `npm.cmd exec -- tauri build --no-bundle --ci` 通过。Rust 124 项、前端 94 项、Sidecar 71 项通过。Sidecar 跳过两个 Swift 专用用例和两个依赖本地配置的用例。
- 真实 WebView2 播放中文路径下 13,133,419 字节的 H.264 视频，观察到 7 次 HTTP 206，并成功跳到 16 秒视频的第 12 秒。Windows 独占占用测试覆盖旧状态保留和释放后写入。DPAPI 当前用户模式完成测试密钥的写入、重启后读取和删除，核对状态响应、保存文件和捕获的日志均无完整明文。
- Windows Job Object 原生检查覆盖控制台隐藏、正常退出和超时清理、Node 派生进程、登录浏览器保留及同时读取子进程双输出流。Widget 并发启动和启动期间停止有 Rust 回归测试。
- 生产 Windows 主题监听循环在临时 HKCU 项收到深色和浅色的连续变更。测试覆盖原生通知重新注册和两套图标资源，系统主题保持原值。
- 发布版实机在单屏 100% 缩放下验证 `Ctrl+K` 打开命令面板、托盘点击打开并获焦、点击主窗口后隐藏。深色托盘从点击后第 40 ms 起取得 9 次有效屏幕采样，均为深色。125%、150%、200% 及负坐标覆盖定位单元测试。实体混合 DPI 和系统主题下图标的视觉效果需在相应桌面环境复核。
- 此工作站可双击工作区根目录旁的「积微 Inchwise Windows 体验」快捷方式启动发布版。快捷方式使用临时应用根目录和单独的 WebView2 配置，适合检查托盘和快捷键。
