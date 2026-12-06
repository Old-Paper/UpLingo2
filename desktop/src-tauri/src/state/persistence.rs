use super::backups::{create_backup, prune_backups, write_recovery_checkpoint};
use super::canonical::CanonicalJson;
use super::lock::StateLock;
use super::model::{decode_state_object, WorkspaceState};
use super::numeric::format_iso_utc_seconds;
use super::{StateError, WorkspacePaths};
use chrono::Utc;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const AUTOSAVE_BACKUP_MIN_INTERVAL: Duration = Duration::from_secs(60);

fn is_throttled_autosave_reason(reason: &str) -> bool {
    matches!(
        reason,
        "save_work_review" | "update_benchmark_video" | "update_publish_schedule"
    )
}

fn should_create_backup_now(paths: &WorkspacePaths, reason: &str) -> bool {
    static LAST_BACKUP_AT: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    let map_mutex = LAST_BACKUP_AT.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();
    if let Ok(mut guard) = map_mutex.lock() {
        if is_throttled_autosave_reason(reason) {
            if let Some(prev) = guard.get(&paths.root_dir) {
                if now.saturating_duration_since(*prev) < AUTOSAVE_BACKUP_MIN_INTERVAL {
                    return false;
                }
            }
        }
        guard.insert(paths.root_dir.clone(), now);
    }
    true
}

pub(crate) fn ensure_dir_0700(dir: &Path) -> Result<(), StateError> {
    std::fs::create_dir_all(dir).map_err(|err| {
        StateError::Io(format!(
            "unable to create directory '{}': {err}",
            dir.display()
        ))
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(|err| {
            StateError::Io(format!(
                "unable to set 0700 permissions on '{}': {err}",
                dir.display()
            ))
        })?;
    }
    Ok(())
}

pub(crate) fn set_file_0600(path: &Path) -> Result<(), StateError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(|err| {
            StateError::Io(format!(
                "unable to set 0600 permissions on '{}': {err}",
                path.display()
            ))
        })?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[cfg(unix)]
pub(crate) fn fsync_dir(dir: &Path) {
    if let Ok(file) = std::fs::File::open(dir) {
        let _ = file.sync_all();
    }
}

#[cfg(not(unix))]
pub(crate) fn fsync_dir(_dir: &Path) {}

pub(crate) fn rename_with_retry(src: &Path, dst: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        retry_windows_file_op(|| std::fs::rename(src, dst))
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(src, dst)
    }
}

#[cfg(windows)]
pub(crate) fn retry_windows_file_op<T>(
    mut operation: impl FnMut() -> std::io::Result<T>,
) -> std::io::Result<T> {
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
    };

    // [FORK-FIX]: Windows scanners and readers can temporarily block replacement or removal.
    for delay_ms in [10, 20, 40, 80, 160] {
        match operation() {
            Err(err)
                if matches!(
                    err.raw_os_error().map(|code| code as u32),
                    Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
                ) =>
            {
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
            result => return result,
        }
    }
    operation()
}

struct TempFileCleanup(Option<PathBuf>);

impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub(crate) fn atomic_write_bytes(
    target: &Path,
    tmp_prefix: &str,
    bytes: &[u8],
) -> Result<(), StateError> {
    let parent = target.parent().ok_or_else(|| {
        StateError::Io(format!("target '{}' has no parent directory", target.display()))
    })?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let rand_hex = &Uuid::new_v4().simple().to_string()[..8];
    let tmp_name = format!(
        "{tmp_prefix}{}-{nanos}-{rand_hex}.tmp",
        std::process::id()
    );
    let tmp_path = parent.join(tmp_name);
    let mut cleanup = TempFileCleanup(None);

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp_path).map_err(|err| {
        StateError::Io(format!(
            "unable to create temp file '{}': {err}",
            tmp_path.display()
        ))
    })?;
    cleanup.0 = Some(tmp_path.clone());

    file.write_all(bytes).map_err(|err| {
        StateError::Io(format!(
            "unable to write temp file '{}': {err}",
            tmp_path.display()
        ))
    })?;
    file.sync_all().map_err(|err| {
        StateError::Io(format!(
            "unable to fsync temp file '{}': {err}",
            tmp_path.display()
        ))
    })?;
    drop(file);
    set_file_0600(&tmp_path)?;

    rename_with_retry(&tmp_path, target).map_err(|err| {
        StateError::Io(format!(
            "unable to atomically rename '{}' -> '{}': {err}",
            tmp_path.display(),
            target.display()
        ))
    })?;
    cleanup.0 = None;
    set_file_0600(target)?;
    fsync_dir(parent);
    Ok(())
}

