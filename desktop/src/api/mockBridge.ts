import type {
  AccountCsvMappingDto,
  AccountDto,
  AccountSnapshotDto,
  AddBenchmarkAccountInput,
  AddBenchmarkVideoInput,
  AgentInboxScanReport,
  AiCommentInsight,
  AppInfo,
  BackupInfo,
  BenchmarkAccountDto,
  BenchmarkSnapshotDto,
  BenchmarkVideoDto,
  BenchmarkVideoLink,
  BenchmarkWorksCacheDto,
  BindAccountInput,
  BrandCommentInsightsDto,
  CachedImageDto,
  CalendarScheduleEntry,
  CommitCsvInput,
  CommitCsvResult,
  ConnectivityStatus,
  CreateAccountInput,
  CreatePublishScheduleInput,
  CredentialProvider,
  CredentialSource,
  CredentialStatusSnapshot,
  CsvImportPreview,
  DailyRefreshRecord,
  DailyRefreshSettings,
  DeleteAccountResult,
  FollowerWorkDto,
  GatewayCandidate,
  GatewayConnectivityDto,
  GatewaySource,
  LocalCommentInsights,
  LocalEnvironmentReportDto,
  MigrateKeychainResult,
  PendingSnapshotDto,
  PlatformBindingDto,
  PlatformEnum,
  PreviewCsvInput,
  PrioritizePublishScheduleInput,
  PrioritizePublishScheduleResult,
  PublishedWorkView,
  PublishScheduleDto,
  PublishScheduleRollbackItem,
  ReconciledSchedulesResult,
  RestorePublishSchedulesBatchInput,
  RecordSnapshotInput,
  RecordSnapshotResultDto,
  RefreshAccountResultDto,
  RefreshAllAccountsResultDto,
  RefreshBenchmarksResultDto,
  RefreshMode,
  RestoreBackupResult,
  SafeDataDirDto,
  SaveCredentialsInput,
  SaveWorkReviewInput,
  SchedulerStatusSnapshot,
  SecretFieldUpdate,
  TestAiConnectionInput,
  TestAiConnectionResult,
  TextFieldUpdate,
  TikHubBudgetUsageDto,
  UndoDeleteResult,
  UpdateAccountInput,
  UpdateBenchmarkVideoInput,
  UpdatePublishScheduleInput,
  WorkCommentFile,
  WorkCommentsResultDto,
  WorkGrowthSampleDto,
  WorkReviewNoteDto,
  WorkspaceCorpusHitDto,
  WorkspaceSnapshotDto,
  WorkspaceStartupStatus,
} from './types';
import { TAURI_EVENTS } from './types';
import {
  API_SUPPORTED_PLATFORMS,
  NO_PUBLIC_VIEWS_PLATFORMS,
  normalizePlatformName,
} from '../components/sketchbook/PlatformLogo';
import { addDaysToCivilDay, getLocalTodayDay } from '../domain/followerTrends';

export type MockEventHandler<T = unknown> = (payload: T) => void;
export type MockUnlistenFn = () => void;

export interface DesktopMockBridge {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  listen: <T = unknown>(
    event: string,
    handler: MockEventHandler<T>,
  ) => Promise<MockUnlistenFn>;
  openExternalUrl?: (url: string) => Promise<void> | void;
  openLocalDirectory?: (path: string) => Promise<void> | void;
}

declare global {
  interface Window {
    __INCHWISE_MOCK_BRIDGE__?: DesktopMockBridge;
  }
}

const MAX_NUMERIC_VALUE = 1_000_000_000_000;
const VALID_IMAGE_FOLDERS = new Set([
  'avatars',
  'workCovers',
  'work_covers',
  'covers/works',
]);

const normalizeCanonicalPlatform = (raw: string): string =>
  raw.trim() ? normalizePlatformName(raw) : '';

const maskSecret = (secret: string): string => {
  const clean = secret.trim();
  if (!clean) return '***';
  return clean.length <= 8 ? '••••' : `${clean.slice(0, 6)}...${clean.slice(-4)}`;
};

function parseChineseInt(raw: string, fieldName = '数字'): number {
  const label = fieldName.trim() || '数字';
  const text = raw
    .replace(/[\u3000\u00A0]/g, ' ')
    .trim()
    .replace(/[,，]/g, '');
  if (!text) {
    throw new Error(`${label}不能为空`);
  }
  if (text.startsWith('-')) {
    throw new Error(`${label}不能为负数`);
  }
  const match = /^\+?\s*(\d+(?:\.\d+)?|\.\d+)\s*(万|w|W|千|k|K)?$/.exec(text);
  if (!match) {
    throw new Error(`无法解析${label}: ${raw}`);
  }
  const numPart = match[1];
  const unit = match[2];
  if (!unit && numPart.includes('.')) {
    throw new Error(`${label}需要整数或带「万/w/千/k」单位`);
  }
  const base = Number(numPart);
  const factor =
    unit === '万' || unit === 'w' || unit === 'W'
      ? 10_000
      : unit === '千' || unit === 'k' || unit === 'K'
        ? 1_000
        : 1;
  const result = Math.round(base * factor);
  if (!Number.isFinite(result) || result < 0 || result > MAX_NUMERIC_VALUE) {
    throw new Error(`${label}超出有效范围`);
  }
  return result;
}

