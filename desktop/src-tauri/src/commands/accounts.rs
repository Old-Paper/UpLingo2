use super::emit_state_updated;
use super::workspace::{
    AccountCsvMappingDto, AccountDto, AccountSnapshotDto, BenchmarkAccountDto, BenchmarkVideoDto,
    PublishScheduleDto, WorkGrowthSampleDto, WorkReviewNoteDto,
};
use crate::ai::comments::{
    load_work_comments as read_comments_file, save_work_comments as write_comments_file,
    LocalCommentInsights, WorkCommentFile,
};
use crate::state::mutations::{PublishScheduleCreateExtras, PublishScheduleUpdateExtras};
use crate::state::numeric::ChineseNumberParser;
use crate::state::{
    AccountSnapshotStatus, AgentInboxScanReport, CsvImportPreview, PublishScheduleRollbackItem,
    ReconciledSchedulesResult, RecordSnapshotParams,
};
use serde::{Deserialize, Deserializer, Serialize};
use crate::{
    ManagedAccountUndo, ManagedActiveDownloads, ManagedActiveTranscriptions, ManagedImageCache,
    ManagedWorkspaceStore,
};
use chrono::Utc;
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountInput {
    pub brand: String,
    pub platform: String,
    pub display_name: String,
    pub url: Option<String>,
    pub notes: Option<String>,
    pub follower_binding_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountInput {
    pub id: String,
    pub brand: Option<String>,
    pub platform: Option<String>,
    pub display_name: Option<String>,
    pub url: Option<String>,
    pub notes: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAccountResult {
    pub undo_id: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoDeleteResult {
    pub restored_account_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindAccountInput {
    pub id: String,
    pub platform: String,
    pub remote_id: String,
    pub display_name: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordSnapshotInput {
    pub account_id: String,
    pub date: String,
    pub followers: Option<i64>,
    pub followers_raw: Option<String>,
    pub views: Option<i64>,
    pub views_raw: Option<String>,
    pub likes: Option<i64>,
    pub likes_raw: Option<String>,
    pub works: Option<i64>,
    pub works_raw: Option<String>,
    pub source: Option<String>,
    pub captured_at: Option<String>,
    pub status_override: Option<String>,
    #[serde(default)]
    pub replace_snapshot_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordSnapshotResultDto {
    pub snapshot: Option<AccountSnapshotDto>,
    pub kept_existing: bool,
    pub conflict_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSnapshotDto {
    pub snapshot: AccountSnapshotDto,
    pub newer_active_conflict: Option<AccountSnapshotDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCsvInput {
    pub csv_text: String,
    pub account_id: String,
    pub mapping: AccountCsvMappingDto,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitCsvInput {
    pub csv_text: String,
    pub account_id: String,
    pub mapping: AccountCsvMappingDto,
    pub file_name: String,
    pub source_override: Option<String>,
    pub status_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitCsvResult {
    pub imported_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkReviewInput {
    pub work_id: String,
    pub local_video_path: Option<String>,
    pub shortcomings: String,
    pub improvements: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkCommentsResultDto {
    pub file: Option<WorkCommentFile>,
    pub insights: Option<LocalCommentInsights>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePublishScheduleInput {
    pub title: String,
    pub brand: String,
    pub platforms: Vec<String>,
    pub scheduled_day: String,
    pub status: Option<String>,
    pub notes: Option<String>,
    pub benchmark_video_id: Option<String>,
    pub linked_work_id: Option<String>,
    #[serde(default)]
    pub origin_type: Option<String>,
    #[serde(default)]
    pub benchmark_clip_range: Option<[f64; 2]>,
    #[serde(default)]
    pub hook_archetype: Option<String>,
    #[serde(default)]
    pub platform_variants: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub triage_state: Option<String>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePublishScheduleInput {
    pub id: String,
    pub title: Option<String>,
    pub brand: Option<String>,
    pub platforms: Option<Vec<String>>,
    pub scheduled_day: Option<String>,
    pub status: Option<String>,
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub benchmark_video_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub linked_work_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub origin_type: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub benchmark_clip_range: Option<Option<[f64; 2]>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub hook_archetype: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub platform_variants: Option<Option<BTreeMap<String, String>>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub triage_state: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishScheduleRollbackItemDto {
    pub id: String,
    pub scheduled_day: String,
    pub status: String,
    #[serde(default)]
    pub triage_state: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrioritizePublishScheduleInput {
    #[serde(default)]
    pub schedule_id: Option<String>,
    pub target_day: String,
    #[serde(default)]
    pub create: Option<CreatePublishScheduleInput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrioritizePublishScheduleResultDto {
    pub prioritized: PublishScheduleDto,
    pub created_id: Option<String>,
    pub shifted_count: usize,
    pub rollback: Vec<PublishScheduleRollbackItemDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePublishSchedulesBatchInput {
    #[serde(default)]
    pub delete_id: Option<String>,
    pub restore: Vec<PublishScheduleRollbackItemDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddBenchmarkAccountInput {
    pub platform: String,
    pub binding: String,
    pub name: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddBenchmarkVideoInput {
    pub platform: String,
    pub source_url: String,
    pub canonical_id: Option<String>,
    pub author: Option<String>,
    pub title: Option<String>,
    pub summary_text: Option<String>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub source_benchmark_account_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBenchmarkVideoInput {
    pub id: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub summary_text: Option<String>,
    pub notes: Option<String>,
    pub transcript: Option<String>,
    pub ai_breakdown: Option<String>,
}

#[tauri::command]
pub fn create_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    input: CreateAccountInput,
) -> Result<AccountDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .create_account(
                &input.brand,
                &input.platform,
                &input.display_name,
                input.url.as_deref(),
                input.notes.as_deref(),
                input.follower_binding_id.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok((
            AccountDto::from_record(&rec, Some(&image_cache.cache)),
            store.snapshot().revision,
        ))
    })?;
    emit_state_updated(&app, "create_account", rev);
    Ok(dto)
}

#[tauri::command]
pub async fn update_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    input: UpdateAccountInput,
) -> Result<AccountDto, String> {
    let _account_guard = super::gateway::account_refresh_lock(&input.id)
        .lock_owned()
        .await;
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .update_account(
                &input.id,
                input.brand.as_deref(),
                input.platform.as_deref(),
                input.display_name.as_deref(),
                input.url.as_deref(),
                input.notes.as_deref(),
                input.enabled,
            )
            .map_err(|e| e.to_string())?;
        Ok((
            AccountDto::from_record(&rec, Some(&image_cache.cache)),
            store.snapshot().revision,
        ))
    })?;
    emit_state_updated(&app, "update_account", rev);
    Ok(dto)
}

#[tauri::command]
pub async fn set_account_enabled<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    id: String,
    enabled: bool,
) -> Result<AccountDto, String> {
    let _account_guard = super::gateway::account_refresh_lock(&id).lock_owned().await;
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .set_account_enabled(&id, enabled)
            .map_err(|e| e.to_string())?;
        Ok((
            AccountDto::from_record(&rec, Some(&image_cache.cache)),
            store.snapshot().revision,
        ))
    })?;
    emit_state_updated(&app, "set_account_enabled", rev);
    Ok(dto)
}

#[tauri::command]
pub fn rename_brand<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    from: String,
    to: String,
) -> Result<Vec<AccountDto>, String> {
    let (list, rev) = managed.with_store_mut(|store| {
        let accounts = store.rename_brand(&from, &to).map_err(|e| e.to_string())?;
        let dtos = accounts
            .iter()
            .map(|a| AccountDto::from_record(a, Some(&image_cache.cache)))
            .collect();
        Ok((dtos, store.snapshot().revision))
    })?;
    emit_state_updated(&app, "rename_brand", rev);
    Ok(list)
}

#[tauri::command]
pub async fn delete_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    id: String,
) -> Result<DeleteAccountResult, String> {
    let _account_guard = super::gateway::account_refresh_lock(&id).lock_owned().await;
    let (tombstone, rev) = managed.with_store_mut(|store| {
        let tomb = store
            .delete_account_for_undo(&id)
            .map_err(|e| e.to_string())?;
        Ok((tomb, store.snapshot().revision))
    })?;
    let res = DeleteAccountResult {
        undo_id: tombstone.undo_id.clone(),
        display_name: tombstone.display_name.clone(),
    };
    {
        let mut guard = undo_state
            .last_deleted
            .lock()
            .map_err(|_| "undo lock poisoned".to_string())?;
        *guard = Some(tombstone);
    }
    emit_state_updated(&app, "delete_account", rev);
    Ok(res)
}

#[tauri::command]
pub async fn undo_delete_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    undo_id: Option<String>,
) -> Result<UndoDeleteResult, String> {
    let target_account_id = {
        let guard = undo_state
            .last_deleted
            .lock()
            .map_err(|_| "undo lock poisoned".to_string())?;
        let Some(ref current) = *guard else {
            return Err("没有可撤销的删除操作。".into());
        };
        if let Some(ref requested) = undo_id {
            if current.undo_id != *requested {
                return Err("撤销编号已过期或不匹配。".into());
            }
        }
        current.account_id.clone()
    };

    let _account_guard = super::gateway::account_refresh_lock(&target_account_id)
        .lock_owned()
        .await;

    let tombstone = {
        let mut guard = undo_state
            .last_deleted
            .lock()
            .map_err(|_| "undo lock poisoned".to_string())?;
        let Some(ref current) = *guard else {
            return Err("没有可撤销的删除操作。".into());
        };
        if let Some(ref requested) = undo_id {
            if current.undo_id != *requested {
                return Err("撤销编号已过期或不匹配。".into());
            }
        }
        if current.account_id != target_account_id {
            return Err("撤销目标已变更，请重试。".into());
        }
        guard.take().expect("checked Some")
    };

    let restore_res = managed.with_store_mut(|store| {
        let rec = store
            .restore_deleted_account(&tombstone)
            .map_err(|e| e.to_string())?;
        Ok((rec.id, store.snapshot().revision))
    });

    match restore_res {
        Ok((restored_account_id, rev)) => {
            emit_state_updated(&app, "restore_deleted_account", rev);
            Ok(UndoDeleteResult {
                restored_account_id,
            })
        }
        Err(err) => {
            if let Ok(mut guard) = undo_state.last_deleted.lock() {
                *guard = Some(tombstone);
            }
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn bind_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    image_cache: tauri::State<'_, ManagedImageCache>,
    input: BindAccountInput,
) -> Result<AccountDto, String> {
    let _account_guard = super::gateway::account_refresh_lock(&input.id)
        .lock_owned()
        .await;
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .bind_account(
                &input.id,
                &input.platform,
                &input.remote_id,
                input.display_name.as_deref(),
                input.url.as_deref(),
            )
            .map_err(|e| e.to_string())?;
        Ok((
            AccountDto::from_record(&rec, Some(&image_cache.cache)),
            store.snapshot().revision,
        ))
    })?;
    emit_state_updated(&app, "bind_account", rev);
    Ok(dto)
}

#[tauri::command]
pub async fn unbind_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    id: String,
) -> Result<bool, String> {
    let _account_guard = super::gateway::account_refresh_lock(&id).lock_owned().await;
    let (removed, rev) = managed.with_store_mut(|store| {
        let ok = store.unbind_account(&id).map_err(|e| e.to_string())?;
        Ok((ok, store.snapshot().revision))
    })?;
    if removed {
        emit_state_updated(&app, "unbind_account", rev);
    }
    Ok(removed)
}

#[tauri::command]
pub fn parse_chinese_number(raw: String, field_name: Option<String>) -> Result<i64, String> {
    ChineseNumberParser::parse_int(&raw, field_name.as_deref().unwrap_or("数值"))
}

#[tauri::command]
pub fn normalize_civil_date(raw: String) -> Result<String, String> {
    ChineseNumberParser::normalize_date(&raw)
}

#[tauri::command]
pub fn record_account_snapshot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: RecordSnapshotInput,
) -> Result<RecordSnapshotResultDto, String> {
    let followers = if let Some(ref raw) = input.followers_raw {
        ChineseNumberParser::parse_int(raw, "粉丝数")?
    } else if let Some(val) = input.followers {
        if val < 0 {
            return Err("粉丝数不能为负数".into());
        }
        val
    } else {
        return Err("粉丝数不能为空".into());
    };

    let views = match input.views_raw.as_deref() {
        Some(raw) => ChineseNumberParser::parse_optional_int(raw, "播放")?,
        None => input.views,
    };
    let likes = match input.likes_raw.as_deref() {
        Some(raw) => ChineseNumberParser::parse_optional_int(raw, "获赞")?,
        None => input.likes,
    };
    let works = match input.works_raw.as_deref() {
        Some(raw) => ChineseNumberParser::parse_optional_int(raw, "作品")?,
        None => input.works,
    };

    let status_override = input
        .status_override
        .as_deref()
        .map(AccountSnapshotStatus::from_str_lossy);

    let params = RecordSnapshotParams {
        account_id: input.account_id,
        date: input.date,
        followers,
        views,
        likes,
        works,
        source: input.source.unwrap_or_else(|| "manual".into()),
        captured_at: input.captured_at,
        status_override,
        submitted_by: None,
        submitted_at: None,
        replace_snapshot_id: input.replace_snapshot_id,
    };

    let (dto, rev) = managed.with_store_mut(|store| {
        let outcome = store
            .record_account_snapshot(params, Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((
            RecordSnapshotResultDto {
                snapshot: outcome.snapshot.as_ref().map(AccountSnapshotDto::from),
                kept_existing: outcome.kept_existing,
                conflict_pending: outcome.conflict_pending,
            },
            store.snapshot().revision,
        ))
    })?;
    emit_state_updated(&app, "record_account_snapshot", rev);
    Ok(dto)
}

#[tauri::command]
pub fn delete_account_snapshot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    id: String,
) -> Result<bool, String> {
    let (deleted, rev) = managed.with_store_mut(|store| {
        let ok = store
            .delete_account_snapshot(&id)
            .map_err(|e| e.to_string())?;
        Ok((ok, store.snapshot().revision))
    })?;
    if deleted {
        emit_state_updated(&app, "delete_account_snapshot", rev);
    }
    Ok(deleted)
}

#[tauri::command]
pub fn list_pending_snapshots(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    account_id: Option<String>,
) -> Result<Vec<PendingSnapshotDto>, String> {
    managed.with_store(|store| {
        let list = store
            .list_pending_snapshots(account_id.as_deref())
            .into_iter()
            .map(|p| PendingSnapshotDto {
                snapshot: AccountSnapshotDto::from(&p.snapshot),
                newer_active_conflict: p
                    .newer_active_conflict
                    .as_ref()
                    .map(AccountSnapshotDto::from),
            })
            .collect();
        Ok(list)
    })
}

#[tauri::command]
pub fn approve_pending_snapshot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    id: String,
    force: Option<bool>,
) -> Result<AccountSnapshotDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .approve_pending_snapshot(&id, force.unwrap_or(false), Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((AccountSnapshotDto::from(&rec), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "approve_pending_snapshot", rev);
    Ok(dto)
}

#[tauri::command]
pub fn reject_pending_snapshot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    id: String,
    reason: Option<String>,
) -> Result<AccountSnapshotDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .reject_pending_snapshot(&id, reason.as_deref(), Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((AccountSnapshotDto::from(&rec), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "reject_pending_snapshot", rev);
    Ok(dto)
}

#[tauri::command]
pub fn scan_agent_inbox<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
) -> Result<AgentInboxScanReport, String> {
    let (report, rev) = managed.with_store_mut(|store| {
        let rep = store
            .scan_agent_inbox(Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((rep, store.snapshot().revision))
    })?;
    if report.imported_count > 0 {
        emit_state_updated(&app, "scan_agent_inbox", rev);
    }
    Ok(report)
}

#[tauri::command]
pub fn save_csv_mapping<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: AccountCsvMappingDto,
) -> Result<AccountCsvMappingDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let saved = store
            .save_csv_mapping(input.into())
            .map_err(|e| e.to_string())?;
        Ok((
            AccountCsvMappingDto::from(&saved),
            store.snapshot().revision,
        ))
    })?;
    emit_state_updated(&app, "save_csv_mapping", rev);
    Ok(dto)
}

#[tauri::command]
pub fn preview_csv_import(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: PreviewCsvInput,
) -> Result<CsvImportPreview, String> {
    managed.with_store(|store| {
        store
            .preview_csv_import(&input.csv_text, &input.account_id, &input.mapping.into())
            .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn commit_csv_import<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: CommitCsvInput,
) -> Result<CommitCsvResult, String> {
    let status_override = input
        .status_override
        .as_deref()
        .map(AccountSnapshotStatus::from_str_lossy);
    let (imported_count, rev) = managed.with_store_mut(|store| {
        let count = store
            .commit_csv_import(
                &input.csv_text,
                &input.account_id,
                &input.mapping.into(),
                &input.file_name,
                input.source_override.as_deref(),
                status_override,
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        Ok((count, store.snapshot().revision))
    })?;
    emit_state_updated(&app, "commit_csv_import", rev);
    Ok(CommitCsvResult { imported_count })
}

#[tauri::command]
pub fn save_work_review<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: SaveWorkReviewInput,
) -> Result<Option<WorkReviewNoteDto>, String> {
    let (dto, rev, changed) = managed.with_store_mut(|store| {
        let before_rev = store.snapshot().revision;
        let saved = store
            .save_work_review(
                &input.work_id,
                input.local_video_path.as_deref(),
                &input.shortcomings,
                &input.improvements,
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        let after_rev = store.snapshot().revision;
        let root_dir = store.paths().root_dir.clone();
        Ok((
            saved
                .as_ref()
                .map(|n| WorkReviewNoteDto::from_note(n, &root_dir)),
            after_rev,
            after_rev != before_rev,
        ))
    })?;
    if changed {
        emit_state_updated(&app, "save_work_review", rev);
    }
    Ok(dto)
}

#[tauri::command]
pub fn load_work_comments(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    account_id: String,
    work_id: String,
) -> Result<WorkCommentsResultDto, String> {
    let root_dir = managed.with_store(|store| Ok(store.paths().root_dir.clone()))?;
    let file = read_comments_file(&root_dir, &account_id, &work_id).map_err(|e| e.to_string())?;
    let insights = file
        .as_ref()
        .filter(|f| !f.comments.is_empty())
        .map(|f| LocalCommentInsights::make(&f.comments, 8, 5));
    Ok(WorkCommentsResultDto { file, insights })
}

#[tauri::command]
pub fn save_work_comments(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    file: WorkCommentFile,
) -> Result<WorkCommentsResultDto, String> {
    let root_dir = managed.with_store(|store| Ok(store.paths().root_dir.clone()))?;
    write_comments_file(&root_dir, &file).map_err(|e| e.to_string())?;
    let insights =
        (!file.comments.is_empty()).then(|| LocalCommentInsights::make(&file.comments, 8, 5));
    Ok(WorkCommentsResultDto {
        file: Some(file),
        insights,
    })
}

#[tauri::command]
pub fn get_work_growth_history(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    account_id: String,
    work_id: Option<String>,
) -> Result<BTreeMap<String, Vec<WorkGrowthSampleDto>>, String> {
    managed.with_store(|store| {
        let all = store.state().follower_work_history();
        let Some(works_map) = all.get(&account_id) else {
            return Ok(BTreeMap::new());
        };
        let filtered = works_map
            .iter()
            .filter(|(wid, _)| work_id.as_deref().is_none_or(|target| *wid == target))
            .map(|(wid, samples)| {
                (
                    wid.clone(),
                    samples.iter().map(WorkGrowthSampleDto::from).collect(),
                )
            })
            .collect();
        Ok(filtered)
    })
}

#[tauri::command]
pub fn create_publish_schedule<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: CreatePublishScheduleInput,
) -> Result<PublishScheduleDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .create_publish_schedule_with_extras(
                &input.title,
                &input.brand,
                input.platforms,
                &input.scheduled_day,
                input.status.as_deref(),
                input.notes.as_deref(),
                input.benchmark_video_id.as_deref(),
                input.linked_work_id.as_deref(),
                PublishScheduleCreateExtras {
                    origin_type: input.origin_type.as_deref(),
                    benchmark_clip_range: input.benchmark_clip_range,
                    hook_archetype: input.hook_archetype.as_deref(),
                    platform_variants: input.platform_variants,
                    triage_state: input.triage_state.as_deref(),
                },
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        Ok((PublishScheduleDto::from(&rec), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "create_publish_schedule", rev);
    Ok(dto)
}

#[tauri::command]
pub fn update_publish_schedule<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: UpdatePublishScheduleInput,
) -> Result<PublishScheduleDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let rec = store
            .update_publish_schedule_with_extras(
                &input.id,
                input.title.as_deref(),
                input.brand.as_deref(),
                input.platforms,
                input.scheduled_day.as_deref(),
                input.status.as_deref(),
                input.notes.as_deref(),
                input.benchmark_video_id.as_ref().map(|o| o.as_deref()),
                input.linked_work_id.as_ref().map(|o| o.as_deref()),
                PublishScheduleUpdateExtras {
                    origin_type: input.origin_type.as_ref().map(|o| o.as_deref()),
                    benchmark_clip_range: input.benchmark_clip_range,
                    hook_archetype: input.hook_archetype.as_ref().map(|o| o.as_deref()),
                    platform_variants: input.platform_variants,
                    triage_state: input.triage_state.as_ref().map(|o| o.as_deref()),
                },
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        Ok((PublishScheduleDto::from(&rec), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "update_publish_schedule", rev);
    Ok(dto)
}

#[tauri::command]
pub fn prioritize_publish_schedule<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: PrioritizePublishScheduleInput,
) -> Result<PrioritizePublishScheduleResultDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let outcome = if let Some(c) = input.create {
            store
                .prioritize_publish_schedule(
                    input.schedule_id.as_deref(),
                    &input.target_day,
                    Some(crate::state::PrioritizePublishCreateInput {
                        title: &c.title,
                        brand: &c.brand,
                        platforms: c.platforms,
                        notes: c.notes.as_deref(),
                        benchmark_video_id: c.benchmark_video_id.as_deref(),
                        extras: PublishScheduleCreateExtras {
                            origin_type: c.origin_type.as_deref(),
                            benchmark_clip_range: c.benchmark_clip_range,
                            hook_archetype: c.hook_archetype.as_deref(),
                            platform_variants: c.platform_variants,
                            triage_state: c.triage_state.as_deref(),
                        },
                    }),
                    Utc::now(),
                )
                .map_err(|e| e.to_string())?
        } else {
            store
                .prioritize_publish_schedule(
                    input.schedule_id.as_deref(),
                    &input.target_day,
                    None,
                    Utc::now(),
                )
                .map_err(|e| e.to_string())?
        };
        let result = PrioritizePublishScheduleResultDto {
            prioritized: PublishScheduleDto::from(&outcome.prioritized),
            created_id: outcome.created_id,
            shifted_count: outcome.shifted_count,
            rollback: outcome
                .rollback
                .into_iter()
                .map(|r| PublishScheduleRollbackItemDto {
                    id: r.id,
                    scheduled_day: r.scheduled_day,
                    status: r.status,
                    triage_state: r.triage_state,
                })
                .collect(),
        };
        Ok((result, store.snapshot().revision))
    })?;
    emit_state_updated(&app, "prioritize_publish_schedule", rev);
    Ok(dto)
}

#[tauri::command]
pub fn restore_publish_schedules_batch<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: RestorePublishSchedulesBatchInput,
) -> Result<Vec<PublishScheduleDto>, String> {
    let (dtos, rev) = managed.with_store_mut(|store| {
        let rollback_items: Vec<PublishScheduleRollbackItem> = input
            .restore
            .into_iter()
            .map(|r| PublishScheduleRollbackItem {
                id: r.id,
                scheduled_day: r.scheduled_day,
                status: r.status,
                triage_state: r.triage_state,
            })
            .collect();
        let restored = store
            .restore_publish_schedules_batch(
                input.delete_id.as_deref(),
                &rollback_items,
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        let out = restored.iter().map(PublishScheduleDto::from).collect();
        Ok((out, store.snapshot().revision))
    })?;
    emit_state_updated(&app, "restore_publish_schedules_batch", rev);
    Ok(dtos)
}

#[tauri::command]
pub fn delete_publish_schedule<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    id: String,
) -> Result<bool, String> {
    let (ok, rev) = managed.with_store_mut(|store| {
        let deleted = store
            .delete_publish_schedule(&id)
            .map_err(|e| e.to_string())?;
        Ok((deleted, store.snapshot().revision))
    })?;
    emit_state_updated(&app, "delete_publish_schedule", rev);
    Ok(ok)
}

#[tauri::command]
pub fn reconcile_publish_schedules(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
) -> Result<ReconciledSchedulesResult, String> {
    managed.with_store(|store| Ok(store.state().reconcile_publish_schedules(None)))
}

#[tauri::command]
pub fn add_benchmark_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: AddBenchmarkAccountInput,
) -> Result<BenchmarkAccountDto, String> {
    let (dto, rev, changed) = managed.with_store_mut(|store| {
        let before_rev = store.snapshot().revision;
        let acct = store
            .add_benchmark_account(
                &input.platform,
                &input.binding,
                &input.name,
                input.url.as_deref(),
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        let after_rev = store.snapshot().revision;
        Ok((
            BenchmarkAccountDto::from(&acct),
            after_rev,
            after_rev != before_rev,
        ))
    })?;
    if changed {
        emit_state_updated(&app, "add_benchmark_account", rev);
    }
    Ok(dto)
}

#[tauri::command]
pub fn remove_benchmark_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    id: String,
) -> Result<bool, String> {
    let (tombstone, rev) = managed.with_store_mut(|store| {
        let t = store
            .remove_benchmark_account_with_tombstone(&id)
            .map_err(|e| e.to_string())?;
        Ok((t, store.snapshot().revision))
    })?;
    let removed = tombstone.is_some();
    if let Some(t) = tombstone {
        undo_state.push_benchmark_account(t);
        emit_state_updated(&app, "remove_benchmark_account", rev);
    }
    Ok(removed)
}

