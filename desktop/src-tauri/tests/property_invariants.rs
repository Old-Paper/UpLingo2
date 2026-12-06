use chrono::{DateTime, Duration, FixedOffset, Local, NaiveDate, TimeZone, Utc};
use inchwise_desktop_lib::commands::gateway::{
    bump_workspace_restore_epoch, refresh_benchmark_accounts_with_store, workspace_refresh_barrier,
    workspace_restore_epoch,
};
use inchwise_desktop_lib::commands::media::download_benchmark_video_with_store;
use inchwise_desktop_lib::commands::workspace::restore_backup_inner;
use inchwise_desktop_lib::credentials::{
    CredentialError, CredentialStore, DataSourcePreference, SaveCredentialsInput,
    SecretFieldUpdate, SecretString,
};
use inchwise_desktop_lib::gateway::budget::{
    resolve_budget_root, BudgetLedger, KNOWN_TIKHUB_PATHS, MONTHLY_REQUEST_LIMIT,
};
use inchwise_desktop_lib::gateway::cdn::{
    append_wechat_token, is_likely_wechat_video_stream_url, normalize_remote_media_url,
    referer_for_cdn_host,
};
use inchwise_desktop_lib::gateway::paging::{fetch_works_list, WORKS_PAGE_LIMIT};
use inchwise_desktop_lib::gateway::parser::{
    non_bool_i64, parse_account_candidates, parse_followers, parse_works,
    preserve_large_json_integers, redact_sensitive, relative_date, wechat_work_cover,
};
use inchwise_desktop_lib::gateway::youtube_rss::{
    merge_youtube_works, parse_youtube_rss_works, YOUTUBE_RSS_MAX_ENTRIES,
};
use inchwise_desktop_lib::gateway::{
    BoxFuture, ConnectivityStatus, DataGateway, GatewayCandidate, GatewayError, GatewayProfile,
    GatewayRouter, GatewaySource, GatewayWork, GatewayWorkDetail, Platform, WorkDetailMetrics,
    WorksCursor, WorksOperation, WorksPage,
};
use inchwise_desktop_lib::media::protocol::{
    parse_byte_range, RangeReject, MAX_RANGE_CHUNK_BYTES,
};
use inchwise_desktop_lib::media::downloader::TestDownloaderConfig;
use inchwise_desktop_lib::media::{
    BenchmarkDownloader, BenchmarkVideoLink, DownloadCancelToken, RemoteImageCache,
};
use inchwise_desktop_lib::scheduler::{
    decide_with_minute, minute_of_day_in_tz, DailyRefreshExecutor, DailyRefreshRecord,
    DailyRefreshScheduler, DailyRefreshSettings, FollowersRefreshOutcome, RefreshDecision,
    WorksRefreshOutcome, MAX_ATTEMPTS_PER_DAY, RETRY_INTERVAL_SECS,
};
use inchwise_desktop_lib::sidecar::{
    build_child_env, build_child_env_from_iter, is_secret_env_key, SidecarPaths,
};
use inchwise_desktop_lib::state::backups::prune_backups_with_options;
use inchwise_desktop_lib::state::canonical::utf16_cmp;
use inchwise_desktop_lib::state::lock::is_corrupt_lock_mtime_stale;
use inchwise_desktop_lib::state::numeric::{ChineseNumberParser, MetricCeiling};
use inchwise_desktop_lib::state::{
    normalize_platform_name, validate_workspace_root, AccountSnapshotStatus,
    BenchmarkVideoDownloadState, CanonicalJson, EnvRoots, PublishedWorkView, RecordSnapshotParams,
    StatePayload, WorksListState, WorkspacePaths, WorkspaceState, WorkspaceStore,
};
use inchwise_desktop_lib::tray::{
    apply_tray_visibility, decide_main_close_action, MainCloseAction, ManagedTrayState,
    TrayClickAction, TrayDebounceGuard,
};
use inchwise_desktop_lib::{
    parse_cli_args, AppPaths, CliParseError, ManagedAccountUndo, ManagedActiveDownloads,
    ManagedActiveTranscriptions, ManagedWorkspaceStore,
};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::time::{Duration as StdDuration, Instant, SystemTime};
use tempfile::TempDir;
use tokio::sync::Notify;

// ── Deterministic SplitMix64 PRNG for Zero-Dep Reproducible Property Tests ──
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn usize_range(&mut self, lo: usize, hi_inclusive: usize) -> usize {
        lo + (self.next_u64() as usize % (hi_inclusive - lo + 1))
    }

    fn i64_range(&mut self, lo: i64, hi_inclusive: i64) -> i64 {
        let span = (hi_inclusive as i128 - lo as i128 + 1) as u64;
        lo + (self.next_u64() % span) as i64
    }

    fn bool(&mut self, pct_true: u64) -> bool {
        (self.next_u64() % 100) < pct_true
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[(self.next_u64() as usize) % items.len()]
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            let j = (self.next_u64() as usize) % (i + 1);
            items.swap(i, j);
        }
    }
}

// ============================================================================
// BUG 1 PROPERTY: BudgetLedger month rollover & strict 5,000 hard ceiling
// ============================================================================
#[test]
fn prop_bug1_budget_ledger_month_isolation_readonly_and_ceiling() {
    let mut rng = Rng::new(0xb001_0001);
    let tmp = TempDir::new().unwrap();
    let ledger = BudgetLedger::new(tmp.path().join("budget"));

    // Read-only monthly_usage before any reserve must NEVER create dirs/files
    for _ in 0..30 {
        let year = rng.i64_range(2020, 2099) as i32;
        let month = rng.usize_range(1, 12) as u32;
        let day = rng.usize_range(1, 28) as u32;
        let dt = Local.with_ymd_and_hms(year, month, day, 12, 0, 0).unwrap();
        assert_eq!(ledger.monthly_usage(dt).unwrap(), (0, MONTHLY_REQUEST_LIMIT));
        assert!(!tmp.path().join("budget").exists());
    }

    // Random multi-month reservations: each month tracks its own YYYY-MM.json independently
    let mut expected: HashMap<String, u32> = HashMap::new();
    for _ in 0..80 {
        let year = rng.i64_range(2025, 2028) as i32;
        let month = rng.usize_range(1, 12) as u32;
        let day = rng.usize_range(1, 28) as u32;
        let dt = Local.with_ymd_and_hms(year, month, day, 9, 30, 0).unwrap();
        let key = format!("{year:04}-{month:02}");
        let path = *rng.pick(&KNOWN_TIKHUB_PATHS);

        let next = ledger.reserve(path, dt).unwrap();
        let entry = expected.entry(key.clone()).or_insert(0);
        *entry += 1;
        assert_eq!(next, *entry);
        assert_eq!(
            ledger.monthly_usage(dt).unwrap(),
            (*entry, MONTHLY_REQUEST_LIMIT)
        );
        // Unknown path MUST fail without incrementing
        assert!(ledger.reserve("/api/v1/unknown/endpoint", dt).is_err());
        assert_eq!(
            ledger.monthly_usage(dt).unwrap(),
            (*entry, MONTHLY_REQUEST_LIMIT)
        );
    }

    // Hard ceiling invariant: at MONTHLY_REQUEST_LIMIT, reserve fails with QuotaExhausted and never increments
    let cap_dt = Local.with_ymd_and_hms(2035, 12, 31, 23, 59, 59).unwrap();
    let cap_file = tmp.path().join("budget").join("2035-12.json");
    std::fs::write(&cap_file, format!("{}", MONTHLY_REQUEST_LIMIT - 1)).unwrap();
    assert_eq!(
        ledger.reserve(KNOWN_TIKHUB_PATHS[0], cap_dt).unwrap(),
        MONTHLY_REQUEST_LIMIT
    );
    let err = ledger.reserve(KNOWN_TIKHUB_PATHS[0], cap_dt).unwrap_err();
    assert!(matches!(err, GatewayError::QuotaExhausted { .. }));
    assert_eq!(
        ledger.monthly_usage(cap_dt).unwrap(),
        (MONTHLY_REQUEST_LIMIT, MONTHLY_REQUEST_LIMIT)
    );
    // Year-end month rollover (2035-12-31 23:59:59 -> 2036-01-01 12:00:00) resets cleanly to 0
    let next_year_dt = Local.with_ymd_and_hms(2036, 1, 1, 12, 0, 0).unwrap();
    assert_eq!(
        ledger.monthly_usage(next_year_dt).unwrap(),
        (0, MONTHLY_REQUEST_LIMIT)
    );

    // Concurrent multi-thread contention under BudgetFileLock: ceiling is NEVER exceeded
    let conc_tmp = TempDir::new().unwrap();
    let conc_dir = conc_tmp.path().join("budget");
    std::fs::create_dir_all(&conc_dir).unwrap();
    let conc_dt = Local.with_ymd_and_hms(2037, 6, 15, 12, 0, 0).unwrap();
    std::fs::write(
        conc_dir.join("2037-06.json"),
        format!("{}", MONTHLY_REQUEST_LIMIT - 8),
    )
    .unwrap();
    let mut handles = Vec::new();
    for _ in 0..16 {
        let dir = conc_dir.clone();
        handles.push(std::thread::spawn(move || {
            let l = BudgetLedger::new(dir);
            l.reserve(KNOWN_TIKHUB_PATHS[0], conc_dt)
        }));
    }
    let mut ok_counts = Vec::new();
    let mut exhausted = 0usize;
    for h in handles {
        match h.join().unwrap() {
            Ok(n) => ok_counts.push(n),
            Err(GatewayError::QuotaExhausted { .. }) => exhausted += 1,
            Err(other) => panic!("unexpected concurrent reserve error: {other}"),
        }
    }
    ok_counts.sort();
    assert_eq!(
        ok_counts,
        ((MONTHLY_REQUEST_LIMIT - 7)..=MONTHLY_REQUEST_LIMIT).collect::<Vec<_>>(),
        "concurrent reserves must assign strictly sequential unique slots up to cap"
    );
    assert_eq!(exhausted, 8);
    assert_eq!(
        BudgetLedger::new(conc_dir).monthly_usage(conc_dt).unwrap(),
        (MONTHLY_REQUEST_LIMIT, MONTHLY_REQUEST_LIMIT)
    );
}

// ============================================================================
// BUG 2 PROPERTY: GatewayError fallback safety (cost_usd: None / NaN / >0)
// ============================================================================
#[test]
fn prop_bug2_gateway_fallback_never_triggers_on_unknown_nonfinite_or_positive_cost() {
    let mut rng = Rng::new(0xb002_0002);
    let sources = [GatewaySource::Monid, GatewaySource::TikHub];
    let run_statuses = [
        "FAILED",
        "TIMED_OUT",
        "ABORTED",
        "SUCCEEDED",
        "failed",
        "timed_out",
        "CANCELLED",
        "",
    ];

    for _ in 0..1000 {
        let gateway = *rng.pick(&sources);
        let status = rng.usize_range(100, 599) as u16;
        let run_status = (*rng.pick(&run_statuses)).to_string();
        let cost_usd: Option<f64> = match rng.usize_range(0, 7) {
            0 => None,
            1 => Some(f64::NAN),
            2 => Some(f64::INFINITY),
            3 => Some(f64::NEG_INFINITY),
            4 => Some(0.0),
            5 => Some(-0.0),
            6 => Some(rng.usize_range(1, 10000) as f64 / 1000.0), // > 0
            _ => Some(-(rng.usize_range(1, 1000) as f64) / 1000.0), // < 0
        };

        let is_proven_zero_or_neg =
            cost_usd.is_some_and(|c| c.is_finite() && c <= 0.0);

        let err_run = GatewayError::RunTerminalFailure {
            gateway,
            status: run_status.clone(),
            run_id: Some("run_1".into()),
            cost_usd,
            detail: "d".into(),
        };
        assert!(!err_run.is_ambiguous_charge());
        assert_eq!(
            err_run.is_safe_to_fallback(),
            is_proven_zero_or_neg && matches!(run_status.as_str(), "FAILED" | "TIMED_OUT"),
            "RunTerminalFailure mismatch: status={run_status} cost={cost_usd:?}"
        );

        let err_up = GatewayError::UpstreamHttpError {
            gateway,
            status,
            cost_usd,
            detail: "d".into(),
        };
        assert!(!err_up.is_ambiguous_charge());
        assert_eq!(
            err_up.is_safe_to_fallback(),
            is_proven_zero_or_neg && (status == 408 || (500..=599).contains(&status)),
            "UpstreamHttpError mismatch: status={status} cost={cost_usd:?}"
        );

        let err_timeout = GatewayError::RunTimeoutNoRetry {
            gateway,
            run_id: Some("run_timeout".into()),
            detail: "timeout".into(),
        };
        assert!(err_timeout.is_ambiguous_charge());
        assert!(!err_timeout.is_safe_to_fallback());

        // Non-fallback domain errors NEVER fall back
        for non_fb in [
            GatewayError::NotFound {
                gateway,
                detail: "nf".into(),
            },
            GatewayError::InvalidInput {
                detail: "bad".into(),
            },
            GatewayError::WeChatFollowersHidden,
            GatewayError::UnsupportedPlatform(Platform::X),
            GatewayError::MalformedResponse {
                gateway,
                detail: "mal".into(),
            },
            GatewayError::Message("msg".into()),
        ] {
            assert!(!non_fb.is_safe_to_fallback());
        }
    }
}

struct FailingPrimaryGateway {
    err_factory: Box<dyn Fn() -> GatewayError + Send + Sync>,
}

impl DataGateway for FailingPrimaryGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }
    fn search_users<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        let e = (self.err_factory)();
        Box::pin(async move { Err(e) })
    }
    fn resolve_account<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        let e = (self.err_factory)();
        Box::pin(async move { Err(e) })
    }
    fn fetch_account_profile<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        let e = (self.err_factory)();
        Box::pin(async move { Err(e) })
    }
    fn fetch_account_works<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: WorksOperation,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        let e = (self.err_factory)();
        Box::pin(async move { Err(e) })
    }
    fn fetch_work_detail<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        let e = (self.err_factory)();
        Box::pin(async move { Err(e) })
    }
    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        let e = (self.err_factory)();
        Box::pin(async move { Err(e) })
    }
}

struct CountingBackupGateway {
    calls: Arc<AtomicUsize>,
}

impl DataGateway for CountingBackupGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::TikHub
    }
    fn search_users<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        self.calls.fetch_add(1, AtomicOrdering::SeqCst);
        Box::pin(async { Ok(vec![]) })
    }
    fn resolve_account<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        self.calls.fetch_add(1, AtomicOrdering::SeqCst);
        Box::pin(async { Ok(vec![]) })
    }
    fn fetch_account_profile<'a>(
        &'a self,
        _: Platform,
        id: &'a str,
        _: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        self.calls.fetch_add(1, AtomicOrdering::SeqCst);
        let id = id.to_string();
        Box::pin(async move {
            Ok(GatewayProfile {
                account_id: id,
                name: None,
                handle: None,
                avatar_url: None,
                followers: Some(123),
                followers_hidden: false,
                source: GatewaySource::TikHub,
            })
        })
    }
    fn fetch_account_works<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: WorksOperation,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        self.calls.fetch_add(1, AtomicOrdering::SeqCst);
        Box::pin(async {
            Ok(WorksPage {
                works: vec![],
                next_cursor: None,
                author_name: None,
                author_avatar_url: None,
                source: GatewaySource::TikHub,
            })
        })
    }
    fn fetch_work_detail<'a>(
        &'a self,
        platform: Platform,
        share_url: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        self.calls.fetch_add(1, AtomicOrdering::SeqCst);
        let url = share_url.to_string();
        Box::pin(async move {
            Ok(GatewayWorkDetail {
                platform,
                source_url: url,
                title: "t".into(),
                author: None,
                author_id: None,
                author_handle: None,
                author_avatar_url: None,
                description: None,
                published_at: None,
                cover_url: None,
                no_watermark_video_url: None,
                video_stream_urls: vec![],
                metrics: WorkDetailMetrics::default(),
                source: GatewaySource::TikHub,
            })
        })
    }
    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }
}