function normalizeDay(raw: string): string {
  const stripped = raw.trim().split(/[T\s]/)[0]?.replace(/\//g, '-') ?? '';
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(stripped);
  if (!match) {
    throw new Error(`日期格式无效: ${raw}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`日期超出范围: ${raw}`);
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`公历日期不存在: ${raw}`);
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const todayLocalDay = (): string => getLocalTodayDay();

function toLocalDateKey(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
    const dt = new Date(trimmed);
    if (!Number.isNaN(dt.getTime())) return getLocalTodayDay(dt);
  }
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return m ? m[1] : null;
}

function formatAuditTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(5, 16).replace('T', ' ');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

const appendNote = (existing: string, addition: string): string => {
  const add = addition.trim();
  if (!add) return existing;
  return existing.trim() ? `${existing.trim()}; ${add}` : add;
};

function parseDelimitedTable(rawText: string): string[][] {
  const clean = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!clean.trim()) throw new Error('CSV 内容不能为空。');
  const firstNonEmpty = clean.split('\n').find((l) => l.trim().length > 0) ?? '';
  const delimiter = !firstNonEmpty.includes(',') && firstNonEmpty.includes('\t') ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let lineNum = 1;
  let quoteStartLine = 1;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') lineNum += 1;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.trim().length === 0) {
      cell = '';
      inQuotes = true;
      quoteStartLine = lineNum;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
      lineNum += 1;
    } else {
      cell += ch;
    }
  }
  if (inQuotes) throw new Error(`第 ${quoteStartLine} 行有未闭合的双引号。`);
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function detectPlatformEnum(input: string): PlatformEnum | null {
  let host = '';
  let path = '';
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    return null;
  }
  const matchesDomain = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (matchesDomain('bilibili.com') || host === 'b23.tv' || host === 'bili2233.cn') {
    return 'bilibili';
  }
  if (matchesDomain('xiaohongshu.com') || host === 'xhslink.com' || host === 'xhslink.cn') {
    return 'xiaohongshu';
  }
  if (matchesDomain('douyin.com') || matchesDomain('iesdouyin.com')) {
    return 'douyin';
  }
  if (matchesDomain('youtube.com') || host === 'youtu.be') {
    return 'youTube';
  }
  if (matchesDomain('tiktok.com')) {
    return 'tikTok';
  }
  if (
    matchesDomain('channels.weixin.qq.com') ||
    (host === 'weixin.qq.com' && path.startsWith('/sph/'))
  ) {
    return 'weChatChannels';
  }
  return null;
}

function normalizeScheduleStatus(raw?: string | null): '待写稿' | '制作中' | '已排期' {
  const clean = (raw ?? '').trim();
  if (clean === '待写稿' || clean === '制作中' || clean === '已排期') {
    return clean;
  }
  return '已排期';
}

function civilDayToEpochDays(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

const addDaysToDay = (day: string, offset: number): string =>
  addDaysToCivilDay(day.trim(), offset);

function parseMockBenchmarkVideoLink(rawInput: string): BenchmarkVideoLink {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('请粘贴视频链接。');
  }
  const urlMatches = (
    trimmed.match(
      /https?:\/\/[^\s<>\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF，。！？；：“”‘’「」『』【】《》()（）[\]"']+/gi,
    ) ?? []
  ).map((u) => u.replace(/[.,;!]+$/, ''));
  if (urlMatches.length > 1) {
    throw new Error('一次请只粘贴一条视频链接。');
  }
  const url = urlMatches[0] ?? trimmed;
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('请提供有效的 http(s) 视频链接。');
  }

  const platform = detectPlatformEnum(url);
  if (!platform) {
    throw new Error('未识别到受支持的视频链接（支持抖音、TikTok、B站、小红书、YouTube、视频号）。');
  }
  let canonicalId: string | null = null;
  if (platform === 'bilibili') {
    const bv = /(BV[0-9A-Za-z]{10})/i.exec(url);
    const av = /(av\d+)/i.exec(url);
    canonicalId = bv?.[1] ?? av?.[1] ?? null;
  } else if (platform === 'xiaohongshu') {
    const m = /(?:explore|discovery\/item)\/([0-9a-fA-F]{16,32})/.exec(url);
    canonicalId = m?.[1] ?? null;
  } else if (platform === 'douyin') {
    const m = /(?:video|note)\/(\d+)/.exec(url) ?? /v\.douyin\.com\/([A-Za-z0-9]+)/.exec(url);
    canonicalId = m?.[1] ?? null;
  } else if (platform === 'youTube') {
    const m =
      /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url) ??
      /[?&]v=([A-Za-z0-9_-]{11})/.exec(url) ??
      /\/shorts\/([A-Za-z0-9_-]{11})/.exec(url);
    canonicalId = m?.[1] ?? null;
  } else if (platform === 'tikTok') {
    const m = /\/video\/(\d+)/.exec(url) ?? /vm\.tiktok\.com\/([A-Za-z0-9]+)/.exec(url);
    canonicalId = m?.[1] ?? null;
  }
  if (!canonicalId) {
    const slug = url.replace(/https?:\/\//i, '').replace(/[^A-Za-z0-9_-]+/g, '-').slice(-24);
    canonicalId = slug || 'link-item';
  }
  return { url, platform, canonicalId };
}

function buildLocalInsights(file: WorkCommentFile): LocalCommentInsights {
  const comments = file.comments ?? [];
  const questions = comments
    .filter((c) => /[？?]|怎么|如何|哪里|多少|什么|求/.test(c.text))
    .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0))
    .slice(0, 8)
    .map((c) => ({ text: c.text, likes: c.likes ?? 0 }));
  const tokenCounts = new Map<string, number>();
  const stop = new Set(['这个', '那个', '真的', '觉得', '感觉', '就是', '还是', '可以', '非常']);
  for (const c of comments) {
    const perComment = new Set<string>();
    const matches = c.text.match(/[\u4e00-\u9fa5]{2,4}|[A-Za-z0-9]{2,}/g) ?? [];
    for (const token of matches) {
      if (!stop.has(token)) perComment.add(token);
    }
    for (const token of perComment) {
      tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
    }
  }
  const keywords = Array.from(tokenCounts.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([word, count]) => ({ word, count }));
  return {
    total: comments.length,
    questions,
    questionCount: questions.length,
    keywords:
      keywords.length > 0
        ? keywords
        : comments.length > 0
          ? [{ word: '内容', count: Math.min(comments.length, 3) }]
          : [],
    praise: comments.filter((c) => /好|棒|喜欢|赞|厉害|实用|干货/.test(c.text)).length,
    complaints: comments.filter((c) => /差|慢|难|卡|贵|水|听不清/.test(c.text)).length,
    summary: `共分析 ${comments.length} 条评论，发现 ${questions.length} 条观众提问（本地分析）`,
  };
}

function formatMinuteOfDay(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const DEFAULT_ENV_TOOLS: Array<
  [string, string, string, string, string | null, string, string]
> = [
  ['yt-dlp', 'yt-dlp', '/usr/local/bin/yt-dlp', '2026.01.01', null, '用于对标视频兜底下载', 'brew install yt-dlp'],
  ['ffmpeg', 'FFmpeg', '/usr/local/bin/ffmpeg', '7.1', null, '用于音频转写切片与混流', 'brew install ffmpeg'],
  ['node', 'Node.js', '/usr/local/bin/node', 'v22.15.0', '>= 22.5', '用于 Sidecar 浏览器助手', 'brew upgrade node'],
  ['chrome', 'Google Chrome', '/Applications/Google Chrome.app', '136.0.0.0', null, '支持 CDP 扫码同步', 'brew install --cask google-chrome'],
];

const buildDefaultEnvReport = (): LocalEnvironmentReportDto => ({
  platform: 'macos',
  readyCount: DEFAULT_ENV_TOOLS.length,
  totalCount: DEFAULT_ENV_TOOLS.length,
  tools: DEFAULT_ENV_TOOLS.map(
    ([id, name, path, version, requirement, hint, installCommand]) => ({
      id,
      name,
      status: 'ready' as const,
      path,
      version,
      requirement,
      hint,
      installCommand,
      packageManager: 'brew',
    }),
  ),
});

interface TombstoneEntry {
  undoId: string;
  stateId: string;
  account: AccountDto;
  binding?: PlatformBindingDto;
  snapshots: AccountSnapshotDto[];
  works: FollowerWorkDto[];
  worksFetchedDay?: string;
}

interface QueuedInboxBatch {
  items: Array<{
    accountId: string;
    date: string;
    followers: number;
    views?: number | null;
    likes?: number | null;
    works?: number | null;
    source?: string;
    capturedAt?: string;
    submittedBy?: string;
  }>;
  rejectedFiles: string[];
  processedFiles: string[];
}

interface BackupSnapshotPayload {
  accounts: AccountDto[];
  bindings: Record<string, PlatformBindingDto>;
  snapshots: AccountSnapshotDto[];
  csvMappings: AccountCsvMappingDto[];
  followerWorks: Record<string, FollowerWorkDto[]>;
  worksFetchedDays: Record<string, string>;
  workReviews: Record<string, WorkReviewNoteDto>;
  benchmarkAccounts: BenchmarkAccountDto[];
  benchmarkVideos: BenchmarkVideoDto[];
  schedules: PublishScheduleDto[];
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

export class InMemoryDesktopBridge implements DesktopMockBridge {
  private listeners = new Map<string, Set<MockEventHandler<unknown>>>();
  private accounts: AccountDto[] = [];
  private bindings: Record<string, PlatformBindingDto> = {};
  private snapshots: AccountSnapshotDto[] = [];
  private csvMappings: AccountCsvMappingDto[] = [];
  private followerWorks: Record<string, FollowerWorkDto[]> = {};
  private worksFetchedDays: Record<string, string> = {};
  private workGrowthHistory: Record<string, Record<string, WorkGrowthSampleDto[]>> = {};
  private workReviews: Record<string, WorkReviewNoteDto> = {};
  private workComments = new Map<string, WorkCommentFile>();
  private benchmarkAccounts: BenchmarkAccountDto[] = [];
  private benchmarkSnapshots: Record<string, BenchmarkSnapshotDto[]> = {};
  private benchmarkWorks: Record<string, BenchmarkWorksCacheDto> = {};
  private benchmarkVideos: BenchmarkVideoDto[] = [];
  private schedules: PublishScheduleDto[] = [];
  private activeBenchmarkDownloads = new Map<
    string,
    { resolve: (v: BenchmarkVideoDto) => void; reject: (err: Error) => void }
  >();
  private activeBenchmarkTranscribes = new Map<
    string,
    { resolve: (v: string) => void; reject: (err: Error) => void }
  >();
  private benchmarkDownloadMode: 'instant' | 'pending' | 'fail' = 'instant';
  private benchmarkDownloadFailMsg = '下载失败：模拟网络超时';
  private benchmarkTranscribeMode: 'instant' | 'pending' | 'fail' = 'instant';
  private benchmarkTranscribeRequireLocal = false;
  private backups: BackupInfo[] = [
    { fileName: 'state-2026-11-26-090000.json', sizeBytes: 4096 },
  ];
  private backupStates = new Map<string, BackupSnapshotPayload>();
  private lastDeletedTombstone: TombstoneEntry | null = null;
  private deletedBenchmarkAccounts: Array<{
    stateId: string;
    account: BenchmarkAccountDto;
    snapshots?: BenchmarkSnapshotDto[];
    works?: BenchmarkWorksCacheDto;
  }> = [];
  private deletedBenchmarkVideos: Array<{
    stateId: string;
    video: BenchmarkVideoDto;
  }> = [];
  private queuedInboxBatches: QueuedInboxBatch[] = [];
  private stateId = 'mock-state-id';
  private revision = 1;
  private idSeq = 1;
  private monidKey: string | null = null;
  private tikhubKey: string | null = null;
  private aiKey: string | null = null;
  private feishuWebhook: string | null = null;
  private monidSourceOverride: CredentialSource | null = null;
  private tikhubSourceOverride: CredentialSource | null = null;
  private aiSourceOverride: CredentialSource | null = null;
  private usesKeychainOverride = false;
  private aiBaseUrl = 'https://api.deepseek.com';
  private aiModel = 'deepseek-flash';
  private dataSource: CredentialStatusSnapshot['dataSource'] = 'auto';
  private startupStatus: WorkspaceStartupStatus = { ready: true, startupError: null };
  private localEnvironmentOverride: LocalEnvironmentReportDto | null = null;
  private trayVisible = true;
  private trayCardVisible = false;
  public readonly trayInvocations: {
    showMainWindowCount: number;
    hideTrayCardCount: number;
    setTrayVisibleHistory: boolean[];
    openAccountFromTrayHistory: Array<{
      brand: string | null;
      platform: string | null;
      accountId: string | null;
    }>;
    openTabFromTrayHistory: Array<{
      tab: string;
      brand: string | null;
      day: string | null;
    }>;
  } = {
    showMainWindowCount: 0,
    hideTrayCardCount: 0,
    setTrayVisibleHistory: [],
    openAccountFromTrayHistory: [],
    openTabFromTrayHistory: [],
  };
  private tikhubUsageOverride: TikHubBudgetUsageDto | null = null;
  private schedulerStatus: SchedulerStatusSnapshot = {
    enabled: true,
    minuteOfDay: 540,
    timeText: '09:00',
    includeWorks: true,
    includeBenchmarks: false,
    isIsolatedRoot: true,
    isRunning: false,
    scheduleHint: '每日 09:00 自动刷新（预览模式）',
    statusText: '就绪',
    todayRecord: null,
  };

  // ── Test Seeding Helpers (strictly in-memory) ──────────────────────

  public seedFollowerWorks(accountId: string, works: FollowerWorkDto[]): void {
    this.followerWorks[accountId] = deepClone(works);
  }

  public seedWorkGrowthHistory(
    accountId: string,
    history: Record<string, WorkGrowthSampleDto[]>,
  ): void {
    this.workGrowthHistory[accountId] = deepClone(history);
  }

  public seedWorkReviews(reviews: Record<string, WorkReviewNoteDto>): void {
    this.workReviews = deepClone(reviews);
  }

  public seedPublishSchedules(schedules: PublishScheduleDto[]): void {
    this.schedules = deepClone(schedules);
  }

  public seedBenchmarkAccounts(accounts: BenchmarkAccountDto[]): void {
    this.benchmarkAccounts = deepClone(accounts);
  }

  public seedBenchmarkSnapshots(
    accountId: string,
    snapshots: BenchmarkSnapshotDto[],
  ): void {
    this.benchmarkSnapshots[accountId] = deepClone(snapshots);
  }

  public seedBenchmarkWorks(accountId: string, cache: BenchmarkWorksCacheDto): void {
    this.benchmarkWorks[accountId] = deepClone(cache);
  }

  public seedBenchmarkVideos(videos: BenchmarkVideoDto[]): void {
    this.benchmarkVideos = deepClone(videos);
  }

  public setBenchmarkDownloadMode(
    mode: 'instant' | 'pending' | 'fail',
    errorMessage?: string,
  ): void {
    this.benchmarkDownloadMode = mode;
    if (errorMessage) {
      this.benchmarkDownloadFailMsg = errorMessage;
    }
  }

  public completeMockBenchmarkDownload(videoId: string): void {
    const pending = this.activeBenchmarkDownloads.get(videoId);
    if (!pending) return;
    this.activeBenchmarkDownloads.delete(videoId);
    const item = this.benchmarkVideos.find((v) => v.id === videoId);
    if (!item) {
      pending.reject(new Error(`对标视频不存在: ${videoId}`));
      return;
    }
    this.finalizeBenchmarkDownload(item);
    this.bumpRevision('download_benchmark_video');
    pending.resolve({ ...item });
  }

  public setBenchmarkTranscribeMode(
    mode: 'instant' | 'pending' | 'fail',
    options?: { requireLocalVideo?: boolean },
  ): void {
    this.benchmarkTranscribeMode = mode;
    if (options?.requireLocalVideo !== undefined) {
      this.benchmarkTranscribeRequireLocal = options.requireLocalVideo;
    }
  }

  public completeMockBenchmarkTranscribe(videoId: string, text?: string): void {
    const pending = this.activeBenchmarkTranscribes.get(videoId);
    if (!pending) return;
    this.activeBenchmarkTranscribes.delete(videoId);
    const item = this.benchmarkVideos.find((v) => v.id === videoId);
    if (!item) {
      pending.reject(new Error(`对标视频不存在: ${videoId}`));
      return;
    }
    const transcript =
      text ??
      '[00:00] 为什么大多数人拍短视频前 3 秒就划走了？\n[00:18] 今天用三个真实案例拆解高完播的秘密。';
    item.transcript = transcript;
    item.updatedAt = new Date().toISOString();
    this.emit(TAURI_EVENTS.TRANSCRIBE_PROGRESS, { videoId, done: 2, total: 2 });
    this.bumpRevision('transcribe_benchmark_video');
    pending.resolve(transcript);
  }

  public seedLocalEnvironmentReport(report: LocalEnvironmentReportDto | null): void {
    this.localEnvironmentOverride = report ? deepClone(report) : null;
  }

  public seedTikHubUsage(usage: TikHubBudgetUsageDto | null): void {
    this.tikhubUsageOverride = usage ? deepClone(usage) : null;
  }

  public queueAgentInboxBatch(
    items: QueuedInboxBatch['items'],
    rejectedFiles: string[] = [],
    processedFiles: string[] = [],
  ): void {
    this.queuedInboxBatches.push({
      items: deepClone(items),
      rejectedFiles: [...rejectedFiles],
      processedFiles: [...processedFiles],
    });
  }

  public setKeychainSimulation(enabled: boolean): void {
    this.usesKeychainOverride = enabled;
    this.monidSourceOverride = enabled && this.monidKey ? 'keychain' : null;
    this.tikhubSourceOverride = enabled && this.tikhubKey ? 'keychain' : null;
    this.aiSourceOverride = enabled && this.aiKey ? 'keychain' : null;
  }

  // ── Internals ──────────────────────────────────────────────────────

  private nextId(prefix: string): string {
    const seq = this.idSeq++;
    return `${prefix}-${seq}`;
  }

  public getTrayState(): { trayVisible: boolean; trayCardVisible: boolean } {
    return {
      trayVisible: this.trayVisible,
      trayCardVisible: this.trayCardVisible,
    };
  }

  public emit(event: string, payload: unknown): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of set) {
      handler(payload);
    }
  }

  public emitSystemThemeChanged(
    theme: 'light' | 'dark',
    source = 'windows-registry',
  ): void {
    this.emit(TAURI_EVENTS.SYSTEM_THEME_CHANGED, { theme, source });
  }

  private bumpRevision(reason: string): void {
    this.revision += 1;
    this.emit(TAURI_EVENTS.STATE_UPDATED, { reason, revision: this.revision });
  }

  private findNewerActiveConflict(pending: AccountSnapshotDto): AccountSnapshotDto | null {
    const candidates = this.snapshots
      .filter(
        (s) =>
          s.status === 'active' &&
          s.accountId === pending.accountId &&
          s.date === pending.date &&
          s.capturedAt > pending.capturedAt,
      )
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
    return candidates[0] ?? null;
  }

  private upsertActiveSnapshot(incoming: AccountSnapshotDto): AccountSnapshotDto {
    const existingIdx = this.snapshots.findIndex(
      (s) =>
        s.status === 'active' &&
        s.accountId === incoming.accountId &&
        s.date === incoming.date &&
        s.id !== incoming.id,
    );
    if (existingIdx !== -1) {
      const old = this.snapshots[existingIdx];
      this.snapshots.splice(existingIdx, 1);
      const stamp = formatAuditTimestamp(incoming.capturedAt);
      const audit = `覆盖前(${stamp}): 粉丝=${old.followers}, 来源=${old.source}`;
      incoming.previousValuesNote = appendNote(
        appendNote(old.previousValuesNote, incoming.previousValuesNote),
        audit,
      );
      if (incoming.source !== 'manual') {
        if (incoming.views === null && old.views !== null) incoming.views = old.views;
        if (incoming.likes === null && old.likes !== null) incoming.likes = old.likes;
        if (incoming.works === null && old.works !== null) incoming.works = old.works;
      }
    }
    const selfIdx = this.snapshots.findIndex((s) => s.id === incoming.id);
    if (selfIdx !== -1) {
      this.snapshots[selfIdx] = incoming;
    } else {
      this.snapshots.push(incoming);
    }
    return incoming;
  }

  private buildCredentialsStatus(): CredentialStatusSnapshot {
    const monidSource: CredentialSource = this.monidKey
      ? (this.monidSourceOverride ?? 'localFile')
      : 'unconfigured';
    const tikhubSource: CredentialSource = this.tikhubKey
      ? (this.tikhubSourceOverride ?? 'localFile')
      : 'unconfigured';
    const aiSource: CredentialSource = this.aiKey
      ? (this.aiSourceOverride ?? 'localFile')
      : 'unconfigured';
    const usesKeychain =
      this.usesKeychainOverride ||
      monidSource === 'keychain' ||
      tikhubSource === 'keychain' ||
      aiSource === 'keychain';

    return {
      monid: {
        configured: Boolean(this.monidKey),
        source: monidSource,
        maskedPreview: this.monidKey ? maskSecret(this.monidKey) : null,
      },
      tikhub: {
        configured: Boolean(this.tikhubKey),
        source: tikhubSource,
        maskedPreview: this.tikhubKey ? maskSecret(this.tikhubKey) : null,
      },
      ai: {
        configured: Boolean(this.aiKey),
        source: aiSource,
        maskedPreview: this.aiKey ? maskSecret(this.aiKey) : null,
        baseUrl: this.aiBaseUrl,
        baseUrlFromEnv: false,
        model: this.aiModel,
        modelFromEnv: false,
      },
      feishu: {
        configured: Boolean(this.feishuWebhook),
        source: this.feishuWebhook ? 'localFile' : 'unconfigured',
        maskedPreview: this.feishuWebhook ? maskSecret(this.feishuWebhook) : null,
      },
      dataSource: this.dataSource,
      dataSourceFromEnv: false,
      canPersist: true,
      isIsolatedRoot: true,
      usesKeychain,
    };
  }

  private requireAccount(id: string): AccountDto {
    const found = this.accounts.find((a) => a.id === id);
    if (!found) throw new Error(`账号不存在: ${id}`);
    return found;
  }

  private requireBenchmarkVideo(id: string): BenchmarkVideoDto {
    const found = this.benchmarkVideos.find((v) => v.id === id);
    if (!found) throw new Error(`对标视频不存在: ${id}`);
    return found;
  }

  private requirePendingSnapshot(id: string): AccountSnapshotDto {
    const snap = this.snapshots.find((s) => s.id === id);
    if (!snap) throw new Error(`找不到待审快照: ${id}`);
    if (snap.status !== 'pending') throw new Error('该快照已不是待审状态。');
    return snap;
  }

  private parseRefreshMode(rawMode: unknown): RefreshMode {
    if (
      rawMode != null &&
      rawMode !== 'smart' &&
      rawMode !== 'followersOnly' &&
      rawMode !== 'forceWithWorks'
    ) {
      throw new Error(`无效的刷新模式: ${String(rawMode)}`);
    }
    return (rawMode as RefreshMode | null | undefined) ?? 'smart';
  }

  private defaultTikHubUsage(): TikHubBudgetUsageDto {
    return (
      this.tikhubUsageOverride ?? {
        used: 42,
        limit: 5000,
        estimatedUsd: 0.42,
        budgetText: '42 / 5,000 次（预估 $0.42）',
      }
    );
  }

  private buildMockConnectivity(source: GatewaySource, summary: string): ConnectivityStatus {
    const isMonid = source === 'monid';
    return {
      source,
      ok: true,
      balanceUsd: isMonid ? 12.5 : null,
      heldUsd: isMonid ? 0 : null,
      freeCreditUsd: isMonid ? 0.5 : null,
      currency: 'USD',
      accountLabel: isMonid ? 'Monid Preview' : 'TikHub Preview',
      topupUrl: isMonid ? 'https://monid.ai' : 'https://api.tikhub.io',
      monthlyQuotaUsed: isMonid ? null : 42,
      monthlyQuotaLimit: isMonid ? null : 5000,
      summary,
    };
  }

  private emitDownloadProgress(
    videoId: string,
    state: BenchmarkVideoDto['downloadState'],
    stageText: string,
    fraction: number | null = null,
    error: string | null = null,
  ): void {
    this.emit(TAURI_EVENTS.DOWNLOAD_PROGRESS, {
      videoId,
      fraction,
      stageText,
      state,
      error,
    });
  }

  private finalizeBenchmarkDownload(item: BenchmarkVideoDto): void {
    item.localVideoFilename = `${item.id}.mp4`;
    item.playbackUrl = `inchwise-media://localhost/benchmarks/videos/${item.id}.mp4`;
    item.fileSizeBytes = item.fileSizeBytes ?? 12_400_000;
    item.durationSeconds = item.durationSeconds ?? 92;
    item.downloadState = 'ready';
    item.downloadError = null;
    if (!item.title || item.title === '未命名对标视频') {
      item.title = `${item.platform} 对标拆解样例 ${item.canonicalId ?? item.id}`;
    }
    if (!item.author) item.author = '对标创作者';
    item.updatedAt = new Date().toISOString();
    this.emitDownloadProgress(item.id, 'ready', '下载完成', 1);
  }

  private buildReconciledSchedules(): ReconciledSchedulesResult {
    const accountById = new Map<string, AccountDto>();
    for (const acc of this.accounts) {
      accountById.set(acc.id, acc);
    }

    const publishedWorks: Array<{ work: PublishedWorkView; day: string }> = [];
    for (const [accountId, works] of Object.entries(this.followerWorks)) {
      const acc = accountById.get(accountId);
      if (!acc) continue;
      const platform = normalizeCanonicalPlatform(acc.platform);
      for (const w of works) {
        if (!w.publishedAt) continue;
        const day = toLocalDateKey(w.publishedAt);
        if (!day) continue;
        publishedWorks.push({
          day,
          work: {
            id: w.id,
            workId: w.id,
            accountId,
            brand: acc.brand,
            platform,
            title: w.title,
            url: w.url,
            publishedAt: w.publishedAt,
            views: w.views,
            likes: w.likes,
            comments: w.comments,
            shares: w.shares,
            collects: w.collects,
          },
        });
      }
    }

    interface CandidateMatch {
      scheduleId: string;
      scheduleDay: string;
      platform: string;
      work: PublishedWorkView;
      score: number;
      dayDist: number;
    }

    const activeSchedules = this.schedules.filter(
      (sched) => sched.triageState !== 'inbox' && sched.triageState !== 'evergreen',
    );
    const candidates: CandidateMatch[] = [];
    for (const sched of activeSchedules) {
      const schedEpoch = civilDayToEpochDays(sched.scheduledDay);
      for (const rawPlat of sched.platforms) {
        const platform = normalizeCanonicalPlatform(rawPlat);
        const variantTitle = sched.platformVariants?.[platform]?.trim();
        const schedTitle = (variantTitle || sched.title).trim().toLowerCase();
        for (const pw of publishedWorks) {
          if (pw.work.brand !== sched.brand || pw.work.platform !== platform) {
            continue;
          }
          const explicitLink =
            Boolean(sched.linkedWorkId) &&
            (sched.linkedWorkId === pw.work.id || sched.linkedWorkId === pw.work.workId);
          const workEpoch = civilDayToEpochDays(pw.day);
          const dayDist =
            schedEpoch !== null && workEpoch !== null
              ? Math.abs(workEpoch - schedEpoch)
              : 999;
          if (!explicitLink && dayDist > 1) {
            continue;
          }
          const workTitle = pw.work.title.trim().toLowerCase();
          const exactTitle = schedTitle.length > 0 && schedTitle === workTitle;
          const substrTitle =
            schedTitle.length > 0 &&
            (workTitle.includes(schedTitle) || schedTitle.includes(workTitle));
          const score =
            (explicitLink ? 10 : 0) +
            (exactTitle ? 3 : substrTitle ? 2 : 0) +
            (dayDist === 0 ? 1 : 0);
          candidates.push({
            scheduleId: sched.id,
            scheduleDay: sched.scheduledDay,
            platform,
            work: pw.work,
            score,
            dayDist,
          });
        }
      }
    }

    candidates.sort(
      (a, b) =>
        b.score - a.score ||
        a.dayDist - b.dayDist ||
        a.scheduleDay.localeCompare(b.scheduleDay) ||
        a.scheduleId.localeCompare(b.scheduleId) ||
        a.work.id.localeCompare(b.work.id),
    );

    const matchedSlotKeys = new Set<string>();
    const matchedWorkKeys = new Set<string>();
    const reconciled: Record<string, Record<string, PublishedWorkView>> = {};

    for (const cand of candidates) {
      const slotKey = `${cand.scheduleId}::${cand.platform}`;
      const workKey = `${cand.work.accountId}::${cand.work.id}`;
      if (matchedSlotKeys.has(slotKey) || matchedWorkKeys.has(workKey)) {
        continue;
      }
      matchedSlotKeys.add(slotKey);
      matchedWorkKeys.add(workKey);
      if (!reconciled[cand.scheduleId]) {
        reconciled[cand.scheduleId] = {};
      }
      reconciled[cand.scheduleId][cand.platform] = deepClone(cand.work);
    }

    const calendarEntries: CalendarScheduleEntry[] = [];
    for (const sched of activeSchedules) {
      for (const rawPlat of sched.platforms) {
        const platform = normalizeCanonicalPlatform(rawPlat);
        const slotKey = `${sched.id}::${platform}`;
        if (matchedSlotKeys.has(slotKey)) {
          continue;
        }
        const variantTitle = sched.platformVariants?.[platform]?.trim();
        calendarEntries.push({
          day: sched.scheduledDay,
          accountId: null,
          brand: sched.brand,
          platform,
          title: variantTitle || sched.title,
          state: 'scheduled',
          scheduleId: sched.id,
        });
      }
    }

    return { reconciled, calendarEntries };
  }

  public buildWorkspaceSnapshot(): WorkspaceSnapshotDto {
    return {
      startupStatus: { ...this.startupStatus },
      revision: this.revision,
      stateHash: `sha256:mock-${String(this.revision).padStart(8, '0')}`,
      updatedAt: new Date().toISOString(),
      stateId: this.stateId,
      lastPersistWarning: null,
      statusMessage: 'Web 预览内存工作区已就绪',
      safeDataDir: '/mock/inchwise-preview',
      isIsolatedRoot: true,
      accounts: deepClone(this.accounts),
      platformBindings: deepClone(this.bindings),
      accountSnapshots: deepClone(this.snapshots),
      accountCsvMappings: deepClone(this.csvMappings),
      followerWorks: deepClone(this.followerWorks),
      followerWorksLists: {},
      worksFetchedDays: { ...this.worksFetchedDays },
      workGrowthHistory: deepClone(this.workGrowthHistory),
      workReviews: deepClone(this.workReviews),
      benchmarkAccounts: deepClone(this.benchmarkAccounts),
      benchmarkSnapshots: deepClone(this.benchmarkSnapshots),
      benchmarkWorks: deepClone(this.benchmarkWorks),
      benchmarkVideos: deepClone(this.benchmarkVideos),
      publishSchedules: deepClone(this.schedules),
      reconciledSchedules: this.buildReconciledSchedules(),
      credentialsStatus: this.buildCredentialsStatus(),
      schedulerStatus: { ...this.schedulerStatus },
    };
  }

  async listen<T = unknown>(
    event: string,
    handler: MockEventHandler<T>,
  ): Promise<MockUnlistenFn> {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const wrapped = handler as MockEventHandler<unknown>;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  private assertGatewayConfigured(): GatewaySource {
    if (this.dataSource === 'monid' && this.monidKey) return 'monid';
    if (this.dataSource === 'tikHub' && this.tikhubKey) return 'tikHub';
    if (this.monidKey) return 'monid';
    if (this.tikhubKey) return 'tikHub';
    throw new Error('请先在设置或引导向导中配置 Monid 或 TikHub API 密钥。');
  }

  private performAccountRefresh(
    account: AccountDto,
    mode: RefreshMode = 'smart',
  ): RefreshAccountResultDto {
    const binding = this.bindings[account.id];
    if (!binding) {
      throw new Error('该账号尚未绑定平台 ID，请先绑定。');
    }
    const platform = normalizeCanonicalPlatform(account.platform);
    if (!API_SUPPORTED_PLATFORMS.has(platform)) {
      throw new Error(`${platform} 暂不支持数据网关自动刷新，请使用浏览器助手或手动录入。`);
    }
    const source = this.assertGatewayConfigured();

    const today = todayLocalDay();
    const nowIso = new Date().toISOString();
    const alreadyFetchedToday = this.worksFetchedDays[account.id] === today;
    const shouldFetchWorks =
      mode === 'forceWithWorks' || (mode === 'smart' && !alreadyFetchedToday);
    const skippedWorksToday = mode === 'smart' && alreadyFetchedToday;

    this.emit(TAURI_EVENTS.REFRESH_PROGRESS, {
      accountId: account.id,
      stage: 'profile',
      message: '正在读取账号资料与粉丝数…',
      done: 1,
      total: shouldFetchWorks ? 4 : 2,
    });

    if (shouldFetchWorks) {
      this.emit(TAURI_EVENTS.REFRESH_PROGRESS, {
        accountId: account.id,
        stage: 'works',
        message: '正在拉取近期作品列表…',
        done: 2,
        total: 4,
      });
      this.emit(TAURI_EVENTS.REFRESH_PROGRESS, {
        accountId: account.id,
        stage: 'covers',
        message: '正在缓存作品封面…',
        done: 3,
        total: 4,
      });

      const existingWorks = this.followerWorks[account.id] ?? [];
      const sampleWork: FollowerWorkDto = {
        id: `work-${account.id}-1`,
        title: `${account.displayName} 最新内容复盘`,
        url: account.url || `https://example.com/${account.id}/work/1`,
        publishedAt: `${today}T08:30:00Z`,
        fetchedAt: nowIso,
        views: NO_PUBLIC_VIEWS_PLATFORMS.has(platform) ? null : 18500,
        likes: 640,
        comments: 48,
        shares: 32,
        collects: 120,
        previousValues: null,
        pageIndex: 0,
        coverUrl: existingWorks[0]?.coverUrl ?? null,
      };

      if (existingWorks.length === 0) {
        this.followerWorks[account.id] = [sampleWork];
      }
      this.worksFetchedDays[account.id] = today;
    }

    let followers: number | null = null;
    let warning: string | null = null;
    if (platform === '视频号') {
      warning = shouldFetchWorks
        ? '视频号公开主页隐藏粉丝数，作品列表仍继续更新。'
        : '视频号公开主页隐藏粉丝数，可通过「用登录账号拉取」同步粉丝数。';
    } else {
      const prevLatest = this.snapshots
        .filter((s) => s.accountId === account.id && s.status === 'active')
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      followers = prevLatest ? prevLatest.followers + 120 : 12800;
      const snap: AccountSnapshotDto = {
        id: this.nextId('snap'),
        accountId: account.id,
        date: today,
        followers,
        views: prevLatest?.views ?? null,
        likes: prevLatest?.likes ?? null,
        works: (this.followerWorks[account.id] ?? []).length,
        source: `gateway:${source}`,
        capturedAt: nowIso,
        status: 'active',
        submittedBy: source,
        submittedAt: nowIso,
        decidedAt: nowIso,
        previousValuesNote: '',
      };
      this.upsertActiveSnapshot(snap);
    }

    this.emit(TAURI_EVENTS.REFRESH_PROGRESS, {
      accountId: account.id,
      stage: 'done',
      message: '数据刷新完成',
      done: shouldFetchWorks ? 4 : 2,
      total: shouldFetchWorks ? 4 : 2,
    });

    return {
      accountId: account.id,
      followers,
      worksKept: (this.followerWorks[account.id] ?? []).length,
      warning,
      source,
      worksFetched: shouldFetchWorks,
      skippedWorksToday,
    };
  }

  async invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (cmd) {
      case 'ping':
        return 'pong';
      case 'app_info':
        return {
          name: 'Inchwise',
          version: '1.1.2',
          platform: 'web-preview',
          arch: 'x86_64',
          rootDir: '/mock/inchwise-preview',
          isIsolatedRoot: true,
          stateSchemaVersion: 2,
        } satisfies AppInfo;
      case 'workspace_startup_status':
        return { ...this.startupStatus };
      case 'get_workspace_snapshot':
        return this.buildWorkspaceSnapshot();
      case 'list_backups':
        return [...this.backups];
      case 'create_backup': {
        const fileName = `state-manual-${this.revision}-${this.idSeq++}.json`;
        const payload: BackupSnapshotPayload = {
          accounts: deepClone(this.accounts),
          bindings: deepClone(this.bindings),
          snapshots: deepClone(this.snapshots),
          csvMappings: deepClone(this.csvMappings),
          followerWorks: deepClone(this.followerWorks),
          worksFetchedDays: deepClone(this.worksFetchedDays),
          workReviews: deepClone(this.workReviews),
          benchmarkAccounts: deepClone(this.benchmarkAccounts),
          benchmarkVideos: deepClone(this.benchmarkVideos),
          schedules: deepClone(this.schedules),
        };
        this.backupStates.set(fileName, payload);
        const created: BackupInfo = {
          fileName,
          sizeBytes: 4096 + this.accounts.length * 128 + this.snapshots.length * 64,
        };
        this.backups = [created, ...this.backups];
        return created;
      }
      case 'restore_backup': {
        const fileName = String(args.fileName ?? '');
        if (!this.backups.some((b) => b.fileName === fileName)) {
          throw new Error(`备份文件不存在: ${fileName}`);
        }
        const saved = this.backupStates.get(fileName);
        if (saved) {
          this.accounts = deepClone(saved.accounts);
          this.bindings = deepClone(saved.bindings);
          this.snapshots = deepClone(saved.snapshots);
          this.csvMappings = deepClone(saved.csvMappings);
          this.followerWorks = deepClone(saved.followerWorks);
          this.worksFetchedDays = deepClone(saved.worksFetchedDays ?? {});
          this.workReviews = deepClone(saved.workReviews);
          this.benchmarkAccounts = deepClone(saved.benchmarkAccounts);
          this.benchmarkVideos = deepClone(saved.benchmarkVideos);
          this.schedules = deepClone(saved.schedules);
          this.lastDeletedTombstone = null;
          this.deletedBenchmarkAccounts = [];
          this.deletedBenchmarkVideos = [];
        } else {
          this.worksFetchedDays = {};
          this.lastDeletedTombstone = null;
          this.deletedBenchmarkAccounts = [];
          this.deletedBenchmarkVideos = [];
        }
        this.bumpRevision('restore_backup');
        return {
          message: `已从备份 ${fileName} 恢复`,
          snapshot: this.buildWorkspaceSnapshot(),
        } satisfies RestoreBackupResult;
      }
      case 'get_safe_data_dir':
        return {
          rootDir: '/mock/inchwise-preview',
          backupsDir: '/mock/inchwise-preview/backups',
          isIsolatedRoot: true,
        } satisfies SafeDataDirDto;

      case 'search_workspace_corpus': {
        const query = String(args.query ?? '').trim();
        if (Array.from(query).length < 2) return [];
        const tokens = query
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean);
        if (tokens.length === 0) return [];
        const brandFilter =
          typeof args.brand === 'string' && args.brand.trim() ? args.brand.trim() : null;
        const limit =
          typeof args.limit === 'number' && Number.isFinite(args.limit)
            ? Math.max(1, Math.min(50, Math.round(args.limit)))
            : 20;

        const matchPos = (text: string): number => {
          const lower = text.toLowerCase();
          let best = -1;
          for (const tok of tokens) {
            const p = lower.indexOf(tok);
            if (p === -1) return -1;
            if (best === -1 || p < best) best = p;
          }
          return best;
        };
        const makeSnippet = (text: string, pos: number): string => {
          const start = Math.max(0, pos - 24);
          const end = Math.min(text.length, pos + 48);
          const core = text.slice(start, end).replace(/[\r\n]+/g, ' ').trim();
          return `${start > 0 ? '…' : ''}${core}${end < text.length ? '…' : ''}`;
        };
        const parseNearestTs = (text: string, pos: number): number | null => {
          const prefix = text.slice(0, Math.min(text.length, pos + 48));
          const re = /\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g;
          let lastSec: number | null = null;
          let m: RegExpExecArray | null;
          while ((m = re.exec(prefix)) !== null) {
            const hrs = m[1] ? Number(m[1]) : 0;
            const mins = Number(m[2]);
            const secs = Number(m[3]);
            if (mins < 60 && secs < 60) {
              const total = hrs * 3600 + mins * 60 + secs;
              if (m.index <= pos || lastSec === null) lastSec = total;
            }
          }
          return lastSec;
        };

        const accountById = new Map(this.accounts.map((a) => [a.id, a]));
        const workMeta = new Map<string, { acc: AccountDto; title: string }>();
        for (const acc of this.accounts) {
          for (const w of this.followerWorks[acc.id] ?? []) {
            workMeta.set(`${acc.id}:${w.id}`, { acc, title: w.title });
            if (!workMeta.has(w.id)) workMeta.set(w.id, { acc, title: w.title });
          }
        }

        const hits: WorkspaceCorpusHitDto[] = [];
        for (const [key, rev] of Object.entries(this.workReviews)) {
          const meta = workMeta.get(key);
          if (brandFilter && meta?.acc.brand !== brandFilter) continue;
          const combined = [rev.shortcomings, rev.improvements]
            .filter(Boolean)
            .join(' · ');
          const pos = matchPos(combined);
          if (pos === -1) continue;
          hits.push({
            id: `corpus:review:${key}`,
            kind: 'reviewNote',
            title: meta?.title ?? key,
            subtitle: `${meta ? `${meta.acc.platform} · ` : ''}复盘笔记`,
            snippet: makeSnippet(combined, pos),
            brand: meta?.acc.brand ?? null,
            platform: meta?.acc.platform ?? null,
            targetTab: 'review',
            accountId: meta?.acc.id ?? null,
            workId: key,
            benchmarkVideoId: null,
            timestampSec: null,
            focusSection: null,
          });
        }

        for (const file of this.workComments.values()) {
          const acc = accountById.get(file.accountId);
          if (brandFilter && acc?.brand !== brandFilter) continue;
          const workTitle =
            workMeta.get(`${file.accountId}:${file.workId}`)?.title ?? file.workId;
          if (file.aiInsight) {
            const insightText = [
              file.aiInsight.praisePoints.join('；'),
              file.aiInsight.painPoints.join('；'),
              file.aiInsight.topicIdeas.join('；'),
              file.aiInsight.nextImprovement,
            ]
              .filter(Boolean)
              .join(' · ');
            const pos = matchPos(insightText);
            if (pos !== -1) {
              hits.push({
                id: `corpus:cinsight:${file.accountId}:${file.workId}`,
                kind: 'commentInsight',
                title: workTitle,
                subtitle: `${file.platform} · 评论区 AI 洞察`,
                snippet: makeSnippet(insightText, pos),
                brand: acc?.brand ?? null,
                platform: file.platform,
                targetTab: 'review',
                accountId: file.accountId,
                workId: `${file.accountId}:${file.workId}`,
                benchmarkVideoId: null,
                timestampSec: null,
                focusSection: 'comments',
              });
            }
          }
          for (const c of (file.comments ?? []).slice(0, 300)) {
            const cText = `${c.author}：${c.text}`;
            const pos = matchPos(cText);
            if (pos !== -1) {
              hits.push({
                id: `corpus:comment:${file.accountId}:${file.workId}:${c.id}`,
                kind: 'comment',
                title: workTitle,
                subtitle: `${file.platform} · 评论（${c.author} · ${c.likes ?? 0} 赞）`,
                snippet: makeSnippet(cText, pos),
                brand: acc?.brand ?? null,
                platform: file.platform,
                targetTab: 'review',
                accountId: file.accountId,
                workId: `${file.accountId}:${file.workId}`,
                benchmarkVideoId: null,
                timestampSec: null,
                focusSection: 'comments',
              });
              break;
            }
          }
        }

        for (const bv of this.benchmarkVideos) {
          const title = bv.title.trim() || bv.author;
          for (const [kind, label, text] of [
            ['benchmarkNote', '对标笔记', bv.notes],
            ['benchmarkTranscript', '对标逐字稿', bv.transcript],
            ['benchmarkAi', '对标 AI 拆解', bv.aiBreakdown],
          ] as const) {
            if (!text) continue;
            const pos = matchPos(text);
            if (pos === -1) continue;
            hits.push({
              id: `corpus:${kind}:${bv.id}`,
              kind,
              title,
              subtitle: `${bv.platform} · ${label}`,
              snippet: makeSnippet(text, pos),
              brand: null,
              platform: bv.platform,
              targetTab: 'benchmarks',
              accountId: null,
              workId: null,
              benchmarkVideoId: bv.id,
              timestampSec: parseNearestTs(text, pos),
              focusSection: null,
            });
          }
        }

        return hits.slice(0, limit);
      }

      case 'create_account': {
        const input = args.input as CreateAccountInput;
        const brand = input.brand.trim();
        const platform = normalizeCanonicalPlatform(input.platform);
        const displayName = input.displayName.trim();
        if (!brand || !platform || !displayName) {
          throw new Error('品牌、平台与显示名称均不能为空。');
        }
        const id = this.nextId('acc');
        const account: AccountDto = {
          id,
          brand,
          platform,
          displayName,
          url: input.url?.trim() ?? '',
          enabled: true,
          notes: input.notes?.trim() ?? '',
          avatarUrl: null,
        };
        this.accounts.push(account);
        if (input.followerBindingId && input.followerBindingId.trim()) {
          this.bindings[id] = {
            id: input.followerBindingId.trim(),
            platform: account.platform,
          };
        }
        this.bumpRevision('create_account');
        return { ...account };
      }
      case 'update_account': {
        const input = args.input as UpdateAccountInput;
        const found = this.requireAccount(input.id);
        if (input.brand != null) {
          const clean = input.brand.trim();
          if (!clean) throw new Error('品牌名称不能为空。');
          found.brand = clean;
        }
        if (input.platform != null) {
          const clean = normalizeCanonicalPlatform(input.platform);
          if (!clean) throw new Error('平台名称不能为空。');
          if (found.platform !== clean) delete this.worksFetchedDays[input.id];
          found.platform = clean;
        }
        if (input.displayName != null) {
          const clean = input.displayName.trim();
          if (!clean) throw new Error('账号显示名称不能为空。');
          found.displayName = clean;
        }
        if (input.url != null) found.url = input.url.trim();
        if (input.notes != null) found.notes = input.notes;
        if (input.enabled != null) found.enabled = input.enabled;
        this.bumpRevision('update_account');
        return { ...found };
      }
      case 'set_account_enabled': {
        const found = this.requireAccount(String(args.id ?? ''));
        found.enabled = Boolean(args.enabled);
        this.bumpRevision('set_account_enabled');
        return { ...found };
      }
      case 'rename_brand': {
        const from = String(args.from ?? '').trim();
        const to = String(args.to ?? '').trim();
        if (!from || !to || from === to) {
          throw new Error('品牌名无效或未变更。');
        }
        const hasSource = this.accounts.some((a) => a.brand === from);
        if (!hasSource) {
          throw new Error('找不到原品牌。');
        }
        const hasConflict = this.accounts.some((a) => a.brand === to);
        if (hasConflict) {
          throw new Error('目标品牌名称已存在。');
        }
        for (const acc of this.accounts) {
          if (acc.brand === from) acc.brand = to;
        }
        this.bumpRevision('rename_brand');
        return this.accounts.map((a) => ({ ...a }));
      }
      case 'delete_account': {
        const id = String(args.id ?? '');
        const idx = this.accounts.findIndex((a) => a.id === id);
        if (idx === -1) throw new Error(`账号不存在: ${id}`);
        const [removed] = this.accounts.splice(idx, 1);
        const binding = this.bindings[id];
        delete this.bindings[id];
        const removedSnapshots = this.snapshots.filter((s) => s.accountId === id);
        this.snapshots = this.snapshots.filter((s) => s.accountId !== id);
        const removedWorks = this.followerWorks[id] ?? [];
        delete this.followerWorks[id];
        const removedWorksFetchedDay = this.worksFetchedDays[id];
        delete this.worksFetchedDays[id];

        const undoId = this.nextId('undo');
        this.lastDeletedTombstone = {
          undoId,
          stateId: this.stateId,
          account: removed,
          binding,
          snapshots: removedSnapshots,
          works: removedWorks,
          worksFetchedDay: removedWorksFetchedDay,
        };
        this.bumpRevision('delete_account');
        return { undoId, displayName: removed.displayName } satisfies DeleteAccountResult;
      }
      case 'undo_delete_account': {
        const tombstone = this.lastDeletedTombstone;
        if (!tombstone) {
          throw new Error('没有可撤销的删除操作。');
        }
        const requestedId = args.undoId ? String(args.undoId) : null;
        if (requestedId && requestedId !== tombstone.undoId) {
          throw new Error('撤销编号已过期或不匹配。');
        }
        if (tombstone.stateId !== this.stateId) {
          throw new Error('工作台已切换或重置，无法撤销删除账号。');
        }
        if (this.accounts.some((a) => a.id === tombstone.account.id)) {
          throw new Error('目标账号 ID 已被占用，无法撤销。');
        }
        this.lastDeletedTombstone = null;
        this.accounts.push(tombstone.account);
        if (tombstone.binding) {
          this.bindings[tombstone.account.id] = tombstone.binding;
        }
        this.snapshots.push(...tombstone.snapshots);
        if (tombstone.works.length > 0) {
          this.followerWorks[tombstone.account.id] = tombstone.works;
        }
        if (tombstone.worksFetchedDay) {
          this.worksFetchedDays[tombstone.account.id] = tombstone.worksFetchedDay;
        }
        this.bumpRevision('undo_delete_account');
        return { restoredAccountId: tombstone.account.id } satisfies UndoDeleteResult;
      }
      case 'bind_account': {
        const input = args.input as BindAccountInput;
        const found = this.accounts.find((a) => a.id === input.id);
        if (!found) throw new Error(`账号不存在: ${input.id}`);
        const remoteId = (input.remoteId ?? '').trim();
        const platform = normalizeCanonicalPlatform(input.platform ?? '');
        if (!remoteId || !platform) {
          throw new Error('绑定平台与远端 ID 不能为空。');
        }
        found.platform = platform;
        this.bindings[input.id] = { id: remoteId, platform };
        delete this.worksFetchedDays[input.id];
        if (input.displayName && input.displayName.trim()) {
          found.displayName = input.displayName.trim();
        }
        if (input.url != null) found.url = input.url.trim();
        this.bumpRevision('bind_account');
        return { ...found };
      }
      case 'unbind_account': {
        const id = String(args.id ?? '');
        const hadBinding = Boolean(this.bindings[id]);
        const hadWorksDay = Object.prototype.hasOwnProperty.call(this.worksFetchedDays, id);
        if (!hadBinding && !hadWorksDay) {
          return false;
        }
        delete this.bindings[id];
        delete this.worksFetchedDays[id];
        this.bumpRevision('unbind_account');
        return hadBinding;
      }

      case 'parse_chinese_number':
        return parseChineseInt(
          String(args.raw ?? ''),
          args.fieldName ? String(args.fieldName) : '数字',
        );
      case 'normalize_civil_date':
        return normalizeDay(String(args.raw ?? ''));
      case 'record_account_snapshot': {
        const input = args.input as RecordSnapshotInput;
        this.requireAccount(input.accountId);
        const date = normalizeDay(input.date);
        const parseOpt = (val: number | null | undefined, raw: string | null | undefined, label: string) =>
          val != null ? val : raw?.trim() ? parseChineseInt(raw, label) : null;
        const followers =
          input.followers != null
            ? input.followers
            : input.followersRaw != null
              ? parseChineseInt(input.followersRaw, '粉丝数')
              : 0;
        if (followers < 0) throw new Error('粉丝数不能为负数');
        const views = parseOpt(input.views, input.viewsRaw, '播放量');
        const likes = parseOpt(input.likes, input.likesRaw, '获赞数');
        const works = parseOpt(input.works, input.worksRaw, '作品数');

        const source = input.source?.trim() || 'manual';
        const capturedAt = input.capturedAt ?? new Date().toISOString();
        const status =
          input.statusOverride ?? (source.startsWith('agent:') ? 'pending' : 'active');

        const existingActive = this.snapshots.find(
          (s) => s.accountId === input.accountId && s.date === date && s.status === 'active',
        );

        if (input.replaceSnapshotId?.trim()) {
          const oldId = input.replaceSnapshotId.trim();
          const oldSnap = this.snapshots.find(
            (s) => s.id === oldId && s.accountId === input.accountId && s.status === 'active',
          );
          if (!oldSnap) {
            throw new Error('要替换的旧快照不存在或不属于当前账号。');
          }
        }

        // statusGuardingZero: non-manual 0-follower overwrite guard
        if (
          status === 'active' &&
          followers === 0 &&
          existingActive &&
          existingActive.followers > 0 &&
          source !== 'manual'
        ) {
          return {
            snapshot: { ...existingActive },
            keptExisting: true,
            conflictPending: false,
          } satisfies RecordSnapshotResultDto;
        }

        const nowIso = new Date().toISOString();
        const snap: AccountSnapshotDto = {
          id: this.nextId('snap'),
          accountId: input.accountId,
          date,
          followers,
          views,
          likes,
          works,
          source,
          capturedAt,
          status,
          submittedBy: source.startsWith('agent:') ? source : 'manual',
          submittedAt: nowIso,
          decidedAt: status === 'active' ? nowIso : '',
          previousValuesNote: '',
        };

        if (status === 'active') {
          this.upsertActiveSnapshot(snap);
          if (input.replaceSnapshotId?.trim() && input.replaceSnapshotId.trim() !== snap.id) {
            const oldId = input.replaceSnapshotId.trim();
            this.snapshots = this.snapshots.filter(
              (s) => !(s.id === oldId && s.accountId === input.accountId),
            );
          }
        } else {
          this.snapshots.push(snap);
        }
        this.bumpRevision('record_account_snapshot');
        return {
          snapshot: { ...snap },
          keptExisting: false,
          conflictPending: snap.status === 'pending',
        } satisfies RecordSnapshotResultDto;
      }
      case 'delete_account_snapshot': {
        const id = String(args.id ?? '');
        const before = this.snapshots.length;
        this.snapshots = this.snapshots.filter((s) => s.id !== id);
        if (this.snapshots.length === before) {
          return false;
        }
        this.bumpRevision('delete_account_snapshot');
        return true;
      }
      case 'list_pending_snapshots': {
        const accountId = args.accountId ? String(args.accountId) : null;
        return this.snapshots
          .filter((s) => s.status === 'pending' && (!accountId || s.accountId === accountId))
          .map(
            (snapshot): PendingSnapshotDto => ({
              snapshot: { ...snapshot },
              newerActiveConflict: this.findNewerActiveConflict(snapshot),
            }),
          );
      }
      case 'approve_pending_snapshot': {
        const snap = this.requirePendingSnapshot(String(args.id ?? ''));
        const force = Boolean(args.force);
        snap.decidedAt = new Date().toISOString();

        const newerActive = !force ? this.findNewerActiveConflict(snap) : null;
        if (newerActive) {
          snap.status = 'rejected';
          const note =
            newerActive.followers === snap.followers
              ? `没有采用：这一天已有同样的数，而且更新（${newerActive.source}）`
              : `没有采用：这一天已有更新的数据（${newerActive.followers}，${newerActive.source}）`;
          snap.previousValuesNote = appendNote(snap.previousValuesNote, note);
          this.bumpRevision('approve_pending_snapshot');
          return { ...snap };
        }

        snap.status = 'active';
        this.upsertActiveSnapshot(snap);
        this.bumpRevision('approve_pending_snapshot');
        return { ...snap };
      }
      case 'reject_pending_snapshot': {
        const snap = this.requirePendingSnapshot(String(args.id ?? ''));
        const reason = args.reason ? String(args.reason).trim() : '';
        snap.status = 'rejected';
        snap.decidedAt = new Date().toISOString();
        if (reason) snap.previousValuesNote = appendNote(snap.previousValuesNote, `rejected: ${reason}`);
        this.bumpRevision('reject_pending_snapshot');
        return { ...snap };
      }
      case 'scan_agent_inbox': {
        const batch = this.queuedInboxBatches.shift();
        if (!batch) {
          return {
            importedCount: 0,
            rejectedFiles: [],
            processedFiles: [],
          } satisfies AgentInboxScanReport;
        }
        const nowIso = new Date().toISOString();
        let importedCount = 0;
        for (const item of batch.items) {
          if (!this.accounts.some((a) => a.id === item.accountId)) {
            continue;
          }
          const date = normalizeDay(item.date);
          this.snapshots.push({
            id: this.nextId('snap'),
            accountId: item.accountId,
            date,
            followers: item.followers,
            views: item.views ?? null,
            likes: item.likes ?? null,
            works: item.works ?? null,
            source: item.source ?? 'agent:inbox',
            capturedAt: item.capturedAt ?? nowIso,
            status: 'pending',
            submittedBy: item.submittedBy ?? 'agent',
            submittedAt: nowIso,
            decidedAt: '',
            previousValuesNote: '',
          });
          importedCount += 1;
        }
        if (importedCount > 0) {
          this.bumpRevision('scan_agent_inbox');
        }
        return {
          importedCount,
          rejectedFiles: batch.rejectedFiles,
          processedFiles: batch.processedFiles,
        } satisfies AgentInboxScanReport;
      }
      case 'save_csv_mapping': {
        const mapping = args.input as AccountCsvMappingDto;
        this.csvMappings = [
          ...this.csvMappings.filter(
            (m) => !(m.name === mapping.name && m.platform === mapping.platform),
          ),
          { ...mapping },
        ];
        this.bumpRevision('save_csv_mapping');
        return { ...mapping };
      }
      case 'preview_csv_import': {
        const input = args.input as PreviewCsvInput;
        const rows = parseDelimitedTable(input.csvText);
        if (rows.length === 0) throw new Error('CSV 表头不能为空。');
        const headers = rows[0];
        if (headers.some((h) => !h.trim())) throw new Error('CSV 表头存在空列名。');
        const headerSet = new Set<string>();
        for (const h of headers) {
          if (headerSet.has(h)) throw new Error(`CSV 表头存在重复列名: ${h}`);
          headerSet.add(h);
        }

        const colNames = [
          input.mapping.dateColumn.trim(),
          input.mapping.followersColumn.trim(),
          input.mapping.viewsColumn?.trim() ?? '',
          input.mapping.likesColumn?.trim() ?? '',
          input.mapping.worksColumn?.trim() ?? '',
        ] as const;
        if (!colNames[0] || !colNames[1]) throw new Error('请先指定日期列与粉丝数列。');
        const chosen = colNames.filter(Boolean);
        if (new Set(chosen).size !== chosen.length) throw new Error('不能把多个字段映射到同一列。');

        const colLabels = ['日期列', '粉丝数列', '播放列', '获赞列', '作品数列'] as const;
        const [dateIdx, followersIdx, viewsIdx, likesIdx, worksIdx] = colNames.map((col, i) => {
          if (!col) return -1;
          const idx = headers.indexOf(col);
          if (idx === -1) throw new Error(`找不到${colLabels[i]}: ${col}`);
          return idx;
        });

        const activeDates = new Set(
          this.snapshots
            .filter((s) => s.accountId === input.accountId && s.status === 'active')
            .map((s) => s.date),
        );
        const validRows: CsvImportPreview['validRows'] = [];
        const invalidRows: CsvImportPreview['invalidRows'] = [];
        const seenDates = new Set<string>();
        const parseCol = (cols: string[], idx: number, label: string) =>
          idx >= 0 && (cols[idx] ?? '').trim() ? parseChineseInt(cols[idx], label) : null;

        for (let i = 1; i < rows.length; i++) {
          const cols = rows[i];
          try {
            const date = normalizeDay(cols[dateIdx] ?? '');
            const followers = parseChineseInt(cols[followersIdx] ?? '', '粉丝数');
            const willOverwrite = seenDates.has(date) || activeDates.has(date);
            seenDates.add(date);
            validRows.push({
              lineNumber: i + 1,
              date,
              followers,
              views: parseCol(cols, viewsIdx, '播放量'),
              likes: parseCol(cols, likesIdx, '获赞数'),
              works: parseCol(cols, worksIdx, '作品数'),
              willOverwrite,
            });
          } catch (err) {
            invalidRows.push({
              lineNumber: i + 1,
              reason: err instanceof Error ? err.message : String(err),
              rawSummary: cols.join(', '),
            });
          }
        }
        const willOverwriteCount = validRows.filter((r) => r.willOverwrite).length;
        return {
          headers,
          validRows,
          invalidRows,
          willInsertCount: validRows.length - willOverwriteCount,
          willOverwriteCount,
        } satisfies CsvImportPreview;
      }
      case 'commit_csv_import': {
        const input = args.input as CommitCsvInput;
        if (!this.accounts.some((a) => a.id === input.accountId)) {
          throw new Error(`账号不存在: ${input.accountId}`);
        }
        const preview = (await this.invoke('preview_csv_import', {
          input: {
            csvText: input.csvText,
            accountId: input.accountId,
            mapping: input.mapping,
          },
        })) as CsvImportPreview;
        if (preview.validRows.length === 0) {
          throw new Error('没有可导入的有效数据行。');
        }
        const nowIso = new Date().toISOString();
        const status = input.statusOverride ?? 'active';
        for (const row of preview.validRows) {
          const snap: AccountSnapshotDto = {
            id: this.nextId('snap'),
            accountId: input.accountId,
            date: row.date,
            followers: row.followers,
            views: row.views,
            likes: row.likes,
            works: row.works,
            source: input.sourceOverride ?? `csv:${input.fileName}`,
            capturedAt: nowIso,
            status,
            submittedBy: 'csv',
            submittedAt: nowIso,
            decidedAt: nowIso,
            previousValuesNote: '',
          };
          if (status === 'active') {
            this.upsertActiveSnapshot(snap);
          } else {
            this.snapshots.push(snap);
          }
        }
        this.bumpRevision('commit_csv_import');
        return { importedCount: preview.validRows.length } satisfies CommitCsvResult;
      }

      case 'save_work_review': {
        const input = args.input as SaveWorkReviewInput;
        const cleanPath =
          input.localVideoPath && input.localVideoPath.trim()
            ? input.localVideoPath.trim()
            : null;
        const shortcomings = input.shortcomings ?? '';
        const improvements = input.improvements ?? '';
        const isEmpty = !cleanPath && !shortcomings.trim() && !improvements.trim();
        const colonIdx = input.workId.indexOf(':');
        const legacyRawId = colonIdx >= 0 ? input.workId.slice(colonIdx + 1) : '';
        const existing = this.workReviews[input.workId];

        if (isEmpty) {
          let changed = false;
          if (existing) {
            delete this.workReviews[input.workId];
            changed = true;
          }
          if (legacyRawId && this.workReviews[legacyRawId]) {
            delete this.workReviews[legacyRawId];
            changed = true;
          }
          if (changed) {
            this.bumpRevision('save_work_review');
          }
          return null;
        }

        if (
          existing &&
          (existing.localVideoPath ?? null) === cleanPath &&
          existing.shortcomings === shortcomings &&
          existing.improvements === improvements
        ) {
          return deepClone(existing);
        }

        const hasShort = Boolean(shortcomings.trim());
        const hasImp = Boolean(improvements.trim());
        const note: WorkReviewNoteDto = {
          localVideoPath: cleanPath,
          shortcomings,
          improvements,
          updatedAt: new Date().toISOString(),
          checklist: {
            step1Compare: 'done',
            step2Watch: cleanPath ? 'done' : 'todo',
            step3Notes: hasShort && hasImp ? 'done' : hasShort || hasImp ? 'partial' : 'todo',
          },
        };
        this.workReviews[input.workId] = note;
        this.bumpRevision('save_work_review');
        return deepClone(note);
      }
      case 'load_work_comments': {
        const key = `${String(args.accountId)}::${String(args.workId)}`;
        const file = this.workComments.get(key) ?? null;
        return {
          file,
          insights: file ? buildLocalInsights(file) : null,
        } satisfies WorkCommentsResultDto;
      }
      case 'save_work_comments': {
        const file = args.file as WorkCommentFile;
        const key = `${file.accountId}::${file.workId}`;
        this.workComments.set(key, file);
        return {
          file,
          insights: buildLocalInsights(file),
        } satisfies WorkCommentsResultDto;
      }
      case 'get_work_growth_history': {
        const accountId = String(args.accountId ?? '');
        const workId = args.workId ? String(args.workId) : null;
        const byWork = this.workGrowthHistory[accountId] ?? {};
        if (workId) {
          return (
            byWork[workId] ? { [workId]: deepClone(byWork[workId]) } : {}
          ) satisfies Record<string, WorkGrowthSampleDto[]>;
        }
        return deepClone(byWork) satisfies Record<string, WorkGrowthSampleDto[]>;
      }

      case 'create_publish_schedule': {
        const input = args.input as CreatePublishScheduleInput;
        const title = (input.title ?? '').trim();
        const brand = (input.brand ?? '').trim();
        const platforms = Array.from(
          new Set((input.platforms ?? []).map(normalizeCanonicalPlatform).filter(Boolean)),
        );
        if (!title) throw new Error('排期标题不能为空。');
        if (!brand) throw new Error('排期品牌不能为空。');
        if (platforms.length === 0) throw new Error('至少选择一个发布平台。');

        const now = new Date().toISOString();
        const cleanClip =
          Array.isArray(input.benchmarkClipRange) &&
          input.benchmarkClipRange.length === 2 &&
          Number.isFinite(input.benchmarkClipRange[0]) &&
          Number.isFinite(input.benchmarkClipRange[1]) &&
          input.benchmarkClipRange[0] >= 0 &&
          input.benchmarkClipRange[1] >= input.benchmarkClipRange[0]
            ? ([input.benchmarkClipRange[0], input.benchmarkClipRange[1]] as [number, number])
            : null;
        const cleanVariants =
          input.platformVariants && typeof input.platformVariants === 'object'
            ? Object.fromEntries(
                Object.entries(input.platformVariants)
                  .map(([k, v]) => [normalizeCanonicalPlatform(k), String(v ?? '').trim()])
                  .filter(([k, v]) => k && v),
              )
            : null;
        const item: PublishScheduleDto = {
          id: this.nextId('sched'),
          title,
          brand,
          platforms,
          scheduledDay: normalizeDay(input.scheduledDay),
          status: normalizeScheduleStatus(input.status),
          notes: input.notes ?? '',
          benchmarkVideoId: input.benchmarkVideoId?.trim() || null,
          linkedWorkId: input.linkedWorkId?.trim() || null,
          originType: input.originType?.trim() || null,
          benchmarkClipRange: cleanClip,
          hookArchetype: input.hookArchetype?.trim() || null,
          platformVariants:
            cleanVariants && Object.keys(cleanVariants).length > 0 ? cleanVariants : null,
          triageState: input.triageState?.trim() || null,
          createdAt: now,
          updatedAt: now,
        };
        this.schedules.push(item);
        this.bumpRevision('create_publish_schedule');
        return deepClone(item);
      }
      case 'update_publish_schedule': {
        const input = args.input as UpdatePublishScheduleInput;
        const item = this.schedules.find((s) => s.id === input.id);
        if (!item) throw new Error(`排期不存在: ${input.id}`);
        if (input.title != null) {
          const clean = input.title.trim();
          if (!clean) throw new Error('排期标题不能为空。');
          item.title = clean;
        }
        if (input.brand != null) {
          const clean = input.brand.trim();
          if (!clean) throw new Error('排期品牌不能为空。');
          item.brand = clean;
        }
        if (input.platforms != null) {
          const plats = Array.from(new Set(input.platforms.map(normalizeCanonicalPlatform).filter(Boolean)));
          if (plats.length === 0) throw new Error('至少选择一个发布平台。');
          item.platforms = plats;
        }
        if (input.scheduledDay != null) item.scheduledDay = normalizeDay(input.scheduledDay);
        if (input.status != null) item.status = normalizeScheduleStatus(input.status);
        if (input.notes != null) item.notes = input.notes;
        if (input.benchmarkVideoId !== undefined) item.benchmarkVideoId = input.benchmarkVideoId?.trim() || null;
        if (input.linkedWorkId !== undefined) item.linkedWorkId = input.linkedWorkId?.trim() || null;
        if (input.originType !== undefined) item.originType = input.originType?.trim() || null;
        if (input.benchmarkClipRange !== undefined) {
          item.benchmarkClipRange =
            Array.isArray(input.benchmarkClipRange) &&
            input.benchmarkClipRange.length === 2 &&
            Number.isFinite(input.benchmarkClipRange[0]) &&
            Number.isFinite(input.benchmarkClipRange[1]) &&
            input.benchmarkClipRange[0] >= 0 &&
            input.benchmarkClipRange[1] >= input.benchmarkClipRange[0]
              ? [input.benchmarkClipRange[0], input.benchmarkClipRange[1]]
              : null;
        }
        if (input.hookArchetype !== undefined) item.hookArchetype = input.hookArchetype?.trim() || null;
        if (input.platformVariants !== undefined) {
          const cleanV =
            input.platformVariants && typeof input.platformVariants === 'object'
              ? Object.fromEntries(
                  Object.entries(input.platformVariants)
                    .map(([k, v]) => [normalizeCanonicalPlatform(k), String(v ?? '').trim()])
                    .filter(([k, v]) => k && v),
                )
              : null;
          item.platformVariants = cleanV && Object.keys(cleanV).length > 0 ? cleanV : null;
        }
        if (input.triageState !== undefined) item.triageState = input.triageState?.trim() || null;
        item.updatedAt = new Date().toISOString();
        this.bumpRevision('update_publish_schedule');
        return deepClone(item);
      }
      case 'prioritize_publish_schedule': {
        const input = args.input as PrioritizePublishScheduleInput;
        const targetDay = String(input.targetDay ?? '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDay)) {
          throw new Error('预计发布日期无效，请使用 YYYY-MM-DD 格式。');
        }
        const now = new Date().toISOString();
        const rollback: PublishScheduleRollbackItem[] = [];
        let createdId: string | null = null;
        let targetItem: PublishScheduleDto | undefined;

        if (input.scheduleId?.trim()) {
          targetItem = this.schedules.find((s) => s.id === input.scheduleId?.trim());
          if (!targetItem) throw new Error('找不到这条待插队的排期记录。');
          rollback.push({
            id: targetItem.id,
            scheduledDay: targetItem.scheduledDay,
            status: targetItem.status,
            triageState: targetItem.triageState ?? null,
          });
          targetItem.scheduledDay = targetDay;
          targetItem.status = '已排期';
          targetItem.triageState = 'scheduled';
          targetItem.updatedAt = now;
        } else if (input.create) {
          const title = (input.create.title ?? '').trim();
          const brand = (input.create.brand ?? '').trim();
          const platforms = Array.from(
            new Set((input.create.platforms ?? []).map(normalizeCanonicalPlatform).filter(Boolean)),
          );
          if (!title || !brand || platforms.length === 0) {
            throw new Error('插队排期标题、品牌与平台不能为空。');
          }
          createdId = this.nextId('sched');
          targetItem = {
            id: createdId,
            title,
            brand,
            platforms,
            scheduledDay: targetDay,
            status: '已排期',
            notes: (input.create.notes ?? '').trim(),
            benchmarkVideoId: input.create.benchmarkVideoId?.trim() || null,
            linkedWorkId: null,
            originType: input.create.originType?.trim() || null,
            benchmarkClipRange: input.create.benchmarkClipRange ?? null,
            hookArchetype: input.create.hookArchetype?.trim() || null,
            platformVariants: input.create.platformVariants ?? null,
            triageState: 'scheduled',
            createdAt: now,
            updatedAt: now,
          };
          this.schedules.push(targetItem);
        } else {
          throw new Error('请指定待插队排期或新建内容。');
        }

        const targetBrand = targetItem.brand.trim();
        const toShift = this.schedules.filter(
          (s) =>
            s.id !== targetItem!.id &&
            s.brand.trim() === targetBrand &&
            s.status === '已排期' &&
            s.triageState !== 'inbox' &&
            s.triageState !== 'evergreen' &&
            s.scheduledDay >= targetDay,
        );
        for (const s of toShift) {
          rollback.push({
            id: s.id,
            scheduledDay: s.scheduledDay,
            status: s.status,
            triageState: s.triageState ?? null,
          });
          const dt = new Date(`${s.scheduledDay}T00:00:00Z`);
          dt.setUTCDate(dt.getUTCDate() + 1);
          s.scheduledDay = dt.toISOString().slice(0, 10);
          s.updatedAt = now;
        }
        this.bumpRevision('prioritize_publish_schedule');
        return {
          prioritized: deepClone(targetItem),
          createdId,
          shiftedCount: toShift.length,
          rollback,
        } satisfies PrioritizePublishScheduleResult;
      }
      case 'restore_publish_schedules_batch': {
        const input = args.input as RestorePublishSchedulesBatchInput;
        const now = new Date().toISOString();
        if (input.deleteId?.trim()) {
          this.schedules = this.schedules.filter((s) => s.id !== input.deleteId?.trim());
        }
        const restored: PublishScheduleDto[] = [];
        for (const rb of input.restore ?? []) {
          const item = this.schedules.find((s) => s.id === rb.id);
          if (!item) continue;
          item.scheduledDay = rb.scheduledDay;
          item.status = rb.status;
          item.triageState = rb.triageState ?? null;
          item.updatedAt = now;
          restored.push(deepClone(item));
        }
        this.bumpRevision('restore_publish_schedules_batch');
        return restored;
      }
      case 'delete_publish_schedule': {
        const id = String(args.id ?? '');
        const before = this.schedules.length;
        this.schedules = this.schedules.filter((s) => s.id !== id);
        if (this.schedules.length === before) {
          return false;
        }
        this.bumpRevision('delete_publish_schedule');
        return true;
      }
      case 'reconcile_publish_schedules':
        return this.buildReconciledSchedules();

      case 'add_benchmark_account': {
        const input = args.input as AddBenchmarkAccountInput;
        const platform = normalizeCanonicalPlatform(input.platform ?? '');
        const binding = (input.binding ?? '').trim();
        const name = (input.name ?? '').trim();
        if (!platform || !binding || !name) {
          throw new Error('平台、博主标识和名称不能为空。');
        }
        if (
          this.benchmarkAccounts.some(
            (b) => normalizeCanonicalPlatform(b.platform) === platform && b.binding === binding,
          )
        ) {
          throw new Error('该对标博主已在列表中。');
        }
        if (this.benchmarkAccounts.length >= 20) {
          throw new Error('对标账号最多 20 个。');
        }
        const item: BenchmarkAccountDto = {
          id: this.nextId('bacc'),
          platform,
          binding,
          name,
          url: input.url?.trim() || null,
          addedAt: new Date().toISOString(),
        };
        this.benchmarkAccounts.push(item);
        this.bumpRevision('add_benchmark_account');
        return deepClone(item);
      }
      case 'remove_benchmark_account': {
        const id = String(args.id ?? '');
        const target = this.benchmarkAccounts.find((b) => b.id === id);
        if (!target) {
          return false;
        }
        this.deletedBenchmarkAccounts = [
          ...this.deletedBenchmarkAccounts.filter((item) => item.account.id !== id),
          {
            stateId: this.stateId,
            account: deepClone(target),
            snapshots: this.benchmarkSnapshots[id]
              ? deepClone(this.benchmarkSnapshots[id])
              : undefined,
            works: this.benchmarkWorks[id] ? deepClone(this.benchmarkWorks[id]) : undefined,
          },
        ].slice(-10);
        this.benchmarkAccounts = this.benchmarkAccounts.filter((b) => b.id !== id);
        delete this.benchmarkSnapshots[id];
        delete this.benchmarkWorks[id];
        this.bumpRevision('remove_benchmark_account');
        return true;
      }
      case 'undo_remove_benchmark_account': {
        if (this.deletedBenchmarkAccounts.length === 0) {
          throw new Error('没有可撤销的对标博主移除操作。');
        }
        const requested = args.accountId ? String(args.accountId) : null;
        const tomb = requested
          ? [...this.deletedBenchmarkAccounts].reverse().find((item) => item.account.id === requested)
          : this.deletedBenchmarkAccounts[this.deletedBenchmarkAccounts.length - 1];
        if (!tomb) {
          throw new Error('撤销目标已过期或不匹配。');
        }
        if (tomb.stateId !== this.stateId) {
          throw new Error('工作区已切换或恢复备份，无法撤销先前的对标博主移除。');
        }
        if (!this.benchmarkAccounts.some((b) => b.id === tomb.account.id)) {
          this.benchmarkAccounts.push(deepClone(tomb.account));
        }
        if (tomb.snapshots) {
          this.benchmarkSnapshots[tomb.account.id] = deepClone(tomb.snapshots);
        }
        if (tomb.works) {
          this.benchmarkWorks[tomb.account.id] = deepClone(tomb.works);
        }
        this.deletedBenchmarkAccounts = this.deletedBenchmarkAccounts.filter(
          (item) => item.account.id !== tomb.account.id,
        );
        this.bumpRevision('undo_remove_benchmark_account');
        return true;
      }
      case 'add_benchmark_video': {
        const input = args.input as AddBenchmarkVideoInput;
        const platform = normalizeCanonicalPlatform(input.platform ?? '');
        const sourceUrl = (input.sourceUrl ?? '').trim();
        const canonicalId = input.canonicalId?.trim() || null;
        if (!platform || !sourceUrl) {
          throw new Error('平台和视频链接不能为空。');
        }
        const existing = this.benchmarkVideos.find(
          (v) =>
            v.sourceUrl === sourceUrl ||
            (canonicalId !== null &&
              normalizeCanonicalPlatform(v.platform) === platform &&
              v.canonicalId === canonicalId),
        );
        if (existing) {
          if ((!existing.title || existing.title === '未命名对标视频') && input.title?.trim()) {
            existing.title = input.title.trim();
          }
          if (!existing.author && input.author?.trim()) {
            existing.author = input.author.trim();
          }
          if (!existing.summaryText && input.summaryText?.trim()) {
            existing.summaryText = input.summaryText.trim();
          }
          if (existing.views == null && input.views != null) existing.views = input.views;
          if (existing.likes == null && input.likes != null) existing.likes = input.likes;
          if (existing.comments == null && input.comments != null) existing.comments = input.comments;
          if (existing.shares == null && input.shares != null) existing.shares = input.shares;
          if (existing.collects == null && input.collects != null) existing.collects = input.collects;
          if (!existing.sourceBenchmarkAccountId && input.sourceBenchmarkAccountId) {
            existing.sourceBenchmarkAccountId = input.sourceBenchmarkAccountId;
          }
          existing.updatedAt = new Date().toISOString();
          this.bumpRevision('add_benchmark_video');
          return deepClone(existing);
        }
        if (this.benchmarkVideos.length >= 200) {
          throw new Error('对标视频最多 200 条。');
        }
        const now = new Date().toISOString();
        const item: BenchmarkVideoDto = {
          id: this.nextId('bvid'),
          platform,
          sourceUrl,
          canonicalId,
          author: input.author?.trim() ?? '',
          title: input.title?.trim() || '未命名对标视频',
          summaryText: input.summaryText?.trim() ?? '',
          publishedAt: null,
          views: input.views ?? null,
          likes: input.likes ?? null,
          comments: input.comments ?? null,
          shares: input.shares ?? null,
          collects: input.collects ?? null,
          durationSeconds: null,
          localVideoFilename: null,
          coverFilename: null,
          playbackUrl: null,
          coverUrl: null,
          fileSizeBytes: null,
          downloadState: 'pending',
          downloadError: null,
          notes: '',
          transcript: '',
          aiBreakdown: '',
          sourceBenchmarkAccountId: input.sourceBenchmarkAccountId ?? null,
          addedAt: now,
          updatedAt: now,
        };
        this.benchmarkVideos.push(item);
        this.bumpRevision('add_benchmark_video');
        return deepClone(item);
      }
      case 'update_benchmark_video': {
        const input = args.input as UpdateBenchmarkVideoInput;
        const item = this.benchmarkVideos.find((v) => v.id === input.id);
        if (!item) throw new Error(`对标视频不存在: ${input.id}`);
        if (input.title != null) item.title = input.title;
        if (input.author != null) item.author = input.author;
        if (input.summaryText != null) item.summaryText = input.summaryText;
        if (input.notes != null) item.notes = input.notes;
        if (input.transcript != null) item.transcript = input.transcript;
        if (input.aiBreakdown != null) item.aiBreakdown = input.aiBreakdown;
        item.updatedAt = new Date().toISOString();
        this.bumpRevision('update_benchmark_video');
        return deepClone(item);
      }
      case 'attach_local_benchmark_video': {
        const videoId = String(args.videoId ?? '');
        const sourcePath = String(args.sourcePath ?? '').trim();
        const item = this.benchmarkVideos.find((v) => v.id === videoId);
        if (!item) throw new Error(`对标视频不存在: ${videoId}`);
        if (!sourcePath) throw new Error('请选择或输入本地视频路径。');
        const extMatch = /\.([a-zA-Z0-9]+)$/.exec(sourcePath);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';
        if (extMatch && !['mp4', 'mov', 'm4v', 'mkv', 'webm'].includes(ext)) {
          throw new Error(`不支持的视频格式 .${ext}，请使用 mp4 / mov / m4v / mkv / webm。`);
        }
        const filename = `${videoId}.${ext}`;
        item.localVideoFilename = filename;
        item.downloadState = 'ready';
        item.downloadError = null;
        item.fileSizeBytes = item.fileSizeBytes ?? 8_500_000;
        item.durationSeconds = item.durationSeconds ?? 75;
        item.playbackUrl = `inchwise-media://localhost/benchmarks/videos/${filename}`;
        item.updatedAt = new Date().toISOString();
        this.bumpRevision('attach_local_benchmark_video');
        return deepClone(item);
      }
      case 'remove_benchmark_video_local_file': {
        const videoId = String(args.videoId ?? '');
        const item = this.benchmarkVideos.find((v) => v.id === videoId);
        if (!item) throw new Error(`对标视频不存在: ${videoId}`);
        item.localVideoFilename = null;
        item.playbackUrl = null;
        item.fileSizeBytes = null;
        item.downloadState = 'pending';
        item.downloadError = null;
        item.updatedAt = new Date().toISOString();
        this.bumpRevision('remove_benchmark_video_local_file');
        return deepClone(item);
      }
      case 'delete_benchmark_video': {
        const videoId = String(args.videoId ?? '');
        const target = this.benchmarkVideos.find((v) => v.id === videoId);
        if (!target) {
          return false;
        }
        const deleteNow = args.deleteLocalFiles !== false;
        if (deleteNow) {
          this.deletedBenchmarkVideos = this.deletedBenchmarkVideos.filter(
            (item) => item.video.id !== videoId,
          );
        } else {
          this.deletedBenchmarkVideos = [
            ...this.deletedBenchmarkVideos.filter((item) => item.video.id !== videoId),
            {
              stateId: this.stateId,
              video: deepClone(target),
            },
          ].slice(-10);
        }
        this.benchmarkVideos = this.benchmarkVideos.filter((v) => v.id !== videoId);
        this.bumpRevision('delete_benchmark_video');
        return true;
      }
      case 'undo_delete_benchmark_video': {
        if (this.deletedBenchmarkVideos.length === 0) {
          throw new Error('没有可撤销的对标视频删除操作。');
        }
        const requested = args.videoId ? String(args.videoId) : null;
        const tomb = requested
          ? [...this.deletedBenchmarkVideos].reverse().find((item) => item.video.id === requested)
          : this.deletedBenchmarkVideos[this.deletedBenchmarkVideos.length - 1];
        if (!tomb) {
          throw new Error('撤销目标已过期或不匹配。');
        }
        if (tomb.stateId !== this.stateId) {
          throw new Error('工作区已切换或恢复备份，无法撤销先前的对标视频删除。');
        }
        const restored = deepClone(tomb.video);
        if (!this.benchmarkVideos.some((v) => v.id === restored.id)) {
          this.benchmarkVideos.push(deepClone(restored));
        }
        this.deletedBenchmarkVideos = this.deletedBenchmarkVideos.filter(
          (item) => item.video.id !== restored.id,
        );
        this.bumpRevision('undo_delete_benchmark_video');
        return restored;
      }
      case 'finalize_benchmark_video_delete': {
        const requested = args.videoId ? String(args.videoId) : null;
        const target = requested
          ? [...this.deletedBenchmarkVideos].reverse().find((item) => item.video.id === requested)
          : this.deletedBenchmarkVideos[this.deletedBenchmarkVideos.length - 1];
        if (!target) {
          return false;
        }
        this.deletedBenchmarkVideos = this.deletedBenchmarkVideos.filter(
          (item) => item.video.id !== target.video.id,
        );
        return true;
      }

      case 'search_gateway_users':
      case 'resolve_gateway_account': {
        const platform = normalizeCanonicalPlatform(String(args.platform ?? ''));
        if (!API_SUPPORTED_PLATFORMS.has(platform)) {
          throw new Error(`${platform || '该平台'} 暂不支持数据网关查询，请使用浏览器助手或手工录入。`);
        }
        this.assertGatewayConfigured();
        const query = String(args.keyword ?? args.input ?? '').trim() || '创作者示例';
        return [
          {
            id: `uid-${platform}-${query.slice(0, 12)}`,
            name: query,
            handle: `@${query.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5]/g, '') || 'creator'}`,
            avatarUrl: null,
            followers: platform === '视频号' ? null : 12800,
            profileUrl: `https://example.com/${encodeURIComponent(platform)}/${encodeURIComponent(query)}`,
          },
        ] satisfies GatewayCandidate[];
      }
      case 'refresh_account_data': {
        const mode = this.parseRefreshMode(args.mode);
        const account = this.requireAccount(String(args.accountId ?? ''));
        const res = this.performAccountRefresh(account, mode);
        this.bumpRevision('refresh_account_data');
        return res;
      }
      case 'refresh_all_accounts': {
        const mode = this.parseRefreshMode(args.mode);
        const eligible = this.accounts.filter((a) => {
          const plat = normalizeCanonicalPlatform(a.platform);
          return a.enabled && Boolean(this.bindings[a.id]) && API_SUPPORTED_PLATFORMS.has(plat);
        });
        const results: RefreshAccountResultDto[] = [];
        const errors: Record<string, string> = {};
        for (const acc of eligible) {
          try {
            results.push(this.performAccountRefresh(acc, mode));
          } catch (err) {
            errors[acc.id] = err instanceof Error ? err.message : String(err);
          }
        }
        if (results.length > 0) this.bumpRevision('refresh_all_accounts');
        return { updatedCount: results.length, results, errors } satisfies RefreshAllAccountsResultDto;
      }
      case 'refresh_benchmarks': {
        this.assertGatewayConfigured();
        const idsArg = Array.isArray(args.benchmarkIds)
          ? (args.benchmarkIds as string[])
          : null;
        const targets = idsArg
          ? this.benchmarkAccounts.filter((b) => idsArg.includes(b.id))
          : [...this.benchmarkAccounts];
        const today = todayLocalDay();
        const weekAgo = addDaysToDay(today, -7);
        const nowIso = new Date().toISOString();
        const total = targets.length;
        let updatedCount = 0;

        targets.forEach((acc, index) => {
          this.emit(TAURI_EVENTS.REFRESH_PROGRESS, {
            accountId: acc.id,
            stage: 'benchmark',
            message: `正在同步对标博主 ${acc.name}…`,
            done: index + 1,
            total,
          });
          const existingSnaps = this.benchmarkSnapshots[acc.id] ?? [];
          const latestFollowers =
            existingSnaps.length > 0
              ? existingSnaps[existingSnaps.length - 1].followers + 860
              : 48200;
          const nextSnaps = [...existingSnaps];
          if (!nextSnaps.some((s) => s.day <= weekAgo)) {
            nextSnaps.unshift({
              day: weekAgo,
              followers: Math.max(0, latestFollowers - 3200),
              at: `${weekAgo}T09:00:00Z`,
            });
          }
          const todayIdx = nextSnaps.findIndex((s) => s.day === today);
          const todaySnap: BenchmarkSnapshotDto = {
            day: today,
            followers: latestFollowers,
            at: nowIso,
          };
          if (todayIdx !== -1) {
            nextSnaps[todayIdx] = todaySnap;
          } else {
            nextSnaps.push(todaySnap);
          }
          nextSnaps.sort((a, b) => a.day.localeCompare(b.day));
          this.benchmarkSnapshots[acc.id] = nextSnaps;

          const existingCache = this.benchmarkWorks[acc.id];
          if (!existingCache || existingCache.works.length === 0) {
            const plat = normalizeCanonicalPlatform(acc.platform);
            const hideViews = NO_PUBLIC_VIEWS_PLATFORMS.has(plat);
            this.benchmarkWorks[acc.id] = {
              fetchedAt: nowIso,
              works: [1, 2, 3].map((n) => ({
                id: `${acc.id}-w-${n}`,
                title: `${acc.name} 高互动代表作 #${n}`,
                url: `https://example.com/${acc.id}/work/${n}`,
                publishedAt: `${addDaysToDay(today, -n * 2)}T10:00:00Z`,
                fetchedAt: nowIso,
                views: hideViews ? null : 42000 + n * 15000,
                likes: 1800 + n * 420,
                comments: 140 + n * 35,
                shares: 88 + n * 20,
                collects: 360 + n * 90,
                previousValues: null,
                pageIndex: 0,
                coverUrl: null,
              })),
            };
          } else {
            existingCache.fetchedAt = nowIso;
          }
          updatedCount += 1;
        });

        this.bumpRevision('refresh_benchmarks');
        return {
          updatedCount,
          errors: {},
        } satisfies RefreshBenchmarksResultDto;
      }
      case 'test_gateway_connection': {
        const source = (args.source as GatewaySource | undefined) ?? 'monid';
        const temporaryApiKey =
          typeof args.temporaryApiKey === 'string' ? args.temporaryApiKey.trim() : '';
        const effectiveKey = temporaryApiKey || (source === 'monid' ? this.monidKey : this.tikhubKey) || '';
        if (!effectiveKey) {
          throw new Error(source === 'monid' ? '未配置 Monid API Key' : '未配置 TikHub API Key');
        }
        return this.buildMockConnectivity(
          source,
          source === 'monid'
            ? 'Monid 连通正常（当前余额 $12.50）'
            : 'TikHub 连通正常（本月已用 42 / 5000 次）',
        );
      }
      case 'get_monid_wallet_balance': {
        if (!this.monidKey) throw new Error('请先在服务设置中配置 Monid API 密钥。');
        return this.buildMockConnectivity('monid', '余额 $12.50');
      }
      case 'get_tikhub_monthly_usage':
        return this.defaultTikHubUsage();
      case 'get_gateway_connectivity':
        return {
          dataSource: this.dataSource,
          monid: this.monidKey ? this.buildMockConnectivity('monid', '余额 $12.50') : null,
          tikhub: this.tikhubKey ? this.buildMockConnectivity('tikHub', 'TikHub 连通正常') : null,
          tikhubUsage: this.defaultTikHubUsage(),
        } satisfies GatewayConnectivityDto;

      case 'get_credential_status':
        return this.buildCredentialsStatus();
      case 'save_credentials': {
        const input = args.input as SaveCredentialsInput;
        const applySecret = (u: SecretFieldUpdate | null | undefined, cur: string | null) =>
          !u || u.action === 'unchanged' ? cur : u.action === 'remove' ? null : u.value.trim();
        const applyText = (u: TextFieldUpdate | null | undefined, cur: string, fb: string) =>
          !u || u.action === 'unchanged' ? cur : u.action === 'resetDefault' ? fb : u.value.trim();
        const changed = (u: SecretFieldUpdate | null | undefined) =>
          u?.action === 'set' || u?.action === 'remove';
        this.monidKey = applySecret(input.monidApiKey, this.monidKey);
        this.tikhubKey = applySecret(input.tikhubApiKey, this.tikhubKey);
        this.aiKey = applySecret(input.aiApiKey, this.aiKey);
        this.feishuWebhook = applySecret(input.feishuWebhook, this.feishuWebhook);
        if (changed(input.monidApiKey)) this.monidSourceOverride = null;
        if (changed(input.tikhubApiKey)) this.tikhubSourceOverride = null;
        if (changed(input.aiApiKey)) this.aiSourceOverride = null;
        this.aiBaseUrl = applyText(input.aiBaseUrl, this.aiBaseUrl, 'https://api.deepseek.com');
        this.aiModel = applyText(input.aiModel, this.aiModel, 'deepseek-flash');
        if (input.dataSource) this.dataSource = input.dataSource;
        return this.buildCredentialsStatus();
      }
      case 'send_feishu_notification': {
        if (!this.feishuWebhook) {
          throw new Error('请先在「设置 → 团队飞书机器人通知」填写并保存 Webhook 地址。');
        }
        const input = (args.input ?? {}) as { title?: string; body?: string };
        if (!String(input.title ?? '').trim() && !String(input.body ?? '').trim()) {
          throw new Error('通知标题和正文不能同时为空。');
        }
        return {
          sent: true,
          message: '已发送飞书交互战报卡片',
        };
      }
      case 'migrate_keychain_credentials': {
        const migratedProviders: CredentialProvider[] = [];
        for (const [keyField, srcField, provider] of [
          ['monidKey', 'monidSourceOverride', 'monid'],
          ['tikhubKey', 'tikhubSourceOverride', 'tikHub'],
          ['aiKey', 'aiSourceOverride', 'deepSeek'],
        ] as const) {
          if (this[keyField] && this[srcField] === 'keychain') {
            this[srcField] = 'localFile';
            migratedProviders.push(provider);
          }
        }
        this.usesKeychainOverride = false;
        return { migratedProviders, status: this.buildCredentialsStatus() } satisfies MigrateKeychainResult;
      }
      case 'test_ai_connection': {
        const input = (args.input as TestAiConnectionInput | null | undefined) ?? {};
        const key = input.apiKey?.trim() || this.aiKey || '';
        if (!key) {
          throw new Error('未配置 AI API Key');
        }
        const model = input.model?.trim() || this.aiModel || 'deepseek-flash';
        return {
          ok: true,
          message: `连接正常（当前模型 ${model}）`,
        } satisfies TestAiConnectionResult;
      }

      case 'analyze_work_comments_local': {
        const key = `${String(args.accountId)}::${String(args.workId)}`;
        const file = this.workComments.get(key);
        return file ? buildLocalInsights(file) : null;
      }
      case 'get_brand_comment_insights': {
        const brandFilter =
          typeof args.brand === 'string' && args.brand.trim() ? args.brand.trim() : null;
        const allowedAccountIds = new Set(
          this.accounts
            .filter((a) => !brandFilter || a.brand.trim() === brandFilter)
            .map((a) => a.id),
        );
        const mergedComments: WorkCommentFile['comments'] = [];
        let matchingWorks = 0;
        for (const file of this.workComments.values()) {
          if (!allowedAccountIds.has(file.accountId)) continue;
          const items = file.comments ?? [];
          if (items.length === 0) continue;
          matchingWorks += 1;
          mergedComments.push(...items);
        }
        if (matchingWorks === 0 || mergedComments.length === 0) {
          return null satisfies BrandCommentInsightsDto | null;
        }
        return {
          insights: buildLocalInsights({
            platform: '',
            accountId: '',
            workId: '',
            fetchedAt: new Date().toISOString(),
            comments: mergedComments,
          }),
          works: matchingWorks,
        } satisfies BrandCommentInsightsDto;
      }
      case 'summarize_work_comments_ai': {
        if (!this.aiKey) {
          throw new Error('请先在设置中配置 AI API 密钥。');
        }
        const key = `${String(args.accountId ?? '')}::${String(args.workId ?? '')}`;
        const file = this.workComments.get(key);
        if (!file || !(file.comments?.length)) {
          throw new Error('暂无已拉取的评论数据。');
        }
        const insight: AiCommentInsight = {
          praisePoints: ['结构清晰', '案例具体好落地'],
          painPoints: ['开头略慢', '字幕偏小'],
          topicIdeas: ['续集实战对比', '常见踩坑清单'],
          nextImprovement: '前 3 秒直接抛出核心结论，并用对照案例收尾',
          analyzedCommentCount: file.comments.length,
          generatedAt: new Date().toISOString(),
        };
        this.workComments.set(key, {
          ...file,
          aiInsight: insight,
        });
        return insight;
      }
      case 'transcribe_benchmark_video': {
        const videoId = String(args.videoId ?? '');
        const item = this.benchmarkVideos.find((v) => v.id === videoId);
        if (!item) throw new Error(`对标视频不存在: ${videoId}`);
        if (
          this.benchmarkTranscribeRequireLocal &&
          !item.localVideoFilename &&
          !item.playbackUrl
        ) {
          throw new Error('请先下载或导入本地视频。');
        }
        if (!this.aiKey) {
          throw new Error('请先在设置中配置 AI API 密钥。');
        }
        if (this.benchmarkTranscribeMode === 'fail') {
          throw new Error('转写失败：模拟 ASR 接口异常');
        }
        if (this.benchmarkTranscribeMode === 'pending') {
          this.emit(TAURI_EVENTS.TRANSCRIBE_PROGRESS, { videoId, done: 1, total: 2 });
          return await new Promise<string>((resolve, reject) => {
            this.activeBenchmarkTranscribes.set(videoId, { resolve, reject });
          });
        }
        const transcript =
          '[00:00] 为什么大多数人拍短视频前 3 秒就划走了？\n[00:18] 今天用三个真实案例拆解高完播的秘密。';
        this.emit(TAURI_EVENTS.TRANSCRIBE_PROGRESS, { videoId, done: 1, total: 2 });
        this.emit(TAURI_EVENTS.TRANSCRIBE_PROGRESS, { videoId, done: 2, total: 2 });
        item.transcript = transcript;
        item.updatedAt = new Date().toISOString();
        this.bumpRevision('transcribe_benchmark_video');
        return transcript;
      }
      case 'cancel_benchmark_transcribe': {
        const videoId = String(args.videoId ?? '');
        const pending = this.activeBenchmarkTranscribes.get(videoId);
        if (!pending) return false;
        this.activeBenchmarkTranscribes.delete(videoId);
        pending.reject(new Error('已取消'));
        return true;
      }
      case 'analyze_benchmark_structure': {
        const videoId = String(args.videoId ?? '');
        const item = this.benchmarkVideos.find((v) => v.id === videoId);
        if (!item) throw new Error(`对标视频不存在: ${videoId}`);
        if (!this.aiKey) {
          throw new Error('请先在设置中配置 AI API 密钥。');
        }
        if (!item.transcript.trim() && !item.summaryText.trim() && !item.title.trim()) {
          throw new Error('请先补充视频标题、简介或口播逐字稿。');
        }
        const breakdown = [
          '1. 前 3 秒钩子与留人机制：用反常识提问切入痛点，在前 3 秒给出收益承诺。',
          '2. 内容结构与节奏脉络：问题引入（00:00-00:15）→ 案例拆解（00:15-00:50）→ 方法复盘。',
          '3. 情绪转折与表达亮点：对比句式制造落差，配合实拍特写放大直观感。',
          '4. 互动引导与转化设计：结尾抛出二选一问题引导评论区讨论。',
          '5. 可迁移借鉴清单：\n- 开头直切具体场景\n- 每 15 秒补一次视觉变化\n- 结尾留具体行动指令',
        ].join('\n\n');
        item.aiBreakdown = breakdown;
        item.updatedAt = new Date().toISOString();
        this.bumpRevision('analyze_benchmark_structure');
        return breakdown;
      }

      case 'ensure_cached_image': {
        const folder = String(args.folder ?? '');
        if (!VALID_IMAGE_FOLDERS.has(folder)) {
          throw new Error(`不支持的图片缓存目录: ${folder}`);
        }
        const key = String(args.key ?? '').trim();
        if (!key) {
          throw new Error('图片缓存 key 不能为空');
        }
        const relativePath = `${folder}/${key}.jpg`;
        return {
          relativePath,
          playbackUrl: `inchwise-media://localhost/${relativePath}`,
        } satisfies CachedImageDto;
      }
      case 'parse_benchmark_video_link':
        return parseMockBenchmarkVideoLink(String(args.input ?? ''));
      case 'download_benchmark_video': {
        const videoId = String(args.videoId ?? '');
        const found = this.requireBenchmarkVideo(videoId);
        if (this.activeBenchmarkDownloads.has(videoId)) {
          throw new Error('该视频正在下载中，请稍候。');
        }
        if (this.benchmarkDownloadMode === 'fail') {
          found.downloadState = 'failed';
          found.downloadError = this.benchmarkDownloadFailMsg;
          this.emitDownloadProgress(videoId, 'failed', '下载失败', null, this.benchmarkDownloadFailMsg);
          this.bumpRevision('download_benchmark_video');
          throw new Error(this.benchmarkDownloadFailMsg);
        }
        if (this.benchmarkDownloadMode === 'pending') {
          found.downloadState = 'downloading';
          found.downloadError = null;
          this.emitDownloadProgress(videoId, 'downloading', '正在下载视频流…', 0.35);
          return await new Promise<BenchmarkVideoDto>((resolve, reject) => {
            this.activeBenchmarkDownloads.set(videoId, { resolve, reject });
          });
        }
        this.emitDownloadProgress(videoId, 'downloading', '正在下载视频…', 0.4);
        this.finalizeBenchmarkDownload(found);
        this.bumpRevision('download_benchmark_video');
        return deepClone(found);
      }
      case 'cancel_benchmark_download': {
        const videoId = String(args.videoId ?? '');
        const pending = this.activeBenchmarkDownloads.get(videoId);
        if (!pending) return false;
        this.activeBenchmarkDownloads.delete(videoId);
        const found = this.benchmarkVideos.find((v) => v.id === videoId);
        if (found) {
          found.downloadState = found.localVideoFilename ? 'ready' : 'pending';
          found.downloadError = null;
        }
        this.emitDownloadProgress(videoId, found?.downloadState ?? 'pending', '已取消');
        this.bumpRevision('cancel_benchmark_download');
        pending.reject(new Error('已取消'));
        return true;
      }
      case 'get_media_playback_url':
        return `inchwise-media://localhost/${String(args.relativePath ?? '').replace(/^\/+/, '')}`;
      case 'export_png_to_downloads': {
        const fileName = String(args.fileName ?? 'inchwise-card.png').trim() || 'inchwise-card.png';
        const pngBase64 = String(args.pngBase64 ?? '').trim();
        if (!pngBase64) {
          throw new Error('PNG 图像内容为空，无法导出。');
        }
        return `/Downloads/${fileName.endsWith('.png') ? fileName : `${fileName}.png`}`;
      }

      case 'get_scheduler_status':
        return { ...this.schedulerStatus };
      case 'update_scheduler_settings': {
        const settings = args.settings as DailyRefreshSettings;
        const minuteOfDay =
          Number.isFinite(settings.minuteOfDay) &&
          settings.minuteOfDay >= 0 &&
          settings.minuteOfDay < 1440
            ? Math.round(settings.minuteOfDay)
            : 540;
        const timeText = formatMinuteOfDay(minuteOfDay);
        this.schedulerStatus = {
          ...this.schedulerStatus,
          enabled: settings.enabled,
          minuteOfDay,
          timeText,
          includeWorks: settings.includeWorks,
          includeBenchmarks: settings.includeBenchmarks,
          scheduleHint: settings.enabled
            ? `每日 ${timeText} 自动刷新（预览模式）`
            : '已关闭每日自动刷新',
        };
        this.emit(TAURI_EVENTS.SCHEDULER_STATUS, { ...this.schedulerStatus });
        return { ...this.schedulerStatus };
      }
      case 'trigger_daily_refresh': {
        const record: DailyRefreshRecord = {
          day: todayLocalDay(),
          attempts: 1,
          lastAttempt: new Date().toISOString(),
          followersDone: true,
          worksDone: this.schedulerStatus.includeWorks,
          benchmarksDone: this.schedulerStatus.includeBenchmarks,
          failed: false,
          note: '预览模式手动触发完成',
        };
        this.schedulerStatus = { ...this.schedulerStatus, todayRecord: record };
        this.emit(TAURI_EVENTS.SCHEDULER_STATUS, { ...this.schedulerStatus });
        this.bumpRevision('trigger_daily_refresh');
        return record;
      }

      case 'check_local_environment':
        return deepClone(this.localEnvironmentOverride ?? buildDefaultEnvReport());

      case 'set_tray_visible': {
        const visible = Boolean(args.visible);
        this.trayVisible = visible;
        if (!visible) {
          this.trayCardVisible = false;
        }
        this.trayInvocations.setTrayVisibleHistory.push(visible);
        return this.trayVisible;
      }
      case 'show_main_window':
        this.trayCardVisible = false;
        this.trayInvocations.showMainWindowCount += 1;
        return null;
      case 'open_account_from_tray': {
        const payload = {
          brand: typeof args.brand === 'string' ? args.brand : null,
          platform: typeof args.platform === 'string' ? args.platform : null,
          accountId: typeof args.accountId === 'string' ? args.accountId : null,
        };
        this.trayCardVisible = false;
        this.trayInvocations.openAccountFromTrayHistory.push(payload);
        this.emit(TAURI_EVENTS.TRAY_NAVIGATE_ACCOUNT, payload);
        return null;
      }
      case 'open_tab_from_tray': {
        const payload = {
          tab: String(args.tab ?? '').trim(),
          brand: typeof args.brand === 'string' ? args.brand : null,
          day: typeof args.day === 'string' ? args.day : null,
        };
        if (!payload.tab) {
          throw new Error('target tab cannot be empty');
        }
        this.trayCardVisible = false;
        this.trayInvocations.openTabFromTrayHistory.push(payload);
        this.emit(TAURI_EVENTS.TRAY_NAVIGATE, payload);
        return null;
      }
      case 'hide_tray_card':
        this.trayCardVisible = false;
        this.trayInvocations.hideTrayCardCount += 1;
        return null;

      default:
        throw new Error(`Unknown command: ${cmd}`);
    }
  }
}

let defaultMockBridge: InMemoryDesktopBridge | null = null;

export function getDefaultMockBridge(): InMemoryDesktopBridge {
  if (!defaultMockBridge) {
    defaultMockBridge = new InMemoryDesktopBridge();
  }
  return defaultMockBridge;
}

export function resetDefaultMockBridge(): InMemoryDesktopBridge {
  defaultMockBridge = new InMemoryDesktopBridge();
  return defaultMockBridge;
}
