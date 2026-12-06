use super::gateway::{
    eligible_bound_account_ids, refresh_account_data_with_store, refresh_account_works_with_store,
    refresh_benchmark_accounts_with_store, RefreshMode,
};
use super::{emit_state_updated, EVENT_SCHEDULER_STATUS};
use crate::gateway::{BoxFuture, GatewayRouter};
use crate::media::RemoteImageCache;
use crate::scheduler::{
    DailyRefreshExecutor, DailyRefreshRecord, DailyRefreshSettings, FollowersRefreshOutcome,
    SchedulerStatusSnapshot, WorksRefreshOutcome,
};
use crate::state::WorkspaceStore;
use crate::{ManagedScheduler, ManagedWorkspaceStore};
use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

const GOLDEN_FAST_WINDOW_SECS: i64 = 2 * 3_600;
const GOLDEN_RAMP_WINDOW_SECS: i64 = 24 * 3_600;
const GOLDEN_FAST_PROBE_SECS: i64 = 15 * 60;
const GOLDEN_RAMP_PROBE_SECS: i64 = 2 * 3_600;

pub struct DesktopRefreshExecutor<R: tauri::Runtime> {
    app_handle: tauri::AppHandle<R>,
    router: Arc<GatewayRouter>,
    image_cache: Arc<RemoteImageCache>,
    works_synced_in_cycle: Mutex<HashSet<String>>,
    golden_probe_times: Mutex<HashMap<String, DateTime<Utc>>>,
}

impl<R: tauri::Runtime> DesktopRefreshExecutor<R> {
    pub fn new(
        app_handle: tauri::AppHandle<R>,
        router: Arc<GatewayRouter>,
        image_cache: Arc<RemoteImageCache>,
    ) -> Self {
        Self {
            app_handle,
            router,
            image_cache,
            works_synced_in_cycle: Mutex::new(HashSet::new()),
            golden_probe_times: Mutex::new(HashMap::new()),
        }
    }

    fn bound_accounts_snapshot(&self) -> Vec<String> {
        let managed = self.app_handle.state::<ManagedWorkspaceStore>();
        bound_accounts_from_mutex(&managed.store)
    }
}

pub fn select_golden_window_accounts(
    store: &WorkspaceStore,
    now: DateTime<Utc>,
    last_probe_times: &HashMap<String, DateTime<Utc>>,
) -> Vec<String> {
    let eligible = eligible_bound_account_ids(store);
    let mut selected = Vec::new();
    for account_id in eligible {
        let works = store.state().follower_works(&account_id);
        let mut required_interval: Option<i64> = None;
        let mut newest_fetched_at: Option<DateTime<Utc>> = None;
        for w in &works {
            if let Some(fetched) = w.fetched_at {
                if newest_fetched_at.is_none_or(|prev| fetched > prev) {
                    newest_fetched_at = Some(fetched);
                }
            }
            let Some(pub_at) = w.work.published_at else {
                continue;
            };
            let age_secs = now.signed_duration_since(pub_at).num_seconds();
            if age_secs < 0 {
                continue;
            }
            if age_secs < GOLDEN_FAST_WINDOW_SECS {
                required_interval = Some(GOLDEN_FAST_PROBE_SECS);
            } else if age_secs < GOLDEN_RAMP_WINDOW_SECS && required_interval.is_none() {
                required_interval = Some(GOLDEN_RAMP_PROBE_SECS);
            }
        }
        let Some(interval_secs) = required_interval else {
            continue;
        };
        let last_at = last_probe_times
            .get(&account_id)
            .copied()
            .or(newest_fetched_at);
        let due = last_at.is_none_or(|prev| {
            now.signed_duration_since(prev).num_seconds() >= interval_secs
        });
        if due {
            selected.push(account_id);
        }
    }
    selected
}

fn bound_accounts_from_mutex(store_mutex: &Mutex<Option<WorkspaceStore>>) -> Vec<String> {
    let Ok(guard) = store_mutex.lock() else {
        return Vec::new();
    };
    guard
        .as_ref()
        .map(eligible_bound_account_ids)
        .unwrap_or_default()
}

