pub mod ai;
pub mod commands;
pub mod credentials;
pub mod gateway;
pub mod media;
pub mod scheduler;
pub mod sidecar;
pub mod state;
pub mod tray;
// [FORK-FIX]: one running instance per workspace on Windows.
mod instance;
mod process_tree;

use serde::Serialize;
use state::{validate_workspace_root, EnvRoots};
use std::collections::{HashMap, VecDeque};
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::Manager;
use thiserror::Error;

pub const STATE_SCHEMA_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CliParseError {
    #[error("--root requires a non-empty workspace directory path (received missing, blank, or flag-like argument)")]
    MissingOrInvalidRoot,
    #[error("unable to resolve platform default workspace directory: {0}")]
    MissingDefaultRoot(&'static str),
    #[error("invalid isolated workspace root: {0}")]
    InvalidRootPath(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppPaths {
    pub root_dir: PathBuf,
    pub state_file: PathBuf,
    pub is_isolated_root: bool,
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub paths: AppPaths,
    pub version: &'static str,
}

pub struct ManagedWorkspaceStore {
    pub store: std::sync::Mutex<Option<state::WorkspaceStore>>,
    pub startup_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStartupStatus {
    pub ready: bool,
    pub startup_error: Option<String>,
}

impl ManagedWorkspaceStore {
    pub fn from_open_result(res: Result<state::WorkspaceStore, state::StateError>) -> Self {
        match res {
            Ok(store) => Self {
                store: std::sync::Mutex::new(Some(store)),
                startup_error: None,
            },
            Err(err) => Self {
                store: std::sync::Mutex::new(None),
                startup_error: Some(err.to_string()),
            },
        }
    }

    pub fn startup_error(&self) -> Option<&str> {
        self.startup_error.as_deref()
    }

    pub fn is_ready(&self) -> bool {
        if self.startup_error.is_some() {
            return false;
        }
        self.store
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    pub fn startup_status(&self) -> WorkspaceStartupStatus {
        WorkspaceStartupStatus {
            ready: self.is_ready(),
            startup_error: self.startup_error.clone(),
        }
    }

    pub fn with_store<T, F>(&self, op: F) -> Result<T, String>
    where
        F: FnOnce(&state::WorkspaceStore) -> Result<T, String>,
    {
        let guard = self
            .store
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        match guard.as_ref() {
            Some(store) => op(store),
            None => Err(self
                .startup_error
                .clone()
                .unwrap_or_else(|| "workspace store is not initialized".to_string())),
        }
    }

    pub fn with_store_mut<T, F>(&self, op: F) -> Result<T, String>
    where
        F: FnOnce(&mut state::WorkspaceStore) -> Result<T, String>,
    {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        match guard.as_mut() {
            Some(store) => op(store),
            None => Err(self
                .startup_error
                .clone()
                .unwrap_or_else(|| "workspace store is not initialized".to_string())),
        }
    }
}

#[derive(Debug)]
pub struct ManagedCredentialStore {
    pub store: Arc<credentials::CredentialStore>,
}

impl ManagedCredentialStore {
    pub fn new(store: credentials::CredentialStore) -> Self {
        Self {
            store: Arc::new(store),
        }
    }

    pub fn from_arc(store: Arc<credentials::CredentialStore>) -> Self {
        Self { store }
    }

    pub fn inner(&self) -> &credentials::CredentialStore {
        &self.store
    }

    pub fn arc(&self) -> Arc<credentials::CredentialStore> {
        Arc::clone(&self.store)
    }
}

pub struct ManagedGatewayRouter {
    pub router: Arc<gateway::GatewayRouter>,
}

pub struct ManagedImageCache {
    pub cache: Arc<media::RemoteImageCache>,
}

pub struct ManagedBenchmarkDownloader {
    pub downloader: Arc<media::BenchmarkDownloader>,
}

#[derive(Default)]
pub struct ManagedActiveDownloads {
    pub tokens: Arc<Mutex<HashMap<String, media::DownloadCancelToken>>>,
}

impl ManagedActiveDownloads {
    pub fn cancel(&self, video_id: &str) -> bool {
        if let Ok(guard) = self.tokens.lock() {
            if let Some(token) = guard.get(video_id) {
                token.cancel();
                return true;
            }
        }
        false
    }

    pub fn cancel_all(&self) {
        if let Ok(guard) = self.tokens.lock() {
            for token in guard.values() {
                token.cancel();
            }
        }
    }
}

#[derive(Default)]
pub struct ManagedActiveTranscriptions {
    pub tokens: Arc<Mutex<HashMap<String, media::DownloadCancelToken>>>,
}

impl ManagedActiveTranscriptions {
    pub fn cancel(&self, video_id: &str) -> bool {
        if let Ok(guard) = self.tokens.lock() {
            if let Some(token) = guard.get(video_id) {
                token.cancel();
                return true;
            }
        }
        false
    }

    pub fn cancel_all(&self) {
        if let Ok(guard) = self.tokens.lock() {
            for token in guard.values() {
                token.cancel();
            }
        }
    }
}

pub const MAX_BENCHMARK_UNDO_SLOTS: usize = 10;

#[derive(Default)]
pub struct ManagedAccountUndo {
    pub last_deleted: Mutex<Option<state::DeletedAccountTombstone>>,
    pub deleted_benchmark_accounts: Mutex<VecDeque<state::RemovedBenchmarkAccountTombstone>>,
    pub deleted_benchmark_videos: Mutex<VecDeque<state::DeletedBenchmarkVideoTombstone>>,
}

impl ManagedAccountUndo {
    pub fn push_benchmark_account(&self, tombstone: state::RemovedBenchmarkAccountTombstone) {
        if let Ok(mut guard) = self.deleted_benchmark_accounts.lock() {
            guard.retain(|item| item.id != tombstone.id);
            guard.push_back(tombstone);
            while guard.len() > MAX_BENCHMARK_UNDO_SLOTS {
                guard.pop_front();
            }
        }
    }

    pub fn push_benchmark_video(&self, tombstone: state::DeletedBenchmarkVideoTombstone) -> Vec<String> {
        let mut evicted = Vec::new();
        if let Ok(mut guard) = self.deleted_benchmark_videos.lock() {
            guard.retain(|item| {
                if item.id == tombstone.id {
                    evicted.extend(item.safe_files.iter().cloned());
                    false
                } else {
                    true
                }
            });
            guard.push_back(tombstone);
            while guard.len() > MAX_BENCHMARK_UNDO_SLOTS {
                if let Some(oldest) = guard.pop_front() {
                    evicted.extend(oldest.safe_files);
                }
            }
        }
        evicted
    }

    pub fn clear_and_drain_video_files(&self) -> Vec<String> {
        let mut files = Vec::new();
        if let Ok(mut guard) = self.last_deleted.lock() {
            *guard = None;
        }
        if let Ok(mut guard) = self.deleted_benchmark_accounts.lock() {
            guard.clear();
        }
        if let Ok(mut guard) = self.deleted_benchmark_videos.lock() {
            while let Some(item) = guard.pop_front() {
                files.extend(item.safe_files);
            }
        }
        files
    }

    pub fn clear(&self) {
        let _ = self.clear_and_drain_video_files();
    }
}

pub struct ManagedScheduler {
    pub scheduler: Arc<scheduler::DailyRefreshScheduler>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub root_dir: String,
    pub is_isolated_root: bool,
    pub state_schema_version: u32,
}

fn validate_root_value(raw: OsString) -> Result<PathBuf, CliParseError> {
    if let Some(text) = raw.to_str() {
        let trimmed = text.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            return Err(CliParseError::MissingOrInvalidRoot);
        }
        return Ok(PathBuf::from(trimmed));
    }

    #[cfg(unix)]
    {
        use std::os::unix::ffi::{OsStrExt, OsStringExt};
        let bytes = raw.as_bytes();
        let start = bytes
            .iter()
            .position(|b| !b.is_ascii_whitespace())
            .unwrap_or(bytes.len());
        let end = bytes
            .iter()
            .rposition(|b| !b.is_ascii_whitespace())
            .map_or(start, |idx| idx + 1);
        let trimmed = &bytes[start..end];
        if trimmed.is_empty() || trimmed.starts_with(b"-") {
            return Err(CliParseError::MissingOrInvalidRoot);
        }
        return Ok(PathBuf::from(OsString::from_vec(trimmed.to_vec())));
    }

    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let units: Vec<u16> = raw.encode_wide().collect();
        let is_ws = |u: u16| u <= 0x7f && (u as u8).is_ascii_whitespace();
        let start = units.iter().position(|&u| !is_ws(u)).unwrap_or(units.len());
        let end = units
            .iter()
            .rposition(|&u| !is_ws(u))
            .map_or(start, |idx| idx + 1);
        let trimmed = &units[start..end];
        if trimmed.is_empty() || trimmed[0] == b'-' as u16 {
            return Err(CliParseError::MissingOrInvalidRoot);
        }
        return Ok(PathBuf::from(OsString::from_wide(trimmed)));
    }

    #[allow(unreachable_code)]
    Err(CliParseError::MissingOrInvalidRoot)
}

fn is_exact_root_flag(arg: &OsStr) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        arg.as_bytes() == b"--root"
    }
    #[cfg(not(unix))]
    {
        arg == OsStr::new("--root")
    }
}

fn strip_root_eq_prefix(arg: &OsStr) -> Option<OsString> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::{OsStrExt, OsStringExt};
        arg.as_bytes()
            .strip_prefix(b"--root=")
            .map(|rest| OsString::from_vec(rest.to_vec()))
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        const PREFIX: [u16; 7] = [
            b'-' as u16,
            b'-' as u16,
            b'r' as u16,
            b'o' as u16,
            b'o' as u16,
            b't' as u16,
            b'=' as u16,
        ];
        let units: Vec<u16> = arg.encode_wide().collect();
        if units.starts_with(&PREFIX) {
            Some(OsString::from_wide(&units[PREFIX.len()..]))
        } else {
            None
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        arg.to_str()
            .and_then(|s| s.strip_prefix("--root="))
            .map(OsString::from)
    }
}