#[tokio::test]
async fn prop_bug2_gateway_router_e2e_never_invokes_tikhub_when_cost_unknown_or_positive() {
    let cases: &[(Option<f64>, bool)] = &[
        (None, false),
        (Some(f64::NAN), false),
        (Some(f64::INFINITY), false),
        (Some(f64::NEG_INFINITY), false),
        (Some(0.0001), false),
        (Some(1.5), false),
        (Some(0.0), true),
        (Some(-0.0), true),
    ];
    for &(cost_usd, should_fallback) in cases {
        let calls = Arc::new(AtomicUsize::new(0));
        let primary = Arc::new(FailingPrimaryGateway {
            err_factory: Box::new(move || GatewayError::RunTerminalFailure {
                gateway: GatewaySource::Monid,
                status: "FAILED".into(),
                run_id: Some("r1".into()),
                cost_usd,
                detail: "failed".into(),
            }),
        });
        let backup = Arc::new(CountingBackupGateway {
            calls: Arc::clone(&calls),
        });
        let router = GatewayRouter::new(DataSourcePreference::Auto, Some(primary), Some(backup));

        let r1 = router.search_users(Platform::Bilibili, "k", None).await;
        let r2 = router.resolve_account(Platform::Bilibili, "123").await;
        let r3 = router.fetch_account_profile(Platform::Bilibili, "123", false).await;
        let r4 = router
            .fetch_account_works(Platform::Bilibili, "123", WorksOperation::Videos, None)
            .await;
        let r5 = router.fetch_work_detail(Platform::Bilibili, "BV1xx").await;

        if should_fallback {
            assert!(r1.is_ok() && r2.is_ok() && r3.is_ok() && r4.is_ok() && r5.is_ok());
            assert_eq!(calls.load(AtomicOrdering::SeqCst), 5, "cost={cost_usd:?}");
        } else {
            assert!(r1.is_err() && r2.is_err() && r3.is_err() && r4.is_err() && r5.is_err());
            assert_eq!(
                calls.load(AtomicOrdering::SeqCst),
                0,
                "TikHub MUST NOT be invoked when cost_usd={cost_usd:?}"
            );
        }
    }
}

// ============================================================================
// BUG 3 PROPERTY: Commit-time identity guard blocks stale in-flight refreshes
// ============================================================================
struct BarrierGateway {
    entered: Arc<Notify>,
    proceed: Arc<Notify>,
}

impl DataGateway for BarrierGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }
    fn search_users<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(vec![]) })
    }
    fn resolve_account<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(vec![]) })
    }
    fn fetch_account_profile<'a>(
        &'a self,
        _: Platform,
        account_id: &'a str,
        _: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        let entered = Arc::clone(&self.entered);
        let proceed = Arc::clone(&self.proceed);
        let id = account_id.to_string();
        Box::pin(async move {
            entered.notify_one();
            proceed.notified().await;
            Ok(GatewayProfile {
                account_id: id,
                name: Some("Name".into()),
                handle: None,
                avatar_url: None,
                followers: Some(99_999),
                followers_hidden: false,
                source: GatewaySource::Monid,
            })
        })
    }
    fn fetch_account_works<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: WorksOperation,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        Box::pin(async {
            Ok(WorksPage {
                works: vec![GatewayWork {
                    id: "stale_work_999".into(),
                    title: "Stale Work".into(),
                    url: None,
                    published_at: Some(Utc.with_ymd_and_hms(2026, 11, 30, 10, 0, 0).unwrap()),
                    views: Some(77_777),
                    likes: None,
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                }],
                next_cursor: None,
                author_name: None,
                author_avatar_url: None,
                source: GatewaySource::Monid,
            })
        })
    }
    fn fetch_work_detail<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }
    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }
}

#[tokio::test]
async fn prop_bug3_inflight_refresh_rejects_commit_across_all_identity_mutations() {
    use inchwise_desktop_lib::commands::gateway::{
        refresh_account_data_with_store, workspace_refresh_barrier, RefreshMode,
    };

    enum Mutation {
        Delete,
        Unbind,
        RebindDifferentId,
        ChangePlatform,
    }

    for mode in [RefreshMode::FollowersOnly, RefreshMode::ForceWithWorks] {
        for mutation in [
            Mutation::Delete,
            Mutation::Unbind,
            Mutation::RebindDifferentId,
            Mutation::ChangePlatform,
        ] {
            let tmp = TempDir::new().unwrap();
            let mut store = WorkspaceStore::open(tmp.path(), true).unwrap();
            let acct = store
                .create_account("品牌", "B站", "测试号", None, None, Some("10001"))
                .unwrap();
            let acct_id = acct.id.clone();
            let store_mutex = Arc::new(Mutex::new(Some(store)));
            let entered = Arc::new(Notify::new());
            let proceed = Arc::new(Notify::new());
            let gw = Arc::new(BarrierGateway {
                entered: Arc::clone(&entered),
                proceed: Arc::clone(&proceed),
            });
            let router = Arc::new(GatewayRouter::new(DataSourcePreference::Auto, Some(gw), None));
            let image_cache = Arc::new(RemoteImageCache::new(tmp.path()));

            let s_clone = Arc::clone(&store_mutex);
            let r_clone = Arc::clone(&router);
            let c_clone = Arc::clone(&image_cache);
            let id_clone = acct_id.clone();
            let task = tokio::spawn(async move {
                refresh_account_data_with_store(
                    &s_clone,
                    None,
                    &r_clone,
                    &c_clone,
                    &id_clone,
                    mode,
                    |_, _, _, _| {},
                )
                .await
            });

            // Wait until refresh is mid-flight inside network fetch
            entered.notified().await;

            // Mutate account identity directly in the store while refresh is in-flight
            {
                let mut guard = store_mutex.lock().unwrap();
                let s = guard.as_mut().unwrap();
                match mutation {
                    Mutation::Delete => {
                        let _ = s.delete_account_for_undo(&acct_id).unwrap();
                    }
                    Mutation::Unbind => {
                        let _ = s.unbind_account(&acct_id).unwrap();
                    }
                    Mutation::RebindDifferentId => {
                        let _ = s.bind_account(&acct_id, "B站", "20002", None, None).unwrap();
                    }
                    Mutation::ChangePlatform => {
                        let _ = s
                            .update_account(&acct_id, None, Some("抖音"), None, None, None, None)
                            .unwrap();
                    }
                }
            }
            proceed.notify_one();

            let res = task.await.unwrap();
            assert!(
                res.is_err(),
                "stale in-flight refresh ({mode:?}) MUST abort on identity change"
            );

            // Verify ZERO snapshots, ZERO stale works, ZERO worksFetchedDays, ZERO worksLists leaked
            let guard = store_mutex.lock().unwrap();
            let st = guard.as_ref().unwrap().state();
            assert!(
                !st.account_snapshots().iter().any(|sn| sn.followers == 99_999),
                "stale snapshot leaked into store!"
            );
            let stale_works_present = st
                .follower_works(&acct_id)
                .iter()
                .any(|w| w.work.id == "stale_work_999");
            assert!(!stale_works_present, "stale work leaked into store!");
            assert!(
                !st.works_fetched_days().contains_key(&acct_id),
                "stale worksFetchedDays leaked into store!"
            );
        }
    }

    // CE-15b property: workspace_refresh_barrier write lock (used by restore_backup) must remain
    // available while refresh is awaiting network I/O.
    let tmp = TempDir::new().unwrap();
    let mut store = WorkspaceStore::open(tmp.path(), true).unwrap();
    let acct = store
        .create_account("品牌", "B站", "测试号", None, None, Some("10001"))
        .unwrap();
    let acct_id = acct.id.clone();
    let store_mutex = Arc::new(Mutex::new(Some(store)));
    let entered = Arc::new(Notify::new());
    let proceed = Arc::new(Notify::new());
    let gw = Arc::new(BarrierGateway {
        entered: Arc::clone(&entered),
        proceed: Arc::clone(&proceed),
    });
    let router = Arc::new(GatewayRouter::new(DataSourcePreference::Auto, Some(gw), None));
    let image_cache = Arc::new(RemoteImageCache::new(tmp.path()));
    let s_clone = Arc::clone(&store_mutex);
    let r_clone = Arc::clone(&router);
    let c_clone = Arc::clone(&image_cache);
    let id_clone = acct_id.clone();
    let refresh_task = tokio::spawn(async move {
        refresh_account_data_with_store(
            &s_clone,
            None,
            &r_clone,
            &c_clone,
            &id_clone,
            RefreshMode::FollowersOnly,
            |_, _, _, _| {},
        )
        .await
    });
    entered.notified().await;
    // While refresh is mid-flight, the exclusive write barrier is obtainable because no read
    // guard spans the external request. `WORKSPACE_REFRESH_BARRIER` is process-global, so a
    // sibling test in this binary may hold a transient guard at the same instant; a bounded
    // wait still fails loudly on a genuinely leaked guard while tolerating that harmless overlap.
    let write_guard = tokio::time::timeout(
        StdDuration::from_secs(5),
        workspace_refresh_barrier().write_owned(),
    )
    .await
    .expect("restore_backup write barrier must not block on network I/O");
    drop(write_guard);
    proceed.notify_one();
    assert!(refresh_task.await.unwrap().is_ok());
    // Once refresh finishes, the exclusive write barrier is obtainable again.
    let _write_guard = tokio::time::timeout(
        StdDuration::from_secs(5),
        workspace_refresh_barrier().write_owned(),
    )
    .await
    .expect("write barrier must be free after refresh completes");
}

// ============================================================================
// BUG 4 PROPERTY: Sidecar secret env scrubbing vs required non-secret keys
// ============================================================================
#[test]
fn prop_bug4_sidecar_secret_env_classifier_and_child_env_contract() {
    let mut rng = Rng::new(0xb004_0004);
    let required_non_secrets = [
        "HOME",
        "USER",
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "OS",
        "SYSTEMDRIVE",
        "ALLUSERSPROFILE",
        "PUBLIC",
        "USERNAME",
        "USERDOMAIN",
        "COMPUTERNAME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
    ];
    for k in required_non_secrets {
        assert!(!is_secret_env_key(k), "required OS key {k} misclassified as secret");
        assert!(
            !is_secret_env_key(&k.to_ascii_lowercase()),
            "lowercase OS key {k} misclassified as secret"
        );
    }

    let secret_prefixes = [
        "TIKHUB_",
        "MONID_",
        "DEEPSEEK_",
        "OPENAI_",
        "MEDIA_WORKBENCH_LLM_",
        "CUTLOOM_",
        "FEISHU_WEBHOOK",
    ];
    let secret_suffixes = ["_API_KEY", "_SECRET", "_TOKEN"];
    let chars = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_";

    for _ in 0..400 {
        let len = rng.usize_range(1, 10);
        let mut mid = String::with_capacity(len);
        for _ in 0..len {
            mid.push(chars[rng.usize_range(0, chars.len() - 1)] as char);
        }
        let pref = format!("{}{mid}", rng.pick(&secret_prefixes));
        let suff = format!("{mid}{}", rng.pick(&secret_suffixes));
        assert!(is_secret_env_key(&pref), "missed secret prefix {pref}");
        assert!(is_secret_env_key(&pref.to_ascii_lowercase()));
        assert!(is_secret_env_key(&suff), "missed secret suffix {suff}");
        assert!(is_secret_env_key(&suff.to_ascii_lowercase()));
    }

    let tmp = TempDir::new().unwrap();
    let app_paths = AppPaths {
        root_dir: tmp.path().to_path_buf(),
        state_file: tmp.path().join("state.json"),
        is_isolated_root: true,
    };
    let sidecar_paths = SidecarPaths::resolve(&app_paths, tmp.path());
    let env = build_child_env(Path::new("/usr/bin/node"), &sidecar_paths, Path::new("/bin/inchwise"));
    for (k, _) in &env {
        assert!(
            !is_secret_env_key(&k.to_string_lossy()),
            "build_child_env leaked secret key {:?}",
            k
        );
    }
    let keys: HashSet<String> = env
        .iter()
        .map(|(k, _)| k.to_string_lossy().into_owned())
        .collect();
    for req in [
        "SIDECAR_CONFIG",
        "SIDECAR_DB",
        "INCHWISE_ROOT",
        "INCHWISE_SUPPORT",
        "INCHWISE_BIN",
    ] {
        assert!(keys.contains(req), "missing required child env {req}");
    }

    // Synthetic Windows env contract: ALL required Windows keys survive build_child_env_from_iter
    // while 100% of injected secret keys are scrubbed (verified cross-platform even on macOS/Linux).
    let mut synthetic_vars: Vec<(OsString, OsString)> = required_non_secrets
        .iter()
        .map(|k| (OsString::from(k), OsString::from(format!("val_{k}"))))
        .collect();
    for s_key in [
        "TIKHUB_API_KEY",
        "MONID_API_KEY",
        "DEEPSEEK_API_KEY",
        "OPENAI_API_KEY",
        "MEDIA_WORKBENCH_LLM_KEY",
        "CUTLOOM_TOKEN",
        "FEISHU_WEBHOOK_URL",
        "CUSTOM_SECRET",
        "APP_AUTH_TOKEN",
    ] {
        synthetic_vars.push((OsString::from(s_key), OsString::from("SUPER_SECRET_VALUE")));
    }
    let synth_env: HashMap<String, String> = build_child_env_from_iter(
        synthetic_vars,
        Path::new("/usr/bin/node"),
        &sidecar_paths,
        Path::new("/bin/inchwise"),
    )
    .into_iter()
    .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
    .collect();
    for k in required_non_secrets {
        if k == "PATH" {
            assert!(synth_env.contains_key("PATH"));
        } else {
            assert_eq!(
                synth_env.get(k).map(String::as_str),
                Some(format!("val_{k}").as_str()),
                "build_child_env_from_iter dropped required Windows key {k}"
            );
        }
    }
    for (k, v) in &synth_env {
        assert!(!is_secret_env_key(k), "secret key {k} survived scrubbing");
        assert_ne!(v, "SUPER_SECRET_VALUE", "secret value leaked under {k}");
    }
}