fn append_ndjson_bytes(path: &Path, tmp_prefix: &str, bytes: &[u8]) -> Result<(), StateError> {
    if bytes.is_empty() {
        return Ok(());
    }
    if !path.exists() {
        atomic_write_bytes(path, tmp_prefix, bytes)?;
    } else {
        let mut file = OpenOptions::new().append(true).open(path).map_err(|err| {
            StateError::Io(format!(
                "unable to open '{}' for append: {err}",
                path.display()
            ))
        })?;
        file.write_all(bytes).map_err(|err| {
            StateError::Io(format!(
                "unable to append to '{}': {err}",
                path.display()
            ))
        })?;
        file.sync_all().map_err(|err| {
            StateError::Io(format!("unable to fsync '{}': {err}", path.display()))
        })?;
        set_file_0600(path)?;
    }
    Ok(())
}

fn append_ndjson_line(path: &Path, tmp_prefix: &str, record: &Value) -> Result<(), StateError> {
    let mut line = serde_json::to_vec(record)
        .map_err(|err| StateError::Io(format!("unable to serialize NDJSON record: {err}")))?;
    line.push(b'\n');
    append_ndjson_bytes(path, tmp_prefix, &line)
}

pub(crate) fn append_event(paths: &WorkspacePaths, event: &Value) -> Result<(), StateError> {
    append_ndjson_line(&paths.events_file, ".events-", event)
}

pub(crate) fn append_receipt(paths: &WorkspacePaths, receipt: &Value) -> Result<(), StateError> {
    if let Some(parent) = paths.receipts_file.parent() {
        ensure_dir_0700(parent)?;
    }
    append_ndjson_line(&paths.receipts_file, ".receipts-", receipt)
}

pub(crate) fn pending_records(
    paths: &WorkspacePaths,
    state_hash: &str,
) -> Result<Vec<Value>, StateError> {
    let mut records = Vec::new();
    if paths.pending_event_file.exists() {
        let bytes = std::fs::read(&paths.pending_event_file).map_err(|err| {
            StateError::Io(format!(
                "unable to read '{}': {err}",
                paths.pending_event_file.display()
            ))
        })?;
        let event_map = decode_state_object(&bytes)?;
        if event_map.get("afterHash").and_then(|v| v.as_str()) == Some(state_hash) {
            records.push(json!({ "event": Value::Object(event_map) }));
        }
    }
    if paths.pending_commit_file.exists() {
        let bytes = std::fs::read(&paths.pending_commit_file).map_err(|err| {
            StateError::Io(format!(
                "unable to read '{}': {err}",
                paths.pending_commit_file.display()
            ))
        })?;
        let mut pending = decode_state_object(&bytes)?;
        if let Some(prev) = pending
            .remove("previousCommits")
            .and_then(|v| v.as_array().cloned())
        {
            records.extend(prev);
        }
        if pending.get("afterHash").and_then(|v| v.as_str()) == Some(state_hash) {
            records.push(Value::Object(pending));
        }
    }
    Ok(records)
}

