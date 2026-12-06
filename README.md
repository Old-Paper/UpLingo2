<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inchwise-icon-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inchwise-icon.png">
    <img src="docs/assets/inchwise-icon.png" alt="积微 Inchwise 图标" width="128" height="128">
  </picture>
</p>

<h1 align="center">UpLingo2 · 积微 Inchwise Windows 优化分支</h1>

<p align="center"><b>忠于原版积微的 Windows 优化分支：基于 Tauri v2 + Rust + React 19 的本地优先创作者数据工作台，在 Windows 上做得和 macOS 一样顺手，并补上原版还没有的能力。</b></p>

<p align="center">
  <a href="https://github.com/Old-Paper/UpLingo2">UpLingo2 · Windows 优化分支</a> ·
  <a href="https://github.com/Moyang1412/inchwise/releases/latest">原版 v1.1.2 正式版</a> ·
  <a href="FORK_GUIDE.md">分支说明</a> ·
  <a href="#六大页面与分栏工作室">六大页面</a> ·
  <a href="#全-8-平台与双数据网关">8 平台与双网关</a> ·
  <a href="#byok-引导与凭据安全">BYOK 凭据</a> ·
  <a href="#浏览器助手sidecar">Sidecar</a> ·
  <a href="#本地构建与安装">本地构建</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/Old-Paper/UpLingo2"><img alt="UpLingo2 Windows 分支" src="https://img.shields.io/badge/Branch-UpLingo2-Windows%20%E4%BC%98%E5%8C%96-111?style=flat-square"></a>
  <a href="https://github.com/Moyang1412/inchwise/releases/latest"><img alt="Upstream Release v1.1.2" src="https://img.shields.io/badge/Upstream-v1.1.2-111?style=flat-square"></a>
  <img alt="Tauri v2 + Rust + React 19" src="https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React%2019-111?style=flat-square">
  <img alt="Windows x64 (primary) & macOS Universal (upstream)" src="https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20macOS%20Universal-111?style=flat-square">
  <img alt="Sketchbook Light & Dark" src="https://img.shields.io/badge/Theme-Light%20%2F%20Dark-111?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-111?style=flat-square"></a>
</p>

