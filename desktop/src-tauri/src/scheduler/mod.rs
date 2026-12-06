use crate::gateway::BoxFuture;
use crate::media::MediaError;
use chrono::{DateTime, Local, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Mutex};

pub const DAILY_REFRESH_FILE_NAME: &str = "daily-refresh.json";
pub const DEFAULT_MINUTE_OF_DAY: u16 = 540; // 09:00 local wall clock
pub const MAX_ATTEMPTS_PER_DAY: u32 = 3;
pub const RETRY_INTERVAL_SECS: i64 = 3600;
pub const STARTUP_CHECK_DELAY: Duration = Duration::from_secs(8);
pub const PERIODIC_REFRESH_INTERVAL_SECS: u64 = 15 * 60;
pub const WAKE_POLL_TICK: Duration = Duration::from_secs(60);
pub const WALL_CLOCK_JUMP_THRESHOLD_SECS: i64 = 120;
pub const WAKE_SETTLE_DELAY: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyRefreshSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(
        default = "default_minute_of_day",
        deserialize_with = "deserialize_minute_of_day"
    )]
    pub minute_of_day: u16,
    #[serde(default = "default_true")]
    pub include_works: bool,
    #[serde(default = "default_true")]
    pub include_benchmarks: bool,
}

fn default_true() -> bool {
    true
}

fn default_minute_of_day() -> u16 {
    DEFAULT_MINUTE_OF_DAY
}

fn deserialize_minute_of_day<'de, D>(deserializer: D) -> Result<u16, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = serde_json::Value::deserialize(deserializer)?;
    let parsed = match val {
        serde_json::Value::Number(n) => n
            .as_u64()
            .filter(|&v| v < 1440)
            .map(|v| v as u16)
            .or_else(|| n.as_i64().filter(|&v| (0..1440).contains(&v)).map(|v| v as u16))
            .or_else(|| {
                n.as_f64()
                    .filter(|&f| f.is_finite() && f.fract() == 0.0 && (0.0..1440.0).contains(&f))
                    .map(|f| f as u16)
            }),
        _ => None,
    };
    Ok(parsed.unwrap_or(DEFAULT_MINUTE_OF_DAY))
}

impl Default for DailyRefreshSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            minute_of_day: DEFAULT_MINUTE_OF_DAY,
            include_works: true,
            include_benchmarks: true,
        }
    }
}

impl DailyRefreshSettings {
    /// Normalizes loaded settings: out-of-range `minute_of_day` (>= 1440) falls back to `540` (`09:00`).
    pub fn normalized_on_load(mut self) -> Self {
        if self.minute_of_day >= 1440 {
            self.minute_of_day = DEFAULT_MINUTE_OF_DAY;
        }
        self
    }