pub async fn execute_scheduler_refresh_followers<F>(
    store_mutex: &Mutex<Option<WorkspaceStore>>,
    startup_error: Option<&str>,
    router: &GatewayRouter,
    image_cache: &RemoteImageCache,
    works_synced_in_cycle: &Mutex<HashSet<String>>,
    on_updated: F,
) -> FollowersRefreshOutcome
where
    F: Fn(&str, u64),
{
    if let Ok(mut synced) = works_synced_in_cycle.lock() {
        synced.clear();
    }
    let (restore_epoch, ids) = {
        let _workspace_guard = super::gateway::workspace_refresh_barrier().read_owned().await;
        (
            super::gateway::workspace_restore_epoch(),
            bound_accounts_from_mutex(store_mutex),
        )
    };
    if ids.is_empty() {
        return FollowersRefreshOutcome::NothingToRefresh;
    }

    let mut updated = 0usize;
    let mut succeeded_ids = Vec::new();
    let mut errors = Vec::new();
    let mut missing_creds_count = 0usize;
    let mut aborted_by_restore = false;

    for aid in ids {
        if super::gateway::workspace_restore_epoch() != restore_epoch {
            aborted_by_restore = true;
            break;
        }
        match refresh_account_data_with_store(
            store_mutex,
            startup_error,
            router,
            image_cache,
            &aid,
            RefreshMode::Smart,
            |_, _, _, _| {},
        )
        .await
        {
            Ok(res) => {
                updated += 1;
                if res.works_fetched || res.skipped_works_today {
                    succeeded_ids.push(aid);
                }
            }
            Err(msg) => {
                if msg.contains("API 密钥") {
                    missing_creds_count += 1;
                }
                errors.push(format!("{aid}: {msg}"));
            }
        }
    }

    if aborted_by_restore {
        return FollowersRefreshOutcome::Failed("工作区已恢复备份，已中止本次定时刷新。".into());
    }

    if updated > 0 {
        if let Ok(mut synced) = works_synced_in_cycle.lock() {
            synced.extend(succeeded_ids);
        }
        if let Ok(guard) = store_mutex.lock() {
            if let Some(store) = guard.as_ref() {
                on_updated("scheduler_refresh", store.snapshot().revision);
            }
        }
    }

    if !errors.is_empty() {
        if updated == 0 && missing_creds_count == errors.len() {
            return FollowersRefreshOutcome::MissingCredentials;
        }
        return FollowersRefreshOutcome::Failed(errors.join("；"));
    }

    FollowersRefreshOutcome::Updated { accounts: updated }
}

pub async fn execute_scheduler_refresh_works<F>(
    store_mutex: &Mutex<Option<WorkspaceStore>>,
    startup_error: Option<&str>,
    router: &GatewayRouter,
    image_cache: &RemoteImageCache,
    works_synced_in_cycle: &Mutex<HashSet<String>>,
    account_ids: Vec<String>,
    on_updated: F,
) -> WorksRefreshOutcome
where
    F: Fn(&str, u64),
{
    let already_synced: HashSet<String> = works_synced_in_cycle
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default();

    let pending_ids: Vec<String> = account_ids
        .iter()
        .filter(|id| !already_synced.contains(id.as_str()))
        .cloned()
        .collect();

    if pending_ids.is_empty() {
        return WorksRefreshOutcome {
            summary: format!("已同步 {} 个账号作品", account_ids.len()),
            settled: true,
        };
    }

    let restore_epoch = super::gateway::workspace_restore_epoch();
    let mut updated = 0usize;
    let mut errors = Vec::new();
    let mut persisted = false;
    let total_pending = pending_ids.len();

    for aid in pending_ids {
        if super::gateway::workspace_restore_epoch() != restore_epoch {
            return WorksRefreshOutcome {
                summary: "工作区已恢复备份，已中止本次作品同步。".into(),
                settled: false,
            };
        }
        match refresh_account_works_with_store(store_mutex, startup_error, router, image_cache, &aid)
            .await
        {
            Ok(res) => {
                persisted = true;
                if let Some(note) = res.stopped_note {
                    errors.push(format!("{aid}: {note}"));
                } else {
                    updated += 1;
                }
            }
            Err(msg) => errors.push(format!("{aid}: {msg}")),
        }
    }

    if persisted {
        if let Ok(guard) = store_mutex.lock() {
            if let Some(store) = guard.as_ref() {
                on_updated("scheduler_works", store.snapshot().revision);
            }
        }
    }

    if errors.is_empty() {
        WorksRefreshOutcome {
            summary: format!("已同步 {} 个账号作品", account_ids.len()),
            settled: true,
        }
    } else {
        WorksRefreshOutcome {
            summary: format!(
                "作品同步失败（成功 {updated}/{total_pending}）：{}",
                errors.join("；")
            ),
            settled: false,
        }
    }
}