// ============================================================================
// BUG 5 PROPERTY: Exhaustive main-close truth table & TrayDebounceGuard traces
// ============================================================================
#[test]
fn prop_bug5_tray_close_action_exhaustive_and_debounce_state_machine() {
    // Exhaustive truth table over all 2 * 2 * 3 = 12 combinations
    for exiting in [false, true] {
        for allow_hide_to_tray in [false, true] {
            for is_fullscreen in [Ok(false), Ok(true), Err(())] {
                let action = decide_main_close_action(exiting, allow_hide_to_tray, is_fullscreen);
                let expected = if exiting {
                    MainCloseAction::AllowClose
                } else if !allow_hide_to_tray {
                    MainCloseAction::QuitApp
                } else {
                    match is_fullscreen {
                        Ok(false) => MainCloseAction::Hide,
                        Ok(true) => MainCloseAction::ExitFullscreen,
                        Err(()) => MainCloseAction::KeepOpen,
                    }
                };
                assert_eq!(
                    action, expected,
                    "exiting={exiting} allow_hide={allow_hide_to_tray} fs={is_fullscreen:?}"
                );
            }
        }
    }

    // Randomized 500-step trace on TrayDebounceGuard against formal model
    let mut rng = Rng::new(0xb005_0005);
    let window = StdDuration::from_millis(250);
    let mut guard = TrayDebounceGuard::new(window);
    let base = Instant::now();
    let mut now = base;
    let mut model_armed_at: Option<Instant> = None;

    for step in 0..500 {
        now += StdDuration::from_millis(rng.usize_range(0, 400) as u64);
        match rng.usize_range(0, 3) {
            0 => {
                let over_tray = rng.bool(50);
                guard.on_focus_lost_with_origin(now, over_tray);
                model_armed_at = if over_tray { Some(now) } else { None };
            }
            1 => {
                // Non-left-click-up must ALWAYS be Noop and never disarm
                let visible = rng.bool(50);
                assert_eq!(
                    guard.on_tray_event(false, visible, now),
                    TrayClickAction::Noop,
                    "step={step}"
                );
            }
            _ => {
                let visible = rng.bool(40);
                let got = guard.on_tray_event(true, visible, now);
                let expected = if visible {
                    model_armed_at = None;
                    TrayClickAction::Hide
                } else if let Some(prev) = model_armed_at {
                    model_armed_at = None;
                    if now.saturating_duration_since(prev) < window {
                        TrayClickAction::IgnoreDebounced
                    } else {
                        TrayClickAction::Show
                    }
                } else {
                    model_armed_at = None;
                    TrayClickAction::Show
                };
                assert_eq!(got, expected, "step={step} visible={visible}");
            }
        }
    }
}

// ============================================================================
// INV-01 & CE-02 PROPERTY: CanonicalJson, StatePayload, and UTF-16 key order
// ============================================================================
fn gen_random_value(rng: &mut Rng, depth: usize) -> Value {
    let key_pool = [
        "a",
        "b",
        "z",
        "coreMeta",
        "中文",
        "\u{E000}",
        "🚀",
        "line\nbreak",
        "quote\"slash\\",
        "\u{0001}ctrl",
    ];
    if depth == 0 {
        return match rng.usize_range(0, 5) {
            0 => Value::Null,
            1 => Value::Bool(rng.bool(50)),
            2 => json!(rng.i64_range(-100_000, 100_000)),
            3 => json!(rng.i64_range(-10_000, 10_000) as f64 / 3.0),
            4 => Value::String((*rng.pick(&key_pool)).to_string()),
            _ => json!(9_007_199_254_740_991_i64),
        };
    }
    match rng.usize_range(0, 3) {
        0 => {
            let n = rng.usize_range(0, 4);
            Value::Array((0..n).map(|_| gen_random_value(rng, depth - 1)).collect())
        }
        1 => {
            let n = rng.usize_range(0, 4);
            let mut m = Map::new();
            for _ in 0..n {
                let k = (*rng.pick(&key_pool)).to_string();
                m.insert(k, gen_random_value(rng, depth - 1));
            }
            Value::Object(m)
        }
        _ => gen_random_value(rng, 0),
    }
}

#[test]
fn prop_inv01_canonical_json_utf16_order_coremeta_and_state_payload() {
    let mut rng = Rng::new(0xc001_0001);

    // 1. UTF-16 comparison <0xEE fast-path exact equivalence across 5,000 mixed ASCII/CJK/PUA/Emoji pairs
    let fragments = [
        "a", "Z", "0", "_", "~", "\u{007F}", "\u{0080}", "中", "B站", "小红书", "抖音",
        "\u{D7FF}", "\u{E000}", "\u{FFFF}", "🚀", "😀",
    ];
    for _ in 0..5000 {
        let mk = |rng: &mut Rng| {
            let len = rng.usize_range(0, 6);
            let mut s = String::new();
            for _ in 0..len {
                s.push_str(rng.pick(&fragments));
            }
            s
        };
        let a = mk(&mut rng);
        let b = mk(&mut rng);
        let fast = utf16_cmp(&a, &b);
        let naive = a.encode_utf16().cmp(b.encode_utf16());
        assert_eq!(fast, naive, "utf16_cmp mismatch for {a:?} vs {b:?}");
    }

    // 2. CanonicalJson & StatePayload properties across 200 random state trees
    for trial in 0..200 {
        let mut keys: Vec<String> = vec![
            "protocol".into(),
            "revision".into(),
            "alpha".into(),
            "B站".into(),
            "🚀".into(),
            "\u{E000}".into(),
            "nested".into(),
            "items".into(),
        ];
        rng.shuffle(&mut keys);
        let mut map = Map::new();
        for k in &keys {
            if k == "items" {
                map.insert(
                    k.clone(),
                    json!([{"id": "1", "v": trial}, {"id": "2", "v": trial + 1}]),
                );
            } else {
                map.insert(k.clone(), gen_random_value(&mut rng, 2));
            }
        }
        // Streaming Sha256Sink state_hash MUST match Sha256::digest(&canonical_state_bytes) bit-for-bit
        let h_no_meta = CanonicalJson::state_hash(&map);
        let bytes_no_meta = CanonicalJson::canonical_state_bytes(&map);
        let expected_hex: String = Sha256::digest(&bytes_no_meta)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            h_no_meta,
            format!("sha256:{expected_hex}"),
            "streaming state_hash diverged from canonical_state_bytes!"
        );
        // Top-level coreMeta invariance
        let mut with_meta_a = map.clone();
        with_meta_a.insert("coreMeta".into(), json!({"stateHash": "aaa", "revision": 1}));
        let mut with_meta_b = map.clone();
        with_meta_b.insert("coreMeta".into(), json!({"stateHash": "zzz", "extra": [1, 2, 3]}));
        assert_eq!(h_no_meta, CanonicalJson::state_hash(&with_meta_a));
        assert_eq!(h_no_meta, CanonicalJson::state_hash(&with_meta_b));

        // StatePayload exact match + CE-02 regression (replace_rows("coreMeta", ...) must not corrupt!)
        let mut payload = StatePayload::from_map(&with_meta_a);
        assert_eq!(payload.hash(), h_no_meta);
        assert_eq!(
            payload.canonical_bytes(),
            CanonicalJson::canonical_state_bytes(&with_meta_a)
        );
        payload.replace_rows("coreMeta", &[json!({"evil": true})], &[]);
        assert_eq!(
            payload.hash(),
            h_no_meta,
            "CE-02 regression: replace_rows('coreMeta') corrupted StatePayload hash!"
        );

        // Nested coreMeta MUST still affect hash (only top-level is stripped)
        let mut with_nested_1 = map.clone();
        with_nested_1.insert("nested".into(), json!({"coreMeta": 1}));
        let mut with_nested_2 = map.clone();
        with_nested_2.insert("nested".into(), json!({"coreMeta": 2}));
        assert_ne!(
            CanonicalJson::state_hash(&with_nested_1),
            CanonicalJson::state_hash(&with_nested_2)
        );
    }
}

// ============================================================================
// INV-08 & CE-01 PROPERTY: parse_byte_range totality (never panics) & bounds
// ============================================================================
#[test]
fn prop_inv08_ce01_parse_byte_range_totality_and_bounds() {
    // Explicit CE-01 non-ASCII multi-byte UTF-8 inputs (previously panicked at &trimmed[..6])
    for bad in ["a你好", "你好", "🚀abc", "🎉🎉🎉", "b¥tes=0-1", "bytes=你好-1", "  a中文  "] {
        assert_eq!(parse_byte_range(bad, 100), Err(RangeReject::Unsatisfiable));
    }

    let mut rng = Rng::new(0x0801_0008);
    let prefixes = ["bytes=", "BYTES=", "Bytes=", "bYtEs=", "items=", "a你好", ""];
    for _ in 0..2000 {
        let total = if rng.bool(5) {
            0
        } else {
            rng.usize_range(1, 20_000_000) as u64
        };
        let header = match rng.usize_range(0, 5) {
            0 => format!("{}{}-{}", rng.pick(&prefixes), rng.usize_range(0, 25_000_000), rng.usize_range(0, 25_000_000)),
            1 => format!("{}{}-", rng.pick(&prefixes), rng.usize_range(0, 25_000_000)),
            2 => format!("{}-{}", rng.pick(&prefixes), rng.usize_range(0, 25_000_000)),
            3 => "bytes=0-10, 20-30".to_string(),
            4 => format!("{}你好-{}", rng.pick(&prefixes), rng.usize_range(0, 100)),
            _ => format!("bytes={}-{}", u64::MAX, u64::MAX),
        };
        if let Ok((start, end)) = parse_byte_range(&header, total) {
            assert!(total > 0);
            assert!(start <= end, "start={start} > end={end} for header={header}");
            assert!(end < total, "end={end} >= total={total} for header={header}");
            assert!(
                end - start < MAX_RANGE_CHUNK_BYTES,
                "chunk exceeded MAX_RANGE_CHUNK_BYTES"
            );
        }
    }
}