#[tauri::command]
pub fn undo_remove_benchmark_account<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    account_id: Option<String>,
) -> Result<bool, String> {
    let tombstone = {
        let guard = undo_state
            .deleted_benchmark_accounts
            .lock()
            .map_err(|_| "undo lock poisoned".to_string())?;
        if guard.is_empty() {
            return Err("没有可撤销的对标博主移除操作。".into());
        }
        let found = match account_id {
            Some(ref requested) => guard.iter().rfind(|t| t.id == *requested).cloned(),
            None => guard.back().cloned(),
        };
        let Some(t) = found else {
            return Err("撤销目标已过期或不匹配。".into());
        };
        t
    };
    let target_id = tombstone.id.clone();
    let (restored, rev) = managed.with_store_mut(|store| {
        let ok = store
            .restore_benchmark_account_tombstone(tombstone)
            .map_err(|e| e.to_string())?;
        Ok((ok, store.snapshot().revision))
    })?;
    if let Ok(mut guard) = undo_state.deleted_benchmark_accounts.lock() {
        guard.retain(|t| t.id != target_id);
    }
    if restored {
        emit_state_updated(&app, "undo_remove_benchmark_account", rev);
    }
    Ok(restored)
}

#[tauri::command]
pub fn add_benchmark_video<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: AddBenchmarkVideoInput,
) -> Result<BenchmarkVideoDto, String> {
    let (dto, rev, changed) = managed.with_store_mut(|store| {
        let before_rev = store.snapshot().revision;
        let vid = store
            .add_benchmark_video(
                &input.platform,
                &input.source_url,
                input.canonical_id.as_deref(),
                input.author.as_deref().unwrap_or(""),
                input.title.as_deref().unwrap_or(""),
                input.summary_text.as_deref().unwrap_or(""),
                None,
                input.views,
                input.likes,
                input.comments,
                input.shares,
                input.collects,
                input.source_benchmark_account_id.as_deref(),
                Utc::now(),
            )
            .map_err(|e| e.to_string())?;
        let after_rev = store.snapshot().revision;
        Ok((
            BenchmarkVideoDto::from(&vid),
            after_rev,
            after_rev != before_rev,
        ))
    })?;
    if changed {
        emit_state_updated(&app, "add_benchmark_video", rev);
    }
    Ok(dto)
}

