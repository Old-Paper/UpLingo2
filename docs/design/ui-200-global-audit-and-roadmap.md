# 积微 Inchwise · 200 分全局 UI/UX 体检与工程级详细升级方案（v3.0）

> **版本**：v3.0 审查修订与全波次落地版 · **更新时间**：2026-12-02  
> **覆盖范围**：全站 6 大主工作台（今天 / 排期 / 复盘 / 账号 / 对标 / 设置）+ 3 大全局弹层（首次 BYOK 向导 / `⌘K` 全局命令面板 / macOS 菜单栏托盘）· 浅色暖纸与深色石墨双主题  
> **设计依据**：仓库内 [docs/design/principles.md](./principles.md)（第一权威规范）· Linear Calmer Refresh · Vercel Geist Design System · Craft Docs · Frame.io · Descript · Raycast

---

## 目录

1. [v2.0 方案审查结论与核心纠偏](#一v20-方案审查结论与核心纠偏)
2. [全局设计第一性原理与 6 条硬性不变量（校准版）](#二全局设计第一性原理与-6-条硬性不变量校准版)
3. [中文出版级排版与全站「五态兜底矩阵」](#三中文出版级排版与全站五态兜底矩阵)
4. [Wave 0 ~ Wave 4 工程级分波次实施方案](#四wave-0--wave-4-工程级分波次实施方案)
   - [Wave 0 · 止血与未提交回归清零（W0-1 ~ W0-3）](#wave-0--止血与未提交回归清零w0-1--w0-3)
   - [Wave 1 · INV-01 唯一主按钮纪律、全局 Toast、五态补齐与 Playwright 门禁前置（W1-1 ~ W1-3）](#wave-1--inv-01-唯一主按钮纪律全局-toast五态补齐与-playwright-门禁前置w1-1--w1-3)
   - [Wave 2 · 复盘与拉片深度生产力（W2-1 ~ W2-5）](#wave-2--复盘与拉片深度生产力w2-1--w2-5)
   - [Wave 3 · 全键盘参数化效率与对标→排期闭环（W3-1 ~ W3-2）](#wave-3--全键盘参数化效率与对标排期闭环w3-1--w3-2)
   - [Wave 4 · Bridge 级隔离示例模式、托盘晨检精修与账号树自愈（W4-1 ~ W4-3）](#wave-4--bridge-级隔离示例模式托盘晨检精修与账号树自愈w4-1--w4-3)
5. [本地全链路验收命令清单](#五本地全链路验收命令清单)

---

## 一、v2.0 方案审查结论与核心纠偏

对照仓库源码、`npm run typecheck`、`npx vitest run` 与 `docs/design/principles.md`，对 v2.0 方案及当前工作树未提交改动做了全面审计，发现以下 12 项必须先纠正的工程与体验问题：

1. **构建与单测阻断回归（P0）**：未提交的 `TodayShareCardModal.tsx` 引用了不存在的 `FollowerTrendModel`（实际为 `FollowerTrendResult`）和 `platformCssColor`（实际为 `getPlatformChartColor`），导致 `tsc --noEmit` 报 2 个错误、Vitest 5 个测试文件 / 10 个用例失败；且关闭状态下仍在做完整渲染，导出 PNG 硬编码了红涨绿跌色彩而忽略用户的 `trendColorScheme` 设置；`TodayPage.tsx` 传入 `works[0]` 未按当前 `todayChartBrand` 筛选且不是近 30 天最高表现代表作。
2. **编辑部纸感海报标题重复**：`RecentWorksGrid.tsx` 对 `data:image/svg+xml` 伪封面改用 `.sketch-work-editorial-poster` 后，封面内与卡片下方同时渲染了 `work.title`，同一卡片视觉重复两遍标题。
3. **CSS `order: 99 / -1` 破坏无障碍焦点顺序**：`PendingReviewSection.tsx` + `workbench.css` 用 flex `order` 把空闲投递条视觉挪到底部，但 DOM 仍在顶部，导致键盘 Tab 焦点与屏幕阅读器阅读顺序倒挂。应改为在 `AccountsPage.tsx` 中依据待审数量决定实际 DOM 渲染位置（有待审置顶，空闲置底）。
4. **WAI-ARIA 契约违规**：`BenchmarkPage.tsx`、`BenchmarkStudyWorkspace.tsx`、`ReviewInsightsModal.tsx` 在 `role="tab"` 上保留了无效的 `aria-pressed`，`BenchmarkVideoStage.tsx` 在 `role="menuitemradio"` 上保留了 `aria-pressed`。
5. **与 `docs/design/principles.md` 冲突的动效与字体**：`base.css` 给 `.sketch-page-enter` 加了 `130ms` 淡入，违反 `principles.md`「高频操作没有动画：切换侧栏页面直接到位」；`tokens.css` 写入未内置的 `'Inter'` / `'HarmonyOS Sans SC'` / `'Geist Mono'`，且多处残留内联 `fontWeight: 700`。
6. **macOS WKWebView PNG 下载可靠性与复用**：`<a download="data:image/png;base64,...">` 在 Tauri macOS WKWebView 环境中可能被拦截或无声失败，且今日战报、单篇复盘卡、周报长图均需共享 CJK 避头折行引擎、CSS Token 采样、剪贴板复制图片与 Rust `export_png_to_downloads` 命令（Web 预览回退 `<a download>`）。
7. **Playwright 门禁放错波次**：v2.0 将门禁放在最后 Wave 4，且仅覆盖 `05-visual-themes.spec.ts` 而漏掉复盘/排期/对标所在的 `08-m3-visual-themes.spec.ts`。应前置到 Wave 1，并在单屏主色纪律收口后立即锁定全站几何与主色不变量。
8. **复盘统计口径与冷启动误判**：v2.0 未统一样本门槛（`< 4` 小样本、`4..5` 仅中位数、`>= 6` 才展示 P25-P75 箱线与互动率诊断）；未区分公开播放平台与 `NO_PUBLIC_VIEWS_PLATFORMS`（抖音/小红书/视频号应以赞为分母）；未保护 `< 48h` 爬坡期作品免受负向归因误报；未支持跨平台同源作品（母版对照条）跳转；模板写入应复用既有 `improvements` 字段而不强改数据结构。
9. **拉片 AI 色带与离屏采样安全**：现有 `benchmark_study.rs` 提示词未要求输出可选 `[mm:ss-mm:ss]` 时间锚点，且模块 5「可迁移借鉴清单」不是时间区间不应画进时间轴色带；离屏 `<video>` 缩略帧采样必须兼容 macOS `inchwise-media://`、Windows `http(s)://inchwise-media.localhost/` 与 `blob:`，并加入串行 seek 锁、24 帧 LRU 缓存、100ms 悬停防抖与零报错纯文本退化；`isPlaying` 需从 `BenchmarkVideoStage` 提升至 `BenchmarkPage` → `BenchmarkStudyWorkspace` 以驱动礼让式自动滚屏；划词浮条须用 `position: fixed` + 视口夹紧与 `Esc` 优先关闭。
10. **`⌘K` 命令解析不能依赖异步 IPC 或静默错写**：参数化命令须用纯同步 `commandParser.ts` 解析，多账号歧义时必须列出全部候选账号（严禁静默写入第一个），记粉走 `followersRaw` 提交流水线并给出全局 Toast 反馈，最近访问 LRU 需校验证明目标仍存在。
11. **示例模式必须做 Bridge 级物理隔离**：v2.0 仅在 React Context 覆写 `snapshot`，组件直接调用 `createAccount`/`saveWorkReview` 等 IPC 仍会穿透污染真实 `state.json`！必须在 `desktop/src/api/bridge.ts` 增加 `setDemoBridge` / `isDemoBridgeActive`，将所有 IPC 与事件路由到独立 `InMemoryDesktopBridge`。
12. **托盘直达排期 & Sidecar 健康状态结构化**：托盘需要新增 `open_tab_from_tray` 命令与 `tray://navigate` 事件，且今日待发须读取 `reconciledSchedules.calendarEntries`（避免把已核销的排期重复提醒）；账号树健康态需由 `SidecarDoctorResultDto` 返回结构化 `platformStates` 并配合 24h TTL 缓存，严禁与现有行尾 `连接` / `扫码` 按钮重叠碰撞。

---

## 二、全局设计第一性原理与 6 条硬性不变量（校准版）

| 编号 | 硬性不变量 | 量化工程判定标准 |
| :---: | --- | --- |
| **INV-01** | **单屏唯一主行动点** | 任意主视图非弹窗状态下，可见的实心主色按钮（`.sketch-btn--primaryInk` + `.sketch-split-refresh`）总数 `<= 1`（弹层打开时以弹层内唯一主按钮为准）。 |
| **INV-02** | **同级操作组 `<= 4` 铁律** | 同一水平工具条并排操作 `<= 4` 颗；低频动作收纳进溢出菜单、详情页次级区或空闲沉底。 |
| **INV-03** | **纸感明度分层替代盒中盒** | 严禁带框卡片再套带框子卡，严禁标题栏/分隔栏使用生硬 `1px dashed`（虚线仅留给未发布排期与文件拖放区）。 |
| **INV-04** | **中英数混排光学对齐** | 动态计数、粉丝量、时间码全部使用 `.tabular-nums`；使用系统原生字体栈（不引用未打包字体）；中文标题字重统一 `600`（清除内联 `700`）。 |
| **INV-05** | **高频零延迟与动效克制** | 遵循 `docs/design/principles.md`：侧栏切换、列表选中、子 Tab 切换 **0ms 直接到位**（移除 130ms `sketch-page-fade`）；微反馈遵守 `prefers-reduced-motion`。 |
| **INV-06** | **本地数据绝对安全与隔离** | 示例工作区走 Bridge 级内存隔离（物理阻断真实写盘）；PNG 导出支持脱敏且零外网上传；错误提示绝不泄露密钥或 Token。 |

---

## 三、中文出版级排版与全站「五态兜底矩阵」

所有 6 大核心视图及托盘严格覆盖 5 种运行态：

1. **首次未配置（Zero-Config）**：`TodayPage` 提供 `[前往账号页]` + `[先看示例工作区]`；`ByokWizardModal` 同步提供示例模式入口。
2. **采集中 / 计算中（In-Flight）**：局部静音进度条或按钮进行时状态，不阻塞历史浏览与笔记编辑。
3. **正常但无数据（Empty）**：诚实提示原因与下一步（如样本 `< 4` 条隐藏中位数虚线并显示小样本说明；排期当日无内容时展示 `[在此日新建排期]` 与待排拉片选题池）。
4. **筛选条件零命中（Filtered-Zero）**：列表/排期/拉片/今天全站补齐行内 `[清空筛选条件]` / `[查看全部平台]` / `[切回全部账号]` 一键恢复按钮。
5. **上游限流 / 异常降级（Degraded）**：统一通过全局 Toast 通知（成功 4s 自动淡出，错误常驻可手动关闭，支持可选撤销）与行内免密浏览器兜底动作闭环。

---

## 四、Wave 0 ~ Wave 4 工程级分波次实施方案

### Wave 0 · 止血与未提交回归清零（W0-1 ~ W0-3）

- **W0-1 · 修复 `TodayShareCardModal.tsx` 与 `TodayPage.tsx`**
  - 修正类型导入为 `FollowerTrendResult`，色彩助手为 `getPlatformChartColor`。
  - `!open` 时尽早返回空壳或跳过重型计算与网格渲染，避免关闭状态触发无谓渲染和异常。
  - 导出 PNG 统一读取计算后的 CSS 变量（`--sketch-delta-up`、`--sketch-delta-down`、主题表面与文字色），100% 尊重用户的 `trendColorScheme`（红涨绿跌 / 绿涨红跌）与浅/深色主题。
  - `TodayPage.tsx` 中的 `topWork` 严格按当前 `preferences.todayChartBrand`（及 `todayChartPlatform`）过滤，在近 30 天作品中按核心指标（公开播放优先，无公开播放平台回退点赞）选取真正的高光代表作。
- **W0-2 · 修复未提交视觉、无障碍与原则偏差**
  - `RecentWorksGrid.tsx`：当 `isSvgPoster` 启用编辑部纸感海报时消除重复标题（由海报内承担唯一标题展示，移除下方重复的 `work.title` 块并保留完整无障碍名称）。
  - `PendingReviewSection.tsx` + `AccountsPage.tsx` + `workbench.css`：移除 `order: 99` / `order: -1` CSS 顺序黑客；通过 `PendingReviewSection` 或 `AccountsPage` 基于待审数量将有待审项置顶渲染、空闲态实际渲染在详情流底部。
  - 移除所有 `role="tab"`（`BenchmarkPage.tsx`、`BenchmarkStudyWorkspace.tsx`、`ReviewInsightsModal.tsx`）和 `role="menuitemradio"`（`BenchmarkVideoStage.tsx`）上的非法 `aria-pressed`。
  - 清理残留的内联 `fontWeight: 700` 为 `600`。
  - 清理 `tokens.css` 中未内置的字体名（`'Inter'`、`'HarmonyOS Sans SC'`、`'Geist Mono'`），恢复纯粹的系统原生字体栈。
  - 移除 `base.css` 中 `.sketch-page-enter` 的 `130ms` 淡入动画，严格对齐 `docs/design/principles.md` 0ms 瞬时切换原则。
- **W0-3 · 共享离线 Canvas 卡片渲染引擎与 Tauri PNG 导出命令**
  - 新增 `desktop/src/utils/canvasCardRenderer.ts`：提供 `sampleThemeTokens()`、`wrapCjkText()`（含避头标点保护）、`canvasToPngBlob()`、`copyCanvasPngToClipboard()`、`exportCanvasPng()`。
  - 新增轻量 Rust IPC 命令 `export_png_to_downloads(file_name, png_base64)`（写入用户下载目录并校验文件名/大小与 PNG 魔数，安全防路径穿越），前端 `exportCanvasPng` 在 Tauri 运行时调用它，在 Web 预览环境回退 `<a download>`。

### Wave 1 · INV-01 唯一主按钮纪律、全局 Toast、五态补齐与 Playwright 门禁前置（W1-1 ~ W1-3）

- **W1-1 · 全站主行动点去噪（INV-01 严格收敛 `<= 1`）**
  - 逐页排查并收敛 `BenchmarkPage`、`BenchmarkStudyWorkspace`、`BenchmarkBloggerDetail`、`ConnectionsSettingsTab`、`AdvancedSettingsTab`、`GeneralSettingsTab`、`AccountsPage`、`AccountDetailHeader`、`ManualSnapshotForm`、`PendingReviewSection`、`ReviewCommentsSection`：非弹窗视图同一时刻可见的 `.sketch-btn--primaryInk` / `.sketch-split-refresh` 严格 `<= 1` 处（其余次级/分栏内按钮统一降级为 `quiet`）。
- **W1-2 · 全局 Toast 通知系统与筛选零命中空态补齐**
  - 新增 `desktop/src/state/toast.tsx`（`ToastProvider` / `useToast`），接入 `App.tsx` 与 `AppShell.tsx`：成功通知 4s 自动淡出、错误通知常驻可关闭、支持可选 `undoAction`。
  - 补齐 `BenchmarkPage`（按平台筛选 0 命中给出 `[查看全部平台]`）、`ReviewListPanel`（筛选 0 命中给出 `[清空筛选条件]`）、`SchedulePage`（品牌过滤本月无排期提示 + `[切回全部账号]`）等五态缺口。
- **W1-3 · Playwright 几何与色彩守恒自动化门禁 + `screenshots:sync`**
  - 新增 `desktop/e2e/helpers/layoutInvariants.ts`：`assertPageLayoutInvariants(page, options)` 校验零横向滚动条、零裂图、零 console/pageerror、非弹窗主按钮 `<= 1`；专项锁死拉片导控栏单行高度 `<= 42px` 与账号分栏首行顶部对齐差 `<= 16px`。
  - 接入 `e2e/05-visual-themes.spec.ts` 与 `e2e/08-m3-visual-themes.spec.ts`（双主题覆盖全部 6 大主视图 + 托盘）。
  - 在 `desktop/package.json` 新增 `screenshots:sync` 脚本，方便一键归档最新验证截图。

### Wave 2 · 复盘与拉片深度生产力（W2-1 ~ W2-5）

- **W2-1 · 复盘统一统计门槛、P25-P75 箱线带、四维互动率诊断与 48h 爬坡保护**
  - 在 `desktop/src/domain/workReview.ts` 统一门槛：`totalWithOwn < 4`（小样本）、`4..5`（仅中位数）、`>= 6`（展示 P25-P75 箱线带与四维互动率诊断条）。
  - 明确区分公开播放平台与 `NO_PUBLIC_VIEWS_PLATFORMS`（抖音/小红书/视频号以点赞作为互动率分母与文案）。
  - 对 `< 48h` 爬坡期作品（`isRampUp48h`）豁免负面归因提示（避免误判新发视频）。
  - 计算 `is30DayHigh`（近 30 天同账号最高表现），支持一键填充复盘模板至既有 `improvements` 字段。
  - 在 `propertyInvariants.test.ts` 与 `workbenchReview.test.tsx` 补齐分位数单调性属性测试与边界单测。
- **W2-2 · 复盘跨平台同源作品对比条（Master-Work Sibling Strip）**
  - 在 `workReview.ts` 新增 `findCrossPlatformSiblings(work, allWorks, snapshot)`：优先经由 `reconciledSchedules` 同排期关联，其次同品牌 ±3 天内归一化标题匹配，展示同母版在各平台的表现对比，一键跳转切换复盘对象。
- **W2-3 · 单篇复盘卡与周复盘 Bento PNG 导出**
  - 新增 `desktop/src/components/review/ReviewShareCardModal.tsx`，基于 `canvasCardRenderer.ts` 支持单篇复盘卡预览、隐私脱敏开关（隐藏绝对播放/点赞数仅留倍率与中位数对比）、复制到剪贴板（Markdown & PNG 图像）与导出高清 PNG。
  - 在 `ReviewDetailPanel.tsx` 头部新增 `[生成复盘卡]`，在 `ReviewInsightsModal.tsx` 周报 Tab 新增 `[导出周报长图 PNG]` 与 `[复制图片]`。
- **W2-4 · 拉片时间轴真实时间码色带、磁吸悬停气泡与跨平台安全缩略帧采样**
  - 升级 `desktop/src-tauri/src/ai/benchmark_study.rs` 提示词：引导时间相关的模块 1–4 标出可选 `[mm:ss-mm:ss]` 时间区间，模块 5（可迁移借鉴清单）不参与时间轴色带切分。
  - 升级 `parseAiModules` 解析真实起止秒数并过滤模块 5；`BenchmarkVideoStage.tsx` 按真实区间权重绘制色带、悬停时间轴 0ms 弹出毛玻璃气泡并磁吸至最近打点笔记。
  - 离屏 `<video crossOrigin="anonymous">` 缩略帧采样兼容 macOS `inchwise-media://`、Windows `http(s)://inchwise-media.localhost/` 与 `blob:`，配备串行 seek 锁、24 帧 LRU 缓存、100ms 悬停稳定期与零报错纯文本退化。
- **W2-5 · 逐字稿礼让式自动跟随与视口夹紧划词浮条**
  - 将 `isPlaying` 通过 `BenchmarkVideoStage` `onPlayingChange` 提升经 `BenchmarkPage` 传给 `BenchmarkStudyWorkspace`。
  - 逐字稿支持 `跟随播放` 开关与 6 秒手动滚动礼让窗口 + `[回到当前播放处]` 按钮。
  - 划词浮条使用 `position: fixed` + 视口夹紧定位，提供 `[+ 记入笔记]`（原地追加不切走 Tab 并弹轻提示）、`[转为排期钩子 →]`、`[复制金句]`，且 `Esc` 优先关闭浮条不误关外层状态。

### Wave 3 · 全键盘参数化效率与对标→排期闭环（W3-1 ~ W3-2）

- **W3-1 · `⌘K` 全局命令面板 2.0（纯同步解析、多账号消歧与最近访问 LRU）**
  - 新增纯同步解析模块 `desktop/src/domain/commandParser.ts`：支持 `记粉` / `jf`、`排期` / `pq`（含相对日期 `今天`/`明天`/`后天`/`周[一..日]`/`MM-DD`）、`战报` / `分享`。
  - 多账号歧义时必须列出全部匹配候选账号由用户选择，绝不静默写入第一个账号；记粉统一提交 `followersRaw` 交给后端解析并联动全局 Toast。
  - 升级 `CommandPaletteModal.tsx`：维护 `inchwise.ui.recentPaletteIds`（最多 5 条）并在渲染前校验对象在当前快照中依然存在。
- **W3-2 · 排期连续更新周数（Streak）与待排对标选题储备池**
  - 在 `desktop/src/domain/publishCalendar.ts` 新增 `computePublishingCadence`（严格尊重 `brandFilter`，计算 `>= 2` 周连续更新连胜及基于 `reconciledSchedules.calendarEntries` 的未来 5 天空窗提醒）与 `selectUnscheduledBenchmarks`（已写笔记或 AI 拆解且尚未被排期关联的对标视频）。
  - 在 `ScheduleDayPanel.tsx` 底部新增可折叠选题储备池，同时支持拖拽入月历格 / 双周清单行（`bench:<videoId>` 载荷，透传至 `ScheduleCalendarGrid.tsx` 与 `SchedulePage.tsx`）与单键 `[排入当天]`。

### Wave 4 · Bridge 级隔离示例模式、托盘晨检精修与账号树自愈（W4-1 ~ W4-3）

- **W4-1 · Bridge 级零写盘示例工作区（Zero-Write Demo Mode）**
  - 新增 `desktop/src/domain/demoShowcaseSeed.ts`（双品牌、多平台 30 天曲线、可交互复盘作品、含时间码逐字稿与 5 模块 AI 拆解的对标视频、跨周排期）。
  - 在 `desktop/src/api/bridge.ts` 新增 `setDemoBridge` / `isDemoBridgeActive`，激活后将全部 `invokeIpc` 与 `listenIpc` 隔离至独立 `InMemoryDesktopBridge`，物理保证零写盘污染真实 `state.json`。
  - 接入 `workspace.tsx`、`AppShell.tsx` 顶部示例模式横幅、`TodayPage.tsx` 与 `ByokWizardModal.tsx` 一键体验入口。
- **W4-2 · 托盘微仪表盘精修与直达排期闭环**
  - Rust 侧新增 `open_tab_from_tray` 命令与 `tray://navigate` 事件（`tray/mod.rs`、`commands/mod.rs`、`lib.rs`），前端 `navigation.tsx` 订阅并跳转目标 Tab（支持 `schedule`、`today` 等）。
  - 精修 `TrayApp.tsx` 与 `tray.css`：移除沉重 `<hr>` 分割线改用轻纸感 Hero 块与柔和行间距；从 `reconciledSchedules.calendarEntries` 筛选当前 `activeBrand` 今日未核销排期，按需展示 `[📅 今日待发 N 条]` 一键直达排期页；网关未配置或无可用绑定账号时优雅降级支持侧车免密刷新。
- **W4-3 · 侧车结构化登录态与账号树健康呼吸点**
  - 扩展 `desktop/src-tauri/src/commands/sidecar.rs` 的 `SidecarDoctorResultDto`，增加结构化 `platformStates: Vec<SidecarPlatformHealthDto>`（及前端类型与 mockBridge 同步）。
  - 新增 `desktop/src/state/sidecarHealth.ts`（24 小时 TTL 本地健康态存储）。
  - 在 `BrandAccountTree.tsx` 与 `SidecarGuideCard.tsx` 落地三态极简语义点（正常静默无点、滞后 `>= 3` 天静音灰点 + 悬停 `[刷新]`、登录失效琥珀点 + 悬停 `[扫码续期]`），且与现有 `连接` / `扫码` 行尾按钮互斥不碰撞。

---

## 五、本地全链路验收命令清单

```bash
# 1. Rust 后端单元测试与属性测试
cargo test --manifest-path desktop/src-tauri/Cargo.toml

# 2. Sidecar Node 单元测试
cd sidecar && npm test

# 3. 前端 TypeScript 类型检查 + Vite 生产构建 + 全量 Vitest 单测
cd desktop && npm run typecheck && npm run build && npm test

# 4. Playwright 全量 E2E 回归（含双主题与布局/主色不变量门禁）
cd desktop && npm run test:e2e

# 5. 同步最新验证截图至 docs/screenshots/
cd desktop && npm run screenshots:sync
```