// ============================================================================
// INV-09 & NUMERIC / PARSER PROPERTIES
// ============================================================================
#[test]
fn prop_numeric_parser_metric_ceiling_and_large_json_integers() {
    let mut rng = Rng::new(0x0901_0009);

    for _ in 0..500 {
        // MetricCeiling clamp invariants
        let raw = rng.i64_range(i64::MIN / 2, i64::MAX / 2);
        let c = MetricCeiling::clamp(raw);
        assert!((0..=MetricCeiling::VALUE).contains(&c));
        assert_eq!(MetricCeiling::clamp(c), c);

        // ChineseNumberParser invariants
        let whole = rng.usize_range(0, 50_000);
        let frac = rng.usize_range(0, 9);
        let unit = *rng.pick(&["万", "w", "W", "千", "k", "K"]);
        let mult: i64 = if matches!(unit, "万" | "w" | "W") { 10_000 } else { 1_000 };
        let s = format!("{whole}.{frac}{unit}");
        let parsed = ChineseNumberParser::parse_int(&s, "粉丝数").unwrap();
        assert_eq!(parsed, whole as i64 * mult + frac as i64 * (mult / 10));
        assert!((0..=MetricCeiling::VALUE).contains(&parsed));

        // Negative values and unitless decimals are ALWAYS rejected
        assert!(ChineseNumberParser::parse_int(&format!("-{}", whole + 1), "粉丝数").is_err());
        assert!(ChineseNumberParser::parse_int(&format!("{whole}.{frac}"), "粉丝数").is_err());
    }

    // Large >=16-digit integer preservation + secret redaction
    for _ in 0..300 {
        let len = rng.usize_range(16, 26);
        let mut big_id = String::with_capacity(len);
        big_id.push((b'1' + (rng.next_u64() % 9) as u8) as char);
        for _ in 1..len {
            big_id.push((b'0' + (rng.next_u64() % 10) as u8) as char);
        }
        let raw_json = format!(r#"{{"docID":{big_id},"safe":42,"label":"escaped\"\\"}}"#);
        let parsed = preserve_large_json_integers(&raw_json).unwrap();
        assert_eq!(parsed["docID"].as_str(), Some(big_id.as_str()));
        assert_eq!(parsed["safe"].as_i64(), Some(42));

        let secret = format!("sk_live_{big_id}");
        let msg = format!("Authorization: Bearer {secret}?token={secret} failed");
        let redacted = redact_sensitive(&msg, &[secret.as_str()]);
        assert!(!redacted.contains(&secret), "secret leaked in {redacted}");
    }
}

#[test]
fn prop_inv09_backup_prune_conserves_byte_cap_and_partition() {
    let mut rng = Rng::new(0x0902_0009);
    let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();

    for trial in 0..25 {
        let tmp = TempDir::new().unwrap();
        let paths = WorkspacePaths::new(tmp.path());
        std::fs::create_dir_all(&paths.backups_dir).unwrap();
        let n_files = rng.usize_range(0, 35);
        for i in 0..n_files {
            let sz = rng.usize_range(10, 500);
            let p = paths.backups_dir.join(format!("state-{i:04}.json"));
            std::fs::write(&p, vec![b'x'; sz]).unwrap();
        }
        let max_count = rng.usize_range(0, 20);
        let max_days = rng.i64_range(1, 14);
        let max_bytes = rng.usize_range(0, 4000) as u64;

        let report =
            prune_backups_with_options(&paths, now, max_count, max_days, max_bytes).unwrap();
        assert!(
            report.total_bytes <= max_bytes,
            "trial={trial}: total_bytes={} > max_bytes={max_bytes}",
            report.total_bytes
        );
        let kept_set: HashSet<&str> = report.kept.iter().map(String::as_str).collect();
        let del_set: HashSet<&str> = report.deleted.iter().map(String::as_str).collect();
        assert!(kept_set.is_disjoint(&del_set));
        assert_eq!(kept_set.len() + del_set.len(), n_files);
    }
}

// ============================================================================
// RECONCILE_PUBLISH_SCHEDULES: Differential Property Test + CE-03 + Benchmark
// ============================================================================
fn naive_reconcile_reference(
    state: &WorkspaceState,
    works: &[PublishedWorkView],
) -> BTreeMap<String, BTreeMap<String, String>> {
    let mut schedules = state.publish_schedules();
    schedules.sort_by(|a, b| {
        a.scheduled_day
            .cmp(&b.scheduled_day)
            .then_with(|| a.updated_at.cmp(&b.updated_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    let candidates: Vec<&PublishedWorkView> =
        works.iter().filter(|w| w.published_at.is_some()).collect();
    let mut work_days: HashMap<&str, NaiveDate> = HashMap::new();
    for w in &candidates {
        if let Some(ref pub_str) = w.published_at {
            if let Ok(dt) = DateTime::parse_from_rfc3339(pub_str) {
                work_days.insert(w.id.as_str(), dt.with_timezone(&Local).date_naive());
            }
        }
    }
    struct Pair<'a> {
        schedule_id: String,
        platform: String,
        work: &'a PublishedWorkView,
        score: i32,
        day_distance: i64,
        schedule_day: String,
    }
    let mut pairs = Vec::new();
    for schedule in &schedules {
        let Ok(sched_civil) = NaiveDate::parse_from_str(&schedule.scheduled_day, "%Y-%m-%d") else {
            continue;
        };
        let clean_title = schedule.title.trim().to_lowercase();
        for platform in &schedule.platforms {
            let plat_norm = normalize_platform_name(platform);
            for work in &candidates {
                if work.brand != schedule.brand
                    || normalize_platform_name(&work.platform) != plat_norm
                {
                    continue;
                }
                let is_explicit = schedule
                    .linked_work_id
                    .as_deref()
                    .is_some_and(|l| l == work.id || l == work.work_id);
                let day_distance = work_days
                    .get(work.id.as_str())
                    .map_or(i64::MAX, |wd| (*wd - sched_civil).num_days().abs());
                if !is_explicit && day_distance > 1 {
                    continue;
                }
                let work_title = work.title.trim().to_lowercase();
                let title_score = if work_title == clean_title {
                    3
                } else if !clean_title.is_empty()
                    && !work_title.is_empty()
                    && (work_title.contains(&clean_title) || clean_title.contains(&work_title))
                {
                    2
                } else {
                    0
                };
                pairs.push(Pair {
                    schedule_id: schedule.id.clone(),
                    platform: platform.clone(),
                    work,
                    score: (if is_explicit { 10 } else { 0 })
                        + title_score
                        + (if day_distance == 0 { 1 } else { 0 }),
                    day_distance,
                    schedule_day: schedule.scheduled_day.clone(),
                });
            }
        }
    }
    pairs.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.day_distance.cmp(&b.day_distance))
            .then_with(|| a.schedule_day.cmp(&b.schedule_day))
            .then_with(|| a.schedule_id.cmp(&b.schedule_id))
            .then_with(|| a.work.id.cmp(&b.work.id))
    });
    let mut consumed = HashSet::new();
    let mut reconciled: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for p in pairs {
        if consumed.contains(&p.work.id) {
            continue;
        }
        if reconciled
            .get(&p.schedule_id)
            .is_some_and(|m| m.contains_key(&p.platform))
        {
            continue;
        }
        consumed.insert(p.work.id.clone());
        reconciled
            .entry(p.schedule_id)
            .or_default()
            .insert(p.platform, p.work.id.clone());
    }
    reconciled
}

#[test]
fn prop_reconcile_publish_schedules_indexed_equals_naive_and_fixes_ce03() {
    let mut rng = Rng::new(0x0a01_000a);
    let brands = ["品牌A", "品牌B"];
    let platforms = ["B站", "小红书", "抖音"];
    let titles = ["", "素描本工作流", "素描本工作流拆解", "完全不同选题", "拆解"];
    let base_dt = Utc.with_ymd_and_hms(2026, 11, 1, 12, 0, 0).unwrap();

    // Explicit CE-03 test: empty work title must NOT steal schedule from a titled work via clean_title.contains("")
    {
        let mut st = WorkspaceState::empty("ce03");
        st.raw.insert(
            "publishSchedules".into(),
            json!([{
                "id": "s1",
                "title": "素描本工作流",
                "brand": "品牌A",
                "platforms": ["B站"],
                "scheduledDay": "2026-11-10",
                "status": "已排期",
                "notes": "",
                "createdAt": "2026-11-01T00:00:00Z",
                "updatedAt": "2026-11-01T00:00:00Z"
            }]),
        );
        let works = vec![
            PublishedWorkView {
                id: "B站:w_empty_on_day_plus1".into(),
                work_id: "w_empty_on_day_plus1".into(),
                account_id: "a1".into(),
                brand: "品牌A".into(),
                platform: "B站".into(),
                title: "".into(),
                url: None,
                published_at: Some("2026-11-11T04:00:00Z".into()),
                views: Some(100),
                likes: None,
                comments: None,
                shares: None,
                collects: None,
            },
            PublishedWorkView {
                id: "B站:w_titled_same_day".into(),
                work_id: "w_titled_same_day".into(),
                account_id: "a1".into(),
                brand: "品牌A".into(),
                platform: "B站".into(),
                title: "不同标题但是当天".into(),
                url: None,
                published_at: Some("2026-11-10T04:00:00Z".into()),
                views: Some(200),
                likes: None,
                comments: None,
                shares: None,
                collects: None,
            },
        ];
        let res = st.reconcile_publish_schedules(Some(&works));
        assert_eq!(
            res.reconciled["s1"]["B站"].work_id, "w_titled_same_day",
            "CE-03: empty title on +1d must NOT beat same-day titled work!"
        );
    }

    // Explicit CE-04 test: alias platforms ("bilibili" / "B站") normalize & deduplicate consistently
    {
        let mut st = WorkspaceState::empty("ce04");
        st.raw.insert(
            "publishSchedules".into(),
            json!([{
                "id": "s_alias",
                "title": "跨端别名测试",
                "brand": "品牌A",
                "platforms": ["bilibili", "B站", "douyin"],
                "scheduledDay": "2026-11-10",
                "status": "已排期",
                "notes": "",
                "createdAt": "2026-11-01T00:00:00Z",
                "updatedAt": "2026-11-01T00:00:00Z"
            }]),
        );
        let works = vec![PublishedWorkView {
            id: "B站:w_bili".into(),
            work_id: "w_bili".into(),
            account_id: "a1".into(),
            brand: "品牌A".into(),
            platform: "B站".into(),
            title: "跨端别名测试".into(),
            url: None,
            published_at: Some("2026-11-10T04:00:00Z".into()),
            views: Some(500),
            likes: None,
            comments: None,
            shares: None,
            collects: None,
        }];
        let res = st.reconcile_publish_schedules(Some(&works));
        assert!(res.reconciled["s_alias"].contains_key("B站"));
        assert!(!res.reconciled["s_alias"].contains_key("bilibili"));
        assert_eq!(res.calendar_entries.len(), 1);
        assert_eq!(res.calendar_entries[0].platform, "抖音");
    }

    // 80 randomized differential tests against naive reference
    for trial in 0..80 {
        let mut st = WorkspaceState::empty("diff");
        let n_works = rng.usize_range(0, 25);
        let mut works = Vec::with_capacity(n_works);
        for i in 0..n_works {
            let plat = *rng.pick(&platforms);
            let day_off = rng.i64_range(0, 10);
            let dt = base_dt + Duration::days(day_off);
            works.push(PublishedWorkView {
                id: format!("{plat}:w_{i}"),
                work_id: format!("w_{i}"),
                account_id: format!("acc_{}", i % 3),
                brand: (*rng.pick(&brands)).into(),
                platform: plat.into(),
                title: (*rng.pick(&titles)).into(),
                url: None,
                published_at: Some(dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()),
                views: Some(100),
                likes: None,
                comments: None,
                shares: None,
                collects: None,
            });
        }
        let n_sched = rng.usize_range(0, 15);
        let mut scheds = Vec::with_capacity(n_sched);
        for s in 0..n_sched {
            let day = (base_dt + Duration::days(rng.i64_range(0, 10)))
                .format("%Y-%m-%d")
                .to_string();
            let linked = if !works.is_empty() && rng.bool(20) {
                Some(works[rng.usize_range(0, works.len() - 1)].id.clone())
            } else {
                None
            };
            scheds.push(json!({
                "id": format!("sched_{s}"),
                "title": *rng.pick(&titles),
                "brand": *rng.pick(&brands),
                "platforms": ["B站", "小红书", "抖音"],
                "scheduledDay": day,
                "status": "已排期",
                "notes": "",
                "linkedWorkId": linked,
                "createdAt": "2026-10-01T00:00:00Z",
                "updatedAt": "2026-10-01T00:00:00Z"
            }));
        }
        st.raw.insert("publishSchedules".into(), Value::Array(scheds));

        let fast = st.reconcile_publish_schedules(Some(&works));
        let fast_ids: BTreeMap<String, BTreeMap<String, String>> = fast
            .reconciled
            .iter()
            .map(|(sid, m)| {
                (
                    sid.clone(),
                    m.iter().map(|(p, w)| (p.clone(), w.id.clone())).collect(),
                )
            })
            .collect();
        let expected = naive_reconcile_reference(&st, &works);
        assert_eq!(fast_ids, expected, "trial={trial} mismatch vs naive reference");

        // Injectivity invariant: no work is consumed twice across all schedules
        let mut seen_works = HashSet::new();
        for m in fast_ids.values() {
            for wid in m.values() {
                assert!(seen_works.insert(wid.clone()), "work {wid} matched twice!");
            }
        }
    }
}

// ============================================================================
// FIXED COUNTEREXAMPLE PROPERTY TESTS (CE-05, CE-06, CE-07, CE-14, CE-15a, CE-18)
// ============================================================================
struct FinitePagesGateway {
    total_pages: usize,
    tail_old_id: String,
}
impl DataGateway for FinitePagesGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }
    fn search_users<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(vec![]) })
    }
    fn resolve_account<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(vec![]) })
    }
    fn fetch_account_profile<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }
    fn fetch_account_works<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
        _: WorksOperation,
        cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        let page_num: usize = cursor
            .and_then(|c| c.0.get("p"))
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);
        let total = self.total_pages;
        let tail_old_id = self.tail_old_id.clone();
        Box::pin(async move {
            let (id, next_cursor) = if page_num <= total {
                let mut next_map = BTreeMap::new();
                next_map.insert("p".into(), (page_num + 1).to_string());
                (format!("new_page_{page_num}"), Some(WorksCursor(next_map)))
            } else {
                (tail_old_id, None)
            };
            Ok(WorksPage {
                works: vec![GatewayWork {
                    id,
                    title: format!("Work {page_num}"),
                    url: None,
                    published_at: None,
                    views: Some(10),
                    likes: None,
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                }],
                next_cursor,
                author_name: None,
                author_avatar_url: None,
                source: GatewaySource::Monid,
            })
        })
    }
    fn fetch_work_detail<'a>(
        &'a self,
        _: Platform,
        _: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }
    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }
}

#[tokio::test]
async fn prop_fixed_counterexamples_ce05_ce06_ce07_ce14_ce15a_ce18() {
    // CE-05 FIXED: catch-up hitting WORKS_PAGE_LIMIT (30) on a complete account with 65 new pages
    // must mark complete=false, persist resume cursor p=31, return stopped=Some(...), and converge
    // with ZERO lost works across subsequent refreshes!
    let gw = FinitePagesGateway {
        total_pages: 65,
        tail_old_id: "very_old_work".into(),
    };
    let mut state = WorksListState {
        binding: "b1".into(),
        seen: vec!["very_old_work".into()],
        seen_count_hint: None,
        complete: true,
        resume: None,
        retry_after: None,
    };
    let mut all_fetched: HashSet<String> = HashSet::new();
    let res1 = fetch_works_list(
        &gw,
        Platform::Bilibili,
        "b1",
        WorksOperation::Videos,
        state,
        500,
        Utc::now(),
    )
    .await
    .unwrap();
    assert_eq!(res1.pages, WORKS_PAGE_LIMIT);
    assert!(!res1.state.complete, "CE-05: must mark complete=false on unbridged cap");
    assert!(res1.stopped.is_some(), "CE-05: must report stopped reason on unbridged cap");
    assert_eq!(
        res1.state.resume.as_ref().and_then(|m| m.get("p")).map(String::as_str),
        Some("31")
    );
    for w in &res1.works {
        all_fetched.insert(w.id.clone());
    }
    state = res1.state;
    // Subsequent refreshes bridge the entire 65-page gap without losing a single work
    for _ in 0..3 {
        if state.complete {
            break;
        }
        let next = fetch_works_list(
            &gw,
            Platform::Bilibili,
            "b1",
            WorksOperation::Videos,
            state,
            500,
            Utc::now(),
        )
        .await
        .unwrap();
        for w in &next.works {
            all_fetched.insert(w.id.clone());
        }
        state = next.state;
    }
    assert!(state.complete, "CE-05: multi-refresh must converge to complete=true");
    assert!(state.resume.is_none());
    for p in 1..=65 {
        assert!(
            all_fetched.contains(&format!("new_page_{p}")),
            "CE-05: lost work new_page_{p}!"
        );
    }

    // CE-06 FIXED: normalize_date rejects signed/overlong components while preserving valid dates & ISO timestamps
    for bad in [
        "2026-+1-+5",
        "2026-+01-05",
        "2026-01-+5",
        "2026-001-05",
        "2026-01-005",
        "+2026-01-05",
        "-2026-01-05",
        "2026-02-30",
    ] {
        assert!(
            ChineseNumberParser::normalize_date(bad).is_err(),
            "CE-06: must reject malformed date '{bad}'"
        );
    }
    assert_eq!(
        ChineseNumberParser::normalize_date("2026/1/5T08:00:00Z").unwrap(),
        "2026-01-05"
    );

    // CE-07 FIXED: non_bool_i64 rejects out-of-range floats instead of saturating to i64::MAX / MIN
    assert_eq!(non_bool_i64(Some(&json!(1e20))), None);
    assert_eq!(non_bool_i64(Some(&json!(-1e20))), None);
    assert_eq!(non_bool_i64(Some(&json!(9_223_372_036_854_775_808.0_f64))), None);
    assert_eq!(non_bool_i64(Some(&json!(42.5))), None);
    assert_eq!(non_bool_i64(Some(&json!(42.0))), Some(42));
    assert_eq!(non_bool_i64(Some(&json!(-1000.0))), Some(-1000));

    // CE-14 FIXED: prune_backups_with_options with max_count=0, max_days=0 retains 0 backups
    let tmp = TempDir::new().unwrap();
    let paths = WorkspacePaths::new(tmp.path());
    std::fs::create_dir_all(&paths.backups_dir).unwrap();
    std::fs::write(paths.backups_dir.join("state-today.json"), b"{}").unwrap();
    let report = prune_backups_with_options(&paths, Utc::now(), 0, 0, 1024).unwrap();
    assert_eq!(report.kept.len(), 0, "CE-14: max_count=0 & max_days=0 must retain 0 backups");
    assert_eq!(report.deleted.len(), 1);

    // CE-15a FIXED: corrupt lock stale detection reclaims both >60s old AND >60s future (backward clock jump)
    // while NEVER preempting locks within ±60s skew window
    let now = SystemTime::now();
    assert!(!is_corrupt_lock_mtime_stale(now, now));
    assert!(!is_corrupt_lock_mtime_stale(now - StdDuration::from_secs(60), now));
    assert!(!is_corrupt_lock_mtime_stale(now + StdDuration::from_secs(60), now));
    assert!(is_corrupt_lock_mtime_stale(now - StdDuration::from_secs(61), now));
    assert!(is_corrupt_lock_mtime_stale(now + StdDuration::from_secs(61), now));
    assert!(is_corrupt_lock_mtime_stale(now + StdDuration::from_secs(3600), now));

    // CE-18 FIXED: BenchmarkVideoLink::extract stops cleanly before CJK ideographs with no space
    let dy_nospace = BenchmarkVideoLink::extract(
        "7.43 复制打开抖音 https://v.douyin.com/iRNB2X9/复制此链接打开",
    )
    .unwrap();
    assert_eq!(dy_nospace.platform, Platform::Douyin);
    assert_eq!(dy_nospace.url, "https://v.douyin.com/iRNB2X9/");

    let bili_nospace = BenchmarkVideoLink::extract(
        "快看https://www.bilibili.com/video/BV1xx411c7mD超级好用",
    )
    .unwrap();
    assert_eq!(bili_nospace.platform, Platform::Bilibili);
    assert_eq!(bili_nospace.canonical_id.as_deref(), Some("BV1xx411c7mD"));
    assert_eq!(bili_nospace.url, "https://www.bilibili.com/video/BV1xx411c7mD");
}