pub(crate) fn append_pending_records(
    paths: &WorkspacePaths,
    records: &[Value],
) -> Result<(), StateError> {
    if records.is_empty() {
        return Ok(());
    }

    // Load existing event/receipt identifiers once in O(E) and batch all new NDJSON records into
    // at most 1 write + 1 fsync per file (previously O(P * E) disk reads and O(P) fsyncs).
    let mut existing_event_ids: Option<std::collections::HashSet<String>> = None;
    let mut existing_receipts: Option<(
        std::collections::HashSet<String>,
        std::collections::HashSet<String>,
    )> = None;
    let mut event_batch: Vec<u8> = Vec::new();
    let mut receipt_batch: Vec<u8> = Vec::new();

    for record in records {
        if let Some(event) = record.get("event").filter(|v| v.is_object()) {
            if let Some(event_id) = event.get("id").and_then(|v| v.as_str()) {
                let ids = existing_event_ids.get_or_insert_with(|| {
                    let mut set = std::collections::HashSet::new();
                    if let Ok(text) = std::fs::read_to_string(&paths.events_file) {
                        for line in text.lines() {
                            if let Ok(v) = serde_json::from_str::<Value>(line) {
                                if let Some(id) = v.get("id").and_then(|x| x.as_str()) {
                                    set.insert(id.to_string());
                                }
                            }
                        }
                    }
                    set
                });
                if ids.insert(event_id.to_string()) {
                    serde_json::to_writer(&mut event_batch, event).map_err(|err| {
                        StateError::Io(format!("unable to serialize NDJSON record: {err}"))
                    })?;
                    event_batch.push(b'\n');
                }
            }
        }
        if let Some(receipt) = record.get("receipt").filter(|v| v.is_object()) {
            let r_id = receipt.get("id").and_then(|v| v.as_str());
            let idem = receipt
                .get("idempotencyKey")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            let (r_ids, r_keys) = existing_receipts.get_or_insert_with(|| {
                let mut ids = std::collections::HashSet::new();
                let mut keys = std::collections::HashSet::new();
                if let Ok(text) = std::fs::read_to_string(&paths.receipts_file) {
                    for line in text.lines() {
                        if let Ok(obj) = serde_json::from_str::<Value>(line) {
                            if let Some(id) = obj.get("id").and_then(|v| v.as_str()) {
                                ids.insert(id.to_string());
                            }
                            if let Some(k) = obj
                                .get("idempotencyKey")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.is_empty())
                            {
                                keys.insert(k.to_string());
                            }
                        }
                    }
                }
                (ids, keys)
            });
            let already_seen = r_id.is_some_and(|id| r_ids.contains(id))
                || idem.is_some_and(|k| r_keys.contains(k));
            if !already_seen {
                serde_json::to_writer(&mut receipt_batch, receipt).map_err(|err| {
                    StateError::Io(format!("unable to serialize NDJSON record: {err}"))
                })?;
                receipt_batch.push(b'\n');
                if let Some(id) = r_id {
                    r_ids.insert(id.to_string());
                }
                if let Some(k) = idem {
                    r_keys.insert(k.to_string());
                }
            }
        }
    }

    if !event_batch.is_empty() {
        append_ndjson_bytes(&paths.events_file, ".events-", &event_batch)?;
    }
    if !receipt_batch.is_empty() {
        if let Some(parent) = paths.receipts_file.parent() {
            ensure_dir_0700(parent)?;
        }
        append_ndjson_bytes(&paths.receipts_file, ".receipts-", &receipt_batch)?;
    }
    Ok(())
}

pub(crate) fn remove_pending_journals(paths: &WorkspacePaths) -> Result<(), StateError> {
    for journal in [&paths.pending_event_file, &paths.pending_commit_file] {
        if journal.exists() {
            std::fs::remove_file(journal).map_err(|err| {
                StateError::Io(format!(
                    "unable to remove pending journal '{}': {err}",
                    journal.display()
                ))
            })?;
        }
    }
    Ok(())
}

pub(crate) fn recover_pending_records(
    paths: &WorkspacePaths,
    state_hash: &str,
) -> Result<(), StateError> {
    let records = pending_records(paths, state_hash)?;
    append_pending_records(paths, &records)?;
    remove_pending_journals(paths)
}

fn current_username() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "desktop".to_string())
}

pub(crate) struct PersistArgs<'a> {
    pub reason: &'a str,
    pub receipt: Option<Map<String, Value>>,
    pub lock_held: bool,
    pub recovery_base_hash: Option<&'a str>,
    pub default_source_ref: &'a str,
}

