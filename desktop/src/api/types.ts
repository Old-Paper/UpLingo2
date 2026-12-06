// Complete Typed IPC Contract for Inchwise 1.0 (70 Tauri Commands + 5 Tauri Events)

export type CredentialProvider = 'monid' | 'tikHub' | 'deepSeek' | 'feishuWebhook';

export type CredentialSource =
  | 'environment'
  | 'localFile'
  | 'keychain'
  | 'unconfigured'
  | 'keychainUnreadable'
  | 'isolated';

export type DataSourcePreference = 'auto' | 'monid' | 'tikHub';

export type GatewaySource = 'monid' | 'tikHub';

export type PlatformEnum =
  | 'bilibili'
  | 'xiaohongshu'
  | 'douyin'
  | 'weChatChannels'
  | 'youTube'
  | 'tikTok'
  | 'x'
  | 'instagram';

export type CanonicalPlatformName =
  | 'B站'
  | '小红书'
  | '抖音'
  | '视频号'
  | 'YouTube'
  | 'X'
  | 'Instagram'
  | 'TikTok';

export type SecretFieldUpdate =
  | { action: 'unchanged' }
  | { action: 'set'; value: string }
  | { action: 'remove' };

export type TextFieldUpdate =
  | { action: 'unchanged' }
  | { action: 'set'; value: string }
  | { action: 'resetDefault' };

export type ToolAvailability = 'ready' | 'outdated' | 'missing';

export type ReviewStepStatus = 'todo' | 'partial' | 'done';

export type ImageCacheFolder = 'avatars' | 'workCovers' | 'work_covers' | 'covers/works';

// ── 1. Workspace & App Info ─────────────────────────────────────────

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
  rootDir: string;
  isIsolatedRoot: boolean;
  stateSchemaVersion: number;
}

export interface WorkspaceStartupStatus {
  ready: boolean;
  startupError: string | null;
}

export interface SafeDataDirDto {
  rootDir: string;
  backupsDir: string;
  isIsolatedRoot: boolean;
}

export interface BackupInfo {
  fileName: string;
  sizeBytes: number;
}

export interface RestoreBackupResult {
  message: string;
  snapshot: WorkspaceSnapshotDto;
}

// ── 2. Accounts, Bindings, Snapshots & CSV ──────────────────────────

export interface AccountDto {
  id: string;
  brand: string;
  platform: string;
  displayName: string;
  url: string;
  enabled: boolean;
  notes: string;
  avatarUrl: string | null;
}

export interface CreateAccountInput {
  brand: string;
  platform: string;
  displayName: string;
  url?: string | null;
  notes?: string | null;
  followerBindingId?: string | null;
}

export interface UpdateAccountInput {
  id: string;
  brand?: string | null;
  platform?: string | null;
  displayName?: string | null;
  url?: string | null;
  notes?: string | null;
  enabled?: boolean | null;
}

export interface DeleteAccountResult {
  undoId: string;
  displayName: string;
}

export interface UndoDeleteResult {
  restoredAccountId: string;
}

export interface BindAccountInput {
  id: string;
  platform: string;
  remoteId: string;
  displayName?: string | null;
  url?: string | null;
}

export interface PlatformBindingDto {
  id: string;
  platform: string;
}

export interface AccountSnapshotDto {
  id: string;
  accountId: string;
  date: string;
  followers: number;
  views: number | null;
  likes: number | null;
  works: number | null;
  source: string;
  capturedAt: string;
  status: 'active' | 'pending' | 'rejected' | string;
  submittedBy: string;
  submittedAt: string;
  decidedAt: string;
  previousValuesNote: string;
}

export interface RecordSnapshotInput {
  accountId: string;
  date: string;
  followers?: number | null;
  followersRaw?: string | null;
  views?: number | null;
  viewsRaw?: string | null;
  likes?: number | null;
  likesRaw?: string | null;
  works?: number | null;
  worksRaw?: string | null;
  source?: string | null;
  capturedAt?: string | null;
  statusOverride?: string | null;
  replaceSnapshotId?: string | null;
}

export interface RecordSnapshotResultDto {
  snapshot: AccountSnapshotDto | null;
  keptExisting: boolean;
  conflictPending: boolean;
}

export interface PendingSnapshotDto {
  snapshot: AccountSnapshotDto;
  newerActiveConflict: AccountSnapshotDto | null;
}