impl<R: tauri::Runtime> DailyRefreshExecutor for DesktopRefreshExecutor<R> {
    fn begin_refresh_cycle(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Ok(mut synced) = self.works_synced_in_cycle.lock() {
                synced.clear();
            }
        })
    }

    fn has_pending_followers(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            let managed = self.app_handle.state::<ManagedWorkspaceStore>();
            let today = crate::state::local_civil_day(Utc::now());
            managed
                .with_store(|store| {
                    let attempts = store.state().follower_attempt_days();
                    let snapshots = store.state().account_snapshots();
                    let pending = eligible_bound_account_ids(store).into_iter().any(|id| {
                        let attempted_today = attempts.get(&id).is_some_and(|d| d.as_str() == today);
                        let has_today_snap = snapshots
                            .iter()
                            .any(|s| s.account_id == id && s.date == today);
                        !attempted_today && !has_today_snap
                    });
                    Ok(pending)
                })
                .unwrap_or(false)
        })
    }

    fn bound_account_ids(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async move { self.bound_accounts_snapshot() })
    }

    fn golden_window_account_ids(&self, now: DateTime<Utc>) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async move {
            if !self.router.is_golden_probe_allowed() {
                return Vec::new();
            }
            let managed = self.app_handle.state::<ManagedWorkspaceStore>();
            let last_probes = self
                .golden_probe_times
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let accounts = managed
                .with_store(|store| {
                    if store.is_isolated_root() {
                        return Ok(Vec::new());
                    }
                    Ok(select_golden_window_accounts(store, now, &last_probes))
                })
                .unwrap_or_default();
            if !accounts.is_empty() {
                if let Ok(mut guard) = self.golden_probe_times.lock() {
                    for id in &accounts {
                        guard.insert(id.clone(), now);
                    }
                }
                if let Ok(mut synced) = self.works_synced_in_cycle.lock() {
                    for id in &accounts {
                        synced.remove(id);
                    }
                }
            }
            accounts
        })
    }

    fn has_benchmark_accounts(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            let managed = self.app_handle.state::<ManagedWorkspaceStore>();
            managed
                .with_store(|store| Ok(!store.state().benchmark_accounts().is_empty()))
                .unwrap_or(false)
        })
    }

    fn refresh_followers(&self) -> BoxFuture<'_, FollowersRefreshOutcome> {
        Box::pin(async move {
            let managed = self.app_handle.state::<ManagedWorkspaceStore>();
            execute_scheduler_refresh_followers(
                &managed.store,
                managed.startup_error(),
                &self.router,
                &self.image_cache,
                &self.works_synced_in_cycle,
                |reason, rev| emit_state_updated(&self.app_handle, reason, rev),
            )
            .await
        })
    }

    fn refresh_works(&self, account_ids: Vec<String>) -> BoxFuture<'_, WorksRefreshOutcome> {
        Box::pin(async move {
            let managed = self.app_handle.state::<ManagedWorkspaceStore>();
            execute_scheduler_refresh_works(
                &managed.store,
                managed.startup_error(),
                &self.router,
                &self.image_cache,
                &self.works_synced_in_cycle,
                account_ids,
                |reason, rev| emit_state_updated(&self.app_handle, reason, rev),
            )
            .await
        })
    }

    fn refresh_benchmarks(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            let managed = self.app_handle.state::<ManagedWorkspaceStore>();
            let has_targets = managed
                .with_store(|store| {
                    Ok(store
                        .state()
                        .benchmark_accounts()
                        .iter()
                        .any(|b| crate::gateway::Platform::from_name(&b.platform).is_some()))
                })
                .unwrap_or(false);
            if !has_targets {
                return None;
            }
            let updated = refresh_benchmark_accounts_with_store(
                &managed,
                &self.router,
                &self.image_cache,
                None,
                false,
                |_, _, _| {},
            )
            .await
            .map(|r| r.updated_count)
            .unwrap_or(0);
            if updated > 0 {
                if let Ok(rev) = managed.with_store(|s| Ok(s.snapshot().revision)) {
                    emit_state_updated(&self.app_handle, "scheduler_benchmarks", rev);
                }
            }
            Some(format!("已更新 {updated} 个对标账号"))
        })
    }
}