pub(crate) fn persist_state(
    paths: &WorkspacePaths,
    state: &mut WorkspaceState,
    loaded_disk_bytes: &mut Option<Vec<u8>>,
    last_persist_warning: &mut Option<String>,
    args: PersistArgs<'_>,
) -> Result<(), StateError> {
    ensure_dir_0700(&paths.root_dir)?;

    let _lock_guard = if !args.lock_held {
        Some(StateLock::acquire(paths)?)
    } else {
        None
    };

    let before_hash = state.snapshot.hash.clone();
    let before_revision = state.snapshot.revision;

    if args.reason == "initialize" || args.reason == "migrate" {
        let disk = if paths.state_file.exists() {
            Some(std::fs::read(&paths.state_file).map_err(|err| {
                StateError::Io(format!(
                    "unable to read '{}' for concurrency check: {err}",
                    paths.state_file.display()
                ))
            })?)
        } else {
            None
        };
        if disk.as_deref() != loaded_disk_bytes.as_deref() {
            let actual_revision = disk
                .as_deref()
                .and_then(|b| decode_state_object(b).ok())
                .and_then(|m| m.get("revision").and_then(|v| v.as_u64()))
                .unwrap_or(before_revision);
            return Err(StateError::StaleState {
                expected_revision: before_revision,
                actual_revision,
            });
        }
    }

    if paths.state_file.exists()
        && args.reason != "initialize"
        && args.reason != "migrate"
        && args.reason != "recover_backup"
    {
        let disk_bytes = std::fs::read(&paths.state_file).map_err(|err| {
            StateError::Io(format!(
                "unable to read '{}' for optimistic concurrency check: {err}",
                paths.state_file.display()
            ))
        })?;
        let (disk_hash, actual_revision) = if loaded_disk_bytes.as_deref() == Some(&disk_bytes) {
            (before_hash.clone(), before_revision)
        } else {
            let disk_map = decode_state_object(&disk_bytes)?;
            let rev = disk_map
                .get("revision")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let h = WorkspaceState::validated_stored_hash(&disk_map).unwrap_or_default();
            (h, rev)
        };
        if disk_hash != before_hash {
            return Err(StateError::StaleState {
                expected_revision: before_revision,
                actual_revision,
            });
        }
    }

    let mut next_state = state.clone();
    next_state.ensure_core_meta(None, false, args.default_source_ref);

    let mut meta = next_state
        .raw
        .get("coreMeta")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    if args.reason != "migrate" && args.reason != "initialize" && args.reason != "recover_backup" {
        let next_rev = meta
            .get("revision")
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
            .saturating_add(1);
        meta.insert("revision".into(), json!(next_rev));
    }

    let at = format_iso_utc_seconds(Utc::now());
    let updated_by = json!({
        "kind": "human",
        "id": current_username(),
    });
    meta.insert("updatedAt".into(), Value::String(at.clone()));
    meta.insert("updatedBy".into(), updated_by.clone());

    let state_id = meta
        .get("stateId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let revision = meta.get("revision").and_then(|v| v.as_u64()).unwrap_or(0);

    next_state
        .raw
        .insert("coreMeta".into(), Value::Object(meta.clone()));
    next_state
        .raw
        .insert("stateId".into(), Value::String(state_id.clone()));
    next_state.raw.insert("revision".into(), json!(revision));
    next_state
        .raw
        .insert("updatedAt".into(), Value::String(at.clone()));

    let after_hash = CanonicalJson::state_hash(&next_state.raw);
    meta.insert("stateHash".into(), Value::String(after_hash.clone()));
    next_state
        .raw
        .insert("coreMeta".into(), Value::Object(meta));
    next_state.snapshot.state_id = state_id;
    next_state.snapshot.revision = revision;
    next_state.snapshot.hash = after_hash.clone();

    let mut data = serde_json::to_vec_pretty(&next_state.raw)
        .map_err(|err| StateError::Io(format!("unable to serialize state JSON: {err}")))?;
    data.push(b'\n');

    let did_create_backup = if args.recovery_base_hash.is_none()
        && paths.state_file.exists()
        && should_create_backup_now(paths, args.reason)
    {
        let _ = create_backup(paths)?;
        true
    } else {
        false
    };

    let event = json!({
        "id": format!("native-event:{}", Uuid::new_v4().hyphenated()),
        "type": "state.mutated",
        "reason": args.reason,
        "at": at,
        "beforeRevision": before_revision,
        "revision": revision,
        "beforeHash": before_hash,
        "afterHash": after_hash,
        "actor": updated_by,
        "source": { "kind": "native-ui", "ref": args.reason },
    });

    let mut commit_journal = Map::new();
    commit_journal.insert("afterHash".into(), Value::String(after_hash.clone()));
    commit_journal.insert("event".into(), event.clone());

    let mut committed_receipt: Option<Value> = None;
    if let Some(mut receipt_map) = args.receipt {
        receipt_map.insert("afterHash".into(), Value::String(after_hash.clone()));
        let receipt_val = Value::Object(receipt_map);
        commit_journal.insert("receipt".into(), receipt_val.clone());
        committed_receipt = Some(receipt_val);
    }

    let prev_base = args.recovery_base_hash.unwrap_or(&before_hash);
    let previous_commits = pending_records(paths, prev_base)?;
    if !previous_commits.is_empty() {
        commit_journal.insert(
            "previousCommits".into(),
            Value::Array(previous_commits.clone()),
        );
    }

    let mut journal_data = serde_json::to_vec_pretty(&Value::Object(commit_journal))
        .map_err(|err| StateError::Io(format!("unable to serialize pending-commit JSON: {err}")))?;
    journal_data.push(b'\n');

    // Write pending-commit.json BEFORE touching state.json. If this fails, abort completely.
    atomic_write_bytes(&paths.pending_commit_file, ".pending-commit-", &journal_data)?;

    // Atomically write state.json.
    atomic_write_bytes(&paths.state_file, ".state-", &data)?;

    *state = next_state;
    *loaded_disk_bytes = Some(data.clone());

    let mut checkpoint_warning: Option<String> = None;
    if write_recovery_checkpoint(paths, &data).is_err() {
        checkpoint_warning = Some("已保存，但无法更新恢复副本。".into());
    }

    let journal_result = (|| -> Result<(), StateError> {
        append_pending_records(paths, &previous_commits)?;
        append_event(paths, &event)?;
        if let Some(ref receipt) = committed_receipt {
            append_receipt(paths, receipt)?;
        }
        remove_pending_journals(paths)
    })();

    match journal_result {
        Ok(()) => {
            *last_persist_warning = checkpoint_warning;
        }
        Err(_) => {
            *last_persist_warning =
                Some("已保存。操作记录暂时写不进去，下次启动会自动补写。".into());
        }
    }

    if did_create_backup {
        let _ = prune_backups(paths);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn autosave_backup_throttling_limits_rapid_saves_for_same_workspace() {
        let dir = tempdir().unwrap();
        let paths = WorkspacePaths::new(dir.path());

        assert!(is_throttled_autosave_reason("save_work_review"));
        assert!(is_throttled_autosave_reason("update_benchmark_video"));
        assert!(is_throttled_autosave_reason("update_publish_schedule"));
        assert!(!is_throttled_autosave_reason("create_account"));

        // First autosave for this root creates a backup, immediate repeat is throttled
        assert!(should_create_backup_now(&paths, "save_work_review"));
        assert!(!should_create_backup_now(&paths, "save_work_review"));
        assert!(!should_create_backup_now(&paths, "update_publish_schedule"));

        // Non-throttled structural mutation always takes a backup
        assert!(should_create_backup_now(&paths, "create_account"));
    }
}

// [FORK-FIX]: Windows file operations can be blocked briefly by scanners and readers.
#[cfg(all(test, windows))]
mod windows_file_tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION};
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

    #[test]
    fn windows_file_operation_retries_sharing_and_lock_violations() {
        let mut errors = [ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION].into_iter();
        retry_windows_file_op(|| match errors.next() {
            Some(code) => Err(std::io::Error::from_raw_os_error(code as i32)),
            None => Ok(()),
        })
        .unwrap();
    }

    #[test]
    fn atomic_write_preserves_previous_state_while_windows_blocks_replacement() {
        let tmp = tempfile::Builder::new().prefix("积微 状态-").tempdir().unwrap();
        let target = tmp.path().join("state.json");
        let previous = br#"{"schemaVersion":2,"revision":1}"#;
        let next = br#"{"schemaVersion":2,"revision":2}"#;
        atomic_write_bytes(&target, ".state-", previous).unwrap();

        let blocker = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&target)
            .unwrap();
        assert!(atomic_write_bytes(&target, ".state-", next).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), previous);
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);

        drop(blocker);
        atomic_write_bytes(&target, ".state-", next).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), next);
    }
}