export interface AgentInboxScanReport {
  importedCount: number;
  rejectedFiles: string[];
  processedFiles: string[];
}

export interface AccountCsvMappingDto {
  name: string;
  platform: string;
  dateColumn: string;
  followersColumn: string;
  viewsColumn?: string;
  likesColumn?: string;
  worksColumn?: string;
}

export interface PreviewCsvInput {
  csvText: string;
  accountId: string;
  mapping: AccountCsvMappingDto;
}

export interface CommitCsvInput {
  csvText: string;
  accountId: string;
  mapping: AccountCsvMappingDto;
  fileName: string;
  sourceOverride?: string | null;
  statusOverride?: string | null;
}

export interface CsvPreviewRow {
  lineNumber: number;
  date: string;
  followers: number;
  views: number | null;
  likes: number | null;
  works: number | null;
  willOverwrite: boolean;
}

export interface CsvInvalidRow {
  lineNumber: number;
  reason: string;
  rawSummary: string;
}

export interface CsvImportPreview {
  headers: string[];
  validRows: CsvPreviewRow[];
  invalidRows: CsvInvalidRow[];
  willInsertCount: number;
  willOverwriteCount: number;
}

export interface CommitCsvResult {
  importedCount: number;
}

// ── 3. Works, Growth, Review, Schedules & Benchmarks ────────────────

export interface FollowerWorkDto {
  id: string;
  title: string;
  url: string | null;
  publishedAt: string | null;
  fetchedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  collects: number | null;
  previousValues: Record<string, number> | null;
  pageIndex: number | null;
  coverUrl: string | null;
}

export interface WorksListStateDto {
  binding: string;
  seen: string[];
  seenCountHint: number | null;
  complete: boolean;
  resume: Record<string, string> | null;
  retryAfter: string | null;
}

export interface WorkGrowthSampleDto {
  at: string;
  values: Record<string, number>;
}

export interface WorkReviewChecklist {
  step1Compare: ReviewStepStatus;
  step2Watch: ReviewStepStatus;
  step3Notes: ReviewStepStatus;
}

export interface WorkReviewNoteDto {
  localVideoPath: string | null;
  shortcomings: string;
  improvements: string;
  updatedAt: string | null;
  checklist: WorkReviewChecklist;
}

export interface SaveWorkReviewInput {
  workId: string;
  localVideoPath?: string | null;
  shortcomings: string;
  improvements: string;
}

export type ScheduleOriginType = 'benchmarkClip' | 'commentQuestion' | 'manual';
export type ScheduleTriageState = 'inbox' | 'scheduled' | 'evergreen';