#[tauri::command]
pub async fn get_scheduler_status(
    scheduler: tauri::State<'_, ManagedScheduler>,
) -> Result<SchedulerStatusSnapshot, String> {
    Ok(scheduler.scheduler.status_snapshot(Utc::now()).await)
}

#[tauri::command]
pub async fn update_scheduler_settings<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    scheduler: tauri::State<'_, ManagedScheduler>,
    settings: DailyRefreshSettings,
) -> Result<SchedulerStatusSnapshot, String> {
    scheduler
        .scheduler
        .update_settings(settings)
        .await
        .map_err(|e| e.to_string())?;
    let snap = scheduler.scheduler.status_snapshot(Utc::now()).await;
    let _ = app.emit(EVENT_SCHEDULER_STATUS, &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn trigger_daily_refresh<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    scheduler: tauri::State<'_, ManagedScheduler>,
) -> Result<DailyRefreshRecord, String> {
    let record = scheduler
        .scheduler
        .trigger_manual()
        .await
        .map_err(|e| e.to_string())?;
    let snap = scheduler.scheduler.status_snapshot(Utc::now()).await;
    let _ = app.emit(EVENT_SCHEDULER_STATUS, &snap);
    if let Ok(rev) = managed.with_store(|s| Ok(s.snapshot().revision)) {
        emit_state_updated(&app, "trigger_daily_refresh", rev);
    }
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{FollowerWork, WorkspaceStore, WorksListState};
    use chrono::Duration;

    #[test]
    fn select_golden_window_accounts_scans_all_accounts_without_early_break() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();

        let a1 = store
            .create_account(
                "品牌一",
                "B站",
                "一号",
                Some("https://space.bilibili.com/1"),
                Some(""),
                Some("1001"),
            )
            .unwrap();
        let a2 = store
            .create_account(
                "品牌二",
                "B站",
                "二号",
                Some("https://space.bilibili.com/2"),
                Some(""),
                Some("1002"),
            )
            .unwrap();

        let seed = |store: &mut WorkspaceStore, acc_id: &str, wid: &str, uid: &str| {
            store.state_mut().merge_follower_works(
                acc_id,
                "B站",
                uid,
                None,
                vec![FollowerWork {
                    id: wid.into(),
                    title: "2小时黄金窗口测试".into(),
                    url: None,
                    published_at: Some(now - Duration::minutes(40)),
                    views: Some(300),
                    likes: Some(15),
                    comments: Some(2),
                    shares: Some(1),
                    collects: Some(3),
                }],
                WorksListState {
                    binding: uid.into(),
                    seen: vec![wid.into()],
                    seen_count_hint: Some(1),
                    complete: true,
                    resume: None,
                    retry_after: None,
                },
                now - Duration::minutes(20),
            );
        };
        seed(&mut store, &a1.id, "w_a1", "1001");
        seed(&mut store, &a2.id, "w_a2", "1002");

        let selected = select_golden_window_accounts(&store, now, &HashMap::new());
        assert!(selected.contains(&a1.id));
        assert!(selected.contains(&a2.id));
    }
}