pub fn parse_cli_args<I, S>(args: I) -> Result<Option<PathBuf>, CliParseError>
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    let mut iter = args.into_iter().map(Into::into);
    // Skip argv[0] executable path
    let _program = iter.next();

    let mut root_override: Option<PathBuf> = None;
    while let Some(arg) = iter.next() {
        if is_exact_root_flag(&arg) {
            let value = iter.next().ok_or(CliParseError::MissingOrInvalidRoot)?;
            root_override = Some(validate_root_value(value)?);
        } else if let Some(rest) = strip_root_eq_prefix(&arg) {
            root_override = Some(validate_root_value(rest)?);
        }
    }

    Ok(root_override)
}

pub fn resolve_app_paths_with_env(
    cli_root: Option<PathBuf>,
    env_root: Option<&str>,
    home_dir: Option<&str>,
    appdata_dir: Option<&str>,
    userprofile_dir: Option<&str>,
    xdg_data_home: Option<&str>,
) -> Result<AppPaths, CliParseError> {
    resolve_app_paths_impl(
        cli_root,
        env_root.map(OsStr::new),
        home_dir,
        appdata_dir,
        userprofile_dir,
        xdg_data_home,
    )
}

fn resolve_app_paths_impl(
    cli_root: Option<PathBuf>,
    env_root: Option<&OsStr>,
    home_dir: Option<&str>,
    appdata_dir: Option<&str>,
    userprofile_dir: Option<&str>,
    xdg_data_home: Option<&str>,
) -> Result<AppPaths, CliParseError> {
    let env = EnvRoots {
        home_dir,
        appdata_dir,
        userprofile_dir,
        xdg_data_home,
    };

    let (root_dir, is_isolated_root) = if let Some(root) = cli_root {
        let trimmed = validate_root_value(root.into_os_string())?;
        let validated = validate_workspace_root(&trimmed, true, &env)
            .map_err(|err| CliParseError::InvalidRootPath(err.to_string()))?;
        (validated, true)
    } else if let Some(raw_env) = env_root {
        let trimmed = validate_root_value(raw_env.to_os_string())?;
        let validated = validate_workspace_root(&trimmed, true, &env)
            .map_err(|err| CliParseError::InvalidRootPath(err.to_string()))?;
        (validated, true)
    } else {
        let default_root = resolve_platform_default_root(
            home_dir,
            appdata_dir,
            userprofile_dir,
            xdg_data_home,
        )?;
        let validated = validate_workspace_root(&default_root, false, &env)
            .map_err(|err| CliParseError::InvalidRootPath(err.to_string()))?;
        (validated, false)
    };

    let state_file = root_dir.join("state.json");
    Ok(AppPaths {
        root_dir,
        state_file,
        is_isolated_root,
    })
}