// ============================================================================
// RUST PERFORMANCE BENCHMARK REGRESSION GUARD
// ============================================================================
#[test]
fn rust_hotpath_benchmark_reconcile_and_hash() {
    let mut state = WorkspaceState::empty("bench");
    let mut accounts = Vec::new();
    let mut follower_works = Map::new();
    let mut schedules = Vec::new();
    let mut pub_works = Vec::new();
    let platforms = ["B站", "小红书", "抖音", "YouTube", "TikTok"];
    let base_dt = Utc.with_ymd_and_hms(2026, 6, 1, 12, 0, 0).unwrap();

    for a in 0..20usize {
        let acc_id = format!("acc_{a}");
        let brand = format!("品牌{}", a % 4);
        let plat = platforms[a % platforms.len()];
        accounts.push(json!({
            "id": acc_id,
            "brand": brand,
            "platform": plat,
            "displayName": format!("账号{a}"),
            "url": "",
            "notes": "",
            "enabled": true,
            "createdAt": "2025-01-01T00:00:00Z",
            "updatedAt": "2026-12-01T00:00:00Z"
        }));
        let mut works = Vec::new();
        for w in 0..250usize {
            let dt = base_dt + Duration::days((w % 180) as i64);
            let pub_str = dt.format("%Y-%m-%dT%H:%M:%SZ").to_string();
            let work_id = format!("w_{a}_{w}");
            let title = format!("作品标题 {a}-{w}");
            works.push(json!({
                "id": work_id,
                "title": title,
                "url": format!("https://example.com/{a}/{w}"),
                "publishedAt": pub_str,
                "fetchedAt": "2026-12-01T10:00:00Z",
                "views": 1000 + (w * 73 % 50000),
                "likes": 100 + (w * 19 % 5000),
                "comments": 10,
                "shares": 5,
                "collects": 20,
                "pageIndex": w / 20
            }));
            pub_works.push(PublishedWorkView {
                id: format!("{plat}:{work_id}"),
                work_id,
                account_id: acc_id.clone(),
                brand: brand.clone(),
                platform: plat.to_string(),
                title,
                url: Some(format!("https://example.com/{a}/{w}")),
                published_at: Some(pub_str),
                views: Some(1000 + (w * 73 % 50000) as i64),
                likes: Some(100 + (w * 19 % 5000) as i64),
                comments: Some(10),
                shares: Some(5),
                collects: Some(20),
            });
        }
        follower_works.insert(acc_id, Value::Array(works));
    }

    for s in 0..500usize {
        let day = (base_dt + Duration::days((s % 180) as i64))
            .format("%Y-%m-%d")
            .to_string();
        schedules.push(json!({
            "id": format!("sched_{s}"),
            "title": format!("作品标题 {}-{}", s % 20, s % 250),
            "brand": format!("品牌{}", s % 4),
            "platforms": ["B站", "小红书", "抖音"],
            "scheduledDay": day,
            "status": "已排期",
            "notes": "",
            "createdAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-06-01T00:00:00Z"
        }));
    }

    state.raw.insert("accounts".into(), Value::Array(accounts));
    state
        .raw
        .insert("followerWorks".into(), Value::Object(follower_works));
    state
        .raw
        .insert("publishSchedules".into(), Value::Array(schedules));

    let t0 = Instant::now();
    let res = state.reconcile_publish_schedules(Some(&pub_works));
    let reconcile_ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(res.reconciled.len(), 500);
    // Previously ~379ms in debug on this exact input
    assert!(
        reconcile_ms < 250.0,
        "reconcile_publish_schedules regressed: {reconcile_ms:.2}ms"
    );

    let t_hash = Instant::now();
    let hash = CanonicalJson::state_hash(&state.raw);
    let hash_ms = t_hash.elapsed().as_secs_f64() * 1000.0;
    assert!(hash.starts_with("sha256:") && hash.len() == 71);
    let bytes = CanonicalJson::canonical_state_bytes(&state.raw);
    let expected_hex: String = Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(hash, format!("sha256:{expected_hex}"));
    eprintln!(
        "[bench] reconcile_publish_schedules={reconcile_ms:.2}ms canonical_state_hash={hash_ms:.2}ms bytes={}",
        bytes.len()
    );
}

