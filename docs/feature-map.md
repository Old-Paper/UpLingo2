# 积微（Inchwise）用户视角功能地图与防回归规矩

> 本文面向产品使用者与后续改代码的协作者，从「用户在哪里点、点完发生什么、需要什么前置条件」的视角梳理核心页面与浏览器免密同步链路，并定下每次改动必须跑通的验证门槛。

---

## 1. 六大主页面功能地图

左侧导航栏固定提供 6 个主页面（支持快捷键 `⌘1`～`⌘6` 与 `⌘K` 全局命令面板）：

| 主页面 | 导航标识 | 用户在这里做什么 | 前置依赖 |
| --- | --- | --- | --- |
| **今天** | `今天`（`nav-item-today`） | 查看全品牌/单品牌今日粉丝总量、日/周变化曲线、最新作品与待办提醒；支持生成并导出创作者自身频道身份的 2x PNG 增长战报分享卡、空态一键进入隔离演示模式（Demo Mode）、Portal 防遮挡平台悬浮详卡，以及一键刷新所有已绑定账号数据。 | 至少添加 1 个启用中的账号（或开启隔离演示模式预览）；云端自动刷新需配置 Monid/TikHub 密钥，免密刷新需就绪浏览器助手。 |
| **账号** | `账号`（`nav-item-accounts`） | 按品牌管理 8 个平台（B站、小红书、抖音、视频号、YouTube、X、Instagram、TikTok）的账号添加、反查绑定、手动录入快照、审核外部投递待审快照，查看 Sidecar 登录体检结构化过期红点与 24h TTL 提示、全局 Toast 反馈，以及展开**浏览器免密同步**面板。 | 反查绑定需配置 Monid 或 TikHub；视频号 / X / Instagram 及免密采粉依赖本地浏览器助手。 |
| **复盘** | `复盘`（`nav-item-review`） | 浏览已发布作品表现（与同账号中位数对比、播放增长曲线）、本地视频播放、拉取/导入评论并生成 AI 评论洞察、记录不足与改进项并自动保存；支持作品复盘分享卡（含隐私脱敏开关）及周报 Bento PNG 导出。 | 账号已拉取到作品；AI 评论洞察需配置 AI 密钥；拉取评论需浏览器助手已登录对应平台。 |
| **排期** | `排期`（`nav-item-schedule`） | 在月历与双周视图规划选题排期（`待写稿` / `制作中` / `已排期`）、查看连续发布 Streak 与 5 天空窗节奏提示、将未排期对标灵感池一键或拖拽排期，并与真实发布作品在 ±1 天窗口内自动对账关联。 | 无强外部依赖；自动对账依赖账号已同步到近期作品。 |
| **对标** | `对标`（`nav-item-benchmarks`） | 粘贴对标视频链接下载并拉片：支持全窗**放大拉片剧场模式**（隐藏侧栏与列表、保留右侧笔记/逐字稿/AI 拆解同屏操作，`Esc` 退出；菜单内支持原画全屏）、视频封面与时长展示、**单击静音 + 悬浮纵向磨砂音量胶囊**（`%`/滚轮/`M`/`↑`/`↓` 并本地记忆）、进度条悬停预览、**分段时间码口播转写（Timed ASR）**与播放自动跟随、划词浮窗（`+ 记入笔记` 自动带时间码并弹出带「查看笔记」的 Toast / `转为排期钩子 →`）、5 模块 AI 拆解，以及支持头像/粉丝数展示、同名按粉丝数降序、双击直添与常驻确认底栏的对标博主搜索关注。 | 视频下载/转写与拉片依赖本地环境工具（`yt-dlp` / `ffmpeg` 等，可在「设置」页体检）；AI 拆解需 AI 密钥。 |
| **设置** | `设置`（`nav-item-settings`） | 配置数据网关密钥（Monid / TikHub）、AI 密钥、主题外观与涨跌配色、检查本地运行依赖（Node.js / Chrome / yt-dlp / ffmpeg 等）与备份恢复（配合全局 `⌘K` 自然语言快捷指令 `记粉`/`排期`/`战报` 与近期访问跳转）。 | 无前置依赖，是所有依赖排查的统一入口。 |

---

## 2. 浏览器免密同步（Sidecar）入口与扫码规则

### 2.1 前置依赖
- **Node.js >= 22.5**（用于运行 `sidecar/src/hub.mjs`）
- **Google Chrome 或 Microsoft Edge**（每个品牌拥有独立的用户数据目录与调试端口，互相隔离登录态）
- **目标品牌下已添加且启用对应平台账号**（Sidecar 按积微中的启用账号列表过滤平台；若某平台未添加或已禁用，不会打开其页面）
- 若缺少 Node.js 或 Chrome，面板顶部会展示警告横幅并提供「前往设置检查依赖 →」入口及一键复制安装命令。

### 2.2 四个核心入口

