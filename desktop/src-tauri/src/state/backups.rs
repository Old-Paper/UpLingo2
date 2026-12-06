use super::lock::StateLock;
use super::model::{decode_state_object, CoreSnapshot, WorkspaceState};
use super::persistence::{
    atomic_write_bytes, ensure_dir_0700, persist_state, rename_with_retry, set_file_0600, PersistArgs,
};
use super::{BackupInfo, StateError, WorkspacePaths};
use chrono::{DateTime, Duration, Local, NaiveDate, Utc};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use uuid::Uuid;

pub const DEFAULT_BACKUP_MAX_COUNT: usize = 20;
pub const DEFAULT_BACKUP_MAX_DAYS: i64 = 14;
pub const DEFAULT_BACKUP_MAX_BYTES: u64 = 200_000_000;
const STALE_TEMP_AGE_SECS: i64 = 86_400;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PruneReport {
    pub kept: Vec<String>,
    pub deleted: Vec<String>,
    pub deleted_staging: Vec<String>,
    pub total_bytes: u64,
}

pub(crate) fn write_recovery_checkpoint(
    paths: &WorkspacePaths,
    data: &[u8],
) -> Result<(), StateError> {
    atomic_write_bytes(&paths.recovery_checkpoint_file, ".recovery-", data)
}

pub fn create_backup(paths: &WorkspacePaths) -> Result<PathBuf, StateError> {
    ensure_dir_0700(&paths.backups_dir)?;
    let file_name = format!("state-{}.json", Uuid::new_v4().hyphenated());
    let backup_path = paths.backups_dir.join(&file_name);

    if paths.state_file.exists() {
        let bytes = std::fs::read(&paths.state_file).map_err(|err| {
            StateError::Io(format!(
                "unable to read '{}' for backup: {err}",
                paths.state_file.display()
            ))
        })?;
        let staged_at = Utc::now().timestamp();
        let staging_name = format!(".{staged_at}-{file_name}");
        let staging_path = paths.backups_dir.join(staging_name);
        if let Err(err) = write_staging_and_rename(&staging_path, &backup_path, &bytes) {
            let _ = std::fs::remove_file(&staging_path);
            return Err(err);
        }
    }

    Ok(backup_path)
}

fn write_staging_and_rename(
    staging_path: &Path,
    target_path: &Path,
    bytes: &[u8],
) -> Result<(), StateError> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(staging_path).map_err(|err| {
        StateError::Io(format!(
            "unable to create backup staging file '{}': {err}",
            staging_path.display()
        ))
    })?;
    file.write_all(bytes).map_err(|err| {
        StateError::Io(format!(
            "unable to write backup staging file '{}': {err}",
            staging_path.display()
        ))
    })?;
    file.sync_all().map_err(|err| {
        StateError::Io(format!(
            "unable to fsync backup staging file '{}': {err}",
            staging_path.display()
        ))
    })?;
    drop(file);
    set_file_0600(staging_path)?;
    rename_with_retry(staging_path, target_path).map_err(|err| {
        StateError::Io(format!(
            "unable to finalize backup '{}': {err}",
            target_path.display()
        ))
    })?;
    set_file_0600(target_path)?;
    Ok(())
}

pub fn list_backups(paths: &WorkspacePaths) -> Result<Vec<BackupInfo>, StateError> {
    if !paths.backups_dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries = collect_backup_entries(&paths.backups_dir)?;
    entries.sort_by(|a, b| {
        b.mtime
            .cmp(&a.mtime)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });
    Ok(entries
        .into_iter()
        .map(|e| BackupInfo {
            file_name: e.file_name,
            size_bytes: e.size,
        })
        .collect())
}

struct BackupEntry {
    path: PathBuf,
    file_name: String,
    mtime: SystemTime,
    size: u64,
}

fn collect_backup_entries(backups_dir: &Path) -> Result<Vec<BackupEntry>, StateError> {
    let read_dir = std::fs::read_dir(backups_dir).map_err(|err| {
        StateError::Io(format!(
            "unable to read backups directory '{}': {err}",
            backups_dir.display()
        ))
    })?;

    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.starts_with('.') || !name.ends_with(".json") {
            continue;
        }
        let Ok(meta) = item.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let file_name = name.to_string();
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        entries.push(BackupEntry {
            path,
            file_name,
            mtime,
            size: meta.len(),
        });
    }
    Ok(entries)
}