export interface PublishScheduleDto {
  id: string;
  title: string;
  brand: string;
  platforms: string[];
  scheduledDay: string;
  status: 'planned' | 'published' | 'skipped' | string;
  notes: string;
  benchmarkVideoId: string | null;
  linkedWorkId: string | null;
  originType?: ScheduleOriginType | string | null;
  benchmarkClipRange?: [number, number] | null;
  hookArchetype?: string | null;
  platformVariants?: Record<string, string> | null;
  triageState?: ScheduleTriageState | string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePublishScheduleInput {
  title: string;
  brand: string;
  platforms: string[];
  scheduledDay: string;
  status?: string | null;
  notes?: string | null;
  benchmarkVideoId?: string | null;
  linkedWorkId?: string | null;
  originType?: string | null;
  benchmarkClipRange?: [number, number] | null;
  hookArchetype?: string | null;
  platformVariants?: Record<string, string> | null;
  triageState?: string | null;
}

export interface UpdatePublishScheduleInput {
  id: string;
  title?: string | null;
  brand?: string | null;
  platforms?: string[] | null;
  scheduledDay?: string | null;
  status?: string | null;
  notes?: string | null;
  benchmarkVideoId?: string | null;
  linkedWorkId?: string | null;
  originType?: string | null;
  benchmarkClipRange?: [number, number] | null;
  hookArchetype?: string | null;
  platformVariants?: Record<string, string> | null;
  triageState?: string | null;
}

export interface PublishScheduleRollbackItem {
  id: string;
  scheduledDay: string;
  status: string;
  triageState?: string | null;
}

export interface PrioritizePublishScheduleInput {
  scheduleId?: string | null;
  targetDay: string;
  create?: CreatePublishScheduleInput | null;
}

export interface PrioritizePublishScheduleResult {
  prioritized: PublishScheduleDto;
  createdId: string | null;
  shiftedCount: number;
  rollback: PublishScheduleRollbackItem[];
}

export interface RestorePublishSchedulesBatchInput {
  deleteId?: string | null;
  restore: PublishScheduleRollbackItem[];
}

export interface PublishedWorkView {
  id: string;
  workId: string;
  accountId: string;
  brand: string;
  platform: string;
  title: string;
  url: string | null;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  collects: number | null;
}

export interface CalendarScheduleEntry {
  day: string;
  accountId: string | null;
  brand: string;
  platform: string;
  title: string;
  state: string;
  scheduleId: string;
}

export interface ReconciledSchedulesResult {
  reconciled: Record<string, Record<string, PublishedWorkView>>;
  calendarEntries: CalendarScheduleEntry[];
}

export interface BenchmarkAccountDto {
  id: string;
  platform: string;
  binding: string;
  name: string;
  url: string | null;
  addedAt: string;
}

export interface AddBenchmarkAccountInput {
  platform: string;
  binding: string;
  name: string;
  url?: string | null;
}

export interface BenchmarkSnapshotDto {
  day: string;
  followers: number;
  at: string | null;
}

export interface BenchmarkWorksCacheDto {
  fetchedAt: string | null;
  works: FollowerWorkDto[];
}

export interface BenchmarkVideoDto {
  id: string;
  platform: string;
  sourceUrl: string;
  canonicalId: string | null;
  author: string;
  title: string;
  summaryText: string;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  collects: number | null;
  durationSeconds: number | null;
  localVideoFilename: string | null;
  coverFilename: string | null;
  playbackUrl: string | null;
  coverUrl: string | null;
  fileSizeBytes: number | null;
  downloadState: 'pending' | 'downloading' | 'ready' | 'failed' | string;
  downloadError: string | null;
  notes: string;
  transcript: string;
  aiBreakdown: string;
  sourceBenchmarkAccountId: string | null;
  addedAt: string;
  updatedAt: string;
}

export interface AddBenchmarkVideoInput {
  platform: string;
  sourceUrl: string;
  canonicalId?: string | null;
  author?: string | null;
  title?: string | null;
  summaryText?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  collects?: number | null;
  sourceBenchmarkAccountId?: string | null;
}

export interface UpdateBenchmarkVideoInput {
  id: string;
  title?: string | null;
  author?: string | null;
  summaryText?: string | null;
  notes?: string | null;
  transcript?: string | null;
  aiBreakdown?: string | null;
}

// ── 4. Gateway, Credentials, AI, Media, Scheduler & Environment ─────

export interface GatewayCandidate {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string | null;
  followers: number | null;
  profileUrl: string | null;
}

export interface ConnectivityStatus {
  source: GatewaySource;
  ok: boolean;
  balanceUsd: number | null;
  heldUsd: number | null;
  freeCreditUsd: number | null;
  currency: string;
  accountLabel: string | null;
  topupUrl: string | null;
  monthlyQuotaUsed: number | null;
  monthlyQuotaLimit: number | null;
  summary: string;
}

export interface TikHubBudgetUsageDto {
  used: number;
  limit: number;
  estimatedUsd: number;
  budgetText: string;
}

export interface GatewayConnectivityDto {
  dataSource: DataSourcePreference;
  monid: ConnectivityStatus | null;
  tikhub: ConnectivityStatus | null;
  tikhubUsage: TikHubBudgetUsageDto | null;
}

export type RefreshMode = 'smart' | 'followersOnly' | 'forceWithWorks';

export interface RefreshAccountResultDto {
  accountId: string;
  followers: number | null;
  worksKept: number;
  warning: string | null;
  source: GatewaySource | null;
  worksFetched?: boolean;
  skippedWorksToday?: boolean;
}

export interface RefreshAllAccountsResultDto {
  updatedCount: number;
  results: RefreshAccountResultDto[];
  errors: Record<string, string>;
}

export interface RefreshBenchmarksResultDto {
  updatedCount: number;
  errors: Record<string, string>;
}

export interface ProviderCredentialStatus {
  configured: boolean;
  source: CredentialSource;
  maskedPreview: string | null;
}

export interface AiCredentialStatus {
  configured: boolean;
  source: CredentialSource;
  maskedPreview: string | null;
  baseUrl: string;
  baseUrlFromEnv: boolean;
  model: string;
  modelFromEnv: boolean;
}

export interface CredentialStatusSnapshot {
  monid: ProviderCredentialStatus;
  tikhub: ProviderCredentialStatus;
  ai: AiCredentialStatus;
  feishu?: ProviderCredentialStatus;
  dataSource: DataSourcePreference;
  dataSourceFromEnv: boolean;
  canPersist: boolean;
  isIsolatedRoot: boolean;
  usesKeychain: boolean;
}

export interface SaveCredentialsInput {
  monidApiKey?: SecretFieldUpdate | null;
  tikhubApiKey?: SecretFieldUpdate | null;
  aiApiKey?: SecretFieldUpdate | null;
  feishuWebhook?: SecretFieldUpdate | null;
  aiBaseUrl?: TextFieldUpdate | null;
  aiModel?: TextFieldUpdate | null;
  dataSource?: DataSourcePreference | null;
  preferLocalFile?: boolean | null;
}

export interface SendFeishuNotificationInput {
  kind?: string | null;
  title: string;
  body: string;
  brand?: string | null;
  webUrl?: string | null;
}

export interface SendFeishuNotificationResult {
  sent: boolean;
  message: string;
}

export interface MigrateKeychainResult {
  migratedProviders: CredentialProvider[];
  status: CredentialStatusSnapshot;
}

export interface TestAiConnectionInput {
  baseUrl?: string | null;
  model?: string | null;
  apiKey?: string | null;
}

export interface TestAiConnectionResult {
  ok: boolean;
  message: string;
}

export interface WorkComment {
  id: string;
  author: string;
  text: string;
  time?: string | null;
  timeApproximate?: boolean | null;
  timeText?: string | null;
  likes?: number | null;
  ip?: string | null;
  replyTotal?: number | null;
  replies?: WorkComment[] | null;
}

export interface WorkCommentFile {
  platform: string;
  accountId: string;
  workId: string;
  fetchedAt: string;
  total?: number | null;
  truncated?: boolean;
  closed?: boolean | null;
  comments?: WorkComment[];
  aiInsight?: AiCommentInsight | null;
}

export interface CommentQuestion {
  text: string;
  likes: number;
}

export interface KeywordCount {
  word: string;
  count: number;
}

export interface LocalCommentInsights {
  total: number;
  questions: CommentQuestion[];
  questionCount: number;
  keywords: KeywordCount[];
  praise: number;
  complaints: number;
  summary: string;
}

export interface WorkCommentsResultDto {
  file: WorkCommentFile | null;
  insights: LocalCommentInsights | null;
}

export interface BrandCommentInsightsDto {
  insights: LocalCommentInsights;
  works: number;
}

export interface AiCommentInsight {
  praisePoints: string[];
  painPoints: string[];
  topicIdeas: string[];
  nextImprovement: string;
  analyzedCommentCount: number;
  generatedAt: string;
}

export interface CachedImageDto {
  relativePath: string;
  playbackUrl: string;
}

export interface BenchmarkVideoLink {
  url: string;
  platform: PlatformEnum;
  canonicalId: string | null;
}

export interface DailyRefreshSettings {
  enabled: boolean;
  minuteOfDay: number;
  includeWorks: boolean;
  includeBenchmarks: boolean;
}

export interface DailyRefreshRecord {
  day: string;
  attempts: number;
  lastAttempt: string;
  followersDone: boolean;
  worksDone: boolean;
  benchmarksDone: boolean;
  failed: boolean;
  note: string;
}

export interface SchedulerStatusSnapshot {
  enabled: boolean;
  minuteOfDay: number;
  timeText: string;
  includeWorks: boolean;
  includeBenchmarks: boolean;
  isIsolatedRoot: boolean;
  isRunning: boolean;
  scheduleHint: string;
  statusText: string;
  todayRecord: DailyRefreshRecord | null;
}

export interface ToolReportDto {
  id: string;
  name: string;
  status: ToolAvailability;
  path: string | null;
  version: string | null;
  requirement: string | null;
  hint: string;
  installCommand: string | null;
  packageManager: string | null;
}

export interface LocalEnvironmentReportDto {
  platform: string;
  readyCount: number;
  totalCount: number;
  tools: ToolReportDto[];
}

export interface WorkspaceSnapshotDto {
  startupStatus: WorkspaceStartupStatus;
  revision: number;
  stateHash: string;
  updatedAt: string | null;
  stateId: string;
  lastPersistWarning: string | null;
  statusMessage: string;
  safeDataDir: string;
  isIsolatedRoot: boolean;
  accounts: AccountDto[];
  platformBindings: Record<string, PlatformBindingDto>;
  accountSnapshots: AccountSnapshotDto[];
  accountCsvMappings: AccountCsvMappingDto[];
  followerWorks: Record<string, FollowerWorkDto[]>;
  followerWorksLists: Record<string, WorksListStateDto>;
  worksFetchedDays?: Record<string, string>;
  workGrowthHistory: Record<string, Record<string, WorkGrowthSampleDto[]>>;
  workReviews: Record<string, WorkReviewNoteDto>;
  benchmarkAccounts: BenchmarkAccountDto[];
  benchmarkSnapshots: Record<string, BenchmarkSnapshotDto[]>;
  benchmarkWorks: Record<string, BenchmarkWorksCacheDto>;
  benchmarkVideos: BenchmarkVideoDto[];
  publishSchedules: PublishScheduleDto[];
  reconciledSchedules: ReconciledSchedulesResult;
  credentialsStatus: CredentialStatusSnapshot;
  schedulerStatus: SchedulerStatusSnapshot | null;
}

// ── 5. Tauri Events (All 8) ─────────────────────────────────────────

export const TAURI_EVENTS = {
  STATE_UPDATED: 'workspace://state-updated',
  REFRESH_PROGRESS: 'gateway://refresh-progress',
  DOWNLOAD_PROGRESS: 'media://download-progress',
  SCHEDULER_STATUS: 'scheduler://refresh-status',
  TRANSCRIBE_PROGRESS: 'benchmark://transcribe-progress',
  TRAY_NAVIGATE_ACCOUNT: 'tray://navigate-account',
  TRAY_NAVIGATE: 'tray://navigate',
  SYSTEM_THEME_CHANGED: 'system://theme-changed',
} as const;

export interface StateUpdatedEvent {
  reason: string;
  revision: number;
}

export interface GatewayRefreshProgressEvent {
  accountId: string;
  stage: string;
  message: string;
  done: number;
  total: number;
}

export interface MediaDownloadProgressEvent {
  videoId: string;
  fraction: number | null;
  stageText: string;
  state: 'downloading' | 'ready' | 'pending' | 'failed' | string;
  error: string | null;
}

export interface TranscribeProgressEvent {
  videoId: string;
  done: number;
  total: number;
}

export interface TrayNavigateAccountEvent {
  brand: string | null;
  platform: string | null;
  accountId: string | null;
}

export interface OpenAccountFromTrayInput {
  brand?: string | null;
  platform?: string | null;
  accountId?: string | null;
}

export interface TrayNavigateEvent {
  tab: string;
  brand: string | null;
  day: string | null;
}

export interface OpenTabFromTrayInput {
  tab: string;
  brand?: string | null;
  day?: string | null;
}

export interface SystemThemeChangedEvent {
  theme: 'light' | 'dark';
  source: string;
}

export interface TauriEventMap {
  [TAURI_EVENTS.STATE_UPDATED]: StateUpdatedEvent;
  [TAURI_EVENTS.REFRESH_PROGRESS]: GatewayRefreshProgressEvent;
  [TAURI_EVENTS.DOWNLOAD_PROGRESS]: MediaDownloadProgressEvent;
  [TAURI_EVENTS.SCHEDULER_STATUS]: SchedulerStatusSnapshot;
  [TAURI_EVENTS.TRANSCRIBE_PROGRESS]: TranscribeProgressEvent;
  [TAURI_EVENTS.TRAY_NAVIGATE_ACCOUNT]: TrayNavigateAccountEvent;
  [TAURI_EVENTS.TRAY_NAVIGATE]: TrayNavigateEvent;
  [TAURI_EVENTS.SYSTEM_THEME_CHANGED]: SystemThemeChangedEvent;
}

export interface WorkspaceCorpusHitDto {
  id: string;
  kind:
    | 'reviewNote'
    | 'comment'
    | 'commentInsight'
    | 'benchmarkNote'
    | 'benchmarkTranscript'
    | 'benchmarkAi'
    | string;
  title: string;
  subtitle: string;
  snippet: string;
  brand: string | null;
  platform: string | null;
  targetTab: 'review' | 'benchmarks' | string;
  accountId: string | null;
  workId: string | null;
  benchmarkVideoId: string | null;
  timestampSec: number | null;
  focusSection: string | null;
}