| 能力 | 用户入口位置 | 实际行为与防回归约束 |
| --- | --- | --- |
| **浏览器免密同步面板** | `账号` 页顶部「浏览器免密同步」按钮（`accounts-toggle-sidecar-btn`） | 展开 `SidecarGuideCard`，按品牌列出已启用的平台，提供单平台扫码、整品牌扫码、同步数据、检查登录、拉评论以及折叠的「高级工具：iPhone 小组件与外部投递」。 |
| **单平台扫码登录（默认推荐）** | `浏览器免密同步` 面板 → 对应品牌行下方的**单个平台按钮**（如 `视频号扫码`、`B站扫码`，`sidecar-login-platform-btn-<品牌>-<slug>`） | 调用 `sidecarLogin({ brand, targetBrand, only: [slug] })` → Rust 透传 `--only <slug>` → Sidecar **仅打开这 1 个平台的登录页**，绝不重复打开同品牌下已登录的其他平台；反馈区明确提示打开了哪个平台。 |
| **整品牌全部重新扫码（兜底）** | `浏览器免密同步` 面板 → 对应品牌行右侧「全部重新扫码」按钮（`sidecar-login-btn-<品牌>`） | 调用 `sidecarLogin({ brand, targetBrand })`（不传 `only`），打开该品牌下所有已添加且启用平台的登录页，用于首次批量登录或全量重登。 |
| **添加账号快捷扫码** | `账号` 页「添加账号」弹窗（`AccountConnectModal`）→ 选择 `视频号` 点击「打开视频号助手扫码…」（`open-wechat-sidecar-btn`），或选择 `X` / `Instagram` 点击「保存并打开浏览器助手登录…」（`open-social-sidecar-btn`） | 先保存账号，再调用 `sidecarLogin({ brand, targetBrand, only: [当前平台 slug] })`，**只打开刚添加的当前平台**，随后关闭弹窗并展开免密同步面板展示结果反馈。 |

### 2.3 平台名称与 Sidecar Slug 映射
| 应用展示名 | Sidecar `--only` Slug | 登录页目标 |
| --- | --- | --- |
| B站 | `bilibili` | B站创作中心 |
| 小红书 | `xhs` | 小红书创作服务平台 |
| 抖音 | `douyin` | 抖音创作者服务平台 |
| 视频号 | `channels` | 微信视频号助手 |
| YouTube | `youtube` | YouTube Studio |
| X | `x` | X 主页 |
| Instagram | `instagram` | Instagram 主页 |
| TikTok | `tiktok` | TikTok Studio |

---

## 3. 以后每次改动必须执行的防回归规矩

> **核心原则**：任何涉及登录、同步、账号管理或 Sidecar 桥接的改动，必须跑通以下检查并全部返回**退出码 `0`**，不允许只靠肉眼或手动点一次放行。

### 3.1 必跑验证命令清单

1. **Sidecar 契约与作用域测试**（确认单平台 `only` 过滤、未知/空集安全、品牌隔离不退化）：
   ```bash
   node --test sidecar/test/m6-account-scope.test.mjs
   ```
2. **Rust 桥接集成测试**（确认 `--only` 透传、环境变量密钥剥离、小组件生命周期与隔离目录）：
   ```bash
   cargo test --manifest-path desktop/src-tauri/Cargo.toml --test sidecar_bridge
   ```
3. **前端类型检查与构建**（确认无 TypeScript 与 Vite 打包错误）：
   ```bash
   cd desktop && npm run typecheck && npm run build
   ```
4. **前端 Vitest 单元测试**（至少跑 `sidecarUi.test.tsx`，大改动跑全量 `npm test`）：
   ```bash
   cd desktop && npx vitest run src/__tests__/sidecarUi.test.tsx
   cd desktop && npm test
   ```
5. **Playwright 主路径自动化与截图验收**（端到端验证页面交互、窄屏与剧场/浮层防回归、请求参数、页面反馈且无控制台报错）：
   ```bash
   cd desktop && npx playwright test e2e/09-sidecar-single-platform-login.spec.ts e2e/06-m3-workbenches-sidecar.spec.ts e2e/09-demo-narrow-tray-invariants.spec.ts
   # 发版/全量回归
   cd desktop && npm run test:e2e
   ```

### 3.2 退出码、报错与截图硬要求
- **退出码**：以上每条命令必须返回 `0`；任何断言失败、超时、未捕获异常都必须非零退出。
- **控制台零报错**：Playwright 用例必须挂载 `pageerror` 与 `console.error` 收集器，结束时断言 `errors` 为空数组 `[]`。
- **关键步骤留截图**：`e2e/09-sidecar-single-platform-login.spec.ts` 会在默认目录 `/tmp/inchwise_sidecar_single_login_screenshots`（可通过 `INCHWISE_E2E_SCREENSHOT_DIR` 覆盖）输出关键状态截图，供人工抽检布局与反馈文案：
  1. `01-sidecar-panel-single-platform-buttons.png`（展开免密同步面板，展示单平台扫码按钮与「全部重新扫码」）
  2. `02-sidecar-single-platform-channels-feedback.png`（点击单平台视频号扫码后的反馈状态）
  3. `03-wechat-quick-entry-single-platform.png`（添加视频号快捷扫码后的反馈状态）