pub fn prune_backups(paths: &WorkspacePaths) -> Result<PruneReport, StateError> {
    prune_backups_with_options(
        paths,
        Utc::now(),
        DEFAULT_BACKUP_MAX_COUNT,
        DEFAULT_BACKUP_MAX_DAYS,
        DEFAULT_BACKUP_MAX_BYTES,
    )
}

pub fn prune_backups_with_options(
    paths: &WorkspacePaths,
    now: DateTime<Utc>,
    max_count: usize,
    max_days: i64,
    max_bytes: u64,
) -> Result<PruneReport, StateError> {
    let mut report = PruneReport {
        kept: Vec::new(),
        deleted: Vec::new(),
        deleted_staging: Vec::new(),
        total_bytes: 0,
    };

    let now_unix = now.timestamp();
    let stale_cutoff_unix = now_unix - STALE_TEMP_AGE_SECS;

    // 1. Clean >24h staging files in appRoot (`.state-*`, `.recovery-*`, `.*-state-*`).
    if let Ok(root_entries) = std::fs::read_dir(&paths.root_dir) {
        for item in root_entries.flatten() {
            let path = item.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let is_staging = name.starts_with(".state-")
                || name.starts_with(".recovery-")
                || (name.starts_with('.') && name.contains("-state-"));
            if !is_staging {
                continue;
            }
            let Ok(meta) = item.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            if let Ok(mtime) = meta.modified() {
                let mtime_dt: DateTime<Utc> = mtime.into();
                if mtime_dt.timestamp() < stale_cutoff_unix && std::fs::remove_file(&path).is_ok()
                {
                    report.deleted_staging.push(name.to_string());
                }
            }
        }
    }

    if !paths.backups_dir.exists() {
        return Ok(report);
    }

    // 2. Clean >24h staged backups `.<unix_sec>-state-*.json` in `backups/`.
    if let Ok(backup_items) = std::fs::read_dir(&paths.backups_dir) {
        for item in backup_items.flatten() {
            let path = item.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !name.starts_with('.') || !name.ends_with(".json") {
                continue;
            }
            let parts: Vec<&str> = name[1..].splitn(3, '-').collect();
            if parts.len() == 3 && parts[1] == "state" {
                if let Ok(staged_at) = parts[0].parse::<i64>() {
                    if staged_at < stale_cutoff_unix && std::fs::remove_file(&path).is_ok() {
                        report.deleted_staging.push(name.to_string());
                    }
                }
            }
        }
    }

    // 3. Sort regular `.json` backups by (mtime desc, filename desc) and retain by count/days/bytes.
    let mut backups = collect_backup_entries(&paths.backups_dir)?;
    backups.sort_by(|a, b| {
        b.mtime
            .cmp(&a.mtime)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });

    let today: NaiveDate = now.with_timezone(&Local).date_naive();
    let earliest: NaiveDate = today - Duration::days((max_days - 1).max(0));
    let mut represented_days: BTreeSet<NaiveDate> = BTreeSet::new();
    let mut remaining = max_bytes;

    for (index, backup) in backups.into_iter().enumerate() {
        let mtime_utc: DateTime<Utc> = backup.mtime.into();
        let day = mtime_utc.with_timezone(&Local).date_naive();
        let within_count = index < max_count;
        let within_calendar =
            max_days > 0 && day >= earliest && day <= today && !represented_days.contains(&day);

        if backup.size <= remaining && (within_count || within_calendar) {
            represented_days.insert(day);
            remaining -= backup.size;
            report.total_bytes += backup.size;
            report.kept.push(backup.file_name);
        } else if std::fs::remove_file(&backup.path).is_ok() {
            report.deleted.push(backup.file_name);
        }
    }

    Ok(report)
}

pub(crate) struct RecoveryOutcome {
    pub state: WorkspaceState,
    pub loaded_disk_bytes: Option<Vec<u8>>,
    pub last_persist_warning: Option<String>,
    pub status_message: String,
}