#[tauri::command]
pub fn update_benchmark_video<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    input: UpdateBenchmarkVideoInput,
) -> Result<BenchmarkVideoDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let vid = store
            .update_benchmark_video(&input.id, Utc::now(), |v| {
                if let Some(ref t) = input.title {
                    v.title = t.trim().to_string();
                }
                if let Some(ref a) = input.author {
                    v.author = a.trim().to_string();
                }
                if let Some(ref s) = input.summary_text {
                    v.summary_text = s.trim().to_string();
                }
                if let Some(ref n) = input.notes {
                    v.notes = n.clone();
                }
                if let Some(ref tr) = input.transcript {
                    v.transcript = tr.clone();
                }
                if let Some(ref ai) = input.ai_breakdown {
                    v.ai_breakdown = ai.clone();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok((BenchmarkVideoDto::from(&vid), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "update_benchmark_video", rev);
    Ok(dto)
}

#[tauri::command]
pub fn attach_local_benchmark_video<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    video_id: String,
    source_path: String,
) -> Result<BenchmarkVideoDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let vid = store
            .attach_local_benchmark_video(&video_id, &PathBuf::from(source_path), Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((BenchmarkVideoDto::from(&vid), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "attach_local_benchmark_video", rev);
    Ok(dto)
}

#[tauri::command]
pub fn remove_benchmark_video_local_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    video_id: String,
) -> Result<BenchmarkVideoDto, String> {
    let (dto, rev) = managed.with_store_mut(|store| {
        let vid = store
            .remove_benchmark_video_local_file(&video_id, Utc::now())
            .map_err(|e| e.to_string())?;
        Ok((BenchmarkVideoDto::from(&vid), store.snapshot().revision))
    })?;
    emit_state_updated(&app, "remove_benchmark_video_local_file", rev);
    Ok(dto)
}

#[tauri::command]
pub fn delete_benchmark_video<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    active_downloads: tauri::State<'_, ManagedActiveDownloads>,
    active_transcriptions: tauri::State<'_, ManagedActiveTranscriptions>,
    video_id: String,
    delete_local_files: Option<bool>,
) -> Result<bool, String> {
    let delete_now = delete_local_files.unwrap_or(true);
    active_downloads.cancel(&video_id);
    active_transcriptions.cancel(&video_id);

    let (tombstone, rev) = managed.with_store_mut(|store| {
        let t = store
            .delete_benchmark_video_with_tombstone(&video_id, delete_now)
            .map_err(|e| e.to_string())?;
        Ok((t, store.snapshot().revision))
    })?;
    if delete_now {
        if let Ok(mut guard) = undo_state.deleted_benchmark_videos.lock() {
            guard.retain(|t| t.id != video_id);
        }
    } else {
        let evicted = undo_state.push_benchmark_video(tombstone);
        if !evicted.is_empty() {
            let _ = managed.with_store(|store| {
                store.cleanup_unreferenced_benchmark_video_files(&evicted);
                Ok(())
            });
        }
    }
    emit_state_updated(&app, "delete_benchmark_video", rev);
    Ok(true)
}

#[tauri::command]
pub fn undo_delete_benchmark_video<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    video_id: Option<String>,
) -> Result<BenchmarkVideoDto, String> {
    let tombstone = {
        let guard = undo_state
            .deleted_benchmark_videos
            .lock()
            .map_err(|_| "undo lock poisoned".to_string())?;
        if guard.is_empty() {
            return Err("没有可撤销的对标视频删除操作。".into());
        }
        let found = match video_id {
            Some(ref requested) => guard.iter().rfind(|t| t.id == *requested).cloned(),
            None => guard.back().cloned(),
        };
        let Some(t) = found else {
            return Err("撤销目标已过期或不匹配。".into());
        };
        t
    };

    let target_id = tombstone.id.clone();
    let (dto, rev) = managed.with_store_mut(|store| {
        let vid = store
            .restore_benchmark_video_tombstone(tombstone)
            .map_err(|e| e.to_string())?;
        let hydrated = store.hydrate_benchmark_video(vid);
        Ok((BenchmarkVideoDto::from(&hydrated), store.snapshot().revision))
    })?;
    if let Ok(mut guard) = undo_state.deleted_benchmark_videos.lock() {
        guard.retain(|t| t.id != target_id);
    }
    emit_state_updated(&app, "undo_delete_benchmark_video", rev);
    Ok(dto)
}

