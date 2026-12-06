use crate::credentials::{CredentialStatusSnapshot, CredentialStore};
use crate::media::protocol::build_media_url;
use crate::media::{ImageFolder, RemoteImageCache, BENCHMARK_VIDEOS_SUBDIR};
use crate::scheduler::SchedulerStatusSnapshot;
use crate::state::numeric::format_iso_utc_seconds;
use crate::state::{
    compute_review_checklist, is_platform_without_public_plays, normalize_platform_name,
    AccountCsvMapping, AccountRecord, AccountSnapshotRecord, BackupInfo, BenchmarkAccount,
    BenchmarkSnapshot, BenchmarkVideo, BenchmarkWorksCache, CachedFollowerWork, PlatformBinding,
    PublishScheduleRecord, ReconciledSchedulesResult, WorkGrowthSample, WorkReviewChecklist,
    WorkReviewNote, WorksListState, WorkspaceStore,
};
use crate::{
    build_app_info, AppConfig, AppInfo, ManagedAccountUndo, ManagedActiveDownloads,
    ManagedActiveTranscriptions, ManagedCredentialStore, ManagedImageCache, ManagedScheduler,
    ManagedWorkspaceStore, WorkspaceStartupStatus,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDto {
    pub id: String,
    pub brand: String,
    pub platform: String,
    pub display_name: String,
    pub url: String,
    pub enabled: bool,
    pub notes: String,
    pub avatar_url: Option<String>,
}

impl AccountDto {
    pub fn from_record(rec: &AccountRecord, image_cache: Option<&RemoteImageCache>) -> Self {
        let avatar_url = image_cache.and_then(|cache| {
            let key = RemoteImageCache::file_key(&rec.id);
            let path = cache.file(ImageFolder::Avatars, &key)?;
            let fname = path.file_name()?.to_str()?;
            let rel = format!("{}/{fname}", ImageFolder::Avatars.relative_path());
            build_media_url(&rel, false).ok()
        });
        Self {
            id: rec.id.clone(),
            brand: rec.brand.clone(),
            platform: rec.platform.clone(),
            display_name: rec.display_name.clone(),
            url: rec.url.clone(),
            enabled: rec.enabled,
            notes: rec.notes.clone(),
            avatar_url,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformBindingDto {
    pub id: String,
    pub platform: String,
}

impl From<&PlatformBinding> for PlatformBindingDto {
    fn from(b: &PlatformBinding) -> Self {
        Self {
            id: b.id.clone(),
            platform: b.platform.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSnapshotDto {
    pub id: String,
    pub account_id: String,
    pub date: String,
    pub followers: i64,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub works: Option<i64>,
    pub source: String,
    pub captured_at: String,
    pub status: String,
    pub submitted_by: String,
    pub submitted_at: String,
    pub decided_at: String,
    pub previous_values_note: String,
}

impl From<&AccountSnapshotRecord> for AccountSnapshotDto {
    fn from(s: &AccountSnapshotRecord) -> Self {
        Self {
            id: s.id.clone(),
            account_id: s.account_id.clone(),
            date: s.date.clone(),
            followers: s.followers,
            views: s.views,
            likes: s.likes,
            works: s.works,
            source: s.source.clone(),
            captured_at: s.captured_at.clone(),
            status: s.status.as_str().to_string(),
            submitted_by: s.submitted_by.clone(),
            submitted_at: s.submitted_at.clone(),
            decided_at: s.decided_at.clone(),
            previous_values_note: s.previous_values_note.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountCsvMappingDto {
    pub name: String,
    pub platform: String,
    pub date_column: String,
    pub followers_column: String,
    #[serde(default)]
    pub views_column: String,
    #[serde(default)]
    pub likes_column: String,
    #[serde(default)]
    pub works_column: String,
}

impl From<&AccountCsvMapping> for AccountCsvMappingDto {
    fn from(m: &AccountCsvMapping) -> Self {
        Self {
            name: m.name.clone(),
            platform: m.platform.clone(),
            date_column: m.date_column.clone(),
            followers_column: m.followers_column.clone(),
            views_column: m.views_column.clone(),
            likes_column: m.likes_column.clone(),
            works_column: m.works_column.clone(),
        }
    }
}

impl From<AccountCsvMappingDto> for AccountCsvMapping {
    fn from(m: AccountCsvMappingDto) -> Self {
        Self {
            name: m.name,
            platform: m.platform,
            date_column: m.date_column,
            followers_column: m.followers_column,
            views_column: m.views_column,
            likes_column: m.likes_column,
            works_column: m.works_column,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowerWorkDto {
    pub id: String,
    pub title: String,
    pub url: Option<String>,
    pub published_at: Option<String>,
    pub fetched_at: Option<String>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub previous_values: Option<BTreeMap<String, i64>>,
    pub page_index: Option<i64>,
    pub cover_url: Option<String>,
}

impl FollowerWorkDto {
    pub fn from_cached(
        cached: &CachedFollowerWork,
        platform: &str,
        image_cache: Option<&RemoteImageCache>,
    ) -> Self {
        let hide_zero = is_platform_without_public_plays(platform);
        let views = if hide_zero && cached.work.views == Some(0) {
            None
        } else {
            cached.work.views
        };
        let cover_url = image_cache.and_then(|cache| {
            let key = RemoteImageCache::work_cover_file_key(
                &normalize_platform_name(platform),
                &cached.work.id,
            );
            let path = cache.file(ImageFolder::WorkCovers, &key)?;
            let fname = path.file_name()?.to_str()?;
            let rel = format!("{}/{fname}", ImageFolder::WorkCovers.relative_path());
            build_media_url(&rel, false).ok()
        });
        Self {
            id: cached.work.id.clone(),
            title: cached.work.title.clone(),
            url: cached.work.url.clone(),
            published_at: cached.work.published_at.map(format_iso_utc_seconds),
            fetched_at: cached.fetched_at.map(format_iso_utc_seconds),
            views,
            likes: cached.work.likes,
            comments: cached.work.comments,
            shares: cached.work.shares,
            collects: cached.work.collects,
            previous_values: cached.previous_values.clone(),
            page_index: cached.page_index,
            cover_url,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorksListStateDto {
    pub binding: String,
    pub seen: Vec<String>,
    pub seen_count_hint: Option<u64>,
    pub complete: bool,
    pub resume: Option<BTreeMap<String, String>>,
    pub retry_after: Option<String>,
}

impl From<&WorksListState> for WorksListStateDto {
    fn from(s: &WorksListState) -> Self {
        Self {
            binding: s.binding.clone(),
            seen: s.seen.clone(),
            seen_count_hint: s.seen_count_hint,
            complete: s.complete,
            resume: s.resume.clone(),
            retry_after: s.retry_after.map(format_iso_utc_seconds),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkGrowthSampleDto {
    pub at: String,
    pub values: BTreeMap<String, i64>,
}

impl From<&WorkGrowthSample> for WorkGrowthSampleDto {
    fn from(s: &WorkGrowthSample) -> Self {
        Self {
            at: format_iso_utc_seconds(s.at),
            values: s.values.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkReviewNoteDto {
    pub local_video_path: Option<String>,
    pub shortcomings: String,
    pub improvements: String,
    pub updated_at: Option<String>,
    pub checklist: WorkReviewChecklist,
}

impl WorkReviewNoteDto {
    pub fn from_note(note: &WorkReviewNote, root_dir: &Path) -> Self {
        Self {
            local_video_path: note.local_video_path.clone(),
            shortcomings: note.shortcomings.clone(),
            improvements: note.improvements.clone(),
            updated_at: note.updated_at.map(format_iso_utc_seconds),
            checklist: compute_review_checklist(root_dir, Some(note)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkAccountDto {
    pub id: String,
    pub platform: String,
    pub binding: String,
    pub name: String,
    pub url: Option<String>,
    pub added_at: String,
}

impl From<&BenchmarkAccount> for BenchmarkAccountDto {
    fn from(b: &BenchmarkAccount) -> Self {
        Self {
            id: b.id.clone(),
            platform: b.platform.clone(),
            binding: b.binding.clone(),
            name: b.name.clone(),
            url: b.url.clone(),
            added_at: format_iso_utc_seconds(b.added_at),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSnapshotDto {
    pub day: String,
    pub followers: i64,
    pub at: Option<String>,
}

impl From<&BenchmarkSnapshot> for BenchmarkSnapshotDto {
    fn from(s: &BenchmarkSnapshot) -> Self {
        Self {
            day: s.day.clone(),
            followers: s.followers,
            at: s.at.map(format_iso_utc_seconds),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkWorksCacheDto {
    pub fetched_at: Option<String>,
    pub works: Vec<FollowerWorkDto>,
}

impl BenchmarkWorksCacheDto {
    pub fn from_cache(
        c: &BenchmarkWorksCache,
        platform: &str,
        image_cache: Option<&RemoteImageCache>,
    ) -> Self {
        Self {
            fetched_at: c.fetched_at.map(format_iso_utc_seconds),
            works: c
                .works
                .iter()
                .map(|w| FollowerWorkDto::from_cached(w, platform, image_cache))
                .collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkVideoDto {
    pub id: String,
    pub platform: String,
    pub source_url: String,
    pub canonical_id: Option<String>,
    pub author: String,
    pub title: String,
    pub summary_text: String,
    pub published_at: Option<String>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub duration_seconds: Option<f64>,
    pub local_video_filename: Option<String>,
    pub cover_filename: Option<String>,
    pub playback_url: Option<String>,
    pub cover_url: Option<String>,
    pub file_size_bytes: Option<i64>,
    pub download_state: String,
    pub download_error: Option<String>,
    pub notes: String,
    pub transcript: String,
    pub ai_breakdown: String,
    pub source_benchmark_account_id: Option<String>,
    pub added_at: String,
    pub updated_at: String,
}

impl From<&BenchmarkVideo> for BenchmarkVideoDto {
    fn from(v: &BenchmarkVideo) -> Self {
        let playback_url = v.local_video_filename.as_deref().and_then(|fname| {
            let rel = format!("{BENCHMARK_VIDEOS_SUBDIR}/{fname}");
            build_media_url(&rel, false).ok()
        });
        let cover_url = v.cover_filename.as_deref().and_then(|fname| {
            let rel = format!("{BENCHMARK_VIDEOS_SUBDIR}/{fname}");
            build_media_url(&rel, false).ok()
        });
        Self {
            id: v.id.clone(),
            platform: v.platform.clone(),
            source_url: v.source_url.clone(),
            canonical_id: v.canonical_id.clone(),
            author: v.author.clone(),
            title: v.title.clone(),
            summary_text: v.summary_text.clone(),
            published_at: v.published_at.map(format_iso_utc_seconds),
            views: v.views,
            likes: v.likes,
            comments: v.comments,
            shares: v.shares,
            collects: v.collects,
            duration_seconds: v.duration_seconds,
            local_video_filename: v.local_video_filename.clone(),
            cover_filename: v.cover_filename.clone(),
            playback_url,
            cover_url,
            file_size_bytes: v.file_size_bytes,
            download_state: v.download_state.as_str().to_string(),
            download_error: v.download_error.clone(),
            notes: v.notes.clone(),
            transcript: v.transcript.clone(),
            ai_breakdown: v.ai_breakdown.clone(),
            source_benchmark_account_id: v.source_benchmark_account_id.clone(),
            added_at: format_iso_utc_seconds(v.added_at),
            updated_at: format_iso_utc_seconds(v.updated_at),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishScheduleDto {
    pub id: String,
    pub title: String,
    pub brand: String,
    pub platforms: Vec<String>,
    pub scheduled_day: String,
    pub status: String,
    pub notes: String,
    pub benchmark_video_id: Option<String>,
    pub linked_work_id: Option<String>,
    pub origin_type: Option<String>,
    pub benchmark_clip_range: Option<[f64; 2]>,
    pub hook_archetype: Option<String>,
    pub platform_variants: Option<BTreeMap<String, String>>,
    pub triage_state: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl From<&PublishScheduleRecord> for PublishScheduleDto {
    fn from(r: &PublishScheduleRecord) -> Self {
        Self {
            id: r.id.clone(),
            title: r.title.clone(),
            brand: r.brand.clone(),
            platforms: r.platforms.clone(),
            scheduled_day: r.scheduled_day.clone(),
            status: r.status.as_str().to_string(),
            notes: r.notes.clone(),
            benchmark_video_id: r.benchmark_video_id.clone(),
            linked_work_id: r.linked_work_id.clone(),
            origin_type: r.origin_type.clone(),
            benchmark_clip_range: r.benchmark_clip_range,
            hook_archetype: r.hook_archetype.clone(),
            platform_variants: r.platform_variants.clone(),
            triage_state: r.triage_state.clone(),
            created_at: r.created_at.clone(),
            updated_at: r.updated_at.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshotDto {
    pub startup_status: WorkspaceStartupStatus,
    pub revision: u64,
    pub state_hash: String,
    pub updated_at: Option<String>,
    pub state_id: String,
    pub last_persist_warning: Option<String>,
    pub status_message: String,
    pub safe_data_dir: String,
    pub is_isolated_root: bool,
    pub accounts: Vec<AccountDto>,
    pub platform_bindings: BTreeMap<String, PlatformBindingDto>,
    pub account_snapshots: Vec<AccountSnapshotDto>,
    pub account_csv_mappings: Vec<AccountCsvMappingDto>,
    pub follower_works: BTreeMap<String, Vec<FollowerWorkDto>>,
    pub follower_works_lists: BTreeMap<String, WorksListStateDto>,
    pub works_fetched_days: BTreeMap<String, String>,
    pub work_growth_history: BTreeMap<String, BTreeMap<String, Vec<WorkGrowthSampleDto>>>,
    pub work_reviews: BTreeMap<String, WorkReviewNoteDto>,
    pub benchmark_accounts: Vec<BenchmarkAccountDto>,
    pub benchmark_snapshots: BTreeMap<String, Vec<BenchmarkSnapshotDto>>,
    pub benchmark_works: BTreeMap<String, BenchmarkWorksCacheDto>,
    pub benchmark_videos: Vec<BenchmarkVideoDto>,
    pub publish_schedules: Vec<PublishScheduleDto>,
    pub reconciled_schedules: ReconciledSchedulesResult,
    pub credentials_status: CredentialStatusSnapshot,
    pub scheduler_status: Option<SchedulerStatusSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SafeDataDirDto {
    pub root_dir: String,
    pub backups_dir: String,
    pub is_isolated_root: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupResult {
    pub message: String,
    pub snapshot: WorkspaceSnapshotDto,
}

pub fn build_workspace_snapshot_from_store(
    store: &WorkspaceStore,
    startup_status: WorkspaceStartupStatus,
    cred_store: &CredentialStore,
    image_cache: Option<&RemoteImageCache>,
    scheduler_status: Option<SchedulerStatusSnapshot>,
) -> WorkspaceSnapshotDto {
    let state = store.state();
    let root_dir = &store.paths().root_dir;
    let raw_accounts = state.accounts();
    let platform_by_account: BTreeMap<String, String> = raw_accounts
        .iter()
        .map(|a| (a.id.clone(), a.platform.clone()))
        .collect();

    let accounts = raw_accounts
        .iter()
        .map(|a| AccountDto::from_record(a, image_cache))
        .collect();
    let raw_bindings = state.platform_bindings();
    let works_owners = state.follower_works_owners();
    let platform_bindings = raw_bindings
        .iter()
        .map(|(k, v)| (k.clone(), PlatformBindingDto::from(v)))
        .collect();
    let account_snapshots = state
        .account_snapshots()
        .iter()
        .map(AccountSnapshotDto::from)
        .collect();
    let account_csv_mappings = state
        .account_csv_mappings()
        .iter()
        .map(AccountCsvMappingDto::from)
        .collect();

    let mut follower_works = BTreeMap::new();
    for acct in &raw_accounts {
        let platform_norm = crate::state::normalize_platform_name(&acct.platform);
        let Some(binding) = raw_bindings.get(&acct.id) else {
            continue;
        };
        if crate::state::normalize_platform_name(&binding.platform) != platform_norm {
            continue;
        }
        let expected_owner = format!("{platform_norm}:{}", binding.id);
        if works_owners.get(&acct.id).map(String::as_str) != Some(expected_owner.as_str()) {
            continue;
        }
        let plat = &acct.platform;
        let works: Vec<FollowerWorkDto> = state
            .follower_works(&acct.id)
            .iter()
            .map(|w| FollowerWorkDto::from_cached(w, plat, image_cache))
            .collect();
        if !works.is_empty() {
            follower_works.insert(acct.id.clone(), works);
        }
    }

    let follower_works_lists = state
        .follower_works_lists()
        .into_iter()
        .map(|(k, v)| (k, WorksListStateDto::from(&v)))
        .collect();

    let work_growth_history = state
        .follower_work_history()
        .into_iter()
        .map(|(acc_id, works_map)| {
            let mapped = works_map
                .into_iter()
                .map(|(wid, samples)| {
                    (
                        wid,
                        samples.iter().map(WorkGrowthSampleDto::from).collect(),
                    )
                })
                .collect();
            (acc_id, mapped)
        })
        .collect();

    let work_reviews = state
        .work_reviews()
        .into_iter()
        .map(|(k, v)| (k, WorkReviewNoteDto::from_note(&v, root_dir)))
        .collect();

    let raw_bench_accounts = state.benchmark_accounts();
    let bench_platform: BTreeMap<String, String> = raw_bench_accounts
        .iter()
        .map(|b| (b.id.clone(), b.platform.clone()))
        .collect();
    let benchmark_accounts = raw_bench_accounts
        .iter()
        .map(BenchmarkAccountDto::from)
        .collect();
    let benchmark_snapshots = state
        .benchmark_snapshots()
        .into_iter()
        .map(|(k, v)| (k, v.iter().map(BenchmarkSnapshotDto::from).collect()))
        .collect();
    let benchmark_works = state
        .benchmark_works()
        .into_iter()
        .map(|(k, v)| {
            let plat = bench_platform.get(&k).map(String::as_str).unwrap_or("");
            (k, BenchmarkWorksCacheDto::from_cache(&v, plat, image_cache))
        })
        .collect();
    let benchmark_videos = store
        .benchmark_videos_hydrated()
        .iter()
        .map(BenchmarkVideoDto::from)
        .collect();
    let publish_schedules = state
        .publish_schedules()
        .iter()
        .map(PublishScheduleDto::from)
        .collect();
    let reconciled_schedules = state.reconcile_publish_schedules(None);

    let updated_at = state
        .raw
        .get("updatedAt")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let _ = platform_by_account;

    WorkspaceSnapshotDto {
        startup_status,
        revision: store.snapshot().revision,
        state_hash: store.snapshot().hash.clone(),
        updated_at,
        state_id: store.snapshot().state_id.clone(),
        last_persist_warning: store.last_persist_warning().map(ToString::to_string),
        status_message: store.status_message().to_string(),
        safe_data_dir: root_dir.to_string_lossy().into_owned(),
        is_isolated_root: store.is_isolated_root(),
        accounts,
        platform_bindings,
        account_snapshots,
        account_csv_mappings,
        follower_works,
        follower_works_lists,
        works_fetched_days: state.works_fetched_days(),
        work_growth_history,
        work_reviews,
        benchmark_accounts,
        benchmark_snapshots,
        benchmark_works,
        benchmark_videos,
        publish_schedules,
        reconciled_schedules,
        credentials_status: cred_store.masked_status(),
        scheduler_status,
    }
}

pub fn build_error_workspace_snapshot(
    startup_status: WorkspaceStartupStatus,
    config: &AppConfig,
    cred_store: &CredentialStore,
    scheduler_status: Option<SchedulerStatusSnapshot>,
) -> WorkspaceSnapshotDto {
    WorkspaceSnapshotDto {
        startup_status,
        revision: 0,
        state_hash: String::new(),
        updated_at: None,
        state_id: String::new(),
        last_persist_warning: None,
        status_message: String::new(),
        safe_data_dir: config.paths.root_dir.to_string_lossy().into_owned(),
        is_isolated_root: config.paths.is_isolated_root,
        accounts: Vec::new(),
        platform_bindings: BTreeMap::new(),
        account_snapshots: Vec::new(),
        account_csv_mappings: Vec::new(),
        follower_works: BTreeMap::new(),
        follower_works_lists: BTreeMap::new(),
        works_fetched_days: BTreeMap::new(),
        work_growth_history: BTreeMap::new(),
        work_reviews: BTreeMap::new(),
        benchmark_accounts: Vec::new(),
        benchmark_snapshots: BTreeMap::new(),
        benchmark_works: BTreeMap::new(),
        benchmark_videos: Vec::new(),
        publish_schedules: Vec::new(),
        reconciled_schedules: ReconciledSchedulesResult {
            reconciled: BTreeMap::new(),
            calendar_entries: Vec::new(),
        },
        credentials_status: cred_store.masked_status(),
        scheduler_status,
    }
}

pub fn restore_backup_inner(
    store: &mut WorkspaceStore,
    file_name: &str,
) -> Result<String, String> {
    let clean = file_name.trim();
    if clean.is_empty()
        || clean.starts_with('.')
        || clean.contains('/')
        || clean.contains('\\')
        || clean.contains('\0')
        || clean.contains("..")
        || !clean.ends_with(".json")
    {
        return Err("备份文件名不安全或格式无效。".into());
    }
    let backups_dir = &store.paths().backups_dir;
    let dir_meta = std::fs::symlink_metadata(backups_dir)
        .map_err(|_| "找不到备份目录。".to_string())?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("拒绝从符号链接或非目录恢复备份。".into());
    }
    let canon_root =
        std::fs::canonicalize(&store.paths().root_dir).map_err(|e| e.to_string())?;
    let canon_dir = std::fs::canonicalize(backups_dir).map_err(|e| e.to_string())?;
    if !canon_dir.starts_with(&canon_root) {
        return Err("备份目录越界，已拒绝。".into());
    }

    let backup_path = backups_dir.join(clean);
    let meta = std::fs::symlink_metadata(&backup_path)
        .map_err(|_| "找不到指定的备份文件。".to_string())?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("拒绝从符号链接或非文件恢复备份。".into());
    }
    let canon_file = std::fs::canonicalize(&backup_path).map_err(|e| e.to_string())?;
    if !canon_file.starts_with(&canon_dir) {
        return Err("备份路径越界，已拒绝。".into());
    }
    store.restore_backup(&canon_file).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ping() -> &'static str {
    "pong"
}

#[tauri::command]
pub fn app_info(config: tauri::State<'_, AppConfig>) -> AppInfo {
    build_app_info(&config)
}

#[tauri::command]
pub fn workspace_startup_status(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
) -> WorkspaceStartupStatus {
    managed.startup_status()
}

#[tauri::command]
pub async fn get_workspace_snapshot(
    config: tauri::State<'_, AppConfig>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    cred_store: tauri::State<'_, ManagedCredentialStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    scheduler: tauri::State<'_, ManagedScheduler>,
) -> Result<WorkspaceSnapshotDto, String> {
    let sched_snap = Some(scheduler.scheduler.status_snapshot(Utc::now()).await);
    let startup_status = managed.startup_status();
    if !startup_status.ready {
        return Ok(build_error_workspace_snapshot(
            startup_status,
            &config,
            cred_store.inner().inner(),
            sched_snap,
        ));
    }
    managed.with_store(|store| {
        Ok(build_workspace_snapshot_from_store(
            store,
            startup_status,
            cred_store.inner().inner(),
            Some(&image_cache.cache),
            sched_snap,
        ))
    })
}

#[tauri::command]
pub fn list_backups(managed: tauri::State<'_, ManagedWorkspaceStore>) -> Result<Vec<BackupInfo>, String> {
    managed.with_store(|store| store.list_backups().map_err(|e| e.to_string()))
}

#[tauri::command]
pub fn create_backup(managed: tauri::State<'_, ManagedWorkspaceStore>) -> Result<BackupInfo, String> {
    managed.with_store(|store| {
        let path = store.create_backup().map_err(|e| e.to_string())?;
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("backup.json")
            .to_string();
        let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Ok(BackupInfo {
            file_name,
            size_bytes,
        })
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn restore_backup<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    cred_store: tauri::State<'_, ManagedCredentialStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    scheduler: tauri::State<'_, ManagedScheduler>,
    active_downloads: tauri::State<'_, ManagedActiveDownloads>,
    active_transcriptions: tauri::State<'_, ManagedActiveTranscriptions>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    file_name: String,
) -> Result<RestoreBackupResult, String> {
    let _workspace_guard = super::gateway::workspace_refresh_barrier()
        .write_owned()
        .await;
    let sched_snap = Some(scheduler.scheduler.status_snapshot(Utc::now()).await);
    let startup_status = managed.startup_status();
    let (message, revision, snapshot) = managed.with_store_mut(|store| {
        let message = restore_backup_inner(store, &file_name)?;
        super::gateway::bump_workspace_restore_epoch();
        active_downloads.cancel_all();
        active_transcriptions.cancel_all();
        let stale_video_files = undo_state.clear_and_drain_video_files();
        store.cleanup_unreferenced_benchmark_video_files(&stale_video_files);
        let rev = store.snapshot().revision;
        let snap = build_workspace_snapshot_from_store(
            store,
            startup_status,
            cred_store.inner().inner(),
            Some(&image_cache.cache),
            sched_snap,
        );
        Ok((message, rev, snap))
    })?;
    super::emit_state_updated(&app, "restore_backup", revision);
    Ok(RestoreBackupResult { message, snapshot })
}

#[tauri::command]
pub fn get_safe_data_dir(config: tauri::State<'_, AppConfig>) -> SafeDataDirDto {
    SafeDataDirDto {
        root_dir: config.paths.root_dir.to_string_lossy().into_owned(),
        backups_dir: config
            .paths
            .root_dir
            .join("backups")
            .to_string_lossy()
            .into_owned(),
        is_isolated_root: config.paths.is_isolated_root,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCorpusHitDto {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub snippet: String,
    pub brand: Option<String>,
    pub platform: Option<String>,
    pub target_tab: String,
    pub account_id: Option<String>,
    pub work_id: Option<String>,
    pub benchmark_video_id: Option<String>,
    pub timestamp_sec: Option<f64>,
    pub focus_section: Option<String>,
}

fn corpus_matches_tokens(text: &str, tokens: &[String]) -> Option<usize> {
    if text.trim().is_empty() || tokens.is_empty() {
        return None;
    }
    let lower = text.to_lowercase();
    let mut first_pos: Option<usize> = None;
    for tok in tokens {
        let pos = lower.find(tok.as_str())?;
        if first_pos.is_none_or(|prev| pos < prev) {
            first_pos = Some(pos);
        }
    }
    first_pos
}

fn extract_utf8_snippet(text: &str, lower_match_byte_hint: usize) -> String {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    if chars.is_empty() {
        return String::new();
    }
    // Lowercase match byte index may differ slightly for non-ASCII case folding, so clamp safely
    let char_idx = chars
        .iter()
        .position(|(b, _)| *b >= lower_match_byte_hint)
        .unwrap_or_else(|| chars.len().saturating_sub(1));
    let start_c = char_idx.saturating_sub(24);
    let end_c = (char_idx + 48).min(chars.len());
    let slice: String = chars[start_c..end_c].iter().map(|(_, ch)| *ch).collect();
    let clean = slice.replace(['\r', '\n'], " ").trim().to_string();
    let mut out = String::new();
    if start_c > 0 {
        out.push('…');
    }
    out.push_str(&clean);
    if end_c < chars.len() {
        out.push('…');
    }
    out
}

/// Upper bound for a clock token, in seconds (100 hours).
///
/// Transcripts and notes are free-form text that may contain any bracketed
/// digits, so the arithmetic below must not overflow: `hrs * 3600` wraps
/// silently in release builds (and panics in debug) for large `u64` inputs.
/// Anything past this bound is not a real timestamp anyway.
const MAX_CLOCK_TOKEN_SECS: u64 = 100 * 3600;

fn parse_clock_token_secs(raw: &str) -> Option<f64> {
    let parts: Vec<&str> = raw.trim().split(':').collect();
    let total = match parts.len() {
        2 => {
            let mins: u64 = parts[0].parse().ok()?;
            let secs: u64 = parts[1].parse().ok()?;
            if secs >= 60 {
                return None;
            }
            mins.checked_mul(60)?.checked_add(secs)?
        }
        3 => {
            let hrs: u64 = parts[0].parse().ok()?;
            let mins: u64 = parts[1].parse().ok()?;
            let secs: u64 = parts[2].parse().ok()?;
            if mins >= 60 || secs >= 60 {
                return None;
            }
            hrs
                .checked_mul(3600)?
                .checked_add(mins.checked_mul(60)?)?
                .checked_add(secs)?
        }
        _ => return None,
    };
    if total > MAX_CLOCK_TOKEN_SECS {
        return None;
    }
    Some(total as f64)
}

fn extract_nearest_timestamp_secs(text: &str, lower_match_hint: usize) -> Option<f64> {
    let bytes = text.as_bytes();
    let mut safe_end = lower_match_hint.saturating_add(48).min(bytes.len());
    while safe_end > 0 && !text.is_char_boundary(safe_end) {
        safe_end -= 1;
    }
    let prefix = &text[..safe_end];
    let mut best: Option<f64> = None;
    let mut cursor = 0usize;
    while let Some(open_rel) = prefix[cursor..].find('[') {
        let open_idx = cursor + open_rel;
        if let Some(close_rel) = prefix[open_idx + 1..].find(']') {
            let inner = &prefix[open_idx + 1..open_idx + 1 + close_rel];
            if let Some(sec) = parse_clock_token_secs(inner) {
                if open_idx <= lower_match_hint || best.is_none() {
                    best = Some(sec);
                }
            }
            cursor = open_idx + 1 + close_rel + 1;
        } else {
            break;
        }
    }
    best
}

pub fn search_workspace_corpus_in_store(
    store: &WorkspaceStore,
    query: &str,
    brand: Option<&str>,
    limit: Option<usize>,
) -> Vec<WorkspaceCorpusHitDto> {
    let trimmed = query.trim();
    if trimmed.chars().count() < 2 {
        return Vec::new();
    }
    let tokens: Vec<String> = trimmed
        .split_whitespace()
        .map(|t| t.to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() {
        return Vec::new();
    }
    let max_hits = limit.unwrap_or(20).clamp(1, 50);
    let brand_filter = brand.map(str::trim).filter(|b| !b.is_empty());
    let state = store.state();
    let root_dir = &store.paths().root_dir;

    let accounts = state.accounts();
    let account_by_id: BTreeMap<String, AccountRecord> = accounts
        .iter()
        .map(|a| (a.id.clone(), a.clone()))
        .collect();
    let mut work_meta: BTreeMap<String, (AccountRecord, String)> = BTreeMap::new();
    for acc in &accounts {
        for cw in state.follower_works(&acc.id) {
            let full_id = format!("{}:{}", acc.id, cw.work.id);
            work_meta.insert(full_id, (acc.clone(), cw.work.title.clone()));
            work_meta
                .entry(cw.work.id.clone())
                .or_insert_with(|| (acc.clone(), cw.work.title.clone()));
        }
    }

    let mut hits = Vec::new();

    // 1. Search workReviews
    for (work_key, review) in state.work_reviews() {
        let meta = work_meta.get(&work_key);
        let acc_brand = meta.map(|(a, _)| a.brand.as_str());
        if let Some(bf) = brand_filter {
            if acc_brand != Some(bf) {
                continue;
            }
        }
        let combined = [review.shortcomings.as_str(), review.improvements.as_str()].join(" · ");
        let Some(pos) = corpus_matches_tokens(&combined, &tokens) else {
            continue;
        };
        let (acc_id, work_id, title, plat) = match meta {
            Some((a, wt)) => (
                Some(a.id.clone()),
                Some(work_key.clone()),
                wt.clone(),
                Some(a.platform.clone()),
            ),
            None => (None, Some(work_key.clone()), work_key.clone(), None),
        };
        hits.push(WorkspaceCorpusHitDto {
            id: format!("corpus:review:{work_key}"),
            kind: "reviewNote".into(),
            title,
            subtitle: format!(
                "{}复盘笔记",
                plat.as_deref().map(|p| format!("{p} · ")).unwrap_or_default()
            ),
            snippet: extract_utf8_snippet(&combined, pos),
            brand: acc_brand.map(ToString::to_string),
            platform: plat,
            target_tab: "review".into(),
            account_id: acc_id,
            work_id,
            benchmark_video_id: None,
            timestamp_sec: None,
            focus_section: None,
        });
    }

    // 2. Search local comments & cached AI insights
    for acc in &accounts {
        if let Some(bf) = brand_filter {
            if acc.brand != bf {
                continue;
            }
        }
        for cw in state.follower_works(&acc.id) {
            let Ok(Some(cfile)) =
                crate::ai::comments::load_work_comments(root_dir, &acc.id, &cw.work.id)
            else {
                continue;
            };
            if let Some(ref insight) = cfile.ai_insight {
                let insight_text = [
                    insight.praise_points.join("；"),
                    insight.pain_points.join("；"),
                    insight.topic_ideas.join("；"),
                    insight.next_improvement.clone(),
                ]
                .join(" · ");
                if let Some(pos) = corpus_matches_tokens(&insight_text, &tokens) {
                    hits.push(WorkspaceCorpusHitDto {
                        id: format!("corpus:cinsight:{}:{}", acc.id, cw.work.id),
                        kind: "commentInsight".into(),
                        title: cw.work.title.clone(),
                        subtitle: format!("{} · 评论区 AI 洞察", acc.platform),
                        snippet: extract_utf8_snippet(&insight_text, pos),
                        brand: Some(acc.brand.clone()),
                        platform: Some(acc.platform.clone()),
                        target_tab: "review".into(),
                        account_id: Some(acc.id.clone()),
                        work_id: Some(format!("{}:{}", acc.id, cw.work.id)),
                        benchmark_video_id: None,
                        timestamp_sec: None,
                        focus_section: Some("comments".into()),
                    });
                }
            }
            for comment in cfile.comments.iter().take(300) {
                let c_text = format!("{}：{}", comment.author, comment.text);
                if let Some(pos) = corpus_matches_tokens(&c_text, &tokens) {
                    hits.push(WorkspaceCorpusHitDto {
                        id: format!("corpus:comment:{}:{}:{}", acc.id, cw.work.id, comment.id),
                        kind: "comment".into(),
                        title: cw.work.title.clone(),
                        subtitle: format!(
                            "{} · 评论（{} · {} 赞）",
                            acc.platform,
                            comment.author,
                            comment.likes.unwrap_or(0)
                        ),
                        snippet: extract_utf8_snippet(&c_text, pos),
                        brand: Some(acc.brand.clone()),
                        platform: Some(acc.platform.clone()),
                        target_tab: "review".into(),
                        account_id: Some(acc.id.clone()),
                        work_id: Some(format!("{}:{}", acc.id, cw.work.id)),
                        benchmark_video_id: None,
                        timestamp_sec: None,
                        focus_section: Some("comments".into()),
                    });
                    break;
                }
            }
        }
    }
    let _ = account_by_id;

    // 3. Search benchmark videos (notes + cold/inline transcript + AI breakdown)
    for bv in store.benchmark_videos_hydrated() {
        let bv_title = if bv.title.trim().is_empty() {
            bv.author.clone()
        } else {
            bv.title.clone()
        };
        if let Some(pos) = corpus_matches_tokens(&bv.notes, &tokens) {
            hits.push(WorkspaceCorpusHitDto {
                id: format!("corpus:bm-note:{}", bv.id),
                kind: "benchmarkNote".into(),
                title: bv_title.clone(),
                subtitle: format!("{} · 对标笔记", bv.platform),
                snippet: extract_utf8_snippet(&bv.notes, pos),
                brand: None,
                platform: Some(bv.platform.clone()),
                target_tab: "benchmarks".into(),
                account_id: None,
                work_id: None,
                benchmark_video_id: Some(bv.id.clone()),
                timestamp_sec: extract_nearest_timestamp_secs(&bv.notes, pos),
                focus_section: None,
            });
        }
        if let Some(pos) = corpus_matches_tokens(&bv.transcript, &tokens) {
            hits.push(WorkspaceCorpusHitDto {
                id: format!("corpus:bm-tr:{}", bv.id),
                kind: "benchmarkTranscript".into(),
                title: bv_title.clone(),
                subtitle: format!("{} · 对标逐字稿", bv.platform),
                snippet: extract_utf8_snippet(&bv.transcript, pos),
                brand: None,
                platform: Some(bv.platform.clone()),
                target_tab: "benchmarks".into(),
                account_id: None,
                work_id: None,
                benchmark_video_id: Some(bv.id.clone()),
                timestamp_sec: extract_nearest_timestamp_secs(&bv.transcript, pos),
                focus_section: None,
            });
        }
        if let Some(pos) = corpus_matches_tokens(&bv.ai_breakdown, &tokens) {
            hits.push(WorkspaceCorpusHitDto {
                id: format!("corpus:bm-ai:{}", bv.id),
                kind: "benchmarkAi".into(),
                title: bv_title,
                subtitle: format!("{} · 对标 AI 拆解", bv.platform),
                snippet: extract_utf8_snippet(&bv.ai_breakdown, pos),
                brand: None,
                platform: Some(bv.platform),
                target_tab: "benchmarks".into(),
                account_id: None,
                work_id: None,
                benchmark_video_id: Some(bv.id),
                timestamp_sec: extract_nearest_timestamp_secs(&bv.ai_breakdown, pos),
                focus_section: None,
            });
        }
    }

    hits.truncate(max_hits);
    hits
}

#[tauri::command]
pub fn search_workspace_corpus(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    query: String,
    brand: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<WorkspaceCorpusHitDto>, String> {
    managed.with_store(|store| {
        Ok(search_workspace_corpus_in_store(
            store,
            &query,
            brand.as_deref(),
            limit,
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::CachedRemoteImage;
    use crate::state::FollowerWork;

    #[test]
    fn benchmark_works_cache_maps_cached_cover_url() {
        let dir = tempfile::tempdir().unwrap();
        let cache = RemoteImageCache::new(dir.path());
        let key = RemoteImageCache::work_cover_file_key("B站", "bv-cover");
        cache
            .install(
                ImageFolder::WorkCovers,
                &key,
                &CachedRemoteImage {
                    contents: vec![0xFF, 0xD8, 0xFF],
                    file_extension: "jpg".into(),
                    content_type: "image/jpeg".into(),
                    source_fingerprint: None,
                },
            )
            .unwrap();
        let cache_data = BenchmarkWorksCache {
            fetched_at: None,
            works: vec![CachedFollowerWork {
                work: FollowerWork {
                    id: "bv-cover".into(),
                    title: "封面作品".into(),
                    url: None,
                    published_at: None,
                    views: None,
                    likes: None,
                    comments: None,
                    shares: None,
                    collects: None,
                },
                fetched_at: None,
                previous_values: None,
                page_index: None,
            }],
        };
        let dto = BenchmarkWorksCacheDto::from_cache(&cache_data, "B站", Some(&cache));
        assert!(dto.works[0].cover_url.is_some());
    }

    #[test]
    fn search_workspace_corpus_finds_reviews_comments_insights_and_cold_transcript_timestamps() {
        let dir = tempfile::tempdir().unwrap();
        let now = chrono::Utc::now();
        let mut store = crate::state::WorkspaceStore::open(dir.path(), true).unwrap();

        let acc = store
            .create_account(
                "检索品牌",
                "B站",
                "检索主号",
                Some("https://space.bilibili.com/777"),
                Some("note"),
                Some("777"),
            )
            .unwrap();
        store
            .state_mut()
            .merge_follower_works(
                &acc.id,
                "B站",
                "777",
                None,
                vec![FollowerWork {
                    id: "w_search_1".into(),
                    title: "脚本拆解测试作品".into(),
                    url: None,
                    published_at: Some(now),
                    views: Some(500),
                    likes: Some(40),
                    comments: Some(3),
                    shares: Some(1),
                    collects: Some(2),
                }],
                crate::state::WorksListState {
                    binding: "777".into(),
                    seen: vec!["w_search_1".into()],
                    seen_count_hint: Some(1),
                    complete: true,
                    resume: None,
                    retry_after: None,
                },
                now,
            );
        store
            .save_work_review(
                &format!("{}:w_search_1", acc.id),
                None,
                "开场节奏拖沓导致留存偏低",
                "下次前3秒给视觉对比",
                now,
            )
            .unwrap();

        crate::ai::comments::save_work_comments(
            dir.path(),
            &crate::ai::comments::WorkCommentFile {
                platform: "B站".into(),
                account_id: acc.id.clone(),
                work_id: "w_search_1".into(),
                fetched_at: now,
                total: Some(1),
                truncated: false,
                closed: None,
                comments: vec![crate::ai::comments::WorkComment {
                    id: "c1".into(),
                    author: "观众甲".into(),
                    text: "请问黄金三秒模板在哪里下载".into(),
                    time: None,
                    time_approximate: None,
                    time_text: None,
                    likes: Some(15),
                    ip: None,
                    reply_total: None,
                    replies: None,
                }],
                ai_insight: Some(crate::ai::AiCommentInsight {
                    generated_at: "2026-12-03T00:00:00Z".into(),
                    analyzed_comment_count: 1,
                    praise_points: vec!["节奏紧凑".into()],
                    pain_points: vec!["黄金三秒模板找不到".into()],
                    topic_ideas: vec!["黄金三秒模板实操演示".into()],
                    next_improvement: "置顶留言放模板链接".into(),
                }),
            },
        )
        .unwrap();

        let bv = store
            .add_benchmark_video(
                "B站",
                "https://www.bilibili.com/video/BV1search",
                Some("BV1search"),
                "对标博主",
                "爆款拆解案例",
                "",
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                now,
            )
            .unwrap();
        store
            .update_benchmark_video(&bv.id, now, |v| {
                v.transcript = "[01:15] 这一段黄金三秒反转特别有效\n[02:00] 收尾行动号召".into();
                v.ai_breakdown = "AI 总结：前段强反转".into();
            })
            .unwrap();

        let hits = search_workspace_corpus_in_store(&store, "黄金三秒", Some("检索品牌"), Some(20));
        assert!(hits.iter().any(|h| h.kind == "commentInsight" && h.focus_section.as_deref() == Some("comments")));
        assert!(hits.iter().any(|h| h.kind == "comment" && h.focus_section.as_deref() == Some("comments")));
        let bv_hit = hits.iter().find(|h| h.kind == "benchmarkTranscript").unwrap();
        assert_eq!(bv_hit.timestamp_sec, Some(75.0));

        // Review note hit & UTF-8 Chinese snippet boundary safety
        let review_hits = search_workspace_corpus_in_store(&store, "视觉对比", None, Some(20));
        assert!(review_hits.iter().any(|h| h.kind == "reviewNote" && !h.snippet.is_empty()));
    }

    #[test]
    fn parse_clock_token_never_overflows_on_huge_digits() {
        // Free-form transcripts can contain arbitrary bracketed digits. These used to
        // overflow `u64` (silent wrap in release, panic in debug).
        assert_eq!(parse_clock_token_secs("18446744073709551:00:00"), None);
        assert_eq!(parse_clock_token_secs("999999999999999999999:00:00"), None);
        assert_eq!(parse_clock_token_secs("307445734561825860:00"), None);
        assert_eq!(parse_clock_token_secs("18446744073709551615:59"), None);
        // Real timestamps still parse.
        assert_eq!(parse_clock_token_secs("01:15"), Some(75.0));
        assert_eq!(parse_clock_token_secs("1:02:03"), Some(3723.0));
        assert_eq!(parse_clock_token_secs("00:00"), Some(0.0));
        // Rejects out-of-range minute/second fields and malformed input.
        assert_eq!(parse_clock_token_secs("01:75"), None);
        assert_eq!(parse_clock_token_secs("01:75:00"), None);
        assert_eq!(parse_clock_token_secs("01:00:75"), None);
        assert_eq!(parse_clock_token_secs("abc"), None);
        assert_eq!(parse_clock_token_secs("1:2:3:4"), None);
        assert_eq!(parse_clock_token_secs(""), None);
    }
}
