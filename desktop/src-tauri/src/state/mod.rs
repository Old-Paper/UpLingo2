pub mod backups;
pub mod benchmark_texts;
pub mod canonical;
pub mod lock;
pub mod model;
pub mod mutations;
pub mod numeric;
pub mod paths;
pub mod persistence;

pub use backups::{create_backup, list_backups, prune_backups, prune_backups_with_options, PruneReport};
pub use canonical::{CanonicalJson, StatePayload};
pub use lock::StateLock;
pub use model::{
    AccountCsvMapping, AccountRecord, AccountSnapshotRecord, AccountSnapshotStatus,
    BenchmarkAccount, BenchmarkSnapshot, BenchmarkVideo, BenchmarkVideoDownloadState,
    BenchmarkWorksCache, CachedFollowerWork, CoreSnapshot, FollowerWork, PlatformBinding,
    PublishScheduleRecord, PublishScheduleStatus, WorkGrowthSample, WorkReviewNote,
    WorksListState, WorkspaceState, BENCHMARK_PLATFORMS, SUPPORTED_ACCOUNT_PLATFORMS,
};
pub use mutations::{
    compute_review_checklist, is_platform_without_public_plays, local_civil_day,
    normalize_platform_name, parse_snapshot_payload, parse_snapshot_time, AgentInboxScanReport,
    CalendarScheduleEntry,
    CsvImportPreview, CsvInvalidRow, CsvPreviewRow, DeletedAccountTombstone,
    DeletedBenchmarkVideoTombstone, DelimitedRow, DelimitedTable, PendingSnapshotView,
    PrioritizePublishCreateInput, PrioritizePublishScheduleOutcome, PublishScheduleRollbackItem, PublishedWorkView, ReconciledSchedulesResult, RecordSnapshotOutcome, RecordSnapshotParams,
    RemovedBenchmarkAccountTombstone, ReviewStepStatus, SnapshotPayloadOptions, WorkReviewChecklist,
    BENCHMARK_ACCOUNT_LIMIT, BENCHMARK_VIDEO_LIMIT, FOLLOWER_WORKS_KEPT,
};
pub use numeric::{ChineseNumberParser, MetricCeiling};
pub use paths::{validate_workspace_root, EnvRoots};