#[tauri::command]
pub fn finalize_benchmark_video_delete(
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    undo_state: tauri::State<'_, ManagedAccountUndo>,
    video_id: Option<String>,
) -> Result<bool, String> {
    let tombstone = {
        let mut guard = undo_state
            .deleted_benchmark_videos
            .lock()
            .map_err(|_| "undo lock poisoned".to_string())?;
        match video_id {
            Some(ref requested) => {
                if let Some(pos) = guard.iter().rposition(|t| t.id == *requested) {
                    guard.remove(pos)
                } else {
                    None
                }
            }
            None => guard.pop_back(),
        }
    };
    let Some(t) = tombstone else {
        return Ok(false);
    };
    managed.with_store(|store| {
        store.cleanup_unreferenced_benchmark_video_files(&t.safe_files);
        Ok(true)
    })
}

#[cfg(test)]
mod tests {
    use super::UpdatePublishScheduleInput;

    #[test]
    fn update_publish_schedule_input_distinguishes_omitted_from_explicit_null() {
        let omitted: UpdatePublishScheduleInput =
            serde_json::from_str(r#"{"id":"s1","title":"新标题"}"#).unwrap();
        assert_eq!(omitted.origin_type, None);
        assert_eq!(omitted.benchmark_clip_range, None);
        assert_eq!(omitted.hook_archetype, None);
        assert_eq!(omitted.platform_variants, None);
        assert_eq!(omitted.triage_state, None);

        let cleared: UpdatePublishScheduleInput = serde_json::from_str(
            r#"{"id":"s1","originType":null,"benchmarkClipRange":null,"hookArchetype":null,"platformVariants":null,"triageState":null}"#,
        )
        .unwrap();
        assert_eq!(cleared.origin_type, Some(None));
        assert_eq!(cleared.benchmark_clip_range, Some(None));
        assert_eq!(cleared.hook_archetype, Some(None));
        assert_eq!(cleared.platform_variants, Some(None));
        assert_eq!(cleared.triage_state, Some(None));
    }
}