pub(crate) fn recover_corrupt_state(
    paths: &WorkspacePaths,
    default_source_ref: &str,
) -> Result<RecoveryOutcome, StateError> {
    let _lock = StateLock::acquire(paths)?;

    // Re-check primary state.json under lock in case another process already repaired it.
    if paths.state_file.exists() {
        if let Ok(bytes) = std::fs::read(&paths.state_file) {
            if let Ok(reloaded) = WorkspaceState::from_bytes(&bytes) {
                if WorkspaceState::validated_stored_hash(&reloaded.raw).is_some() {
                    let msg = format!(
                        "已重新加载其他进程修复的状态 r{}",
                        reloaded.snapshot.revision
                    );
                    return Ok(RecoveryOutcome {
                        state: reloaded,
                        loaded_disk_bytes: Some(bytes),
                        last_persist_warning: None,
                        status_message: msg,
                    });
                }
            }
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if paths.recovery_checkpoint_file.exists() {
        candidates.push(paths.recovery_checkpoint_file.clone());
    }
    if paths.backups_dir.exists() {
        let mut backup_paths = Vec::new();
        if let Ok(read_dir) = std::fs::read_dir(&paths.backups_dir) {
            for item in read_dir.flatten() {
                let path = item.path();
                let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                if !name.starts_with('.') && name.ends_with(".json") {
                    backup_paths.push(path);
                }
            }
        }
        backup_paths.sort();
        candidates.extend(backup_paths);
    }

    struct Candidate {
        map: Map<String, Value>,
        hash: String,
        revision: u64,
    }

    let mut best: Option<Candidate> = None;
    for candidate_path in candidates {
        let Ok(bytes) = std::fs::read(&candidate_path) else {
            continue;
        };
        let Ok(map) = decode_state_object(&bytes) else {
            continue;
        };
        let Some(meta) = map.get("coreMeta").and_then(|v| v.as_object()) else {
            continue;
        };
        let Some(meta_rev) = meta.get("revision").and_then(|v| v.as_u64()) else {
            continue;
        };
        let Some(top_rev) = map.get("revision").and_then(|v| v.as_u64()) else {
            continue;
        };
        if meta_rev != top_rev {
            continue;
        }
        let Some(hash) = WorkspaceState::validated_stored_hash(&map) else {
            continue;
        };
        if best
            .as_ref()
            .is_none_or(|current| meta_rev > current.revision)
        {
            best = Some(Candidate {
                map,
                hash,
                revision: meta_rev,
            });
        }
    }

    let Some(best) = best else {
        // Strict requirement: never modify state.json or write corrupt-* when no valid candidate exists.
        return Err(StateError::CorruptState(
            "没有通过哈希校验的备份，原文件未改动".into(),
        ));
    };

    let mut evidenced_revision = best.revision;
    let mut evidenced_hash = best.hash.clone();

    let mut follow_event = |event: &Map<String, Value>| {
        if event.get("beforeHash").and_then(|v| v.as_str()) == Some(evidenced_hash.as_str()) {
            if let (Some(rev), Some(after_hash)) = (
                event.get("revision").and_then(|v| v.as_u64()),
                event.get("afterHash").and_then(|v| v.as_str()),
            ) {
                if rev >= evidenced_revision {
                    evidenced_revision = rev;
                    evidenced_hash = after_hash.to_string();
                }
            }
        }
    };

    if let Ok(event_log) = std::fs::read_to_string(&paths.events_file) {
        for line in event_log.lines() {
            if let Ok(event_map) = decode_state_object(line.as_bytes()) {
                follow_event(&event_map);
            }
        }
    }
    if let Ok(journal_bytes) = std::fs::read(&paths.pending_commit_file) {
        if let Ok(journal) = decode_state_object(&journal_bytes) {
            if let Some(prevs) = journal.get("previousCommits").and_then(|v| v.as_array()) {
                for commit in prevs {
                    if let Some(event) = commit.get("event").and_then(|v| v.as_object()) {
                        follow_event(event);
                    }
                }
            }
        }
    }

    // Quarantine corrupt state.json before overwriting.
    if paths.state_file.exists() {
        let ts = Local::now().format("%Y%m%d-%H%M%S%.3f");
        let corrupt_name = format!("corrupt-{ts}.json-{}", Uuid::new_v4().hyphenated());
        let corrupt_path = paths.root_dir.join(corrupt_name);
        let corrupt_bytes = std::fs::read(&paths.state_file).map_err(|err| {
            StateError::Io(format!(
                "unable to read corrupt state '{}' for quarantine: {err}",
                paths.state_file.display()
            ))
        })?;
        atomic_write_bytes(&corrupt_path, ".corrupt-", &corrupt_bytes)?;
    }

    let mut restored_state = WorkspaceState {
        raw: best.map,
        snapshot: CoreSnapshot {
            state_id: String::new(),
            revision: best.revision,
            hash: best.hash.clone(),
        },
    };
    restored_state.migrate_to_envelope();
    restored_state.ensure_core_meta(Some(&best.hash), false, default_source_ref);
    restored_state.snapshot.hash = best.hash.clone();

    let mut loaded_disk_bytes: Option<Vec<u8>> = None;
    let mut last_warning: Option<String> = None;
    persist_state(
        paths,
        &mut restored_state,
        &mut loaded_disk_bytes,
        &mut last_warning,
        PersistArgs {
            reason: "recover_backup",
            receipt: None,
            lock_held: true,
            recovery_base_hash: Some(&evidenced_hash),
            default_source_ref,
        },
    )?;

    let lost = evidenced_revision.saturating_sub(best.revision);
    let status_message = if lost > 0 {
        format!(
            "检测到状态损坏，已从最近备份恢复（r{}）；最近 {lost} 次已记录的修改无法找回",
            best.revision
        )
    } else {
        format!(
            "检测到状态损坏，已从最近备份恢复（r{}）；未发现更新的已提交修订记录",
            best.revision
        )
    };

    Ok(RecoveryOutcome {
        state: restored_state,
        loaded_disk_bytes,
        last_persist_warning: last_warning,
        status_message,
    })
}

pub(crate) fn restore_backup_file(
    paths: &WorkspacePaths,
    backup_path: &Path,
    state: &mut WorkspaceState,
    loaded_disk_bytes: &mut Option<Vec<u8>>,
    last_persist_warning: &mut Option<String>,
    default_source_ref: &str,
) -> Result<String, StateError> {
    let bytes = std::fs::read(backup_path).map_err(|err| {
        StateError::Io(format!(
            "unable to read backup '{}': {err}",
            backup_path.display()
        ))
    })?;
    let map = decode_state_object(&bytes)?;
    if map
        .get("coreMeta")
        .and_then(|v| v.as_object())
        .and_then(|m| m.get("stateHash"))
        .is_some()
        && WorkspaceState::validated_stored_hash(&map).is_none()
    {
        return Err(StateError::CorruptState(format!(
            "备份「{}」的内容和它记录的校验值对不上，当前工作区没有改动",
            backup_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("backup")
        )));
    }
    if !matches!(map.get("episodes"), Some(Value::Array(_)))
        && !matches!(map.get("items"), Some(Value::Array(_)))
    {
        return Err(StateError::CorruptState(format!(
            "备份「{}」里没有工作区数据，当前工作区没有改动",
            backup_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("backup")
        )));
    }

    let before_revision = state.snapshot.revision;
    let mut restored = WorkspaceState {
        raw: map,
        snapshot: state.snapshot.clone(),
    };
    restored.migrate_to_envelope();
    restored.ensure_core_meta(None, true, default_source_ref);

    let mut meta = restored
        .raw
        .get("coreMeta")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let backup_rev = meta.get("revision").and_then(|v| v.as_u64()).unwrap_or(0);
    let next_rev = (before_revision + 1).max(backup_rev + 1);
    meta.insert("revision".into(), json!(next_rev));
    restored.raw.insert("coreMeta".into(), Value::Object(meta));
    restored.raw.insert("revision".into(), json!(next_rev));

    let mut candidate_disk_bytes = loaded_disk_bytes.clone();
    persist_state(
        paths,
        &mut restored,
        &mut candidate_disk_bytes,
        last_persist_warning,
        PersistArgs {
            reason: "recover_backup",
            receipt: None,
            lock_held: false,
            recovery_base_hash: None,
            default_source_ref,
        },
    )?;

    *state = restored;
    *loaded_disk_bytes = candidate_disk_bytes;
    Ok(format!(
        "已从备份恢复：{}",
        backup_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("backup")
    ))
}