use backups::{recover_corrupt_state, restore_backup_file};
use chrono::Local;
use persistence::{
    atomic_write_bytes, ensure_dir_0700, persist_state, recover_pending_records, PersistArgs,
};
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Error)]
#[serde(tag = "code", content = "detail", rename_all = "camelCase")]
pub enum StateError {
    #[error("invalid workspace root: {0}")]
    InvalidRoot(String),
    #[error("stale state revision: expected {expected_revision}, actual {actual_revision}")]
    StaleState {
        expected_revision: u64,
        actual_revision: u64,
    },
    #[error("workspace lock conflict: {0}")]
    LockConflict(String),
    #[error("corrupt workspace state: {0}")]
    CorruptState(String),
    #[error("state I/O error: {0}")]
    Io(String),
    #[error("validation error: {0}")]
    Validation(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspacePaths {
    pub root_dir: PathBuf,
    pub state_file: PathBuf,
    pub lock_file: PathBuf,
    pub backups_dir: PathBuf,
    pub pending_commit_file: PathBuf,
    pub pending_event_file: PathBuf,
    pub recovery_checkpoint_file: PathBuf,
    pub events_file: PathBuf,
    pub receipts_file: PathBuf,
}

impl WorkspacePaths {
    pub fn new(root_dir: impl AsRef<Path>) -> Self {
        let root = root_dir.as_ref().to_path_buf();
        Self {
            state_file: root.join("state.json"),
            lock_file: root.join("state.lock"),
            backups_dir: root.join("backups"),
            pending_commit_file: root.join("pending-commit.json"),
            pending_event_file: root.join("pending-event.json"),
            recovery_checkpoint_file: root.join("recovery-checkpoint.json"),
            events_file: root.join("events.ndjson"),
            receipts_file: root.join("handoff").join("receipts.ndjson"),
            root_dir: root,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub file_name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct WorkspaceStore {
    paths: WorkspacePaths,
    is_isolated_root: bool,
    read_only: bool,
    uses_keychain: bool,
    state: WorkspaceState,
    loaded_disk_bytes: Option<Vec<u8>>,
    last_persist_warning: Option<String>,
    status_message: String,
}

impl WorkspaceStore {
    /// M0-1 compatibility placeholder: validates `root_dir` without creating directories or writing disk files.
    pub fn new_placeholder(
        root_dir: impl AsRef<Path>,
        is_isolated_root: bool,
    ) -> Result<Self, StateError> {
        let clean_root = validate_root_from_process(root_dir.as_ref(), is_isolated_root)?;
        let paths = WorkspacePaths::new(clean_root);
        let source_ref = default_source_ref(&paths, is_isolated_root);
        Ok(Self {
            paths,
            is_isolated_root,
            read_only: true,
            uses_keychain: !is_isolated_root,
            state: WorkspaceState::empty(&source_ref),
            loaded_disk_bytes: None,
            last_persist_warning: None,
            status_message: String::new(),
        })
    }

    pub fn open(root_dir: impl AsRef<Path>, is_isolated_root: bool) -> Result<Self, StateError> {
        let clean_root = validate_root_from_process(root_dir.as_ref(), is_isolated_root)?;
        Self::open_with_options(WorkspacePaths::new(clean_root), is_isolated_root, false)
    }

    pub fn open_read_only(
        root_dir: impl AsRef<Path>,
        is_isolated_root: bool,
    ) -> Result<Self, StateError> {
        let clean_root = validate_root_from_process(root_dir.as_ref(), is_isolated_root)?;
        Self::open_with_options(WorkspacePaths::new(clean_root), is_isolated_root, true)
    }

    pub fn open_with_options(
        paths: WorkspacePaths,
        is_isolated_root: bool,
        read_only: bool,
    ) -> Result<Self, StateError> {
        let clean_root = validate_root_from_process(&paths.root_dir, is_isolated_root)?;
        let validated_paths = if clean_root == paths.root_dir {
            paths
        } else {
            WorkspacePaths::new(clean_root)
        };
        Self::open_validated(validated_paths, is_isolated_root, read_only)
    }

    pub fn open_from_validated_paths(
        root_dir: PathBuf,
        is_isolated_root: bool,
        read_only: bool,
    ) -> Result<Self, StateError> {
        Self::open_validated(WorkspacePaths::new(root_dir), is_isolated_root, read_only)
    }

    fn open_validated(
        paths: WorkspacePaths,
        is_isolated_root: bool,
        read_only: bool,
    ) -> Result<Self, StateError> {
        let source_ref = default_source_ref(&paths, is_isolated_root);
        let mut store = Self {
            paths,
            is_isolated_root,
            read_only,
            uses_keychain: !is_isolated_root,
            state: WorkspaceState::empty(&source_ref),
            loaded_disk_bytes: None,
            last_persist_warning: None,
            status_message: String::new(),
        };
        store.load_internal()?;
        Ok(store)
    }

    pub fn reload(&mut self) -> Result<(), StateError> {
        self.load_internal()
    }

    fn load_internal(&mut self) -> Result<(), StateError> {
        let source_ref = default_source_ref(&self.paths, self.is_isolated_root);

        if self.read_only {
            if self.paths.state_file.exists() {
                let bytes = std::fs::read(&self.paths.state_file).map_err(|err| {
                    StateError::Io(format!(
                        "unable to read '{}': {err}",
                        self.paths.state_file.display()
                    ))
                })?;
                let mut loaded = WorkspaceState::from_bytes(&bytes)?;
                loaded.migrate_to_envelope();
                let known_hash = loaded.snapshot.hash.clone();
                loaded.ensure_core_meta(Some(&known_hash), true, &source_ref);
                self.loaded_disk_bytes = Some(bytes);
                self.state = loaded;
                self.status_message = "已以只读模式加载工作台".into();
            } else {
                self.loaded_disk_bytes = None;
                self.state = WorkspaceState::empty(&source_ref);
                self.status_message = "只读模式：空工作台".into();
            }
            return Ok(());
        }

        ensure_dir_0700(&self.paths.root_dir)?;
        StateLock::clean_stale(&self.paths)?;

        if !self.is_isolated_root && !self.paths.state_file.exists() {
            let _ = import_legacy_dsh_if_present(&self.paths);
        }

        for attempt in 0..2 {
            if self.paths.state_file.exists() {
                let bytes = std::fs::read(&self.paths.state_file).map_err(|err| {
                    StateError::Io(format!(
                        "unable to read '{}': {err}",
                        self.paths.state_file.display()
                    ))
                })?;
                match WorkspaceState::from_bytes(&bytes) {
                    Ok(mut loaded) => {
                        self.loaded_disk_bytes = Some(bytes);
                        self.state = loaded.clone();

                        if self.paths.pending_commit_file.exists()
                            || self.paths.pending_event_file.exists()
                        {
                            let replay_res = (|| -> Result<(), StateError> {
                                let _lock = StateLock::acquire(&self.paths)?;
                                let current_bytes =
                                    std::fs::read(&self.paths.state_file).map_err(|err| {
                                        StateError::Io(format!(
                                            "unable to re-read '{}': {err}",
                                            self.paths.state_file.display()
                                        ))
                                    })?;
                                let current_state = WorkspaceState::from_bytes(&current_bytes)?;
                                if let Some(current_hash) =
                                    WorkspaceState::validated_stored_hash(&current_state.raw)
                                {
                                    recover_pending_records(&self.paths, &current_hash)?;
                                }
                                Ok(())
                            })();
                            if let Err(err) = replay_res {
                                self.last_persist_warning = Some(format!(
                                    "操作记录无法写入（{err}）。内容已正常加载，修复后重启会自动补写。"
                                ));
                            }
                        }

                        let migrated = loaded.migrate_to_envelope();
                        let reconciled = loaded.reconcile_episode_projection();
                        let pruned_wechat_zeros =
                            loaded.prune_wechat_placeholder_zero_snapshots() > 0;
                        let known_hash = if migrated || reconciled || pruned_wechat_zeros {
                            None
                        } else {
                            Some(loaded.snapshot.hash.clone())
                        };
                        let meta_updated = loaded.ensure_core_meta(
                            known_hash.as_deref(),
                            true,
                            &source_ref,
                        );
                        self.state = loaded;

                        if migrated || reconciled || pruned_wechat_zeros || meta_updated {
                            let reason = if migrated {
                                "migrate"
                            } else if pruned_wechat_zeros {
                                "prune_wechat_placeholder_zero"
                            } else {
                                "reconcile"
                            };
                            match persist_state(
                                &self.paths,
                                &mut self.state,
                                &mut self.loaded_disk_bytes,
                                &mut self.last_persist_warning,
                                PersistArgs {
                                    reason,
                                    receipt: None,
                                    lock_held: false,
                                    recovery_base_hash: None,
                                    default_source_ref: &source_ref,
                                },
                            ) {
                                Ok(()) => {}
                                Err(StateError::StaleState { .. }) if attempt == 0 => continue,
                                Err(err) => return Err(err),
                            }
                        }
                        self.status_message = "已加载本地工作台".into();
                        break;
                    }
                    Err(StateError::CorruptState(_)) => {
                        let outcome = recover_corrupt_state(&self.paths, &source_ref)?;
                        self.state = outcome.state;
                        self.loaded_disk_bytes = outcome.loaded_disk_bytes;
                        self.last_persist_warning = outcome.last_persist_warning;
                        self.status_message = outcome.status_message;
                        break;
                    }
                    Err(err) => return Err(err),
                }
            } else {
                self.loaded_disk_bytes = None;
                self.state = WorkspaceState::empty(&source_ref);
                match persist_state(
                    &self.paths,
                    &mut self.state,
                    &mut self.loaded_disk_bytes,
                    &mut self.last_persist_warning,
                    PersistArgs {
                        reason: "initialize",
                        receipt: None,
                        lock_held: false,
                        recovery_base_hash: None,
                        default_source_ref: &source_ref,
                    },
                ) {
                    Ok(()) => {
                        self.status_message = "已初始化本地工作台".into();
                        break;
                    }
                    Err(StateError::StaleState { .. }) if attempt == 0 => continue,
                    Err(err) => return Err(err),
                }
            }
        }

        let _ = prune_backups(&self.paths);
        Ok(())
    }

    pub fn persist(&mut self, reason: &str) -> Result<(), StateError> {
        self.persist_with_receipt(reason, None)
    }

    pub fn persist_with_receipt(
        &mut self,
        reason: &str,
        receipt: Option<Map<String, Value>>,
    ) -> Result<(), StateError> {
        if self.read_only {
            return Err(StateError::Io(
                "cannot persist: workspace store was opened in read-only mode".into(),
            ));
        }
        let source_ref = default_source_ref(&self.paths, self.is_isolated_root);
        persist_state(
            &self.paths,
            &mut self.state,
            &mut self.loaded_disk_bytes,
            &mut self.last_persist_warning,
            PersistArgs {
                reason,
                receipt,
                lock_held: false,
                recovery_base_hash: None,
                default_source_ref: &source_ref,
            },
        )
    }

    pub fn create_backup(&self) -> Result<PathBuf, StateError> {
        if self.read_only {
            return Err(StateError::Io(
                "cannot create backup: workspace store was opened in read-only mode".into(),
            ));
        }
        create_backup(&self.paths)
    }

    pub fn list_backups(&self) -> Result<Vec<BackupInfo>, StateError> {
        list_backups(&self.paths)
    }

    pub fn prune_backups(&self) -> Result<PruneReport, StateError> {
        if self.read_only {
            return Err(StateError::Io(
                "cannot prune backups: workspace store was opened in read-only mode".into(),
            ));
        }
        prune_backups(&self.paths)
    }

    pub fn restore_backup(&mut self, backup_path: &Path) -> Result<String, StateError> {
        if self.read_only {
            return Err(StateError::Io(
                "cannot restore backup: workspace store was opened in read-only mode".into(),
            ));
        }
        let source_ref = default_source_ref(&self.paths, self.is_isolated_root);
        let msg = restore_backup_file(
            &self.paths,
            backup_path,
            &mut self.state,
            &mut self.loaded_disk_bytes,
            &mut self.last_persist_warning,
            &source_ref,
        )?;
        self.status_message = msg.clone();
        Ok(msg)
    }

    pub fn paths(&self) -> &WorkspacePaths {
        &self.paths
    }

    pub fn is_isolated_root(&self) -> bool {
        self.is_isolated_root
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    pub fn uses_keychain(&self) -> bool {
        self.uses_keychain
    }

    pub fn state(&self) -> &WorkspaceState {
        &self.state
    }

    pub fn state_mut(&mut self) -> &mut WorkspaceState {
        &mut self.state
    }

    pub fn snapshot(&self) -> &CoreSnapshot {
        &self.state.snapshot
    }

    pub fn last_persist_warning(&self) -> Option<&str> {
        self.last_persist_warning.as_deref()
    }

    pub fn status_message(&self) -> &str {
        &self.status_message
    }
}

fn validate_root_from_process(root_dir: &Path, is_isolated_root: bool) -> Result<PathBuf, StateError> {
    let (home_dir, appdata_dir, userprofile_dir, xdg_data_home) = paths::env_roots_from_process();
    let env = EnvRoots {
        home_dir: home_dir.as_deref(),
        appdata_dir: appdata_dir.as_deref(),
        userprofile_dir: userprofile_dir.as_deref(),
        xdg_data_home: xdg_data_home.as_deref(),
    };
    validate_workspace_root(root_dir, is_isolated_root, &env)
}

fn default_source_ref(_paths: &WorkspacePaths, is_isolated_root: bool) -> String {
    if is_isolated_root {
        "isolated:init".to_string()
    } else {
        "native:init".to_string()
    }
}

fn import_legacy_dsh_if_present(paths: &WorkspacePaths) -> Result<(), StateError> {
    let Ok(home) = std::env::var("HOME") else {
        return Ok(());
    };
    let legacy_state = PathBuf::from(home)
        .join(".dsh")
        .join("media-desk")
        .join("state.json");
    if !legacy_state.exists() {
        return Ok(());
    }
    let bytes = std::fs::read(&legacy_state).map_err(|err| {
        StateError::Io(format!(
            "unable to read legacy state '{}': {err}",
            legacy_state.display()
        ))
    })?;
    ensure_dir_0700(&paths.backups_dir)?;
    let ts = Local::now().format("%Y%m%d-%H%M%S%.3f");
    let backup_path = paths.backups_dir.join(format!("legacy-{ts}.json"));
    atomic_write_bytes(&backup_path, ".legacy-", &bytes)?;
    atomic_write_bytes(&paths.state_file, ".state-", &bytes)?;
    Ok(())
}