#[test]
fn prop_batched_pending_commit_recovery_is_idempotent_and_fast() {
    let tmp = TempDir::new().unwrap();
    let store = WorkspaceStore::open(tmp.path(), true).unwrap();
    let state_hash = store.snapshot().hash.clone();
    drop(store);

    let paths = WorkspacePaths::new(tmp.path());
    // Seed 200 existing events + receipts
    let mut existing_events = String::new();
    let mut existing_receipts = String::new();
    for i in 0..200usize {
        existing_events.push_str(&format!(r#"{{"id":"evt_{i}","type":"state.mutated"}}"#));
        existing_events.push('\n');
        existing_receipts.push_str(&format!(
            r#"{{"id":"rcpt_{i}","idempotencyKey":"idem_{i}"}}"#
        ));
        existing_receipts.push('\n');
    }
    std::fs::write(&paths.events_file, &existing_events).unwrap();
    std::fs::create_dir_all(paths.receipts_file.parent().unwrap()).unwrap();
    std::fs::write(&paths.receipts_file, &existing_receipts).unwrap();

    // Build a pending-commit.json with 200 previousCommits: 100 duplicates (50 already on disk,
    // 50 duplicated inside the batch itself) + 100 brand-new unique events/receipts.
    let mut prev_commits = Vec::new();
    for i in 150..300usize {
        prev_commits.push(json!({
            "event": { "id": format!("evt_{i}"), "type": "state.mutated" },
            "receipt": { "id": format!("rcpt_{i}"), "idempotencyKey": format!("idem_{i}") }
        }));
    }
    for i in 200..250usize {
        prev_commits.push(json!({
            "event": { "id": format!("evt_{i}"), "type": "state.mutated" },
            "receipt": { "id": format!("rcpt_{i}"), "idempotencyKey": format!("idem_{i}") }
        }));
    }
    let pending_commit = json!({
        "afterHash": state_hash,
        "event": { "id": "evt_final", "type": "state.mutated" },
        "receipt": { "id": "rcpt_final", "idempotencyKey": "idem_final" },
        "previousCommits": prev_commits,
    });
    std::fs::write(
        &paths.pending_commit_file,
        serde_json::to_vec_pretty(&pending_commit).unwrap(),
    )
    .unwrap();

    let t0 = Instant::now();
    let reopened = WorkspaceStore::open(tmp.path(), true).unwrap();
    let recover_ms = t0.elapsed().as_secs_f64() * 1000.0;
    drop(reopened);

    assert!(!paths.pending_commit_file.exists());
    let events_lines: Vec<String> = std::fs::read_to_string(&paths.events_file)
        .unwrap()
        .lines()
        .map(String::from)
        .collect();
    let receipts_lines: Vec<String> = std::fs::read_to_string(&paths.receipts_file)
        .unwrap()
        .lines()
        .map(String::from)
        .collect();
    // 200 existing + 100 new (200..300) + 1 final = 301 exact unique lines
    assert_eq!(events_lines.len(), 301);
    assert_eq!(receipts_lines.len(), 301);
    eprintln!("[bench] batched pending_commit recovery (200 pending over 200 existing)={recover_ms:.2}ms");
}

// ============================================================================
// CE-16 PROPERTY: ManagedTrayState.visible stays synced with OS set_visible
// ============================================================================

#[test]
fn prop_ce16_tray_visibility_unchanged_when_os_fails() {
    let mut rng = Rng::new(0xCE16_72A7);
    let state = ManagedTrayState::new();
    let mut model_visible = true;
    assert_eq!(state.visible.load(AtomicOrdering::SeqCst), model_visible);

    for step in 0..200 {
        let target = (rng.next_u64() & 1) == 0;
        let os_ok = !rng.next_u64().is_multiple_of(3); // ~33% OS failures
        let res = apply_tray_visibility(&state, target, |_v| {
            if os_ok {
                Ok(())
            } else {
                Err(format!("os tray error at step {step}"))
            }
        });
        if os_ok {
            assert_eq!(res, Ok(target));
            model_visible = target;
        } else {
            assert!(res.is_err());
        }
        assert_eq!(
            state.visible.load(AtomicOrdering::SeqCst),
            model_visible,
            "CE-16 violated at step {step}: failed OS set_visible mutated ManagedTrayState.visible"
        );
        // On non-macOS, closing main window when tray is actually hidden must quit (never strand)
        let close_action = decide_main_close_action(false, model_visible, Ok(false));
        if !model_visible {
            assert_eq!(close_action, MainCloseAction::QuitApp);
        } else {
            assert_eq!(close_action, MainCloseAction::Hide);
        }
    }
}

// ============================================================================
// HIST 4363874 & CE-19 PROPERTY: Reject & auto-prune WeChat placeholder zero followers
// ============================================================================

#[test]
fn prop_hist_4363874_wechat_placeholder_zero_rejected_and_pruned() {
    let mut rng = Rng::new(0x4363_8740);
    let keys = ["fans_count", "fansCount", "follower_count", "fans"];

    for _ in 0..150 {
        // 1. All-zero WeChat Channels payloads MUST return WeChatFollowersHidden
        let mut obj = Map::new();
        let num_keys = rng.usize_range(1, keys.len());
        for k in keys.iter().take(num_keys) {
            obj.insert((*k).to_string(), json!(0));
        }
        let payload = Value::Object(obj);
        assert!(
            matches!(
                parse_followers(Platform::WeChatChannels, &payload),
                Err(GatewayError::WeChatFollowersHidden)
            ),
            "all-zero WeChat payload must fail with WeChatFollowersHidden: {payload}"
        );

        // 2. CE-19a: Same-object mix of placeholder 0 + positive count on another key MUST return positive
        let pos = rng.i64_range(1, 5_000_000);
        let zero_idx = rng.usize_range(0, keys.len() - 2);
        let pos_idx = rng.usize_range(zero_idx + 1, keys.len() - 1);
        let mut mixed = Map::new();
        mixed.insert(keys[zero_idx].to_string(), json!(0));
        mixed.insert(keys[pos_idx].to_string(), json!(pos));
        assert_eq!(
            parse_followers(Platform::WeChatChannels, &Value::Object(mixed)).unwrap(),
            pos,
            "CE-19a: WeChat zero on earlier key must not mask positive count on later key"
        );

        // 3. Non-WeChat platforms still legitimately allow 0 followers
        assert_eq!(
            parse_followers(Platform::Bilibili, &json!({ "follower": 0 })).unwrap(),
            0
        );
        assert_eq!(
            parse_followers(Platform::Douyin, &json!({ "follower_count": 0 })).unwrap(),
            0
        );

        // 4. WeChat account candidates map placeholder 0 -> None, positive -> Some(pos)
        let cand_zero = parse_account_candidates(
            Platform::WeChatChannels,
            &json!({
                "contact": {
                    "username": "v2_060000231003b20faec8c4e4801dc2d3c801@finder",
                    "nickname": "视频号示例",
                    "fans_count": 0
                }
            }),
        );
        assert_eq!(cand_zero.len(), 1);
        assert_eq!(cand_zero[0].followers, None);

        let cand_pos = parse_account_candidates(
            Platform::WeChatChannels,
            &json!({
                "contact": {
                    "username": "v2_060000231003b20faec8c4e4801dc2d3c801@finder",
                    "nickname": "视频号示例",
                    "fans_count": 0,
                    "follower_count": pos
                }
            }),
        );
        assert_eq!(cand_pos.len(), 1);
        assert_eq!(cand_pos[0].followers, Some(pos));
    }

    // 5. CE-19b: WorkspaceStore::open automatically prunes legacy api:TikHub zero snapshots on
    //    WeChat Channels accounts (including alias platform names), while preserving manual/browser/positive/non-WeChat rows.
    let tmp = TempDir::new().unwrap();
    let now = Utc.with_ymd_and_hms(2026, 11, 28, 12, 0, 0).unwrap();
    {
        let mut store = WorkspaceStore::open(tmp.path(), true).unwrap();
        let wechat = store
            .create_account("品牌甲", "channels", "视频号甲", None, None, None)
            .unwrap();
        let bili = store
            .create_account("品牌甲", "B站", "B站甲", None, None, None)
            .unwrap();

        let mk = |account_id: &str, date: &str, followers: i64, source: &str| RecordSnapshotParams {
            account_id: account_id.to_string(),
            date: date.to_string(),
            followers,
            views: None,
            likes: None,
            works: None,
            source: source.to_string(),
            captured_at: None,
            status_override: Some(AccountSnapshotStatus::Active),
            submitted_by: None,
            submitted_at: None,
        replace_snapshot_id: None,
        };
        // Legacy placeholder zero (MUST be pruned on reopen)
        store.record_account_snapshot(mk(&wechat.id, "2026-11-20", 0, "api:TikHub"), now).unwrap();
        // Manual zero (MUST survive)
        store.record_account_snapshot(mk(&wechat.id, "2026-11-21", 0, "manual"), now).unwrap();
        // Browser zero (MUST survive)
        store.record_account_snapshot(mk(&wechat.id, "2026-11-22", 0, "browser:channels"), now).unwrap();
        // Positive api:TikHub (MUST survive)
        store.record_account_snapshot(mk(&wechat.id, "2026-11-23", 1234, "api:TikHub"), now).unwrap();
        // Non-WeChat api:TikHub zero (MUST survive)
        store.record_account_snapshot(mk(&bili.id, "2026-11-20", 0, "api:TikHub"), now).unwrap();
    }

    // Read-only open must NOT mutate disk
    let ro = WorkspaceStore::open_read_only(tmp.path(), true).unwrap();
    assert_eq!(ro.state().account_snapshots().len(), 5);
    drop(ro);

    // Writable open auto-prunes the single placeholder WeChat api:TikHub zero row
    let reopened = WorkspaceStore::open(tmp.path(), true).unwrap();
    let snaps = reopened.state().account_snapshots();
    assert_eq!(snaps.len(), 4);
    assert!(
        !snaps
            .iter()
            .any(|s| s.date == "2026-11-20" && s.source == "api:TikHub" && s.followers == 0 && reopened.state().find_account(&s.account_id).is_some_and(|a| normalize_platform_name(&a.platform) == "视频号")),
        "CE-19b: WorkspaceStore::open failed to auto-prune legacy WeChat api:TikHub zero snapshot"
    );
}

// ============================================================================
// HIST 0e2aa83 PROPERTY: WeChat/TikTok covers & YouTube Shorts + RSS merge
// ============================================================================

#[test]
fn prop_hist_0e2aa83_wechat_tiktok_covers_and_youtube_shorts_rss_merge() {
    let mut rng = Rng::new(0x0E2A_A830);

    // 1. append_wechat_token idempotency (bare token, key=val token, #fragment) & video stream rejection
    for i in 0..80 {
        let tok = format!("tok_{:08x}", rng.next_u64() as u32);
        let base = format!("https://finder.video.qq.com/251/20304/cover_{i}.jpg");
        let once = append_wechat_token(&base, Some(&tok));
        let twice = append_wechat_token(&once, Some(&tok));
        assert_eq!(once, twice, "append_wechat_token must be idempotent for bare token");
        assert!(once.contains(&format!("token={tok}")));

        // CE-27: key=val tokens must also be idempotent and #fragment must stay at the end
        let kv_tok = format!("encfilekey={tok}");
        let kv_once = append_wechat_token(&base, Some(&kv_tok));
        let kv_twice = append_wechat_token(&kv_once, Some(&kv_tok));
        assert_eq!(kv_once, kv_twice, "CE-27: key=val append_wechat_token must be idempotent");
        let with_frag = format!("{base}#section{i}");
        let frag_once = append_wechat_token(&with_frag, Some(&tok));
        assert_eq!(frag_once, format!("{base}?token={tok}#section{i}"));
        assert_eq!(append_wechat_token(&frag_once, Some(&tok)), frag_once);
        assert_eq!(append_wechat_token(&base, Some("?")), base);
        assert_eq!(append_wechat_token(&base, Some("&")), base);

        // Video stream URL MUST never be chosen as cover over an actual image cover
        let row_val = json!({
            "objectDesc": {
                "media": [{
                    "url": "https://finder.video.qq.com/251/20304/stodownload?encfilekey=abc",
                    "thumbUrl": format!("http://finder.video.qq.com/thumb_{i}.jpg"),
                    "thumbUrlToken": tok
                }]
            }
        });
        let cover = wechat_work_cover(row_val.as_object().unwrap()).expect("should extract cover");
        assert_eq!(cover.scheme(), "https");
        assert!(!is_likely_wechat_video_stream_url(&cover));
        assert!(cover.as_str().contains("token="));

        // Pure video stream with no thumb returns None
        let stream_only = json!({
            "objectDesc": {
                "media": [{
                    "url": "https://finder.video.qq.com/251/20304/video.mp4"
                }]
            }
        });
        assert!(wechat_work_cover(stream_only.as_object().unwrap()).is_none());
    }

    // 2. TikTok CDN cover protocol upgrade + host allowlist + fallback priority + referer mapping
    let allowed_tt_hosts = [
        "p16-sign-sg.tiktokcdn.com",
        "p19-pu-sign-useast8.tiktokcdn-us.com",
        "sf16-ies-music-va.tiktokcdn.com",
    ];
    for host in allowed_tt_hosts {
        assert_eq!(referer_for_cdn_host(host), Some("https://www.tiktok.com/"));
        let works = parse_works(
            Platform::TikTok,
            &json!({
                "aweme_list": [{
                    "aweme_id": "7412345678901234567",
                    "desc": "TikTok test",
                    "create_time": 1764000000,
                    "video": {
                        "origin_cover": {
                            "url_list": [
                                "https://evil.example.com/nope.jpg",
                                format!("http://{host}/cover.webp")
                            ]
                        },
                        "dynamic_cover": {
                            "url_list": [format!("https://{host}/fallback.webp")]
                        }
                    }
                }]
            }),
            Utc::now(),
        );
        assert_eq!(works.len(), 1);
        assert_eq!(
            works[0].cover_url.as_deref(),
            Some(format!("https://{host}/cover.webp").as_str())
        );

        // Fallback to image_post_info when video cover keys are absent
        let img_post = parse_works(
            Platform::TikTok,
            &json!({
                "aweme_list": [{
                    "aweme_id": "7412345678901234568",
                    "desc": "TikTok photo post",
                    "create_time": 1764000100,
                    "image_post_info": {
                        "images": [{ "display_image": { "url_list": [format!("http://{host}/photo.jpg")] } }]
                    }
                }]
            }),
            Utc::now(),
        );
        assert_eq!(img_post.len(), 1);
        assert_eq!(
            img_post[0].cover_url.as_deref(),
            Some(format!("https://{host}/photo.jpg").as_str())
        );
    }
    assert_eq!(
        referer_for_cdn_host("finder.video.qq.com"),
        Some("https://channels.weixin.qq.com/")
    );
    assert_eq!(
        referer_for_cdn_host("wxapp.tc.qq.com"),
        Some("https://channels.weixin.qq.com/")
    );
    assert!(normalize_remote_media_url("https://evil.example.com/cover.jpg").is_none());

    // 2b. YouTube Shorts parse_works view extraction (`number_of_views`, `short_view_count`, scaled strings)
    //     and `/shorts/{id}` URL synthesis (core 0e2aa83 fix!)
    let now = Utc.with_ymd_and_hms(2026, 11, 26, 12, 0, 0).unwrap();
    for i in 0..80 {
        let vid = format!("Sh0rtID_{i:03}");
        let count = rng.i64_range(1, 2_000_000);
        let (view_key, view_val, expected_views) = match i % 4 {
            0 => ("number_of_views", json!(count), count),
            1 => ("short_view_count", json!(format!("{count} views")), count),
            2 => ("number_of_views", json!("1.2万次观看"), 12_000),
            _ => ("view_count", json!("5.4K views"), 5_400),
        };
        let mut obj = Map::new();
        obj.insert("video_id".into(), json!(vid));
        obj.insert("title".into(), json!(format!("Short clip {i}")));
        obj.insert("type".into(), json!("SHORTS"));
        obj.insert(view_key.into(), view_val);
        let parsed = parse_works(
            Platform::YouTube,
            &json!({ "videos": [Value::Object(obj)] }),
            now,
        );
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].views, Some(expected_views));
        assert_eq!(
            parsed[0].url.as_deref(),
            Some(format!("https://www.youtube.com/shorts/{vid}").as_str()),
            "0e2aa83: YouTube Shorts items must synthesize /shorts/{{id}} URL"
        );
    }

    // 3. YouTube RSS parser XXE blocking + entry cap + exact RFC3339 date
    let xxe = br#"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><feed><entry><yt:videoId>abc</yt:videoId><title>&xxe;</title></entry></feed>"#;
    assert!(parse_youtube_rss_works(xxe).is_err());

    let mut rss_xml = String::from(r#"<?xml version="1.0" encoding="UTF-8"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">"#);
    for i in 0..20 {
        rss_xml.push_str(&format!(
            r#"<entry><yt:videoId>vid_{i:02}</yt:videoId><title>Video {i}</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_{i:02}"/><published>2026-11-{:02}T10:00:00+00:00</published><media:group><media:thumbnail url="https://i.ytimg.com/vi/vid_{i:02}/hqdefault.jpg"/><media:community><media:statistics views="{}"/></media:community></media:group></entry>"#,
            1 + (i % 28),
            1000 + i * 10
        ));
    }
    rss_xml.push_str("</feed>");
    let rss_works = parse_youtube_rss_works(rss_xml.as_bytes()).unwrap();
    assert_eq!(rss_works.len(), YOUTUBE_RSS_MAX_ENTRIES);
    assert!(rss_works.iter().all(|w| w.published_at.is_some()));

    // 4. merge_youtube_works properties across 80 randomized video/shorts/rss combinations
    let base_dt = Utc.with_ymd_and_hms(2026, 11, 1, 0, 0, 0).unwrap();
    for _ in 0..80 {
        let mut videos = Vec::new();
        let mut shorts = Vec::new();
        let mut rss = Vec::new();
        let n = rng.usize_range(3, 12);
        let mut expected_max_views: HashMap<String, i64> = HashMap::new();
        let mut expected_shorts_url: HashSet<String> = HashSet::new();
        let mut expected_rss_date: HashMap<String, DateTime<Utc>> = HashMap::new();

        for i in 0..n {
            let id = format!("yt_{i}");
            if (rng.next_u64() & 1) == 0 {
                let v = rng.i64_range(0, 500_000);
                expected_max_views
                    .entry(id.clone())
                    .and_modify(|e| *e = (*e).max(v))
                    .or_insert(v);
                videos.push(GatewayWork {
                    id: id.clone(),
                    title: format!("Title {i}"),
                    url: Some(format!("https://www.youtube.com/watch?v={id}")),
                    published_at: Some(base_dt + Duration::days(rng.i64_range(0, 20))),
                    views: Some(v),
                    likes: None,
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                });
            }
            if (rng.next_u64() & 1) == 0 {
                let v = rng.i64_range(0, 500_000);
                expected_max_views
                    .entry(id.clone())
                    .and_modify(|e| *e = (*e).max(v))
                    .or_insert(v);
                expected_shorts_url.insert(id.clone());
                shorts.push(GatewayWork {
                    id: id.clone(),
                    title: format!("Short {i}"),
                    url: Some(format!("https://www.youtube.com/shorts/{id}")),
                    published_at: None,
                    views: Some(v),
                    likes: None,
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                });
            }
            if (rng.next_u64() & 1) == 0 {
                let v = rng.i64_range(0, 500_000);
                let dt = base_dt + Duration::hours(rng.i64_range(1, 600));
                expected_max_views
                    .entry(id.clone())
                    .and_modify(|e| *e = (*e).max(v))
                    .or_insert(v);
                expected_rss_date.insert(id.clone(), dt);
                rss.push(GatewayWork {
                    id: id.clone(),
                    title: format!("RSS {i}"),
                    url: Some(format!("https://www.youtube.com/watch?v={id}")),
                    published_at: Some(dt),
                    views: Some(v),
                    likes: None,
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                });
            }
        }

        let merged = merge_youtube_works(videos, shorts, rss);
        let mut seen = HashSet::new();
        for w in &merged {
            assert!(seen.insert(w.id.clone()), "duplicate video id in merged YouTube works");
            if let Some(&max_v) = expected_max_views.get(&w.id) {
                assert_eq!(w.views, Some(max_v), "merged views must preserve max across Videos/Shorts/RSS");
            }
            if expected_shorts_url.contains(&w.id) {
                assert!(
                    w.url.as_deref().is_some_and(|u| u.contains("/shorts/")),
                    "Shorts /shorts/ URL must never be overwritten by /watch?v="
                );
            }
            if let Some(&rss_dt) = expected_rss_date.get(&w.id) {
                assert_eq!(w.published_at, Some(rss_dt), "exact RSS published_at must win");
            }
        }
        // Sorted reverse chronologically with dated before undated
        for pair in merged.windows(2) {
            match (pair[0].published_at, pair[1].published_at) {
                (Some(a), Some(b)) => assert!(a >= b),
                (None, Some(_)) => panic!("undated work appeared before dated work"),
                _ => {}
            }
        }
    }
}

// ============================================================================
// HIST b8c8d6e PROPERTY: Budget root never follows an Inchwise symlink or file
// ============================================================================

#[test]
fn prop_hist_b8c8d6e_budget_root_never_follows_inchwise_symlink() {
    // 1. Isolated root always stays inside `<app_root>/budget` even if sibling CutLoomBudget exists
    let tmp_iso = TempDir::new().unwrap();
    let support = tmp_iso.path();
    std::fs::create_dir_all(support.join("CutLoomBudget")).unwrap();
    let iso_app = support.join("IsolatedRoot");
    assert_eq!(
        resolve_budget_root(&iso_app, true).unwrap(),
        iso_app.join("budget")
    );

    // 2. Non-directory (file) at Inchwise refuses when no CutLoomBudget, falls back to CutLoomBudget when present
    let tmp_file = TempDir::new().unwrap();
    let app_file = tmp_file.path().join("Inchwise");
    std::fs::write(&app_file, b"not-a-dir").unwrap();
    assert!(resolve_budget_root(&app_file, false).is_err());
    std::fs::create_dir_all(tmp_file.path().join("CutLoomBudget")).unwrap();
    assert_eq!(
        resolve_budget_root(&app_file, false).unwrap(),
        tmp_file.path().join("CutLoomBudget")
    );

    // 3. Conflict: both CutLoomBudget and Inchwise/budget exist as real directories -> Err
    let tmp_conflict = TempDir::new().unwrap();
    std::fs::create_dir_all(tmp_conflict.path().join("CutLoomBudget")).unwrap();
    std::fs::create_dir_all(tmp_conflict.path().join("Inchwise").join("budget")).unwrap();
    assert!(resolve_budget_root(&tmp_conflict.path().join("Inchwise"), false).is_err());

    // 4. Unix symlink topologies: NEVER follow an Inchwise symlink outside support root
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        for has_legacy in [false, true] {
            let tmp_sym = TempDir::new().unwrap();
            let outside = TempDir::new().unwrap();
            let inchwise_link = tmp_sym.path().join("Inchwise");
            symlink(outside.path(), &inchwise_link).unwrap();
            if has_legacy {
                let legacy = tmp_sym.path().join("CutLoomBudget");
                std::fs::create_dir_all(&legacy).unwrap();
                assert_eq!(resolve_budget_root(&inchwise_link, false).unwrap(), legacy);
            } else {
                assert!(
                    resolve_budget_root(&inchwise_link, false).is_err(),
                    "b8c8d6e violated: followed Inchwise symlink to outside directory"
                );
            }
        }

        // Legacy CutLoomBudget symlink pointing anywhere other than "Inchwise/budget" -> Err
        let tmp_bad_legacy = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        std::fs::create_dir_all(tmp_bad_legacy.path().join("Inchwise")).unwrap();
        symlink(outside.path(), tmp_bad_legacy.path().join("CutLoomBudget")).unwrap();
        assert!(resolve_budget_root(&tmp_bad_legacy.path().join("Inchwise"), false).is_err());

        // Expected migration link CutLoomBudget -> "Inchwise/budget" -> resolves to Inchwise/budget
        let tmp_good_legacy = TempDir::new().unwrap();
        std::fs::create_dir_all(tmp_good_legacy.path().join("Inchwise").join("budget")).unwrap();
        symlink("Inchwise/budget", tmp_good_legacy.path().join("CutLoomBudget")).unwrap();
        assert_eq!(
            resolve_budget_root(&tmp_good_legacy.path().join("Inchwise"), false).unwrap(),
            tmp_good_legacy.path().join("Inchwise").join("budget")
        );
    }
}

// ============================================================================
// HIST 7f55ea0 PROPERTY: Daily refresh 1h retry backoff vs immediate pickup & DST wall clock
// ============================================================================