fn resolve_platform_default_root(
    home_dir: Option<&str>,
    appdata_dir: Option<&str>,
    userprofile_dir: Option<&str>,
    xdg_data_home: Option<&str>,
) -> Result<PathBuf, CliParseError> {
    if cfg!(target_os = "macos") {
        let home = home_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or(CliParseError::MissingDefaultRoot("HOME is not set"))?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("Inchwise"))
    } else if cfg!(target_os = "windows") {
        if let Some(appdata) = appdata_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Ok(PathBuf::from(appdata).join("Inchwise"))
        } else if let Some(profile) = userprofile_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Ok(PathBuf::from(profile)
                .join("AppData")
                .join("Roaming")
                .join("Inchwise"))
        } else {
            Err(CliParseError::MissingDefaultRoot(
                "APPDATA and USERPROFILE are not set",
            ))
        }
    } else if let Some(xdg) = xdg_data_home.map(str::trim).filter(|s| !s.is_empty()) {
        Ok(PathBuf::from(xdg).join("Inchwise"))
    } else {
        let home = home_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or(CliParseError::MissingDefaultRoot("HOME is not set"))?;
        Ok(PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("Inchwise"))
    }
}

pub fn resolve_app_paths_from_process<I, S>(args: I) -> Result<AppPaths, CliParseError>
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    let cli_root = parse_cli_args(args)?;
    let env_root_os = std::env::var_os("INCHWISE_ROOT");
    let home_dir = std::env::var("HOME").ok();
    let appdata_dir = std::env::var("APPDATA").ok();
    let userprofile_dir = std::env::var("USERPROFILE").ok();
    let xdg_data_home = std::env::var("XDG_DATA_HOME").ok();

    resolve_app_paths_impl(
        cli_root,
        env_root_os.as_deref(),
        home_dir.as_deref(),
        appdata_dir.as_deref(),
        userprofile_dir.as_deref(),
        xdg_data_home.as_deref(),
    )
}

