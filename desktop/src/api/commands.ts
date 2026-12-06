import { invokeIpc } from './bridge';
import type {
  OpenAccountFromTrayInput,
  OpenTabFromTrayInput,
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
  BenchmarkVideoDto,
  BenchmarkVideoLink,
  BindAccountInput,
  BrandCommentInsightsDto,
  CachedImageDto,
  CommitCsvInput,
  CommitCsvResult,
  ConnectivityStatus,
  CreateAccountInput,
  CreatePublishScheduleInput,
  CredentialStatusSnapshot,
  CsvImportPreview,
  DailyRefreshRecord,
  DailyRefreshSettings,
  DeleteAccountResult,
  GatewayCandidate,
  GatewayConnectivityDto,
  GatewaySource,
  ImageCacheFolder,
  LocalCommentInsights,
  LocalEnvironmentReportDto,
  MigrateKeychainResult,
  PendingSnapshotDto,
  PreviewCsvInput,
  PrioritizePublishScheduleInput,
  PrioritizePublishScheduleResult,
  PublishScheduleDto,
  ReconciledSchedulesResult,
  RecordSnapshotInput,
  RecordSnapshotResultDto,
  RefreshAccountResultDto,
  RefreshAllAccountsResultDto,
  RefreshBenchmarksResultDto,
  RefreshMode,
  RestoreBackupResult,
  RestorePublishSchedulesBatchInput,
  SafeDataDirDto,
  SaveCredentialsInput,
  SaveWorkReviewInput,
  SchedulerStatusSnapshot,
  SendFeishuNotificationInput,
  SendFeishuNotificationResult,
  TestAiConnectionInput,
  TestAiConnectionResult,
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

// ── A. Workspace & Startup (8 commands) ─────────────────────────────

export function ping(): Promise<string> {
  return invokeIpc<string>('ping');
}

export function getAppInfo(): Promise<AppInfo> {
  return invokeIpc<AppInfo>('app_info');
}

export function getWorkspaceStartupStatus(): Promise<WorkspaceStartupStatus> {
  return invokeIpc<WorkspaceStartupStatus>('workspace_startup_status');
}

export function getWorkspaceSnapshot(): Promise<WorkspaceSnapshotDto> {
  return invokeIpc<WorkspaceSnapshotDto>('get_workspace_snapshot');
}

export function listBackups(): Promise<BackupInfo[]> {
  return invokeIpc<BackupInfo[]>('list_backups');
}

export function createBackup(): Promise<BackupInfo> {
  return invokeIpc<BackupInfo>('create_backup');
}

export function restoreBackup(fileName: string): Promise<RestoreBackupResult> {
  return invokeIpc<RestoreBackupResult>('restore_backup', { fileName });
}

export function getSafeDataDir(): Promise<SafeDataDirDto> {
  return invokeIpc<SafeDataDirDto>('get_safe_data_dir');
}

export function searchWorkspaceCorpus(args: {
  query: string;
  brand?: string | null;
  limit?: number | null;
}): Promise<WorkspaceCorpusHitDto[]> {
  return invokeIpc<WorkspaceCorpusHitDto[]>('search_workspace_corpus', {
    query: args.query,
    brand: args.brand ?? null,
    limit: args.limit ?? null,
  });
}

// ── B. Accounts & Bindings (8 commands) ─────────────────────────────

export function createAccount(input: CreateAccountInput): Promise<AccountDto> {
  return invokeIpc<AccountDto>('create_account', { input });
}

export function updateAccount(input: UpdateAccountInput): Promise<AccountDto> {
  return invokeIpc<AccountDto>('update_account', { input });
}

export function setAccountEnabled(id: string, enabled: boolean): Promise<AccountDto> {
  return invokeIpc<AccountDto>('set_account_enabled', { id, enabled });
}

export function renameBrand(from: string, to: string): Promise<AccountDto[]> {
  return invokeIpc<AccountDto[]>('rename_brand', { from, to });
}

export function deleteAccount(id: string): Promise<DeleteAccountResult> {
  return invokeIpc<DeleteAccountResult>('delete_account', { id });
}

export function undoDeleteAccount(undoId?: string | null): Promise<UndoDeleteResult> {
  return invokeIpc<UndoDeleteResult>('undo_delete_account', {
    undoId: undoId ?? null,
  });
}

export function bindAccount(input: BindAccountInput): Promise<AccountDto> {
  return invokeIpc<AccountDto>('bind_account', { input });
}

export function unbindAccount(id: string): Promise<boolean> {
  return invokeIpc<boolean>('unbind_account', { id });
}

// ── C. Snapshots & CSV (11 commands) ────────────────────────────────

export function parseChineseNumber(
  raw: string,
  fieldName?: string | null,
): Promise<number> {
  return invokeIpc<number>('parse_chinese_number', {
    raw,
    fieldName: fieldName ?? null,
  });
}

export function normalizeCivilDate(raw: string): Promise<string> {
  return invokeIpc<string>('normalize_civil_date', { raw });
}

export function recordAccountSnapshot(
  input: RecordSnapshotInput,
): Promise<RecordSnapshotResultDto> {
  return invokeIpc<RecordSnapshotResultDto>('record_account_snapshot', { input });
}

export function deleteAccountSnapshot(id: string): Promise<boolean> {
  return invokeIpc<boolean>('delete_account_snapshot', { id });
}

export function listPendingSnapshots(
  accountId?: string | null,
): Promise<PendingSnapshotDto[]> {
  return invokeIpc<PendingSnapshotDto[]>('list_pending_snapshots', {
    accountId: accountId ?? null,
  });
}

export function approvePendingSnapshot(
  id: string,
  force?: boolean | null,
): Promise<AccountSnapshotDto> {
  return invokeIpc<AccountSnapshotDto>('approve_pending_snapshot', {
    id,
    force: force ?? null,
  });
}

export function rejectPendingSnapshot(
  id: string,
  reason?: string | null,
): Promise<AccountSnapshotDto> {
  return invokeIpc<AccountSnapshotDto>('reject_pending_snapshot', {
    id,
    reason: reason ?? null,
  });
}

export function scanAgentInbox(): Promise<AgentInboxScanReport> {
  return invokeIpc<AgentInboxScanReport>('scan_agent_inbox');
}

export function saveCsvMapping(
  input: AccountCsvMappingDto,
): Promise<AccountCsvMappingDto> {
  return invokeIpc<AccountCsvMappingDto>('save_csv_mapping', { input });
}

export function previewCsvImport(input: PreviewCsvInput): Promise<CsvImportPreview> {
  return invokeIpc<CsvImportPreview>('preview_csv_import', { input });
}

export function commitCsvImport(input: CommitCsvInput): Promise<CommitCsvResult> {
  return invokeIpc<CommitCsvResult>('commit_csv_import', { input });
}

// ── D. Work Review & Growth (4 commands) ────────────────────────────

export function saveWorkReview(
  input: SaveWorkReviewInput,
): Promise<WorkReviewNoteDto | null> {
  return invokeIpc<WorkReviewNoteDto | null>('save_work_review', { input });
}

export function loadWorkComments(
  accountId: string,
  workId: string,
): Promise<WorkCommentsResultDto> {
  return invokeIpc<WorkCommentsResultDto>('load_work_comments', {
    accountId,
    workId,
  });
}

export function saveWorkComments(
  file: WorkCommentFile,
): Promise<WorkCommentsResultDto> {
  return invokeIpc<WorkCommentsResultDto>('save_work_comments', { file });
}

export function getWorkGrowthHistory(
  accountId: string,
  workId?: string | null,
): Promise<Record<string, WorkGrowthSampleDto[]>> {
  return invokeIpc<Record<string, WorkGrowthSampleDto[]>>('get_work_growth_history', {
    accountId,
    workId: workId ?? null,
  });
}

// ── E. Publish Schedules & Reconciliation (4 commands) ──────────────

export function createPublishSchedule(
  input: CreatePublishScheduleInput,
): Promise<PublishScheduleDto> {
  return invokeIpc<PublishScheduleDto>('create_publish_schedule', { input });
}

export function updatePublishSchedule(
  input: UpdatePublishScheduleInput,
): Promise<PublishScheduleDto> {
  return invokeIpc<PublishScheduleDto>('update_publish_schedule', { input });
}

export function prioritizePublishSchedule(
  input: PrioritizePublishScheduleInput,
): Promise<PrioritizePublishScheduleResult> {
  return invokeIpc<PrioritizePublishScheduleResult>('prioritize_publish_schedule', { input });
}

export function restorePublishSchedulesBatch(
  input: RestorePublishSchedulesBatchInput,
): Promise<PublishScheduleDto[]> {
  return invokeIpc<PublishScheduleDto[]>('restore_publish_schedules_batch', { input });
}

export function deletePublishSchedule(id: string): Promise<boolean> {
  return invokeIpc<boolean>('delete_publish_schedule', { id });
}

export function reconcilePublishSchedules(): Promise<ReconciledSchedulesResult> {
  return invokeIpc<ReconciledSchedulesResult>('reconcile_publish_schedules');
}

// ── F. Benchmarks (7 commands) ──────────────────────────────────────

export function addBenchmarkAccount(
  input: AddBenchmarkAccountInput,
): Promise<BenchmarkAccountDto> {
  return invokeIpc<BenchmarkAccountDto>('add_benchmark_account', { input });
}

export function removeBenchmarkAccount(id: string): Promise<boolean> {
  return invokeIpc<boolean>('remove_benchmark_account', { id });
}

export function undoRemoveBenchmarkAccount(
  accountId?: string | null,
): Promise<boolean> {
  return invokeIpc<boolean>('undo_remove_benchmark_account', {
    accountId: accountId ?? null,
  });
}

export function addBenchmarkVideo(
  input: AddBenchmarkVideoInput,
): Promise<BenchmarkVideoDto> {
  return invokeIpc<BenchmarkVideoDto>('add_benchmark_video', { input });
}

export function updateBenchmarkVideo(
  input: UpdateBenchmarkVideoInput,
): Promise<BenchmarkVideoDto> {
  return invokeIpc<BenchmarkVideoDto>('update_benchmark_video', { input });
}

export function attachLocalBenchmarkVideo(
  videoId: string,
  sourcePath: string,
): Promise<BenchmarkVideoDto> {
  return invokeIpc<BenchmarkVideoDto>('attach_local_benchmark_video', {
    videoId,
    sourcePath,
  });
}

export function removeBenchmarkVideoLocalFile(
  videoId: string,
): Promise<BenchmarkVideoDto> {
  return invokeIpc<BenchmarkVideoDto>('remove_benchmark_video_local_file', {
    videoId,
  });
}

export function deleteBenchmarkVideo(
  videoId: string,
  deleteLocalFiles?: boolean | null,
): Promise<boolean> {
  return invokeIpc<boolean>('delete_benchmark_video', {
    videoId,
    deleteLocalFiles: deleteLocalFiles ?? null,
  });
}

export function undoDeleteBenchmarkVideo(
  videoId?: string | null,
): Promise<BenchmarkVideoDto> {
  return invokeIpc<BenchmarkVideoDto>('undo_delete_benchmark_video', {
    videoId: videoId ?? null,
  });
}

export function finalizeBenchmarkVideoDelete(
  videoId?: string | null,
): Promise<boolean> {
  return invokeIpc<boolean>('finalize_benchmark_video_delete', {
    videoId: videoId ?? null,
  });
}

// ── G. Dual Data Gateway (9 commands) ───────────────────────────────

export function searchGatewayUsers(
  platform: string,
  keyword: string,
  cursor?: Record<string, string> | null,
): Promise<GatewayCandidate[]> {
  return invokeIpc<GatewayCandidate[]>('search_gateway_users', {
    platform,
    keyword,
    cursor: cursor ?? null,
  });
}

export function resolveGatewayAccount(
  platform: string,
  input: string,
): Promise<GatewayCandidate[]> {
  return invokeIpc<GatewayCandidate[]>('resolve_gateway_account', {
    platform,
    input,
  });
}

export function refreshAccountData(
  accountId: string,
  mode?: RefreshMode | null,
): Promise<RefreshAccountResultDto> {
  return invokeIpc<RefreshAccountResultDto>('refresh_account_data', {
    accountId,
    mode: mode ?? null,
  });
}

export function refreshAllAccounts(
  mode?: RefreshMode | null,
): Promise<RefreshAllAccountsResultDto> {
  return invokeIpc<RefreshAllAccountsResultDto>('refresh_all_accounts', {
    mode: mode ?? null,
  });
}

export function refreshBenchmarks(
  benchmarkIds?: string[] | null,
): Promise<RefreshBenchmarksResultDto> {
  return invokeIpc<RefreshBenchmarksResultDto>('refresh_benchmarks', {
    benchmarkIds: benchmarkIds ?? null,
  });
}

export function testGatewayConnection(params?: {
  source?: GatewaySource | null;
  temporaryApiKey?: string | null;
}): Promise<ConnectivityStatus> {
  return invokeIpc<ConnectivityStatus>('test_gateway_connection', {
    source: params?.source ?? null,
    temporaryApiKey: params?.temporaryApiKey ?? null,
  });
}

export function getMonidWalletBalance(): Promise<ConnectivityStatus> {
  return invokeIpc<ConnectivityStatus>('get_monid_wallet_balance');
}

export function getTikHubMonthlyUsage(): Promise<TikHubBudgetUsageDto> {
  return invokeIpc<TikHubBudgetUsageDto>('get_tikhub_monthly_usage');
}

export function getGatewayConnectivity(): Promise<GatewayConnectivityDto> {
  return invokeIpc<GatewayConnectivityDto>('get_gateway_connectivity');
}

// ── H. BYOK Credentials (4 commands) ────────────────────────────────

export function getCredentialStatus(): Promise<CredentialStatusSnapshot> {
  return invokeIpc<CredentialStatusSnapshot>('get_credential_status');
}

export function saveCredentials(
  input: SaveCredentialsInput,
): Promise<CredentialStatusSnapshot> {
  return invokeIpc<CredentialStatusSnapshot>('save_credentials', { input });
}

export function migrateKeychainCredentials(): Promise<MigrateKeychainResult> {
  return invokeIpc<MigrateKeychainResult>('migrate_keychain_credentials');
}

export function testAiConnection(
  input?: TestAiConnectionInput | null,
): Promise<TestAiConnectionResult> {
  return invokeIpc<TestAiConnectionResult>('test_ai_connection', {
    input: input ?? null,
  });
}

export function sendFeishuNotification(
  input: SendFeishuNotificationInput,
): Promise<SendFeishuNotificationResult> {
  return invokeIpc<SendFeishuNotificationResult>('send_feishu_notification', {
    input,
  });
}

// ── I. AI & ASR (6 commands) ────────────────────────────────────────

export function analyzeWorkCommentsLocal(
  accountId: string,
  workId: string,
  keywordLimit?: number | null,
  questionLimit?: number | null,
): Promise<LocalCommentInsights | null> {
  return invokeIpc<LocalCommentInsights | null>('analyze_work_comments_local', {
    accountId,
    workId,
    keywordLimit: keywordLimit ?? null,
    questionLimit: questionLimit ?? null,
  });
}

export function getBrandCommentInsights(
  brand?: string | null,
): Promise<BrandCommentInsightsDto | null> {
  return invokeIpc<BrandCommentInsightsDto | null>('get_brand_comment_insights', {
    brand: brand ?? null,
  });
}

export function summarizeWorkCommentsAi(
  accountId: string,
  workId: string,
  title: string,
  platform: string,
): Promise<AiCommentInsight> {
  return invokeIpc<AiCommentInsight>('summarize_work_comments_ai', {
    accountId,
    workId,
    title,
    platform,
  });
}

export function transcribeBenchmarkVideo(videoId: string): Promise<string> {
  return invokeIpc<string>('transcribe_benchmark_video', { videoId });
}

export function cancelBenchmarkTranscribe(videoId: string): Promise<boolean> {
  return invokeIpc<boolean>('cancel_benchmark_transcribe', { videoId });
}

export function analyzeBenchmarkStructure(videoId: string): Promise<string> {
  return invokeIpc<string>('analyze_benchmark_structure', { videoId });
}

// ── J. Media, Scheduler & Local Environment (9 commands) ────────────

export function ensureCachedImage(
  folder: ImageCacheFolder,
  key: string,
  url: string,
): Promise<CachedImageDto> {
  return invokeIpc<CachedImageDto>('ensure_cached_image', { folder, key, url });
}

export function parseBenchmarkVideoLink(
  input: string,
): Promise<BenchmarkVideoLink> {
  return invokeIpc<BenchmarkVideoLink>('parse_benchmark_video_link', { input });
}

export function downloadBenchmarkVideo(
  videoId: string,
): Promise<BenchmarkVideoDto> {
  return invokeIpc<BenchmarkVideoDto>('download_benchmark_video', { videoId });
}

export function cancelBenchmarkDownload(videoId: string): Promise<boolean> {
  return invokeIpc<boolean>('cancel_benchmark_download', { videoId });
}

export function getMediaPlaybackUrl(relativePath: string): Promise<string> {
  return invokeIpc<string>('get_media_playback_url', { relativePath });
}

export function exportPngToDownloads(
  fileName: string,
  pngBase64: string,
): Promise<string> {
  return invokeIpc<string>('export_png_to_downloads', { fileName, pngBase64 });
}

export function getSchedulerStatus(): Promise<SchedulerStatusSnapshot> {
  return invokeIpc<SchedulerStatusSnapshot>('get_scheduler_status');
}

export function updateSchedulerSettings(
  settings: DailyRefreshSettings,
): Promise<SchedulerStatusSnapshot> {
  return invokeIpc<SchedulerStatusSnapshot>('update_scheduler_settings', { settings });
}

export function triggerDailyRefresh(): Promise<DailyRefreshRecord> {
  return invokeIpc<DailyRefreshRecord>('trigger_daily_refresh');
}

export function checkLocalEnvironment(): Promise<LocalEnvironmentReportDto> {
  return invokeIpc<LocalEnvironmentReportDto>('check_local_environment');
}

export function setTrayVisible(visible: boolean): Promise<boolean> {
  return invokeIpc<boolean>('set_tray_visible', { visible });
}

export function showMainWindow(): Promise<void> {
  return invokeIpc<void>('show_main_window');
}

export function openAccountFromTray(input: OpenAccountFromTrayInput): Promise<void> {
  return invokeIpc<void>('open_account_from_tray', {
    brand: input.brand ?? null,
    platform: input.platform ?? null,
    accountId: input.accountId ?? null,
  });
}

export function openTabFromTray(input: OpenTabFromTrayInput): Promise<void> {
  return invokeIpc<void>('open_tab_from_tray', {
    tab: input.tab,
    brand: input.brand ?? null,
    day: input.day ?? null,
  });
}

export function hideTrayCard(): Promise<void> {
  return invokeIpc<void>('hide_tray_card');
}

export const ALL_TAURI_COMMAND_NAMES = [
  'ping',
  'app_info',
  'workspace_startup_status',
  'get_workspace_snapshot',
  'list_backups',
  'create_backup',
  'restore_backup',
  'get_safe_data_dir',
  'search_workspace_corpus',
  'create_account',
  'update_account',
  'set_account_enabled',
  'rename_brand',
  'delete_account',
  'undo_delete_account',
  'bind_account',
  'unbind_account',
  'parse_chinese_number',
  'normalize_civil_date',
  'record_account_snapshot',
  'delete_account_snapshot',
  'list_pending_snapshots',
  'approve_pending_snapshot',
  'reject_pending_snapshot',
  'scan_agent_inbox',
  'save_csv_mapping',
  'preview_csv_import',
  'commit_csv_import',
  'save_work_review',
  'load_work_comments',
  'save_work_comments',
  'get_work_growth_history',
  'create_publish_schedule',
  'update_publish_schedule',
  'prioritize_publish_schedule',
  'restore_publish_schedules_batch',
  'delete_publish_schedule',
  'reconcile_publish_schedules',
  'add_benchmark_account',
  'remove_benchmark_account',
  'undo_remove_benchmark_account',
  'add_benchmark_video',
  'update_benchmark_video',
  'attach_local_benchmark_video',
  'remove_benchmark_video_local_file',
  'delete_benchmark_video',
  'undo_delete_benchmark_video',
  'finalize_benchmark_video_delete',
  'search_gateway_users',
  'resolve_gateway_account',
  'refresh_account_data',
  'refresh_all_accounts',
  'refresh_benchmarks',
  'test_gateway_connection',
  'get_monid_wallet_balance',
  'get_tikhub_monthly_usage',
  'get_gateway_connectivity',
  'get_credential_status',
  'save_credentials',
  'migrate_keychain_credentials',
  'test_ai_connection',
  'analyze_work_comments_local',
  'get_brand_comment_insights',
  'summarize_work_comments_ai',
  'transcribe_benchmark_video',
  'cancel_benchmark_transcribe',
  'analyze_benchmark_structure',
  'ensure_cached_image',
  'parse_benchmark_video_link',
  'download_benchmark_video',
  'cancel_benchmark_download',
  'get_media_playback_url',
  'export_png_to_downloads',
  'get_scheduler_status',
  'update_scheduler_settings',
  'trigger_daily_refresh',
  'check_local_environment',
  'set_tray_visible',
  'show_main_window',
  'open_account_from_tray',
  'open_tab_from_tray',
  'hide_tray_card',
  'send_feishu_notification',
] as const;