    /// Clamps user-saved `minute_of_day` into `0..=1439`.
    pub fn clamped_for_save(mut self) -> Self {
        if self.minute_of_day >= 1440 {
            self.minute_of_day = 1439;
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyRefreshRecord {
    pub day: String,
    pub attempts: u32,
    pub last_attempt: DateTime<Utc>,
    pub followers_done: bool,
    pub works_done: bool,
    #[serde(default)]
    pub benchmarks_done: bool,
    pub failed: bool,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyRefreshFileState {
    #[serde(default = "default_file_version")]
    pub version: u32,
    #[serde(default)]
    pub settings: DailyRefreshSettings,
    #[serde(default)]
    pub record: Option<DailyRefreshRecord>,
}

fn default_file_version() -> u32 {
    1
}

impl Default for DailyRefreshFileState {
    fn default() -> Self {
        Self {
            version: 1,
            settings: DailyRefreshSettings::default(),
            record: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RefreshDecision {
    Wait,
    Refresh {
        followers: bool,
        works: bool,
        benchmarks: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FollowersRefreshOutcome {
    Updated { accounts: usize },
    NothingToRefresh,
    AlreadyRunning,
    MissingCredentials,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorksRefreshOutcome {
    pub summary: String,
    pub settled: bool,
}

pub trait DailyRefreshExecutor: Send + Sync {
    fn begin_refresh_cycle(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
    fn has_pending_followers(&self) -> BoxFuture<'_, bool>;
    fn bound_account_ids(&self) -> BoxFuture<'_, Vec<String>>;
    fn golden_window_account_ids(&self, _now: DateTime<Utc>) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async { Vec::new() })
    }
    fn has_benchmark_accounts(&self) -> BoxFuture<'_, bool>;
    fn refresh_followers(&self) -> BoxFuture<'_, FollowersRefreshOutcome>;
    fn refresh_works(&self, account_ids: Vec<String>) -> BoxFuture<'_, WorksRefreshOutcome>;
    fn refresh_benchmarks(&self) -> BoxFuture<'_, Option<String>>;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerStatusSnapshot {
    pub enabled: bool,
    pub minute_of_day: u16,
    pub time_text: String,
    pub include_works: bool,
    pub include_benchmarks: bool,
    pub is_isolated_root: bool,
    pub is_running: bool,
    pub schedule_hint: String,
    pub status_text: String,
    pub today_record: Option<DailyRefreshRecord>,
}

pub fn time_text(minute_of_day: u16) -> String {
    let clamped = minute_of_day.min(1439);
    format!("{:02}:{:02}", clamped / 60, clamped % 60)
}

pub fn local_day_string(now: DateTime<Utc>) -> String {
    day_string_in_tz(now, &Local)
}

pub fn day_string_in_tz<Tz: TimeZone>(now: DateTime<Utc>, tz: &Tz) -> String
where
    Tz::Offset: std::fmt::Display,
{
    now.with_timezone(tz).format("%Y-%m-%d").to_string()
}

pub fn minute_of_day_in_tz<Tz: TimeZone>(now: DateTime<Utc>, tz: &Tz) -> u16 {
    let dt = now.with_timezone(tz);
    (dt.hour() * 60 + dt.minute()) as u16
}

pub fn minute_of_day_local(now: DateTime<Utc>) -> u16 {
    minute_of_day_in_tz(now, &Local)
}

pub fn decide(
    settings: &DailyRefreshSettings,
    now: DateTime<Utc>,
    today: &str,
    record: Option<&DailyRefreshRecord>,
    followers_pending: bool,
    benchmarks_pending: bool,
) -> RefreshDecision {
    let current_minute = minute_of_day_local(now);
    decide_with_minute(
        settings,
        current_minute,
        now,
        today,
        record,
        followers_pending,
        benchmarks_pending,
    )
}

pub fn decide_with_minute(
    settings: &DailyRefreshSettings,
    current_minute_of_day: u16,
    now: DateTime<Utc>,
    today: &str,
    record: Option<&DailyRefreshRecord>,
    followers_pending: bool,
    benchmarks_pending: bool,
) -> RefreshDecision {
    if !settings.enabled || current_minute_of_day < settings.minute_of_day {
        return RefreshDecision::Wait;
    }
    let Some(rec) = record.filter(|r| r.day == today) else {
        return RefreshDecision::Refresh {
            followers: true,
            works: settings.include_works,
            benchmarks: settings.include_benchmarks && benchmarks_pending,
        };
    };

    let followers = !rec.followers_done || followers_pending;
    let works = settings.include_works && !rec.works_done;
    let benchmarks = settings.include_benchmarks && benchmarks_pending;
    if !(followers || works || benchmarks) {
        return RefreshDecision::Wait;
    }
    if rec.attempts >= MAX_ATTEMPTS_PER_DAY {
        return RefreshDecision::Wait;
    }
    if rec.failed && now.signed_duration_since(rec.last_attempt).num_seconds() < RETRY_INTERVAL_SECS
    {
        return RefreshDecision::Wait;
    }
    RefreshDecision::Refresh {
        followers,
        works,
        benchmarks,
    }
}

pub fn schedule_hint_for(settings: &DailyRefreshSettings) -> String {
    if settings.enabled {
        format!(
            "平时每天 {} 会自动取一次（可在 设置 › 通用 改）。",
            time_text(settings.minute_of_day)
        )
    } else {
        "每天自动刷新已关闭（设置 › 通用）。".into()
    }
}

pub fn status_text_for_in_tz<Tz: TimeZone>(
    settings: &DailyRefreshSettings,
    record: Option<&DailyRefreshRecord>,
    now: DateTime<Utc>,
    tz: &Tz,
) -> String
where
    Tz::Offset: std::fmt::Display,
{
    if !settings.enabled {
        return "已关闭，只在你点「刷新」时更新。".into();
    }
    let time = time_text(settings.minute_of_day);
    let today = day_string_in_tz(now, tz);
    if let Some(rec) = record {
        if rec.day == today && !rec.note.is_empty() {
            let attempt_time = time_text(minute_of_day_in_tz(rec.last_attempt, tz));
            return format!("今天 {attempt_time} 自动刷新：{}", rec.note);
        }
    }
    if minute_of_day_in_tz(now, tz) >= settings.minute_of_day {
        format!("今天 {time} 的刷新还没做，积微运行时会马上补上。")
    } else {
        format!("下次：今天 {time}。")
    }
}

pub fn status_text_for(
    settings: &DailyRefreshSettings,
    record: Option<&DailyRefreshRecord>,
    now: DateTime<Utc>,
) -> String {
    status_text_for_in_tz(settings, record, now, &Local)
}

pub struct DailyRefreshScheduler {
    root_dir: PathBuf,
    state_file: PathBuf,
    is_isolated_root: bool,
    executor: Arc<dyn DailyRefreshExecutor>,
    file_lock: Mutex<()>,
    is_running: AtomicBool,
    run_mutex: Mutex<()>,
    bg_handle: Mutex<Option<(watch::Sender<bool>, tokio::task::JoinHandle<()>)>>,
}

impl DailyRefreshScheduler {
    pub fn new(
        root_dir: impl AsRef<Path>,
        is_isolated_root: bool,
        executor: Arc<dyn DailyRefreshExecutor>,
    ) -> Self {
        let root = root_dir.as_ref().to_path_buf();
        let state_file = root.join(DAILY_REFRESH_FILE_NAME);
        Self {
            root_dir: root,
            state_file,
            is_isolated_root,
            executor,
            file_lock: Mutex::new(()),
            is_running: AtomicBool::new(false),
            run_mutex: Mutex::new(()),
            bg_handle: Mutex::new(None),
        }
    }

    pub fn state_file_path(&self) -> &Path {
        &self.state_file
    }

    pub fn is_isolated_root(&self) -> bool {
        self.is_isolated_root
    }

    pub fn is_running(&self) -> bool {
        self.is_running.load(Ordering::Relaxed)
    }

    pub async fn load_state(&self) -> DailyRefreshFileState {
        let _guard = self.file_lock.lock().await;
        self.load_state_unlocked()
    }

    fn load_state_unlocked(&self) -> DailyRefreshFileState {
        let Ok(meta) = std::fs::symlink_metadata(&self.state_file) else {
            return DailyRefreshFileState::default();
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 256 * 1024 {
            return DailyRefreshFileState::default();
        }
        let Ok(bytes) = std::fs::read(&self.state_file) else {
            return DailyRefreshFileState::default();
        };
        let mut parsed =
            serde_json::from_slice::<DailyRefreshFileState>(&bytes).unwrap_or_default();
        parsed.settings = parsed.settings.normalized_on_load();
        parsed
    }

    fn save_state_unlocked(&self, state: &DailyRefreshFileState) -> Result<(), MediaError> {
        let bytes = serde_json::to_vec_pretty(state)
            .map_err(|err| MediaError::Io(format!("unable to serialize daily refresh state: {err}")))?;
        atomic_write_bytes_sync_0600(&self.root_dir, &self.state_file, &bytes)
    }

    pub async fn update_settings(
        &self,
        settings: DailyRefreshSettings,
    ) -> Result<DailyRefreshSettings, MediaError> {
        let _guard = self.file_lock.lock().await;
        let mut state = self.load_state_unlocked();
        state.settings = settings.clamped_for_save();
        self.save_state_unlocked(&state)?;
        Ok(state.settings)
    }

    pub async fn status_snapshot(&self, now: DateTime<Utc>) -> SchedulerStatusSnapshot {
        self.status_snapshot_in_tz(now, &Local).await
    }

    pub async fn status_snapshot_in_tz<Tz: TimeZone>(
        &self,
        now: DateTime<Utc>,
        tz: &Tz,
    ) -> SchedulerStatusSnapshot
    where
        Tz::Offset: std::fmt::Display,
    {
        let state = self.load_state().await;
        let today = day_string_in_tz(now, tz);
        let today_record = state.record.filter(|r| r.day == today);
        let hint = schedule_hint_for(&state.settings);
        let status = status_text_for_in_tz(&state.settings, today_record.as_ref(), now, tz);
        SchedulerStatusSnapshot {
            enabled: state.settings.enabled,
            minute_of_day: state.settings.minute_of_day,
            time_text: time_text(state.settings.minute_of_day),
            include_works: state.settings.include_works,
            include_benchmarks: state.settings.include_benchmarks,
            is_isolated_root: self.is_isolated_root,
            is_running: self.is_running(),
            schedule_hint: hint,
            status_text: status,
            today_record,
        }
    }

    /// Starts background periodic/wake checks. Strictly no-op when `is_isolated_root == true`.
    pub async fn start(self: &Arc<Self>) {
        if self.is_isolated_root {
            return;
        }
        let mut guard = self.bg_handle.lock().await;
        if guard.is_some() {
            return;
        }
        let (stop_tx, mut stop_rx) = watch::channel(false);
        let this = Arc::clone(self);
        let handle = tokio::spawn(async move {
            // Startup check after 8 seconds
            tokio::select! {
                _ = stop_rx.changed() => return,
                _ = tokio::time::sleep(STARTUP_CHECK_DELAY) => {}
            }
            let _ = this.tick().await;

            let mut last_wall = Utc::now();
            let mut accumulated_secs: u64 = 0;

            loop {
                tokio::select! {
                    _ = stop_rx.changed() => break,
                    _ = tokio::time::sleep(WAKE_POLL_TICK) => {}
                }
                if *stop_rx.borrow() {
                    break;
                }
                let now_wall = Utc::now();
                let wall_delta = now_wall.signed_duration_since(last_wall).num_seconds();
                last_wall = now_wall;

                if wall_delta > WALL_CLOCK_JUMP_THRESHOLD_SECS {
                    // System sleep/wake detected: wait 30s for network settle, then tick.
                    tokio::select! {
                        _ = stop_rx.changed() => break,
                        _ = tokio::time::sleep(WAKE_SETTLE_DELAY) => {}
                    }
                    let _ = this.tick().await;
                    accumulated_secs = 0;
                    last_wall = Utc::now();
                } else {
                    accumulated_secs = accumulated_secs.saturating_add(WAKE_POLL_TICK.as_secs());
                    if accumulated_secs >= PERIODIC_REFRESH_INTERVAL_SECS {
                        accumulated_secs = 0;
                        let _ = this.tick().await;
                    }
                }
            }
        });
        *guard = Some((stop_tx, handle));
    }

    pub async fn stop(&self) {
        let mut guard = self.bg_handle.lock().await;
        if let Some((stop_tx, handle)) = guard.take() {
            let _ = stop_tx.send(true);
            handle.abort();
            let _ = handle.await;
        }
    }

    pub async fn tick(&self) -> RefreshDecision {
        self.tick_at_in_tz(Utc::now(), &Local).await
    }

    pub async fn tick_at(&self, now: DateTime<Utc>) -> RefreshDecision {
        self.tick_at_in_tz(now, &Local).await
    }

    pub async fn tick_at_in_tz<Tz: TimeZone>(&self, now: DateTime<Utc>, tz: &Tz) -> RefreshDecision
    where
        Tz::Offset: std::fmt::Display,
    {
        if self.is_isolated_root {
            return RefreshDecision::Wait;
        }
        let Ok(_run_guard) = self.run_mutex.try_lock() else {
            return RefreshDecision::Wait;
        };

        let today = day_string_in_tz(now, tz);
        let local_minute = minute_of_day_in_tz(now, tz);
        let state = self.load_state().await;
        let previous = state.record.clone().filter(|r| r.day == today);
        let followers_pending = if previous.is_some() {
            self.executor.has_pending_followers().await
        } else {
            false
        };
        let has_benchmarks = self.executor.has_benchmark_accounts().await;
        let benchmarks_pending = match previous.as_ref() {
            Some(prev) => state.settings.include_benchmarks && !prev.benchmarks_done && has_benchmarks,
            None => state.settings.include_benchmarks && has_benchmarks,
        };

        let decision = decide_with_minute(
            &state.settings,
            local_minute,
            now,
            &today,
            previous.as_ref(),
            followers_pending,
            benchmarks_pending,
        );

        let RefreshDecision::Refresh {
            followers,
            works,
            benchmarks: _,
        } = decision
        else {
            if state.settings.enabled {
                let golden_ids = self.executor.golden_window_account_ids(now).await;
                if !golden_ids.is_empty() {
                    let _ = self.executor.refresh_works(golden_ids).await;
                }
            }
            return RefreshDecision::Wait;
        };

        let settings_enabled = state.settings.enabled;
        self.execute_refresh(
            now,
            &today,
            state.settings,
            previous,
            followers,
            works,
            has_benchmarks,
        )
        .await;

        if !works && settings_enabled {
            let golden_ids = self.executor.golden_window_account_ids(now).await;
            if !golden_ids.is_empty() {
                let _ = self.executor.refresh_works(golden_ids).await;
            }
        }

        decision
    }

    /// Explicit manual refresh trigger (ignores time-of-day gate and daily attempt cap).
    pub async fn trigger_manual(&self) -> Result<DailyRefreshRecord, MediaError> {
        self.trigger_manual_at_in_tz(Utc::now(), &Local).await
    }

    pub async fn trigger_manual_at_in_tz<Tz: TimeZone>(
        &self,
        now: DateTime<Utc>,
        tz: &Tz,
    ) -> Result<DailyRefreshRecord, MediaError>
    where
        Tz::Offset: std::fmt::Display,
    {
        let Ok(_run_guard) = self.run_mutex.try_lock() else {
            return Err(MediaError::InvalidInput("刷新正在进行中，请稍候。".into()));
        };
        let today = day_string_in_tz(now, tz);
        let state = self.load_state().await;
        let previous = state.record.clone().filter(|r| r.day == today);
        let has_benchmarks = self.executor.has_benchmark_accounts().await;
        let include_works = state.settings.include_works;
        let record = self
            .execute_refresh(
                now,
                &today,
                state.settings,
                previous,
                true,
                include_works,
                has_benchmarks,
            )
            .await;
        Ok(record)
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_refresh(
        &self,
        now: DateTime<Utc>,
        today: &str,
        settings: DailyRefreshSettings,
        previous: Option<DailyRefreshRecord>,
        followers: bool,
        works: bool,
        has_benchmarks: bool,
    ) -> DailyRefreshRecord {
        self.is_running.store(true, Ordering::Relaxed);
        let _running_reset = RunningGuard(&self.is_running);

        let mut record = previous.clone().unwrap_or(DailyRefreshRecord {
            day: today.to_string(),
            attempts: 0,
            last_attempt: now,
            followers_done: false,
            works_done: false,
            benchmarks_done: false,
            failed: false,
            note: String::new(),
        });
        record.attempts = record.attempts.saturating_add(1);
        record.last_attempt = now;
        record.failed = false;

        {
            let _guard = self.file_lock.lock().await;
            let mut state = self.load_state_unlocked();
            state.record = Some(record.clone());
            let _ = self.save_state_unlocked(&state);
        }

        let mut notes = Vec::new();
        let mut followers_failed = false;

        self.executor.begin_refresh_cycle().await;

        if followers {
            match self.executor.refresh_followers().await {
                FollowersRefreshOutcome::Updated { accounts } => {
                    record.followers_done = true;
                    notes.push(format!("粉丝：已更新 {accounts} 个账号"));
                }
                FollowersRefreshOutcome::NothingToRefresh => {
                    record.followers_done = true;
                    notes.push("粉丝：今天已取过".into());
                }
                FollowersRefreshOutcome::AlreadyRunning => {
                    record.failed = true;
                    notes.push("粉丝：正在别处刷新，稍后再试".into());
                }
                FollowersRefreshOutcome::MissingCredentials => {
                    followers_failed = true;
                    notes.push("粉丝：缺少网关密钥".into());
                }
                FollowersRefreshOutcome::Failed(msg) => {
                    followers_failed = true;
                    notes.push(format!("粉丝：{msg}"));
                }
            }
            if followers_failed
                || (record.followers_done && self.executor.has_pending_followers().await)
            {
                record.failed = true;
            }
        }

        if works && !followers_failed {
            let ids = self.executor.bound_account_ids().await;
            if ids.is_empty() {
                record.works_done = true;
            } else {
                let outcome = self.executor.refresh_works(ids).await;
                notes.push(format!("作品：{}", outcome.summary));
                record.works_done = outcome.settled;
                if !outcome.settled {
                    record.failed = true;
                }
            }
        }

        if settings.include_benchmarks
            && !record.benchmarks_done
            && !followers_failed
            && has_benchmarks
        {
            record.benchmarks_done = true;
            if let Some(summary) = self.executor.refresh_benchmarks().await {
                notes.push(format!("对标：{summary}"));
            }
        }

        if !followers && !works {
            if let Some(earlier) = previous.as_ref().map(|p| p.note.as_str()) {
                if !earlier.is_empty() {
                    notes.insert(0, earlier.to_string());
                }
            }
        }
        record.note = notes.join("；");

        {
            let _guard = self.file_lock.lock().await;
            let mut state = self.load_state_unlocked();
            state.record = Some(record.clone());
            let _ = self.save_state_unlocked(&state);
        }

        record
    }
}

struct RunningGuard<'a>(&'a AtomicBool);

impl Drop for RunningGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Relaxed);
    }
}

fn atomic_write_bytes_sync_0600(
    root_dir: &Path,
    target: &Path,
    bytes: &[u8],
) -> Result<(), MediaError> {
    if let Ok(meta) = std::fs::symlink_metadata(root_dir) {
        if meta.file_type().is_symlink() {
            return Err(MediaError::NotAllowed(format!(
                "refusing to write scheduler file under symlink '{}'",
                root_dir.display()
            )));
        }
    }
    crate::state::persistence::ensure_dir_0700(root_dir)
        .map_err(|err| MediaError::Io(err.to_string()))?;

    if let Ok(meta) = std::fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            return Err(MediaError::NotAllowed(format!(
                "refusing to overwrite symlink '{}'",
                target.display()
            )));
        }
    }

    crate::state::persistence::atomic_write_bytes(target, ".daily-refresh-", bytes)
        .map_err(|err| MediaError::Io(err.to_string()))
}