#[tokio::test]
async fn prop_hist_7f55ea0_daily_refresh_retry_backoff_immediate_pickup_and_dst_wallclock() {
    let mut rng = Rng::new(0x7F55_EA00);
    let base_now = Utc.with_ymd_and_hms(2026, 11, 22, 12, 0, 0).unwrap();
    let today = "2026-11-22";

    // 1. Decision table property across 300 randomized states
    for _ in 0..300 {
        let enabled = !rng.next_u64().is_multiple_of(5);
        let minute_of_day = rng.usize_range(0, 1439) as u16;
        let current_minute = rng.usize_range(0, 1439) as u16;
        let include_works = (rng.next_u64() & 1) == 0;
        let include_benchmarks = (rng.next_u64() & 1) == 0;
        let followers_pending = (rng.next_u64() & 1) == 0;
        let benchmarks_pending = (rng.next_u64() & 1) == 0;
        let has_record = !rng.next_u64().is_multiple_of(4);
        let settings = DailyRefreshSettings {
            enabled,
            minute_of_day,
            include_works,
            include_benchmarks,
        };
        let elapsed_secs = rng.i64_range(0, RETRY_INTERVAL_SECS * 2);
        let record = has_record.then(|| DailyRefreshRecord {
            day: today.to_string(),
            attempts: rng.usize_range(0, MAX_ATTEMPTS_PER_DAY as usize + 1) as u32,
            last_attempt: base_now - Duration::seconds(elapsed_secs),
            followers_done: (rng.next_u64() & 1) == 0,
            works_done: (rng.next_u64() & 1) == 0,
            benchmarks_done: (rng.next_u64() & 1) == 0,
            failed: (rng.next_u64() & 1) == 0,
            note: String::new(),
        });

        let dec = decide_with_minute(
            &settings,
            current_minute,
            base_now,
            today,
            record.as_ref(),
            followers_pending,
            benchmarks_pending,
        );

        if !enabled || current_minute < minute_of_day {
            assert_eq!(dec, RefreshDecision::Wait);
            continue;
        }
        let Some(rec) = record.as_ref() else {
            assert_eq!(
                dec,
                RefreshDecision::Refresh {
                    followers: true,
                    works: include_works,
                    benchmarks: include_benchmarks && benchmarks_pending,
                }
            );
            continue;
        };
        let need_f = !rec.followers_done || followers_pending;
        let need_w = include_works && !rec.works_done;
        let need_b = include_benchmarks && benchmarks_pending;
        if !(need_f || need_w || need_b) || rec.attempts >= MAX_ATTEMPTS_PER_DAY {
            assert_eq!(dec, RefreshDecision::Wait);
        } else if rec.failed && elapsed_secs < RETRY_INTERVAL_SECS {
            assert_eq!(dec, RefreshDecision::Wait, "failed attempt must wait 1h before retry");
        } else {
            // Includes immediate pickup when !rec.failed && elapsed_secs < RETRY_INTERVAL_SECS!
            assert_eq!(
                dec,
                RefreshDecision::Refresh {
                    followers: need_f,
                    works: need_w,
                    benchmarks: need_b,
                },
                "non-failed newly pending work must be picked up immediately without 1h wait"
            );
        }
    }

    // 2. Wall-clock DST invariance: 09:00 local wall-clock means 09:00 in both UTC-7 (PDT) and UTC-8 (PST)
    let pdt = FixedOffset::west_opt(7 * 3600).unwrap();
    let pst = FixedOffset::west_opt(8 * 3600).unwrap();
    let pdt_0900 = pdt.with_ymd_and_hms(2026, 10, 31, 9, 0, 0).unwrap().with_timezone(&Utc);
    let pst_0900 = pst.with_ymd_and_hms(2026, 11, 2, 9, 0, 0).unwrap().with_timezone(&Utc);
    assert_eq!(minute_of_day_in_tz(pdt_0900, &pdt), 540);
    assert_eq!(minute_of_day_in_tz(pst_0900, &pst), 540);
    assert_eq!(minute_of_day_in_tz(pst_0900 - Duration::minutes(1), &pst), 539);

    // 3. End-to-end scheduler execution: unsettled works -> failed=true (waits 1h); isolated root -> Wait
    struct ScriptedExecutor {
        calls: AtomicUsize,
        works_settled: std::sync::atomic::AtomicBool,
    }
    impl DailyRefreshExecutor for ScriptedExecutor {
        fn has_pending_followers(&self) -> BoxFuture<'_, bool> {
            Box::pin(async { false })
        }
        fn bound_account_ids(&self) -> BoxFuture<'_, Vec<String>> {
            Box::pin(async { vec!["acc_1".to_string()] })
        }
        fn has_benchmark_accounts(&self) -> BoxFuture<'_, bool> {
            Box::pin(async { false })
        }
        fn refresh_followers(&self) -> BoxFuture<'_, FollowersRefreshOutcome> {
            self.calls.fetch_add(1, AtomicOrdering::SeqCst);
            Box::pin(async { FollowersRefreshOutcome::Updated { accounts: 1 } })
        }
        fn refresh_works(&self, _ids: Vec<String>) -> BoxFuture<'_, WorksRefreshOutcome> {
            let settled = self.works_settled.load(AtomicOrdering::SeqCst);
            Box::pin(async move {
                WorksRefreshOutcome {
                    summary: if settled { "ok".into() } else { "offline".into() },
                    settled,
                }
            })
        }
        fn refresh_benchmarks(&self) -> BoxFuture<'_, Option<String>> {
            Box::pin(async { None })
        }
    }

    let tmp_iso = TempDir::new().unwrap();
    let iso_exec = Arc::new(ScriptedExecutor {
        calls: AtomicUsize::new(0),
        works_settled: std::sync::atomic::AtomicBool::new(true),
    });
    let iso_sched = DailyRefreshScheduler::new(tmp_iso.path(), true, iso_exec.clone());
    assert_eq!(iso_sched.tick_at_in_tz(pst_0900, &pst).await, RefreshDecision::Wait);
    assert_eq!(iso_exec.calls.load(AtomicOrdering::SeqCst), 0);

    let tmp_live = TempDir::new().unwrap();
    let live_exec = Arc::new(ScriptedExecutor {
        calls: AtomicUsize::new(0),
        works_settled: std::sync::atomic::AtomicBool::new(false),
    });
    let sched = DailyRefreshScheduler::new(tmp_live.path(), false, live_exec.clone());
    // First tick at 09:00 PST: followers succeed, works fail (settled=false -> failed=true)
    assert!(matches!(
        sched.tick_at_in_tz(pst_0900, &pst).await,
        RefreshDecision::Refresh { followers: true, works: true, .. }
    ));
    // 30 minutes later: MUST wait (1h retry backoff)
    assert_eq!(
        sched.tick_at_in_tz(pst_0900 + Duration::minutes(30), &pst).await,
        RefreshDecision::Wait
    );
    // 61 minutes later: retries ONLY works (followers already done) and settles
    live_exec.works_settled.store(true, AtomicOrdering::SeqCst);
    assert!(matches!(
        sched.tick_at_in_tz(pst_0900 + Duration::minutes(61), &pst).await,
        RefreshDecision::Refresh { followers: false, works: true, .. }
    ));
    assert_eq!(
        sched.tick_at_in_tz(pst_0900 + Duration::minutes(62), &pst).await,
        RefreshDecision::Wait
    );
}

// ============================================================================
// HIST 23bd9a4 & a210fd8 PROPERTY: 0600 local credentials & isolated CLI root guards
// ============================================================================