pub fn build_app_info(config: &AppConfig) -> AppInfo {
    AppInfo {
        name: "Inchwise".to_string(),
        version: config.version.to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        root_dir: config.paths.root_dir.to_string_lossy().into_owned(),
        is_isolated_root: config.paths.is_isolated_root,
        state_schema_version: STATE_SCHEMA_VERSION,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = match resolve_app_paths_from_process(std::env::args_os()) {
        Ok(paths) => paths,
        Err(err) => {
            eprintln!("inchwise-desktop: {err}");
            std::process::exit(2);
        }
    };

    if let Some(exit_code) = sidecar::cli::maybe_run_headless_cli(std::env::args_os(), &paths) {
        std::process::exit(exit_code);
    }

    // [FORK-FIX]: a second launch only wakes the running one instead of starting a copy that
    // cannot take the workspace lock. Checked after the headless CLI so those still run.
    let instance = match instance::claim(&paths.root_dir) {
        instance::Startup::Secondary => return,
        instance::Startup::Primary(guard) => Some(guard),
        instance::Startup::Unmanaged => None,
    };

    let config = AppConfig {
        paths,
        version: env!("CARGO_PKG_VERSION"),
    };

    let mut open_res = state::WorkspaceStore::open_from_validated_paths(
        config.paths.root_dir.clone(),
        config.paths.is_isolated_root,
        false,
    );
    match &mut open_res {
        Ok(store) => {
            if let Err(err) = store.migrate_inline_benchmark_texts() {
                eprintln!("inchwise-desktop: benchmark text migration warning: {err}");
            }
            store.cleanup_orphan_benchmark_video_files();
        }
        Err(err) => {
            eprintln!("inchwise-desktop: workspace store open warning: {err}");
        }
    }
    let managed_store = ManagedWorkspaceStore::from_open_result(open_res);
    let cred_arc = Arc::new(credentials::CredentialStore::for_app_paths(&config.paths));
    let managed_credentials = ManagedCredentialStore::from_arc(Arc::clone(&cred_arc));

    let budget_root = gateway::budget::resolve_budget_root(
        &config.paths.root_dir,
        config.paths.is_isolated_root,
    )
    .ok();
    let router = Arc::new(gateway::GatewayRouter::from_credential_store(
        Arc::clone(&cred_arc),
        budget_root,
    ));
    let image_cache = Arc::new(media::RemoteImageCache::new(&config.paths.root_dir));
    let downloader = Arc::new(media::BenchmarkDownloader::new(Some(Arc::clone(&router))));

    let media_root = config.paths.root_dir.clone();
    let root_for_setup = config.paths.root_dir.clone();
    let isolated_for_setup = config.paths.is_isolated_root;
    let router_for_setup = Arc::clone(&router);
    let cache_for_setup = Arc::clone(&image_cache);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_positioner::init());
    media::protocol::register_media_protocol(builder, media_root)
        .manage(config)
        .manage(managed_store)
        .manage(managed_credentials)
        .manage(ManagedGatewayRouter { router })
        .manage(ManagedImageCache { cache: image_cache })
        .manage(ManagedBenchmarkDownloader { downloader })
        .manage(ManagedActiveDownloads::default())
        .manage(ManagedActiveTranscriptions::default())
        .manage(ManagedAccountUndo::default())
        .manage(sidecar::ManagedSidecarState::new())
        .manage(tray::ManagedTrayState::new())
        .setup(move |app| {
            tray::setup_tray(app.handle())?;
            // [FORK-FIX]: a launch that found this instance running asks it to come forward.
            // The wake is acknowledged only after the window is actually in front, because the
            // waiting launch is what holds the foreground permission for us.
            if let Some(guard) = instance {
                let handle = app.handle().clone();
                guard.listen(move || {
                    let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
                    let target = handle.clone();
                    let scheduled = target.clone().run_on_main_thread(move || {
                        if let Err(err) = tray::wake_and_focus_main_window(&target) {
                            eprintln!("inchwise-desktop: wake existing window failed: {err}");
                        }
                        let _ = done_tx.send(());
                    });
                    if scheduled.is_ok() {
                        let _ = done_rx.recv_timeout(std::time::Duration::from_secs(3));
                    }
                });
            }
            let executor = Arc::new(commands::scheduler::DesktopRefreshExecutor::new(
                app.handle().clone(),
                Arc::clone(&router_for_setup),
                Arc::clone(&cache_for_setup),
            ));
            let sched = Arc::new(scheduler::DailyRefreshScheduler::new(
                &root_for_setup,
                isolated_for_setup,
                executor,
            ));
            app.manage(ManagedScheduler {
                scheduler: Arc::clone(&sched),
            });
            if !isolated_for_setup {
                tauri::async_runtime::spawn(async move {
                    sched.start().await;
                });
            }
            Ok(())
        })
        .on_window_event(tray::handle_tray_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::workspace::ping,
            commands::workspace::app_info,
            commands::workspace::workspace_startup_status,
            commands::workspace::get_workspace_snapshot,
            commands::workspace::list_backups,
            commands::workspace::create_backup,
            commands::workspace::restore_backup,
            commands::workspace::get_safe_data_dir,
            commands::workspace::search_workspace_corpus,
            commands::accounts::create_account,
            commands::accounts::update_account,
            commands::accounts::set_account_enabled,
            commands::accounts::rename_brand,
            commands::accounts::delete_account,
            commands::accounts::undo_delete_account,
            commands::accounts::bind_account,
            commands::accounts::unbind_account,
            commands::accounts::parse_chinese_number,
            commands::accounts::normalize_civil_date,
            commands::accounts::record_account_snapshot,
            commands::accounts::delete_account_snapshot,
            commands::accounts::list_pending_snapshots,
            commands::accounts::approve_pending_snapshot,
            commands::accounts::reject_pending_snapshot,
            commands::accounts::scan_agent_inbox,
            commands::accounts::save_csv_mapping,
            commands::accounts::preview_csv_import,
            commands::accounts::commit_csv_import,
            commands::accounts::save_work_review,
            commands::accounts::load_work_comments,
            commands::accounts::save_work_comments,
            commands::accounts::get_work_growth_history,
            commands::accounts::create_publish_schedule,
            commands::accounts::update_publish_schedule,
            commands::accounts::prioritize_publish_schedule,
            commands::accounts::restore_publish_schedules_batch,
            commands::accounts::delete_publish_schedule,
            commands::accounts::reconcile_publish_schedules,
            commands::accounts::add_benchmark_account,
            commands::accounts::remove_benchmark_account,
            commands::accounts::undo_remove_benchmark_account,
            commands::accounts::add_benchmark_video,
            commands::accounts::update_benchmark_video,
            commands::accounts::attach_local_benchmark_video,
            commands::accounts::remove_benchmark_video_local_file,
            commands::accounts::delete_benchmark_video,
            commands::accounts::undo_delete_benchmark_video,
            commands::accounts::finalize_benchmark_video_delete,
            commands::gateway::search_gateway_users,
            commands::gateway::resolve_gateway_account,
            commands::gateway::refresh_account_data,
            commands::gateway::refresh_all_accounts,
            commands::gateway::refresh_benchmarks,
            commands::gateway::test_gateway_connection,
            commands::gateway::get_monid_wallet_balance,
            commands::gateway::get_tikhub_monthly_usage,
            commands::gateway::get_gateway_connectivity,
            commands::credentials::get_credential_status,
            commands::credentials::save_credentials,
            commands::credentials::migrate_keychain_credentials,
            commands::credentials::test_ai_connection,
            commands::ai::analyze_work_comments_local,
            commands::ai::get_brand_comment_insights,
            commands::ai::summarize_work_comments_ai,
            commands::ai::transcribe_benchmark_video,
            commands::ai::cancel_benchmark_transcribe,
            commands::ai::analyze_benchmark_structure,
            commands::media::ensure_cached_image,
            commands::media::parse_benchmark_video_link,
            commands::media::download_benchmark_video,
            commands::media::cancel_benchmark_download,
            commands::media::get_media_playback_url,
            commands::media::export_png_to_downloads,
            commands::scheduler::get_scheduler_status,
            commands::scheduler::update_scheduler_settings,
            commands::scheduler::trigger_daily_refresh,
            commands::environment::check_local_environment,
            commands::sidecar::sidecar_doctor,
            commands::sidecar::sidecar_login,
            commands::sidecar::sidecar_collect,
            commands::sidecar::sidecar_fetch_comments,
            commands::sidecar::sidecar_widget_status,
            commands::sidecar::sidecar_widget_control,
            commands::sidecar::send_feishu_notification,
            tray::set_tray_visible,
            tray::show_main_window,
            tray::open_account_from_tray,
            tray::open_tab_from_tray,
            tray::set_app_theme,
            // [FORK-FIX]: Register Windows tray readiness and initial app theme.
            tray::tray_card_ready,
            tray::get_windows_system_theme,
            tray::hide_tray_card
        ])
        .build(tauri::generate_context!())
        .expect("error while building Inchwise desktop application")
        .run(|app_handle, event| match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                let _ = tray::wake_and_focus_main_window(app_handle);
            }
            tauri::RunEvent::Exit => {
                let pending_files = app_handle
                    .state::<ManagedAccountUndo>()
                    .clear_and_drain_video_files();
                if !pending_files.is_empty() {
                    let _ = app_handle.state::<ManagedWorkspaceStore>().with_store(|store| {
                        store.cleanup_unreferenced_benchmark_video_files(&pending_files);
                        Ok(())
                    });
                }
                let sidecar_state = app_handle.state::<sidecar::ManagedSidecarState>();
                sidecar_state.stop_widget_server_blocking();
                sidecar::terminate_active_hub_jobs_blocking();
                // [FORK-FIX]: Cover Windows exits initiated outside the tray menu as well.
                #[cfg(windows)]
                process_tree::terminate_all_jobs();
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{StateError, WorkspaceStore};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "inchwise_lib_test_{}_{}_{}",
            tag,
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cli_root_parsing_and_env_precedence() {
        let tmp = make_temp_test_dir("cli_precedence");
        let demo_a = tmp.join("demo-a");
        let demo_b = tmp.join("demo-b");
        let from_env = tmp.join("from-env");
        let mock_home = tmp.join("mock_home");
        let mock_xdg = tmp.join("mock_xdg");

        let parsed_space =
            parse_cli_args(["inchwise", "--root", demo_a.to_str().unwrap()]).unwrap();
        assert_eq!(parsed_space, Some(demo_a.clone()));

        let parsed_eq =
            parse_cli_args(["inchwise", &format!("--root={}", demo_b.display())]).unwrap();
        assert_eq!(parsed_eq, Some(demo_b));

        let parsed_padded_space =
            parse_cli_args(["inchwise", "--root", " /tmp/padded "]).unwrap();
        assert_eq!(parsed_padded_space, Some(PathBuf::from("/tmp/padded")));

        let parsed_padded_eq =
            parse_cli_args(["inchwise", "--root= /tmp/padded "]).unwrap();
        assert_eq!(parsed_padded_eq, Some(PathBuf::from("/tmp/padded")));

        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let raw_eq = OsString::from_vec(b"--root=/tmp/nonutf8-\xff-dir".to_vec());
            let parsed_non_utf8 = parse_cli_args([OsString::from("inchwise"), raw_eq]).unwrap();
            assert_eq!(
                parsed_non_utf8,
                Some(PathBuf::from(OsString::from_vec(
                    b"/tmp/nonutf8-\xff-dir".to_vec()
                )))
            );
        }

        assert_eq!(
            parse_cli_args(["inchwise", "--root"]),
            Err(CliParseError::MissingOrInvalidRoot)
        );
        assert_eq!(
            parse_cli_args(["inchwise", "--root", "   "]),
            Err(CliParseError::MissingOrInvalidRoot)
        );
        assert_eq!(
            parse_cli_args(["inchwise", "--root", "--other-flag"]),
            Err(CliParseError::MissingOrInvalidRoot)
        );
        assert_eq!(
            parse_cli_args(["inchwise", "--root", "  --other-flag"]),
            Err(CliParseError::MissingOrInvalidRoot)
        );
        assert_eq!(
            parse_cli_args(["inchwise", "--root="]),
            Err(CliParseError::MissingOrInvalidRoot)
        );
        assert_eq!(
            parse_cli_args(["inchwise", "--root=   "]),
            Err(CliParseError::MissingOrInvalidRoot)
        );
        assert_eq!(
            parse_cli_args(["inchwise", "--root=--other"]),
            Err(CliParseError::MissingOrInvalidRoot)
        );

        let cli_wins = resolve_app_paths_with_env(
            parsed_space,
            Some(from_env.to_str().unwrap()),
            Some(mock_home.to_str().unwrap()),
            Some("C:\\Mock\\AppData\\Roaming"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(cli_wins.root_dir, demo_a);
        assert_eq!(cli_wins.state_file, demo_a.join("state.json"));
        assert!(cli_wins.is_isolated_root);

        let env_wins = resolve_app_paths_with_env(
            None,
            Some(&format!("  {}  ", from_env.display())),
            Some(mock_home.to_str().unwrap()),
            Some("C:\\Mock\\AppData\\Roaming"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(env_wins.root_dir, from_env);
        assert!(env_wins.is_isolated_root);

        // INCHWISE_ROOT present with empty, blank, or flag-like value must fail, never fall back
        for bad_env in ["", "   ", "\t\n", "--foo", "  --foo"] {
            assert_eq!(
                resolve_app_paths_with_env(
                    None,
                    Some(bad_env),
                    Some(mock_home.to_str().unwrap()),
                    Some("C:\\Mock\\AppData\\Roaming"),
                    None,
                    Some(mock_xdg.to_str().unwrap()),
                ),
                Err(CliParseError::MissingOrInvalidRoot)
            );
        }

        let default_paths = resolve_app_paths_with_env(
            None,
            None,
            Some(mock_home.to_str().unwrap()),
            Some("C:\\Mock\\AppData\\Roaming"),
            None,
            Some(mock_xdg.to_str().unwrap()),
        )
        .unwrap();
        assert!(!default_paths.is_isolated_root);
        if cfg!(target_os = "macos") {
            assert_eq!(
                default_paths.root_dir,
                mock_home.join("Library/Application Support/Inchwise")
            );
        } else if cfg!(target_os = "windows") {
            assert_eq!(
                default_paths.root_dir,
                PathBuf::from("C:\\Mock\\AppData\\Roaming").join("Inchwise")
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolve_app_paths_rejects_protected_dirs_symlinks_and_files() {
        let tmp = make_temp_test_dir("protected_paths");

        if cfg!(target_os = "macos") {
            let fake_home = tmp.join("fake_home");
            let real_inchwise = fake_home
                .join("Library")
                .join("Application Support")
                .join("Inchwise");
            std::fs::create_dir_all(&real_inchwise).unwrap();

            let err_direct = resolve_app_paths_with_env(
                Some(real_inchwise.clone()),
                None,
                Some(fake_home.to_str().unwrap()),
                None,
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_direct, CliParseError::InvalidRootPath(_)));

            let err_env = resolve_app_paths_with_env(
                None,
                Some(real_inchwise.to_str().unwrap()),
                Some(fake_home.to_str().unwrap()),
                None,
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_env, CliParseError::InvalidRootPath(_)));

            #[cfg(unix)]
            {
                let symlink = tmp.join("symlink_to_real");
                std::os::unix::fs::symlink(&real_inchwise, &symlink).unwrap();

                let err_sym = resolve_app_paths_with_env(
                    Some(symlink.clone()),
                    None,
                    Some(fake_home.to_str().unwrap()),
                    None,
                    None,
                    None,
                )
                .unwrap_err();
                assert!(matches!(err_sym, CliParseError::InvalidRootPath(_)));

                let err_sym_nested = resolve_app_paths_with_env(
                    Some(symlink.join("nested_not_created")),
                    None,
                    Some(fake_home.to_str().unwrap()),
                    None,
                    None,
                    None,
                )
                .unwrap_err();
                assert!(matches!(err_sym_nested, CliParseError::InvalidRootPath(_)));
            }
        } else if cfg!(target_os = "windows") {
            let fake_appdata = tmp.join("fake_appdata").join("Roaming");
            let real_inchwise = fake_appdata.join("Inchwise");
            std::fs::create_dir_all(&real_inchwise).unwrap();

            let err_direct = resolve_app_paths_with_env(
                Some(real_inchwise.clone()),
                None,
                None,
                Some(fake_appdata.to_str().unwrap()),
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_direct, CliParseError::InvalidRootPath(_)));

            let err_nested = resolve_app_paths_with_env(
                Some(fake_appdata.join("inchwise").join("nested_not_created")),
                None,
                None,
                Some(fake_appdata.to_str().unwrap()),
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_nested, CliParseError::InvalidRootPath(_)));
        }

        let regular_file = tmp.join("regular_file");
        std::fs::write(&regular_file, b"file").unwrap();
        let err_file = resolve_app_paths_with_env(
            Some(regular_file),
            None,
            Some(tmp.join("unused_home").to_str().unwrap()),
            Some(tmp.join("unused_appdata").to_str().unwrap()),
            None,
            None,
        )
        .unwrap_err();
        assert!(matches!(err_file, CliParseError::InvalidRootPath(_)));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn app_info_and_state_placeholder_contract() {
        let tmp = make_temp_test_dir("app_info_contract");
        let isolated_root = tmp.join("isolated-contract");
        let config = AppConfig {
            paths: AppPaths {
                root_dir: isolated_root.clone(),
                state_file: isolated_root.join("state.json"),
                is_isolated_root: true,
            },
            version: env!("CARGO_PKG_VERSION"),
        };

        assert_eq!(commands::ping(), "pong");

        let info = build_app_info(&config);
        assert_eq!(info.name, "Inchwise");
        assert_eq!(info.version, "1.1.2");
        assert_eq!(info.root_dir, isolated_root.to_string_lossy());
        assert!(info.is_isolated_root);
        assert_eq!(info.state_schema_version, 2);

        let serialized = serde_json::to_value(&info).unwrap();
        assert!(serialized.get("rootDir").is_some());
        assert!(serialized.get("isIsolatedRoot").is_some());
        assert!(serialized.get("stateSchemaVersion").is_some());

        let store = WorkspaceStore::new_placeholder(&isolated_root, true).unwrap();
        assert!(store.is_isolated_root());
        assert_eq!(store.paths().state_file, isolated_root.join("state.json"));
        assert_eq!(store.paths().lock_file, isolated_root.join("state.lock"));
        assert_eq!(store.paths().backups_dir, isolated_root.join("backups"));

        let err = WorkspaceStore::new_placeholder("", true).unwrap_err();
        assert!(matches!(err, StateError::InvalidRoot(_)));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolve_app_paths_blocks_dotdot_bypass_and_root_ancestors() {
        let tmp = make_temp_test_dir("cli_dotdot_bypass");
        let isolated = tmp.join("isolated");
        std::fs::create_dir_all(&isolated).unwrap();

        let regular_file = isolated.join("regular_file");
        std::fs::write(&regular_file, b"file").unwrap();

        let err_dotdot_file = resolve_app_paths_with_env(
            Some(isolated.join("nonexistent").join("..").join("regular_file")),
            None,
            Some(tmp.join("unused_home").to_str().unwrap()),
            Some(tmp.join("unused_appdata").to_str().unwrap()),
            None,
            None,
        )
        .unwrap_err();
        assert!(matches!(err_dotdot_file, CliParseError::InvalidRootPath(_)));

        if cfg!(target_os = "macos") {
            let fake_home = tmp.join("home");
            let support = fake_home.join("Library").join("Application Support");
            std::fs::create_dir_all(&support).unwrap();

            let err_root_slash = resolve_app_paths_with_env(
                Some(PathBuf::from("/")),
                None,
                Some(fake_home.to_str().unwrap()),
                None,
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_root_slash, CliParseError::InvalidRootPath(_)));

            let err_home = resolve_app_paths_with_env(
                Some(fake_home.clone()),
                None,
                Some(fake_home.to_str().unwrap()),
                None,
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_home, CliParseError::InvalidRootPath(_)));

            #[cfg(unix)]
            {
                let link_support = isolated.join("link_support");
                std::os::unix::fs::symlink(&support, &link_support).unwrap();
                let err_mwb_dotdot = resolve_app_paths_with_env(
                    Some(link_support.join("MediaWorkbench").join("nonexistent").join("..")),
                    None,
                    Some(fake_home.to_str().unwrap()),
                    None,
                    None,
                    None,
                )
                .unwrap_err();
                assert!(matches!(err_mwb_dotdot, CliParseError::InvalidRootPath(_)));
            }

            let ok_sibling = resolve_app_paths_with_env(
                Some(isolated.join("new_sub").join("..")),
                None,
                Some(fake_home.to_str().unwrap()),
                None,
                None,
                None,
            )
            .unwrap();
            assert!(ok_sibling.is_isolated_root);
        } else if cfg!(target_os = "windows") {
            let fake_appdata = tmp.join("home").join("AppData").join("Roaming");
            std::fs::create_dir_all(&fake_appdata).unwrap();

            let err_drive_root = resolve_app_paths_with_env(
                Some(PathBuf::from(r"C:\")),
                None,
                None,
                Some(fake_appdata.to_str().unwrap()),
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_drive_root, CliParseError::InvalidRootPath(_)));

            let err_mwb_dotdot = resolve_app_paths_with_env(
                Some(fake_appdata.join("MediaWorkbench").join("nonexistent").join("..")),
                None,
                None,
                Some(fake_appdata.to_str().unwrap()),
                None,
                None,
            )
            .unwrap_err();
            assert!(matches!(err_mwb_dotdot, CliParseError::InvalidRootPath(_)));

            let ok_sibling = resolve_app_paths_with_env(
                Some(isolated.join("new_sub").join("..")),
                None,
                None,
                Some(fake_appdata.to_str().unwrap()),
                None,
                None,
            )
            .unwrap();
            assert!(ok_sibling.is_isolated_root);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn managed_workspace_store_opens_from_validated_isolated_paths() {
        let tmp = make_temp_test_dir("managed_store_open");
        let isolated = tmp.join("isolated_ws");
        let paths = resolve_app_paths_with_env(
            Some(isolated.clone()),
            None,
            Some(tmp.join("unused_home").to_str().unwrap()),
            Some("C:\\Mock\\AppData\\Roaming"),
            None,
            None,
        )
        .unwrap();

        let store = WorkspaceStore::open_from_validated_paths(
            paths.root_dir.clone(),
            paths.is_isolated_root,
            false,
        )
        .unwrap();
        assert!(store.is_isolated_root());
        assert!(!store.uses_keychain());
        assert!(isolated.join("state.json").exists());
        assert_eq!(store.snapshot().revision, 0);

        let managed = ManagedWorkspaceStore {
            store: std::sync::Mutex::new(Some(store)),
            startup_error: None,
        };
        assert!(managed.startup_error().is_none());
        assert!(managed.is_ready());
        assert_eq!(
            managed.startup_status(),
            WorkspaceStartupStatus {
                ready: true,
                startup_error: None,
            }
        );
        assert_eq!(
            managed.with_store(|s| Ok(s.snapshot().revision)),
            Ok(0)
        );
        assert!(managed.store.lock().unwrap().is_some());

        let failed = ManagedWorkspaceStore::from_open_result(Err(StateError::InvalidRoot(
            "bad isolated root".into(),
        )));
        assert!(!failed.is_ready());
        assert_eq!(
            failed.startup_error(),
            Some("invalid workspace root: bad isolated root")
        );
        assert_eq!(
            failed.startup_status(),
            WorkspaceStartupStatus {
                ready: false,
                startup_error: Some("invalid workspace root: bad isolated root".into()),
            }
        );
        assert_eq!(
            failed.with_store(|_| Ok(())),
            Err("invalid workspace root: bad isolated root".into())
        );
        assert_eq!(
            failed.with_store_mut(|_| Ok(())),
            Err("invalid workspace root: bad isolated root".into())
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn managed_account_undo_evicts_oldest_benchmark_video_files_past_cap() {
        let undo = ManagedAccountUndo::default();
        for i in 0..12 {
            let evicted = undo.push_benchmark_video(state::DeletedBenchmarkVideoTombstone {
                id: format!("vid_{i}"),
                state_id: "state-1".into(),
                video_raw: serde_json::json!({ "id": format!("vid_{i}") }),
                safe_files: vec![format!("vid_{i}.mp4")],
            });
            if i < MAX_BENCHMARK_UNDO_SLOTS {
                assert!(evicted.is_empty());
            } else if i == 10 {
                assert_eq!(evicted, vec!["vid_0.mp4"]);
            } else if i == 11 {
                assert_eq!(evicted, vec!["vid_1.mp4"]);
            }
        }
        let remaining = undo.clear_and_drain_video_files();
        assert_eq!(remaining.len(), MAX_BENCHMARK_UNDO_SLOTS);
        assert_eq!(remaining.first().map(String::as_str), Some("vid_2.mp4"));
        assert_eq!(remaining.last().map(String::as_str), Some("vid_11.mp4"));
    }
}