> **这是 UpLingo2 —— 忠于原版积微（Inchwise）的 Windows 优化分支。**
>
> - **忠于原版**：界面、六大页面、数据协议（`state.json` v2）与核心工作流和原版积微保持一致，不改造产品形态，老工作区可直接打开。
> - **会持续跟进上游**：自动适配原版的版本更新，把 macOS 专属或未兼顾 Windows 的实现改成 Windows 可用、可构建、可发布的版本，Windows 行为不对的地方就是本分支要修的地方。
> - **会补原版没有的功能**：在兼容原版的前提下，补充原版尚未提供的 Windows 侧便利能力（清单见 [FORK_GUIDE.md](FORK_GUIDE.md)）。
>
> 上游原版：[Moyang1412/inchwise](https://github.com/Moyang1412/inchwise)｜本分支：[Old-Paper/UpLingo2](https://github.com/Old-Paper/UpLingo2)

<p align="center">
  <img src="docs/screenshots/today-light.png" alt="积微 Inchwise 1.1「今天」页面（浅色模式）" width="100%">
</p>

积微（Inchwise）面向同时在国内外多平台创作的个人与团队，将分散在各平台后台的粉丝趋势、作品表现、评论反馈、月度排期与对标拉片统一沉淀在本机。**1.1 正式版（v1.1.2 · UI 2.0）**基于 **Tauri v2 + Rust + TypeScript / React 19** 打造，提供 macOS（Universal 通用包）与 Windows（`.exe` / `.msi`）双端一致的原生级分栏工作台，带来 4 层中性深浅色视觉体系、**非阻塞冷启动与一键隔离演示模式（Demo Mode）**、**诚实增长曲线（Honest Growth Chart）与创作者增长/复盘 Bento 分享卡**、**全窗放大拉片剧场模式**（含分段时间码口播转写、视频封面与单击静音悬浮音量胶囊）以及**自然语言 `⌘K` 快捷指令**，内置 **Monid + TikHub 双数据网关**、**自带密钥（BYOK）引导**与**跨平台 Chrome / Edge Sidecar 浏览器免密同步**，并完整兼容历史 `state.json` v2 数据协议。

**UpLingo2 分支在上面这套原版能力之上，只做三件事：**

| 分支定位 | 具体含义 | 你能看到的结果 |
| --- | --- | --- |
| **忠实于原版** | 不另起一套产品。页面结构、交互、数据目录与 `state.json` v2 协议沿用原版，品牌与视觉不重做。 | 用原版积累的工作区可直接打开，原版用户不需要重新学习。 |
| **自动适配 Windows 版本更新** | 持续跟随上游提交。凡是只为 macOS 写死、或在 Windows 上行为不对（构建、托盘、进程回收、文件替换、媒体协议、快捷键提示等）的地方，本分支改成 Windows 可用、可构建、可发布的实现。 | 上游发新版后，本分支同步跟进并保持 Windows 上能跑通；Windows 上的原生体验与 macOS 对齐。 |
| **补充原版没有的功能** | 在不动原版形态的前提下，增加原版尚未提供的 Windows 便利能力；统一放在 `desktop/src/extensions/` 与 `desktop/src-tauri/src/extensions/`，用 `[FORK-EXT]` 标注挂载点。 | 原版能用到的照旧能用，另外多出 Windows 侧的增益功能。 |

> 下文截图中的品牌、账号、作品与数值均为脱敏演示数据；实际运行时全部工作区数据仅保存在本机（macOS `~/Library/Application Support/Inchwise/`，Windows `%APPDATA%\Inchwise\`），仅在你主动发起数据采集或 AI 分析时向你自己配置的 API 网关发送对应请求。

---

## 快速安装

**本分支（UpLingo2）目前以源码构建为主**，暂不随原版发布安装包；如果你只想要开箱即用的 dmg / exe / msi，请去原版下载：

- **想用原版安装包**：前往 [**Moyang1412/inchwise Releases**](https://github.com/Moyang1412/inchwise/releases/latest) 下载 `Inchwise_1.1.2_universal.dmg`（macOS）、`Inchwise_1.1.2_x64-setup.exe` 或 `Inchwise_1.1.2_x64_en-US.msi`（Windows x64）。
- **想用本分支的 Windows 优化版**：按下方 [Windows 构建](#windows-构建exe-nsis--msi-wix) 一节自行构建，产物为 `desktop/src-tauri/target/release/bundle/` 下的 `.exe` / `.msi`。
- 未公证的 macOS 构建首次打开如遇提示，可在「系统设置 → 隐私与安全性」中点击「仍要打开」，或在终端执行 `xattr -cr /Applications/Inchwise.app`。

---

## 双主题界面、全局 `⌘K` 与预热托盘卡片

积微 1.1（UI 2.0）采用 4 层中性灰阶与克制的现代桌面设计语言：细墨线边框、浅色品牌蓝主按钮、对齐各平台官方配色的趋势线条（抖音自动适配浅黑/深白）、等宽数字（`tabular-nums`）、A5 极简叶序品牌徽标、可折叠侧栏与可拖拽记忆栏宽的 **100vh 分栏工作室**，并在切换 **Light / Dark / 跟随系统** 时同步更新 macOS 原生窗口外观与 Dock 栏应用图标。

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/today-light.png" alt="今天页面 - 浅色模式" width="100%">
      <p align="center"><sub>「今天」总览、品牌名册与智能刷新（Light）</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/today-dark.png" alt="今天页面 - 深色模式" width="100%">
      <p align="center"><sub>「今天」总览、品牌名册与智能刷新（Dark）</sub></p>
    </td>
  </tr>
</table>

### 全局 `⌘K` 命令面板与预热托盘卡片（Tray Card）

- **全局 `⌘K` / `Ctrl+K` 命令与链接面板**：随时呼出搜索任意账号、作品、对标视频与系统命令；支持自然语言快捷指令（`记粉` / `jf`、`排期` / `pq`、`战报`），多账号消歧与最近访问记录；直接粘贴抖音、B站、小红书、YouTube、TikTok 或视频号链接，回车即解析并一键加入对标拉片库。配合 `⌘1–⌘5`、`⌘,`、`⌘R` 实现全键盘工作流。
- **预热系统托盘悬浮卡片（`tray-card`）**：启动时在后台预热隐藏的轻量悬浮窗（`344×460`），点击菜单栏 / 系统托盘图标即刻弹出且**零首次闪白**；内置紧凑品牌切换栏、全平台总粉与今日增量、各平台 30 天 Sparkline 走势、今日排期提醒条及防裁切多平台列表（一键跳转至主窗口对应账号）。Windows 端通过监听注册表 `AppsUseLightTheme` 实时切换深浅托盘图标。

<table>
  <tr>
    <td width="58%" align="center">
      <img src="docs/screenshots/command-palette-light.png" alt="全局 ⌘K 命令与链接面板" width="100%">
      <p align="center"><sub>全局 <code>⌘K</code> 搜索账号 / 作品 / 粘贴链接直达拉片</sub></p>
    </td>
    <td width="21%" align="center">
      <img src="docs/screenshots/tray-card-light.png" alt="托盘悬浮卡片 - 浅色模式" width="100%">
      <p align="center"><sub>托盘速览（Light）</sub></p>
    </td>
    <td width="21%" align="center">
      <img src="docs/screenshots/tray-card-dark.png" alt="托盘悬浮卡片 - 深色模式" width="100%">
      <p align="center"><sub>托盘速览（Dark）</sub></p>
    </td>
  </tr>
</table>

---

## 六大页面与分栏工作室

排期、复盘、账号与对标四大页面采用独立滚动的多栏工作室布局，支持鼠标拖拽分隔线调整列宽并自动记忆。

| 页面 | 快捷键 | 核心能力 |
| --- | --- | --- |
| **今天** | `⌘1` | 全平台总粉与整数关口进度（含里程碑庆祝动效）、多品牌胶囊切换与头像缓存、近 7 / 30 / 90 天**诚实增长曲线**（未记录区间斜纹提示 + 增量 / 相对增速 `%` / 总量切换 + 右侧独立平台对比小面板与悬停联动高亮）、每日涨粉柱、平台明细与**Portal 渲染防侧栏遮挡悬浮详卡**、**创作者增长战报 Bento 分享卡**（展示创作者自身频道身份与头像，支持 2x 高清 PNG 导出与复制图片/文字）、空态一键进入**隔离演示模式（Demo Mode）**、健康状态条及合一的「智能同步 ▾」菜单（当日跳过已拉取作品 / 仅刷粉丝 / 浏览器免密同步）。 |
| **排期** | `⌘2` | 主选题药丸卡片（Master-Topic Chips）与周行自适应高度、月历与双周清单双视图、本月/上月对比、连续发布 Streak 与 5 天空窗节奏提示、未排期对标灵感池一键/拖拽排期、索引化 `±1` 天自动对账、右侧当日明细与排期 CRUD。 |
| **复盘** | `⌘3` | `1→2→3` 同屏复盘流（冷启动/小样本徽标 + 同账号历史中位数对比）、同龄增长对比曲线、`inchwise-media://` HTTP 206 Range 本地成片回看、评论拉取/本地词频与 AI 洞察（自动脱敏 PII）、双栏复盘笔记自动保存、`↑/↓` 键盘切换，以及**作品复盘分享卡**（含隐私脱敏开关隐藏绝对播放/粉丝数）与**周报 Bento PNG 导出**。 |
| **账号** | `⌘4` | 品牌与平台矩阵树、精简头部操作栏（≤3 主操作 + `···` 菜单）、8 平台统一绑定弹窗、微信视频号 / X / Instagram 单平台扫码快捷入口、Sidecar 登录体检结构化过期红点与 24h TTL 提示、全局 Toast 操作反馈、待审冲突与 `±30%` 异常斜率预警、支持 `万/w/千/k` 的手工补录与原子跨日编辑、CSV 导入、`⌘Z` 撤销及支持**单平台独立扫码**的「浏览器免密同步（Sidecar）」面板。 |
| **对标** | `⌘5` | 三栏工作室与**全窗放大拉片剧场模式**（隐藏侧栏与列表、保留右侧笔记/逐字稿/AI 拆解同屏操作，`Esc` 退出；菜单内支持原画全屏）：贴入无水印链接下载（直链优先 + `yt-dlp`/`ffmpeg` 兜底）、播放前视频封面与时长展示、拉片库（上限 200 条）与**增强对标博主搜索关注**（头像/粉丝数/非重复 ID/`主页 ↗` 直达、同名按粉丝数降序、双击直添与常驻确认底栏）、单行导控台（倍速 / `±3s` / `J/K/L` / `,/.` 逐帧 / `⌘T` 打点）、**单击静音图标与悬浮纵向磨砂音量胶囊**（`%` 读数、`+`/`−` 步进、纵向蓝轨拖拽、滚轮及 `M`/`↑`/`↓` 快捷键并本地记忆）、进度条悬停预览气泡 + AI 五段结构色带、**分段时间码口播转写（Timed ASR）**与居中自动跟随、划词浮窗（`+ 记入笔记` 带时间码并弹带「查看笔记」的 Toast / `转为排期钩子 →` / `复制金句`）。 |
| **设置** | `⌘,` | 去工程化设置面板、定时自动刷新与数据目录管理、Light / Dark 双主题与红涨绿跌配色、BYOK 密钥与数据源路由（实时 Monid 余额与 TikHub 月度预算护栏及可用天数估算）、本机依赖就绪检查（`yt-dlp` / `ffmpeg` / Node / Chrome & Edge）及备份恢复。 |

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/review-light.png" alt="复盘页面 - 浅色模式" width="100%">
      <p align="center"><sub>作品复盘：中位数对比、复盘笔记与成片回看（Light）</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/review-dark.png" alt="复盘页面 - 深色模式" width="100%">
      <p align="center"><sub>作品复盘：中位数对比、复盘笔记与成片回看（Dark）</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/accounts-light.png" alt="账号页面 - 浅色模式" width="100%">
      <p align="center"><sub>账号矩阵与内置 Sidecar 浏览器助手（Light）</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/accounts-dark.png" alt="账号页面 - 深色模式" width="100%">
      <p align="center"><sub>账号矩阵与内置 Sidecar 浏览器助手（Dark）</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/schedule-light.png" alt="排期页面 - 浅色模式" width="100%">
      <p align="center"><sub>发布排期月历与当日明细（Light）</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/schedule-dark.png" alt="排期页面 - 深色模式" width="100%">
      <p align="center"><sub>发布排期月历与当日明细（Dark）</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/benchmark-light.png" alt="对标页面 - 浅色模式" width="100%">
      <p align="center"><sub>对标三栏拉片室：本地 Range 播放与 ⌘T 打点（Light）</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/benchmark-dark.png" alt="对标页面 - 深色模式" width="100%">
      <p align="center"><sub>对标三栏拉片室：本地 Range 播放与 ⌘T 打点（Dark）</sub></p>
    </td>
  </tr>
</table>

---

## 全 8 平台与双数据网关

### 全 8 平台支持矩阵

| 平台 | API 网关（Monid / TikHub） | 增强能力与兼容策略 |
| --- | --- | --- |
| **B站（Bilibili）** | 支持 | 粉丝数、全量/增量作品拉取、评论采集、头像与封面缓存 |
| **小红书（Xiaohongshu）** | 支持 | 账号主页、笔记列表、点赞/收藏与评论洞察；支持 Sidecar 浏览器登录态直采兜底 |
| **抖音（Douyin）** | 支持 | `sec_uid` 反查、作品翻页游标、互动指标与 v3 整数参数兼容 |
| **微信视频号（WeChat Channels）** | 支持 | `v2_...@finder` 过滤、拒 0 粉占位、`cover_url_token` 拼接、账号页集成 Sidecar 扫码快捷入口 |
| **YouTube** | 支持 | 播放数（`number_of_views`）对齐 + **官方 Atom RSS 零额度补齐最新 15 条上传（含 `/shorts/<id>`）**与精确发布时间 |
| **TikTok** | 支持 | 16 域名区域 CDN 白名单与 HTTPS 升级、防 403 Referer 重试 |
| **X (Twitter) / Instagram** | Sidecar / 手工 | 统一纳入「账号」绑定弹窗、Sidecar 浏览器采集及 `万/w/千/k` 手工录入与 CSV 导入 |

### Monid vs TikHub 双数据网关对比与可靠刷新

| 特性 | Monid (`https://api.monid.ai`) | TikHub (`https://api.tikhub.io`) |
| --- | --- | --- |
| **认证方式** | `Authorization: Bearer <MONID_API_KEY>` | `TIKHUB_API_KEY` |
| **计费与护栏** | 单一钱包按量计费，`/v1/wallet/balance` 实时查询美元余额 | 按次/点数计费，内置本地每月 5,000 次（约 $50）原子预算护栏 |
| **协议与重试策略** | `/v1/discover`、`/v1/inspect`、`/v1/run`（HTTP 202 异步 + 轮询 `/v1/runs/{runId}`）；仅对确认零扣费的瞬时上游失败安全重试，非幂等超时严禁重复扣费 | 直连 6 平台 32 业务路由 + 1 诊断路由，自动提取上游可读错误与 Request ID |
| **路由与并发 (`INCHWISE_DATA_SOURCE`)** | 支持 `auto` / `monid` / `tikhub`：`auto` 模式下优先 Monid，遇网关错误安全兜底至 TikHub；支持按账号并发加锁与**当日智能跳过已拉取作品**（省额度且不丢粉丝快照） | — |

---

## BYOK 引导与凭据安全

### 非阻塞冷启动与 2 步 BYOK 向导

首次打开积微 1.1 直接进入简洁的空态「今天」工作台，不再弹窗拦截；可随时点击页面内「去配置密钥…」或在「设置 → 数据源与密钥」中唤起 **2 步 BYOK 配置向导**：
1. **第 1 步（数据网关）**：直观对比 **Monid（推荐）**、**TikHub** 与 **暂不配密钥（本地免费使用 Sidecar + 手工录入/CSV）**，提供获取直达链接、单次成本估算与「测试连接」按钮。
2. **第 2 步（AI 模型 · 可选）**：配置 DeepSeek 或任意 OpenAI-Compatible `Base URL` / `Model` / `API Key`，用于作品评论洞察与对标视频 5 模块拆解。

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/byok-wizard-light.png" alt="首次启动 2 步 BYOK 配置向导" width="100%">
      <p align="center"><sub>首次启动 2 步 BYOK 引导向导</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/settings-light.png" alt="设置页面：数据源、BYOK 与余额" width="100%">
      <p align="center"><sub>设置页：双数据源路由、实时余额与月度护栏</sub></p>
    </td>
  </tr>
</table>

### 凭据分层优先级（`CredentialStore`）

Rust 核心按以下优先级读取密钥，并在所有 IPC 返回与日志/报错中严格脱敏（绝不返回明文密钥）：
1. **环境变量**：`MONID_API_KEY`、`TIKHUB_API_KEY`、`DEEPSEEK_API_KEY`（回退 `OPENAI_API_KEY`）、`INCHWISE_AI_BASE_URL`、`INCHWISE_AI_MODEL`、`INCHWISE_DATA_SOURCE`（详见根目录 [`.env.example`](.env.example)）。
2. **本机安全存储**：macOS 为 `0600` 权限私有文件 `~/Library/Application Support/Inchwise/credentials.json`（含 `O_NOFOLLOW` / 属主 / 大小校验，首次读取旧版钥匙串密钥时自动迁入本地文件并清理旧项，避免重复触发系统密码弹窗）；Windows 使用系统 **DPAPI** 加密保存至 `%APPDATA%\Inchwise\credentials.json`。
3. **可选系统钥匙串**：标准模式可读写系统钥匙串；在 `--root <dir>` 或 `INCHWISE_ROOT` 隔离测试模式下**自动禁用系统钥匙串与定时刷新**。

```bash
cp .env.example .env
# 按需填入 MONID_API_KEY / TIKHUB_API_KEY / DEEPSEEK_API_KEY（切勿提交 .env）
```

---

## 浏览器助手（Sidecar）

`sidecar/` 基于 Node.js（`>= 22.5`，零第三方 npm 依赖）通过 Chrome DevTools Protocol（CDP）连接用户已登录的独立浏览器 Profile，实现**只读不发布**的数据与评论采集及只读小组件网关（免 API 额度，支持视频号、小红书等全部平台）：

- **跨平台浏览器探测**：macOS 探测 Google Chrome / Chromium；Windows 自动探测 Google Chrome 与系统预装 **Microsoft Edge**，通过 `Get-CimInstance` / `Get-NetTCPConnection` 管理进程与端口。
- **隔离数据目录**：
  - macOS：`~/Library/Application Support/Inchwise/sidecar/profiles/<key>`
  - Windows：`%APPDATA%\Inchwise\sidecar\profiles\<key>`
- **常用命令**（也可直接在桌面端「今天」或「账号 → 浏览器助手」里一键操作；命令行用法如下）：

```bash
cd sidecar
cp config.example.json config.json
# 编辑 config.json：设置 profiles、chromeBin（留空可自动探测）与随机 web.widgetToken

node src/hub.mjs doctor --brand example              # 检查 Node、浏览器与 Profile 就绪状态
node src/hub.mjs login --brand example               # 打开该品牌所有已添加平台的登录页
node src/hub.mjs login --brand example --only xhs    # 仅打开指定单个平台扫码登录（支持逗号分隔）
node src/hub.mjs collect --brand example             # 采集粉丝数并写入工作区
node src/hub.mjs comments --brand example            # 采集作品评论（支持 --work 平台:作品ID）
node src/widget-server.mjs                           # 启动只读 Widget HTTP 网关（默认 127.0.0.1:8787）
```

> 更多协议细节与环境变量说明见 [`sidecar/README.md`](sidecar/README.md) 与 [`.env.example`](.env.example)。

---

## 本地构建与安装

### 环境前置

- **Node.js `>= 22.5`**、**Rust stable (`rustup` / `cargo`)**
- **macOS**：Xcode Command Line Tools（若需本地编译深浅自适应 `Assets.car` 需完整 Xcode）
- **Windows**：Visual Studio C++ Build Tools + WebView2 Runtime（Windows 10/11 通常已内置）
- **可选媒体工具**：`yt-dlp` 与 `ffmpeg`（用于对标无水印直链失败兜底与转写音频抽取，可在「设置」页一键复制 `brew` / `winget` 安装命令）

### macOS 构建（Tauri 桌面版）

```bash
cd desktop
npm ci
npm run build:mac-bundle
```

`npm run build:mac-bundle` 会先运行 `desktop/scripts/prepare-macos-icon.sh` 生成图标叠加配置：
- **完整 Xcode 环境（含 GitHub Actions `macos-15`）**：调用 `xcrun actool` 将 `desktop/src-tauri/icons/macos-assets/AppIcon-1024.png` 与 `AppIcon-Dark-1024.png` 编译为 `Assets.car` 并写入 `CFBundleIconName = AppIcon`，实现系统级深浅图标自适应。
- **仅 Command Line Tools 环境（无 `Xcode.app`）**：自动按宿主 `AppleInterfaceStyle` 选择静态 `AppIcon.icns` 或 `AppIcon-Dark.icns`（可通过 `INCHWISE_STATIC_ICON=auto|light|dark` 显式指定），避免缺失 `actool` 导致无图标。

### Windows 构建（`.exe` NSIS & `.msi` WiX）

```powershell
cd desktop
npm ci
npm run build
npx tauri build --bundles nsis,msi
```

产物位于 `desktop/src-tauri/target/release/bundle/nsis/*.exe` 与 `msi/*.msi`。应用内置多尺寸 `.ico`（16–256px），并在运行时通过 `RegNotifyChangeKeyValue` 监听 `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize\AppsUseLightTheme` 实时切换托盘浅色/深色图标。

### 历史原生 `macos/` Swift 版（已归档）

早期的原生 AppKit 版（`macos/`）已完整归档于 Git 标签 `archive/macos-native`（保留全部历史代码与构建脚本）；`main` 分支自 1.0 起统一由 Tauri v2（`desktop/`）维护，并继续兼容历史 `state.json` v2 数据协议。

---

## GitHub Actions CI/CD 与发版

- **持续集成（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）**：每次 `push` / `pull_request` 自动运行：
  1. `hygiene`：扫描密钥泄漏、个人本机路径及历史个人备份目录；
  2. `frontend`：TypeScript 类型检查、Vite 构建与 Vitest 单测；
  3. `sidecar`：在 `ubuntu-latest`、`macos-15`、`windows-latest` 三端运行 `npm test`；
  4. `rust`：在三端执行 `cargo clippy --all-targets -- -D warnings` 与 `cargo test`。
- **双端发版（[`.github/workflows/release.yml`](.github/workflows/release.yml)）**：推送 `v*` tag 或手动 `workflow_dispatch` 时构建：
  - `macos-15`：通过 `xcrun actool` 编译 `Assets.car`，构建 `universal-apple-darwin` 通用 `.dmg`；
  - `windows-latest`：构建 NSIS `.exe` 与 WiX `.msi` 安装包；
  - 条件代码签名与公证（未配置 Secret 时自动优雅跳过构建未签名包；配置以下 **11 个仓库 Secret** 后自动启用签名）：
    - **macOS（9 个）**：`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`、`APPLE_API_KEY`、`APPLE_API_ISSUER`、`APPLE_API_KEY_PATH`
    - **Windows（2 个）**：`WINDOWS_CERTIFICATE`、`WINDOWS_CERTIFICATE_PASSWORD`

---

## 测试与隔离验证

所有自动化测试均使用确定性 Mock 夹具或 `--root <mktemp -d>` 独立临时目录，绝不读写你的真实工作区或钥匙串：

```bash
# Desktop 前端类型、构建与 Vitest 单测
cd desktop && npx tsc --noEmit && npm run build && npm test

# Desktop Playwright 端到端测试
cd desktop && npm run test:e2e

# Desktop Rust Clippy 与单元/集成测试
cargo clippy --manifest-path desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path desktop/src-tauri/Cargo.toml

# Sidecar 跨平台测试
cd sidecar && npm test
```

---

## 开源协议

本项目采用 [MIT License](LICENSE) 开源。UpLingo2 是忠于原版 [Moyang1412/inchwise](https://github.com/Moyang1412/inchwise) 的 Windows 优化分支，同样以 MIT 协议分发；原版版权归原作者所有。