#[test]
fn prop_hist_23bd9a4_a210fd8_credentials_0600_and_isolated_root_guards() {
    let mut rng = Rng::new(0x23BD_9A40);

    // 1. SecretString never exposes secret material in Debug or Display
    for i in 0..50 {
        let raw = format!("sk_live_{i:02}_{:016x}", rng.next_u64());
        let sec = SecretString::new(raw.clone());
        assert!(!format!("{sec:?}").contains(&raw));
        assert!(!format!("{sec}").contains(&raw));
    }

    // 2. Isolated env-only credential store refuses persistence with IsolatedReadOnly
    let env_only = CredentialStore::isolated_env_only(BTreeMap::new());
    assert!(matches!(
        env_only.save_integration_credentials(SaveCredentialsInput {
            monid_api_key: Some(SecretFieldUpdate::Set("monid_test_12345678".into())),
            ..Default::default()
        }),
        Err(CredentialError::IsolatedReadOnly)
    ));

    // 3. Local credential storage enforces 0600 permissions, rejects symlinks & insecure modes
    let tmp_cred = TempDir::new().unwrap();
    let store = CredentialStore::with_env(
        tmp_cred.path().to_path_buf(),
        true,
        false,
        BTreeMap::new(),
    );
    // Preferring keychain in isolated mode is rejected
    assert!(matches!(
        store.save_integration_credentials(SaveCredentialsInput {
            monid_api_key: Some(SecretFieldUpdate::Set("monid_test_12345678".into())),
            prefer_local_file: Some(false),
            ..Default::default()
        }),
        Err(CredentialError::IsolatedReadOnly)
    ));
    // Saving to local file succeeds and writes strict 0600 file in 0700 dir
    store
        .save_integration_credentials(SaveCredentialsInput {
            monid_api_key: Some(SecretFieldUpdate::Set("monid_test_12345678".into())),
            prefer_local_file: Some(true),
            ..Default::default()
        })
        .unwrap();
    let cred_path = store.local_file_path().unwrap();
    assert!(cred_path.is_file());

    #[cfg(unix)]
    {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let mode = std::fs::metadata(&cred_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "23bd9a4: credentials.json must be strictly 0600");

        // Any group/world permission bit (mode & 0o077 != 0) MUST be rejected on read
        for _ in 0..40 {
            let bad_bits = (rng.usize_range(1, 0o77)) as u32;
            let bad_mode = 0o600 | bad_bits;
            std::fs::set_permissions(&cred_path, std::fs::Permissions::from_mode(bad_mode))
                .unwrap();
            let err = store.save_integration_credentials(SaveCredentialsInput {
                tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_test_12345678".into())),
                prefer_local_file: Some(true),
                ..Default::default()
            });
            assert!(
                matches!(err, Err(CredentialError::InsecurePermissions(_))),
                "23bd9a4: insecure mode {bad_mode:04o} must be rejected, got {err:?}"
            );
        }
        std::fs::set_permissions(&cred_path, std::fs::Permissions::from_mode(0o600)).unwrap();

        // Symlinked credentials.json MUST be rejected
        let tmp_sym_cred = TempDir::new().unwrap();
        let target = tmp_sym_cred.path().join("outside.json");
        std::fs::write(&target, b"{}").unwrap();
        symlink(&target, tmp_sym_cred.path().join("credentials.json")).unwrap();
        let sym_store = CredentialStore::with_env(
            tmp_sym_cred.path().to_path_buf(),
            true,
            false,
            BTreeMap::new(),
        );
        assert!(matches!(
            sym_store.save_integration_credentials(SaveCredentialsInput {
                monid_api_key: Some(SecretFieldUpdate::Set("monid_test_12345678".into())),
                prefer_local_file: Some(true),
                ..Default::default()
            }),
            Err(CredentialError::SymlinkRejected(_))
        ));
    }

    // 4. a210fd8: CLI --root parser & isolated workspace root guard
    for bad in [
        vec!["inchwise", "--root"],
        vec!["inchwise", "--root", ""],
        vec!["inchwise", "--root", "   "],
        vec!["inchwise", "--root", "--other-flag"],
        vec!["inchwise", "--root="],
        vec!["inchwise", "--root=-bad"],
    ] {
        assert_eq!(
            parse_cli_args(bad.clone()),
            Err(CliParseError::MissingOrInvalidRoot),
            "bad CLI args {bad:?} must be rejected"
        );
    }

    let fake_home = TempDir::new().unwrap();
    let home_str = fake_home.path().to_string_lossy().into_owned();
    let env_all = EnvRoots {
        home_dir: Some(&home_str),
        appdata_dir: None,
        userprofile_dir: Some(&home_str),
        xdg_data_home: None,
    };

    // Filesystem root MUST be rejected
    #[cfg(unix)]
    assert!(validate_workspace_root(Path::new("/"), true, &env_all).is_err());
    #[cfg(windows)]
    assert!(validate_workspace_root(Path::new(r"C:\"), true, &env_all).is_err());

    // Ancestor (`$HOME`), exact protected dirs, case variants, symlinks, and nested children MUST ALL be rejected
    let support_dir = fake_home
        .path()
        .join("Library")
        .join("Application Support");
    let protected_dirs = if cfg!(target_os = "macos") {
        vec![
            support_dir.join("Inchwise"),
            support_dir.join("inchwise"),
            support_dir.join("MediaWorkbench"),
            support_dir.join("mediaworkbench"),
            fake_home.path().join(".dsh").join("media-desk"),
        ]
    } else if cfg!(target_os = "windows") {
        let roaming = fake_home.path().join("AppData").join("Roaming");
        vec![roaming.join("Inchwise"), roaming.join("MediaWorkbench")]
    } else {
        let local_share = fake_home.path().join(".local").join("share");
        vec![
            local_share.join("Inchwise"),
            local_share.join("MediaWorkbench"),
            fake_home.path().join(".dsh").join("media-desk"),
        ]
    };
    assert!(validate_workspace_root(fake_home.path(), true, &env_all).is_err());
    if cfg!(target_os = "macos") {
        assert!(validate_workspace_root(&support_dir, true, &env_all).is_err());
    }
    for p in &protected_dirs {
        assert!(
            validate_workspace_root(p, true, &env_all).is_err(),
            "a210fd8: protected dir {} must be rejected as isolated root",
            p.display()
        );
        assert!(
            validate_workspace_root(&p.join("nested").join("sub"), true, &env_all).is_err(),
            "a210fd8: descendant of protected dir {} must be rejected as isolated root",
            p.display()
        );
    }
    // Symlink pointing to a protected dir MUST also be rejected (even for non-existent child leaf)
    #[cfg(unix)]
    {
        std::fs::create_dir_all(&protected_dirs[0]).unwrap();
        let link_tmp = TempDir::new().unwrap();
        let sym = link_tmp.path().join("sneaky-link");
        std::os::unix::fs::symlink(&protected_dirs[0], &sym).unwrap();
        assert!(validate_workspace_root(&sym, true, &env_all).is_err());
        assert!(validate_workspace_root(&sym.join("uncreated-leaf"), true, &env_all).is_err());
    }
    // Disjoint sibling temp dir IS accepted
    let safe_iso = TempDir::new().unwrap();
    assert!(validate_workspace_root(safe_iso.path(), true, &env_all).is_ok());
}

// ============================================================================
// CE-25 & CE-26 PROPERTY: relative_date totality & short-secret redaction
// ============================================================================

#[test]
fn prop_ce25_ce26_relative_date_totality_and_short_secret_redaction() {
    let mut rng = Rng::new(0xCE25_CE26);
    let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();

    // CE-25: Extreme / overflowing relative date strings MUST NEVER panic
    let units = ["minutes ago", "hours ago", "days ago", "weeks ago", "months ago", "years ago", "分钟前", "小时前", "天前", "周前", "个月前", "年前"];
    for extreme in [
        "999999999999 years ago",
        "9223372036854775807 days ago",
        "18446744073709551615 hours ago",
        "999999999999999999 minutes ago",
        "100000000000000个月前",
        "999999999999年前",
    ] {
        assert!(
            relative_date(extreme, now).is_none(),
            "CE-25: out-of-range relative date '{extreme}' must return None without panicking"
        );
    }
    for _ in 0..200 {
        let n = rng.next_u64();
        let unit = rng.pick(&units);
        let raw = format!("{n} {unit}");
        let _ = relative_date(&raw, now); // Total: must never panic
    }
    assert_eq!(relative_date("3 days ago", now), Some(now - Duration::days(3)));
    assert_eq!(relative_date("2年前", now), Some(now - Duration::days(730)));

    // CE-26: Short secrets (1..=4 ASCII chars) MUST be redacted at word boundaries without
    // corrupting substrings inside longer identifiers.
    let alphabet = b"abcdefghijklmnopqrstuvwxyz0123456789";
    for _ in 0..150 {
        let len = rng.usize_range(2, 4);
        let mut sec = String::with_capacity(len);
        for _ in 0..len {
            sec.push(alphabet[rng.usize_range(0, alphabet.len() - 1)] as char);
        }
        let upper_sec = sec.to_ascii_uppercase();
        let msg = format!("bad {sec} and {upper_sec}! but keep prefix{sec}suffix intact");
        let redacted = redact_sensitive(&msg, &[&sec]);
        assert!(
            redacted.contains("bad [已省略] and [已省略]!"),
            "CE-26: short secret '{sec}' was not redacted: {redacted}"
        );
        assert!(
            redacted.contains(&format!("prefix{sec}suffix")),
            "CE-26: short secret '{sec}' corrupted word interior: {redacted}"
        );
    }
    assert_eq!(
        redact_sensitive("auth a-b failed", &["a-b"]),
        "auth [已省略] failed"
    );
}

// ============================================================================
// ITEM 6 CONCURRENCY PROPERTY: End-to-end restore_backup vs batch refresh & staged download
// ============================================================================

#[tokio::test]
async fn prop_item6_workspace_restore_epoch_and_barrier_serialization() {
    let e0 = workspace_restore_epoch();
    let e1 = bump_workspace_restore_epoch();
    let e2 = bump_workspace_restore_epoch();
    assert!(e1 > e0 && e2 > e1, "workspace_restore_epoch must strictly increase");

    // 1. Barrier serialization: exclusive write waits for all active readers to drop
    let barrier = workspace_refresh_barrier();
    let r1 = barrier.clone().read_owned().await;
    let r2 = barrier.clone().read_owned().await;
    assert!(barrier.try_write().is_err(), "write lock must block while readers hold barrier");
    drop(r1);
    assert!(barrier.try_write().is_err(), "write lock must still block while r2 holds barrier");
    drop(r2);
    let w = tokio::time::timeout(StdDuration::from_secs(5), barrier.clone().write_owned())
        .await
        .expect("write lock must succeed once active readers drop");
    drop(w);

    // 2. Real concurrent race: restore_backup vs multi-target refresh_benchmark_accounts_with_store
    struct PausingBenchmarkGateway {
        entered_first: Arc<Notify>,
        release_first: Arc<Notify>,
        calls: Arc<Mutex<Vec<String>>>,
    }
    impl DataGateway for PausingBenchmarkGateway {
        fn source(&self) -> GatewaySource {
            GatewaySource::Monid
        }
        fn search_users<'a>(
            &'a self,
            _: Platform,
            _: &'a str,
            _: Option<&'a WorksCursor>,
        ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn resolve_account<'a>(
            &'a self,
            _: Platform,
            _: &'a str,
        ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn fetch_account_profile<'a>(
            &'a self,
            _platform: Platform,
            account_id: &'a str,
            _: bool,
        ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
            let id = account_id.to_string();
            let entered = Arc::clone(&self.entered_first);
            let release = Arc::clone(&self.release_first);
            let calls = Arc::clone(&self.calls);
            Box::pin(async move {
                let first_call = {
                    let mut g = calls.lock().unwrap();
                    g.push(id.clone());
                    g.len() == 1
                };
                if first_call {
                    entered.notify_one();
                    release.notified().await;
                }
                Ok(GatewayProfile {
                    account_id: id,
                    name: Some("UpdatedBench".into()),
                    handle: None,
                    followers: Some(99_999),
                    avatar_url: None,
                    followers_hidden: false,
                    source: GatewaySource::Monid,
                })
            })
        }
        fn fetch_account_works<'a>(
            &'a self,
            _: Platform,
            _: &'a str,
            _: WorksOperation,
            _: Option<&'a WorksCursor>,
        ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
            Box::pin(async {
                Ok(WorksPage {
                    works: Vec::new(),
                    next_cursor: None,
                    author_name: None,
                    author_avatar_url: None,
                    source: GatewaySource::Monid,
                })
            })
        }
        fn fetch_work_detail<'a>(
            &'a self,
            _: Platform,
            _: &'a str,
        ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
            Box::pin(async { Err(GatewayError::Message("unused".into())) })
        }
        fn check_connectivity_and_balance(
            &self,
        ) -> BoxFuture<'_, Result<ConnectivityStatus, GatewayError>> {
            Box::pin(async { Err(GatewayError::Message("unused".into())) })
        }
    }

    let tmp_bench = TempDir::new().unwrap();
    let now = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();
    let mut store = WorkspaceStore::open(tmp_bench.path(), true).unwrap();
    let b1 = store
        .add_benchmark_account("B站", "mid_1", "对标一", None, now)
        .unwrap();
    let b2 = store
        .add_benchmark_account("B站", "mid_2", "对标二", None, now)
        .unwrap();
    let backup_path = store.create_backup().unwrap();
    let backup_name = backup_path.file_name().unwrap().to_string_lossy().into_owned();
    let managed = Arc::new(ManagedWorkspaceStore {
        store: Mutex::new(Some(store)),
        startup_error: None,
    });
    let image_cache = Arc::new(RemoteImageCache::new(tmp_bench.path()));

    let entered_first = Arc::new(Notify::new());
    let release_first = Arc::new(Notify::new());
    let bench_calls = Arc::new(Mutex::new(Vec::new()));
    let gw = Arc::new(PausingBenchmarkGateway {
        entered_first: Arc::clone(&entered_first),
        release_first: Arc::clone(&release_first),
        calls: Arc::clone(&bench_calls),
    });
    let router = Arc::new(GatewayRouter::new(DataSourcePreference::Monid, Some(gw), None));

    let managed_bg = Arc::clone(&managed);
    let router_bg = Arc::clone(&router);
    let cache_bg = Arc::clone(&image_cache);
    let refresh_task = tokio::spawn(async move {
        refresh_benchmark_accounts_with_store(
            &managed_bg,
            &router_bg,
            &cache_bg,
            None,
            true,
            |_, _, _| {},
        )
        .await
    });

    entered_first.notified().await;
    // Start restore_backup while target 1 is awaiting network I/O. The read lock is
    // deliberately not held during the await, so restore can proceed immediately.
    let managed_restore = Arc::clone(&managed);
    let backup_clone = backup_name.clone();
    let restore_started = Arc::new(Notify::new());
    let restore_started_bg = Arc::clone(&restore_started);
    let restore_task = tokio::spawn(async move {
        restore_started_bg.notify_one();
        let _w = workspace_refresh_barrier().write_owned().await;
        managed_restore
            .with_store_mut(|s| {
                restore_backup_inner(s, &backup_clone)?;
                bump_workspace_restore_epoch();
                Ok(())
            })
            .unwrap();
    });

    restore_started.notified().await;
    tokio::time::timeout(StdDuration::from_secs(5), async {
        while !restore_task.is_finished() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("restore_backup must not wait for in-flight network I/O");

    // Restore bumps the epoch before the in-flight target resumes, so its stale commit aborts.
    release_first.notify_one();
    restore_task.await.unwrap();
    let refresh_res = refresh_task.await.unwrap();
    assert!(
        refresh_res.is_err(),
        "stale multi-target benchmark refresh must abort after restore_backup, got {refresh_res:?}"
    );
    assert_eq!(
        *bench_calls.lock().unwrap(),
        vec!["mid_1".to_string()],
        "target 2 (mid_2) must never be fetched after restore_backup"
    );
    // Restored workspace must still have clean pre-refresh benchmark snapshots (0 snapshots for b1/b2)
    managed
        .with_store(|s| {
            let snaps = s.state().benchmark_snapshots();
            assert!(snaps.get(&b1.id).is_none_or(|v| v.is_empty()));
            assert!(snaps.get(&b2.id).is_none_or(|v| v.is_empty()));
            Ok(())
        })
        .unwrap();

    // 3. Real concurrent race: restore_backup vs download_benchmark_video_with_store
    //    Proves ZERO clobbered restored video files on disk AND ZERO orphaned staging files!
    let tmp_dl = TempDir::new().unwrap();
    let mut dl_store = WorkspaceStore::open(tmp_dl.path(), true).unwrap();
    let vid = dl_store
        .add_benchmark_video(
            "抖音",
            "https://www.douyin.com/video/7399123456789012345",
            Some("7399123456789012345"),
            "作者",
            "原视频",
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
    let videos_dir = tmp_dl.path().join("benchmarks").join("videos");
    std::fs::create_dir_all(&videos_dir).unwrap();
    let sentinel_path = videos_dir.join(format!("{}.mp4", vid.id));
    let sentinel_bytes = b"RESTORED_GOOD_VIDEO_SENTINEL_BYTES_0001".to_vec();
    std::fs::write(&sentinel_path, &sentinel_bytes).unwrap();
    let dl_backup = dl_store.create_backup().unwrap();
    let dl_backup_name = dl_backup.file_name().unwrap().to_string_lossy().into_owned();
    let dl_managed = Arc::new(ManagedWorkspaceStore {
        store: Mutex::new(Some(dl_store)),
        startup_error: None,
    });

    // Local TCP server pausing mid-download so restore_backup runs while download is in-flight
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let http_entered = Arc::new(Notify::new());
    let http_release = Arc::new(Notify::new());
    let http_entered_bg = Arc::clone(&http_entered);
    let http_release_bg = Arc::clone(&http_release);
    let server_task = tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if let Ok((mut sock, _)) = listener.accept().await {
            let mut req_buf = [0u8; 1024];
            let _ = sock.read(&mut req_buf).await;
            http_entered_bg.notify_one();
            http_release_bg.notified().await;
            let body = b"\x00\x00\x00\x18ftypmp42STALE_DOWNLOAD_BYTES_SHOULD_NOT_OVERWRITE";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.write_all(body).await;
            let _ = sock.shutdown().await;
        }
    });

    struct StaticDetailGateway(GatewayWorkDetail);
    impl DataGateway for StaticDetailGateway {
        fn source(&self) -> GatewaySource {
            GatewaySource::Monid
        }
        fn search_users<'a>(&'a self, _: Platform, _: &'a str, _: Option<&'a WorksCursor>) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn resolve_account<'a>(&'a self, _: Platform, _: &'a str) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn fetch_account_profile<'a>(&'a self, _: Platform, _: &'a str, _: bool) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
            Box::pin(async { Err(GatewayError::Message("unused".into())) })
        }
        fn fetch_account_works<'a>(&'a self, _: Platform, _: &'a str, _: WorksOperation, _: Option<&'a WorksCursor>) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
            Box::pin(async { Err(GatewayError::Message("unused".into())) })
        }
        fn fetch_work_detail<'a>(&'a self, _: Platform, _: &'a str) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
            let d = self.0.clone();
            Box::pin(async move { Ok(d) })
        }
        fn check_connectivity_and_balance(&self) -> BoxFuture<'_, Result<ConnectivityStatus, GatewayError>> {
            Box::pin(async { Err(GatewayError::Message("unused".into())) })
        }
    }

    let detail = GatewayWorkDetail {
        platform: Platform::Douyin,
        source_url: vid.source_url.clone(),
        title: "Stale Downloaded Title".into(),
        author: Some("Stale".into()),
        author_id: None,
        author_handle: None,
        author_avatar_url: None,
        description: None,
        published_at: None,
        cover_url: None,
        no_watermark_video_url: Some("https://cdn1.douyincdn.com/stale-video.mp4".into()),
        video_stream_urls: vec!["https://cdn1.douyincdn.com/stale-video.mp4".into()],
        metrics: WorkDetailMetrics::default(),
        source: GatewaySource::Monid,
    };
    let dl_router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(StaticDetailGateway(detail))),
        None,
    ));
    let mut host_addrs = HashMap::new();
    host_addrs.insert("cdn1.douyincdn.com".into(), vec![addr]);
    let downloader = Arc::new(BenchmarkDownloader::with_test_config(
        Some(dl_router),
        TestDownloaderConfig {
            host_addrs,
            allow_http_for_overridden_hosts: true,
            allow_loopback_for_test: true,
            ..Default::default()
        },
    ));
    let active_downloads = ManagedActiveDownloads::default();
    let dl_managed_bg = Arc::clone(&dl_managed);
    let downloader_bg = Arc::clone(&downloader);
    let tokens_bg = Arc::clone(&active_downloads.tokens);
    let vid_id = vid.id.clone();
    let dl_task = tokio::spawn(async move {
        download_benchmark_video_with_store(
            &dl_managed_bg,
            &downloader_bg,
            &tokens_bg,
            vid_id,
            |_| {},
            |_, _| {},
        )
        .await
    });

    // Wait until HTTP download is actively in-flight
    http_entered.notified().await;
    // Restore backup WITHOUT cancelling the token first (worst-case race window where
    // download completes after restore before cancel arrives!)
    {
        let _w = workspace_refresh_barrier().write_owned().await;
        dl_managed
            .with_store_mut(|s| {
                restore_backup_inner(s, &dl_backup_name)?;
                bump_workspace_restore_epoch();
                Ok(())
            })
            .unwrap();
    }
    // Release HTTP server so download finishes and attempts commit
    http_release.notify_one();
    let dl_res = dl_task.await.unwrap();
    server_task.await.unwrap();

    assert!(
        dl_res.is_err(),
        "download finishing after restore_backup MUST abort commit, got {dl_res:?}"
    );
    // Sentinel restored video file on disk MUST NOT be clobbered!
    assert_eq!(
        std::fs::read(&sentinel_path).unwrap(),
        sentinel_bytes,
        "staged download aborted by restore_backup clobbered restored video file on disk!"
    );
    // ZERO leftover .staging-* dirs or orphan files in benchmarks/videos!
    let leftover: Vec<String> = std::fs::read_dir(&videos_dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        leftover,
        vec![format!("{}.mp4", vid.id)],
        "aborted download leaked staging or orphan files: {leftover:?}"
    );
    // Restored state.json must still have Pending state (not overwritten to Ready)
    dl_managed
        .with_store(|s| {
            let v = s
                .state()
                .benchmark_videos()
                .into_iter()
                .find(|x| x.id == vid.id)
                .unwrap();
            assert_eq!(v.download_state, BenchmarkVideoDownloadState::Pending);
            assert!(v.local_video_filename.is_none());
            Ok(())
        })
        .unwrap();

    // 4. Verify restore_backup state-cleanup helpers cancel active tasks & clear stale undo
    let dl_mgr = ManagedActiveDownloads::default();
    let tr_mgr = ManagedActiveTranscriptions::default();
    let tok_d = DownloadCancelToken::new();
    let tok_t = DownloadCancelToken::new();
    dl_mgr.tokens.lock().unwrap().insert("v1".into(), tok_d.clone());
    tr_mgr.tokens.lock().unwrap().insert("v1".into(), tok_t.clone());
    dl_mgr.cancel_all();
    tr_mgr.cancel_all();
    assert!(tok_d.is_cancelled());
    assert!(tok_t.is_cancelled());
    let undo_mgr = ManagedAccountUndo::default();
    undo_mgr.clear();
    assert!(undo_mgr.last_deleted.lock().unwrap().is_none());
}

#[test]
fn record_snapshot_replace_cross_date_is_atomic() {
    let tmp = TempDir::new().unwrap();
    let mut store = WorkspaceStore::open(tmp.path(), true).unwrap();
    let now = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();
    let account = store
        .create_account("品牌", "B站", "账号", None, None, None)
        .unwrap();

    let old = store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: account.id.clone(),
                date: "2026-11-30".into(),
                followers: 100,
                views: None,
                likes: None,
                works: None,
                source: "manual".into(),
                captured_at: None,
                status_override: Some(AccountSnapshotStatus::Active),
                submitted_by: None,
                submitted_at: None,
                replace_snapshot_id: None,
            },
            now,
        )
        .unwrap()
        .snapshot
        .unwrap();

    let before_invalid_revision = store.snapshot().revision;
    let invalid = store.record_account_snapshot(
        RecordSnapshotParams {
            account_id: account.id.clone(),
            date: "not-a-date".into(),
            followers: 200,
            views: None,
            likes: None,
            works: None,
            source: "manual".into(),
            captured_at: None,
            status_override: Some(AccountSnapshotStatus::Active),
            submitted_by: None,
            submitted_at: None,
            replace_snapshot_id: Some(old.id.clone()),
        },
        now,
    );
    assert!(invalid.is_err());
    assert_eq!(store.snapshot().revision, before_invalid_revision);
    assert!(store.state().account_snapshots().iter().any(|s| s.id == old.id));

    let before_replace = store.snapshot().revision;
    let replacement = store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: account.id,
                date: "2026-12-01".into(),
                followers: 200,
                views: None,
                likes: None,
                works: None,
                source: "manual".into(),
                captured_at: None,
                status_override: Some(AccountSnapshotStatus::Active),
                submitted_by: None,
                submitted_at: None,
                replace_snapshot_id: Some(old.id.clone()),
            },
            now,
        )
        .unwrap();
    let new_id = replacement.snapshot.unwrap().id;
    assert_eq!(store.snapshot().revision, before_replace + 1);
    let snapshots = store.state().account_snapshots();
    assert!(snapshots.iter().any(|s| s.id == new_id && s.date == "2026-12-01"));
    assert!(!snapshots.iter().any(|s| s.id == old.id));
}
