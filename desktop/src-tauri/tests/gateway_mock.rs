use chrono::{Local, TimeZone, Utc};
use inchwise_desktop_lib::credentials::{
    CredentialStore, CredentialStoreOptions, DataSourcePreference, SecretString,
};
use inchwise_desktop_lib::gateway::budget::{
    is_known_tikhub_path, BudgetLedger, KNOWN_TIKHUB_PATHS, MONTHLY_REQUEST_LIMIT,
};
use inchwise_desktop_lib::gateway::cdn::{
    append_wechat_token, extract_video_stream_urls, is_allowed_cdn_host,
    is_likely_wechat_video_stream_url, normalize_remote_media_url, referer_for_cdn_host,
    stream_request_headers, ALLOWED_IMAGE_CDN_DOMAINS, TIKTOK_CDN_DOMAINS,
};
use inchwise_desktop_lib::gateway::lookup::ranked_exact_first;
use inchwise_desktop_lib::gateway::monid::{unwrap_monid_payload, MonidGateway, MonidRunInput};
use inchwise_desktop_lib::gateway::paging::{
    fetch_works_list, fetch_youtube_works_with_shorts_and_rss, FOLLOWER_WORKS_KEPT,
    WORKS_PAGE_LIMIT,
};
use inchwise_desktop_lib::gateway::parser::{
    is_wechat_finder_username, parse_account_candidates, parse_followers, parse_works,
    preserve_large_json_integers, redact_sensitive,
};
use inchwise_desktop_lib::gateway::tikhub::TikHubGateway;
use inchwise_desktop_lib::gateway::youtube_rss::{
    is_youtube_channel_id, merge_youtube_works, parse_youtube_rss_works, YouTubeRss,
};
use inchwise_desktop_lib::gateway::{
    BoxFuture, ConnectivityStatus, DataGateway, GatewayCandidate, GatewayError, GatewayProfile,
    GatewayRouter, GatewaySource, GatewayWork, GatewayWorkDetail, Platform, WorksOperation,
    WorksPage,
};
use inchwise_desktop_lib::media::RemoteImageCache;
use inchwise_desktop_lib::state::{WorksListState, WorkspaceStore};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Notify;

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("gateway")
        .join(name)
}

fn read_fixture(name: &str) -> String {
    std::fs::read_to_string(fixture_path(name))
        .unwrap_or_else(|e| panic!("failed to read fixture {name}: {e}"))
}

fn read_fixture_json(name: &str) -> Value {
    serde_json::from_str(&read_fixture(name))
        .unwrap_or_else(|e| panic!("failed to parse JSON fixture {name}: {e}"))
}

#[derive(Debug, Clone)]
struct RecordedRequest {
    method: String,
    path: String,
    query: String,
    headers: HashMap<String, String>,
    body: String,
}

#[derive(Debug, Clone)]
struct MockReply {
    status: u16,
    content_type: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    delay: Duration,
}

impl MockReply {
    fn json(status: u16, val: &Value) -> Self {
        Self {
            status,
            content_type: "application/json".to_string(),
            headers: Vec::new(),
            body: serde_json::to_vec(val).unwrap(),
            delay: Duration::ZERO,
        }
    }

    fn json_str(status: u16, raw: &str) -> Self {
        Self {
            status,
            content_type: "application/json".to_string(),
            headers: Vec::new(),
            body: raw.as_bytes().to_vec(),
            delay: Duration::ZERO,
        }
    }

    fn bytes(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        Self {
            status,
            content_type: content_type.to_string(),
            headers: Vec::new(),
            body,
            delay: Duration::ZERO,
        }
    }
}

struct MockServer {
    base_url: String,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    handle: tokio::task::JoinHandle<()>,
}

impl Drop for MockServer {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn start_mock_server<F>(handler: F) -> MockServer
where
    F: Fn(&RecordedRequest, usize) -> MockReply + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let requests = Arc::new(Mutex::new(Vec::<RecordedRequest>::new()));
    let req_store = Arc::clone(&requests);
    let handler = Arc::new(handler);
    let counter = Arc::new(AtomicUsize::new(0));

    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let req_store = Arc::clone(&req_store);
            let handler = Arc::clone(&handler);
            let counter = Arc::clone(&counter);
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let header_end;
                loop {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = pos + 4;
                        break;
                    }
                    if buf.len() > 262_144 {
                        return;
                    }
                }
                let head_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                let mut lines = head_str.split("\r\n");
                let req_line = lines.next().unwrap_or("");
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("GET").to_string();
                let target = parts.next().unwrap_or("/");
                let (path, query) = match target.split_once('?') {
                    Some((p, q)) => (p.to_string(), q.to_string()),
                    None => (target.to_string(), String::new()),
                };

                let mut headers = HashMap::new();
                let mut content_len = 0usize;
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        let kl = k.trim().to_ascii_lowercase();
                        let vt = v.trim().to_string();
                        if kl == "content-length" {
                            content_len = vt.parse().unwrap_or(0);
                        }
                        headers.insert(kl, vt);
                    }
                }

                while buf.len() < header_end + content_len {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let body = if content_len > 0 && buf.len() >= header_end + content_len {
                    String::from_utf8_lossy(&buf[header_end..header_end + content_len]).to_string()
                } else {
                    String::new()
                };

                let rec = RecordedRequest {
                    method,
                    path,
                    query,
                    headers,
                    body,
                };
                let idx = counter.fetch_add(1, Ordering::SeqCst);
                req_store.lock().unwrap().push(rec.clone());
                let reply = handler(&rec, idx);
                if !reply.delay.is_zero() {
                    tokio::time::sleep(reply.delay).await;
                }

                let reason = match reply.status {
                    200 => "OK",
                    202 => "Accepted",
                    302 => "Found",
                    401 => "Unauthorized",
                    402 => "Payment Required",
                    403 => "Forbidden",
                    404 => "Not Found",
                    410 => "Gone",
                    422 => "Unprocessable Entity",
                    429 => "Too Many Requests",
                    500 => "Internal Server Error",
                    _ => "Status",
                };
                let mut resp_head = format!(
                    "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    reply.status,
                    reason,
                    reply.content_type,
                    reply.body.len()
                );
                for (k, v) in &reply.headers {
                    resp_head.push_str(&format!("{k}: {v}\r\n"));
                }
                resp_head.push_str("\r\n");
                let _ = stream.write_all(resp_head.as_bytes()).await;
                let _ = stream.write_all(&reply.body).await;
                let _ = stream.flush().await;
            });
        }
    });

    MockServer {
        base_url: format!("http://{addr}"),
        requests,
        handle,
    }
}

struct TempDirGuard(PathBuf);
impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "inchwise_gw_test_{}_{}_{}",
            tag,
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct FailingWorksGateway {
    followers: Option<i64>,
    followers_hidden: bool,
    profile_started: Option<Arc<Notify>>,
    profile_release: Option<Arc<Notify>>,
}

impl DataGateway for FailingWorksGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }

    fn search_users<'a>(
        &'a self,
        _platform: Platform,
        _keyword: &'a str,
        _cursor: Option<&'a inchwise_desktop_lib::gateway::WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }

    fn resolve_account<'a>(
        &'a self,
        _platform: Platform,
        _input: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("unused".into())) })
    }

    fn fetch_account_profile<'a>(
        &'a self,
        _platform: Platform,
        account_id: &'a str,
        _include_avatar_backfill: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        let account_id = account_id.to_string();
        let followers = self.followers;
        let profile_started = self.profile_started.clone();
        let profile_release = self.profile_release.clone();
        Box::pin(async move {
            if let Some(started) = profile_started {
                started.notify_one();
            }
            if let Some(release) = profile_release {
                release.notified().await;
            }
            Ok(GatewayProfile {
                account_id,
                name: Some("测试账号".into()),
                handle: None,
                avatar_url: None,
                followers,
                followers_hidden: self.followers_hidden,
                source: GatewaySource::Monid,
            })
        })
    }

    fn fetch_account_works<'a>(
        &'a self,
        _platform: Platform,
        _account_id: &'a str,
        _operation: WorksOperation,
        _cursor: Option<&'a inchwise_desktop_lib::gateway::WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        Box::pin(async { Err(GatewayError::Message("作品列表拉取失败".into())) })
    }

    fn fetch_work_detail<'a>(
        &'a self,
        _platform: Platform,
        _share_url_or_id: &'a str,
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
async fn refresh_keeps_follower_snapshot_when_works_fail_but_rejects_missing_followers() {
    use inchwise_desktop_lib::commands::gateway::{refresh_account_data_with_store, RefreshMode};

    let tmp = TempDirGuard::new("refresh_decoupled");
    let mut store = WorkspaceStore::open(&tmp.0, true).unwrap();
    let account = store
        .create_account("品牌", "抖音", "测试账号", None, None, Some("dy-id"))
        .unwrap();
    let account_id = account.id.clone();
    let store_mutex = Mutex::new(Some(store));
    let router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(FailingWorksGateway {
            followers: Some(1234),
            followers_hidden: false,
            profile_started: None,
            profile_release: None,
        })),
        None,
    );
    let image_cache = RemoteImageCache::new(&tmp.0);
    let result = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &account_id,
        RefreshMode::ForceWithWorks,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert_eq!(result.followers, Some(1234));
    assert!(!result.works_fetched);
    assert!(result
        .warning
        .as_deref()
        .unwrap()
        .contains("粉丝数已更新，但作品列表拉取失败（下次刷新将自动重试）"));
    {
        let guard = store_mutex.lock().unwrap();
        let state = guard.as_ref().unwrap().state();
        assert!(!state.works_fetched_days().contains_key(&account_id));
        assert!(state
            .account_snapshots()
            .iter()
            .any(|snapshot| snapshot.account_id == account_id && snapshot.followers == 1234));
    }

    let tmp_none = TempDirGuard::new("refresh_decoupled_none");
    let mut store_none = WorkspaceStore::open(&tmp_none.0, true).unwrap();
    let account_none = store_none
        .create_account("品牌", "抖音", "无粉丝账号", None, None, Some("dy-id"))
        .unwrap();
    let store_none_mutex = Mutex::new(Some(store_none));
    let router_none = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(FailingWorksGateway {
            followers: None,
            followers_hidden: false,
            profile_started: None,
            profile_release: None,
        })),
        None,
    );
    let error = refresh_account_data_with_store(
        &store_none_mutex,
        None,
        &router_none,
        &RemoteImageCache::new(&tmp_none.0),
        &account_none.id,
        RefreshMode::ForceWithWorks,
        |_, _, _, _| {},
    )
    .await
    .unwrap_err();
    assert!(error.contains("作品列表拉取失败"));
}

#[tokio::test]
async fn hidden_followers_skip_works_warning_says_no_new_snapshot() {
    use inchwise_desktop_lib::commands::gateway::{refresh_account_data_with_store, RefreshMode};

    let tmp = TempDirGuard::new("refresh_hidden_skip");
    let mut store = WorkspaceStore::open(&tmp.0, true).unwrap();
    let account = store
        .create_account("品牌", "视频号", "隐藏粉丝账号", None, None, Some("wx-id"))
        .unwrap();
    let account_id = account.id.clone();
    let today = Local::now().format("%Y-%m-%d").to_string();
    store.state_mut().set_works_fetched_day(&account_id, &today);
    let store_mutex = Mutex::new(Some(store));
    let router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(FailingWorksGateway {
            followers: None,
            followers_hidden: true,
            profile_started: None,
            profile_release: None,
        })),
        None,
    );
    let smart = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &RemoteImageCache::new(&tmp.0),
        &account_id,
        RefreshMode::Smart,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(smart.followers.is_none());
    assert!(smart.skipped_works_today);
    assert!(smart
        .warning
        .as_deref()
        .is_some_and(|warning| warning.contains("今日作品已同步")
            && warning.contains("未新增粉丝快照")
            && !warning.contains("仅刷新粉丝快照")));
    assert!(store_mutex
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .state()
        .account_snapshots()
        .iter()
        .all(|snapshot| snapshot.account_id != account_id));

    let followers_only = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &RemoteImageCache::new(&tmp.0),
        &account_id,
        RefreshMode::FollowersOnly,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(followers_only.followers.is_none());
    assert!(!followers_only.skipped_works_today);
    assert!(followers_only
        .warning
        .as_deref()
        .is_some_and(
            |warning| warning.contains("未新增粉丝快照") && !warning.contains("仅刷新粉丝快照")
        ));
}

#[tokio::test]
async fn refresh_does_not_commit_after_account_is_deleted_in_flight() {
    use inchwise_desktop_lib::commands::gateway::{refresh_account_data_with_store, RefreshMode};

    let tmp = TempDirGuard::new("refresh_deleted_in_flight");
    let mut store = WorkspaceStore::open(&tmp.0, true).unwrap();
    let account = store
        .create_account("品牌", "抖音", "待删除账号", None, None, Some("dy-id"))
        .unwrap();
    let account_id = account.id.clone();
    let store_mutex = Arc::new(Mutex::new(Some(store)));
    let profile_started = Arc::new(Notify::new());
    let profile_release = Arc::new(Notify::new());
    let router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(FailingWorksGateway {
            followers: Some(4321),
            followers_hidden: false,
            profile_started: Some(Arc::clone(&profile_started)),
            profile_release: Some(Arc::clone(&profile_release)),
        })),
        None,
    ));
    let image_cache = Arc::new(RemoteImageCache::new(&tmp.0));
    let task_store = Arc::clone(&store_mutex);
    let task_router = Arc::clone(&router);
    let task_cache = Arc::clone(&image_cache);
    let task_account_id = account_id.clone();
    let refresh = tokio::spawn(async move {
        refresh_account_data_with_store(
            &task_store,
            None,
            &task_router,
            &task_cache,
            &task_account_id,
            RefreshMode::FollowersOnly,
            |_, _, _, _| {},
        )
        .await
    });

    profile_started.notified().await;
    {
        let mut guard = store_mutex.lock().unwrap();
        guard
            .as_mut()
            .unwrap()
            .delete_account_for_undo(&account_id)
            .unwrap();
    }
    profile_release.notify_one();

    let error = refresh.await.unwrap().unwrap_err();
    assert!(error.contains("账号已删除"), "unexpected error: {error}");
    let guard = store_mutex.lock().unwrap();
    let state = guard.as_ref().unwrap().state();
    assert!(state.find_account(&account_id).is_none());
    assert!(state
        .account_snapshots()
        .iter()
        .all(|snapshot| snapshot.account_id != account_id));
    assert!(state.follower_works(&account_id).is_empty());
    assert!(!state.works_fetched_days().contains_key(&account_id));
    assert!(!state.follower_attempt_days().contains_key(&account_id));
}

#[tokio::test]
async fn refresh_does_not_commit_after_account_is_rebound_in_flight() {
    use inchwise_desktop_lib::commands::gateway::{refresh_account_data_with_store, RefreshMode};

    let tmp = TempDirGuard::new("refresh_rebound_in_flight");
    let mut store = WorkspaceStore::open(&tmp.0, true).unwrap();
    let account = store
        .create_account("品牌", "抖音", "改绑账号", None, None, Some("old-id"))
        .unwrap();
    let account_id = account.id.clone();
    let store_mutex = Arc::new(Mutex::new(Some(store)));
    let profile_started = Arc::new(Notify::new());
    let profile_release = Arc::new(Notify::new());
    let router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(FailingWorksGateway {
            followers: Some(9876),
            followers_hidden: false,
            profile_started: Some(Arc::clone(&profile_started)),
            profile_release: Some(Arc::clone(&profile_release)),
        })),
        None,
    ));
    let image_cache = Arc::new(RemoteImageCache::new(&tmp.0));
    let task_store = Arc::clone(&store_mutex);
    let task_router = Arc::clone(&router);
    let task_cache = Arc::clone(&image_cache);
    let task_account_id = account_id.clone();
    let refresh = tokio::spawn(async move {
        refresh_account_data_with_store(
            &task_store,
            None,
            &task_router,
            &task_cache,
            &task_account_id,
            RefreshMode::FollowersOnly,
            |_, _, _, _| {},
        )
        .await
    });

    profile_started.notified().await;
    {
        let mut guard = store_mutex.lock().unwrap();
        guard
            .as_mut()
            .unwrap()
            .bind_account(&account_id, "小红书", "new-id", None, None)
            .unwrap();
    }
    profile_release.notify_one();

    let error = refresh.await.unwrap().unwrap_err();
    assert!(error.contains("平台已变更"), "unexpected error: {error}");
    let guard = store_mutex.lock().unwrap();
    let state = guard.as_ref().unwrap().state();
    assert!(state
        .account_snapshots()
        .iter()
        .all(|snapshot| snapshot.account_id != account_id));
    assert!(state.follower_works(&account_id).is_empty());
    assert!(!state.works_fetched_days().contains_key(&account_id));
    assert!(!state.follower_attempt_days().contains_key(&account_id));
    let bindings = state.platform_bindings();
    let binding = bindings.get(&account_id).unwrap();
    assert_eq!(binding.id, "new-id");
    assert_eq!(binding.platform, "小红书");
}

#[tokio::test]
async fn tikhub_all_32_business_routes_plus_diagnostics_and_query_encoding() {
    let platforms = read_fixture_json("tikhub_platforms.json");
    let platforms_clone = platforms.clone();
    let expected_key = "tikhub_mock_test_key_001";

    let server = start_mock_server(move |req, _idx| {
        if req.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {expected_key}"))
        {
            return MockReply::json(401, &json!({"code": 401, "message": "unauthorized"}));
        }

        if req.path == "/api/v1/tikhub/user/get_user_info" {
            return MockReply::json(200, &platforms_clone["userInfo"]);
        }

        let routes = &platforms_clone["routes"];
        match req.path.as_str() {
            "/api/v1/bilibili/web/fetch_user_post_videos" => {
                if req.query.contains("pn=2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/xiaohongshu/app_v2/get_user_posted_notes" => {
                if req.query.contains("cursor=xhs_cursor_2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/douyin/app/v3/fetch_user_post_videos" => {
                if req.query.contains("max_cursor=1763900000000") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/douyin/web/handler_user_profile_v2" => {
                if req.query.contains("missing_user") {
                    MockReply::json(200, &routes[&req.path]["notFound"])
                } else {
                    MockReply::json(200, &routes[&req.path]["found"])
                }
            }
            "/api/v1/wechat_channels/v2/fetch_user_profile" => {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
                if body.get("username").and_then(|v| v.as_str())
                    == Some("v2_zero_placeholder@finder")
                {
                    MockReply::json(200, &routes[&req.path]["zeroPlaceholder"])
                } else {
                    MockReply::json(200, &routes[&req.path]["valid"])
                }
            }
            "/api/v1/wechat_channels/v2/fetch_user_videos" => {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
                if body.get("last_buffer").and_then(|v| v.as_str()) == Some("mock_wx_buffer_2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/youtube/web_v2/get_channel_videos" => {
                if req.query.contains("continuation_token=yt_cont_page2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/youtube/web/get_channel_short_videos" => {
                MockReply::json(200, &routes[&req.path]["page1"])
            }
            "/api/v1/tiktok/web/fetch_user_profile" => {
                if req.query.contains("missing_user") {
                    MockReply::json(200, &routes[&req.path]["notFound10202"])
                } else {
                    MockReply::json(200, &routes[&req.path]["found"])
                }
            }
            "/api/v1/tiktok/app/v3/fetch_user_post_videos" => {
                if req.query.contains("max_cursor=1763900000000") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            _ => {
                if let Some(val) = routes.get(&req.path) {
                    MockReply::json(200, val)
                } else {
                    MockReply::json(404, &json!({"code": 404}))
                }
            }
        }
    })
    .await;

    assert_eq!(KNOWN_TIKHUB_PATHS.len(), 33);
    let tmp = TempDirGuard::new("tikhub_33");
    let ledger = Arc::new(BudgetLedger::new(tmp.0.join("budget")));
    let gw = TikHubGateway::with_base_url(
        SecretString::new(expected_key.to_string()),
        &server.base_url,
        Some(Arc::clone(&ledger)),
    )
    .unwrap();

    // 1. Connectivity & balance + quota read
    let conn = gw.check_connectivity_and_balance().await.unwrap();
    assert!(conn.ok);
    assert_eq!(conn.balance_usd, Some(25.4));
    assert_eq!(conn.free_credit_usd, Some(1.0));
    assert_eq!(conn.monthly_quota_used, Some(1));
    assert_eq!(conn.monthly_quota_limit, Some(MONTHLY_REQUEST_LIMIT));

    // 2. Bilibili: search, profile + avatar backfill, works p1+p2, work detail, UID resolve
    let bili_search = gw
        .search_users(Platform::Bilibili, "墨点", None)
        .await
        .unwrap();
    assert_eq!(bili_search[0].id, "10000001");
    assert_eq!(
        bili_search[0].avatar_url.as_deref(),
        Some("https://i0.hdslb.com/bfs/face/mock_bili_avatar.jpg")
    );
    let bili_prof = gw
        .fetch_account_profile(Platform::Bilibili, "10000001", true)
        .await
        .unwrap();
    assert_eq!(bili_prof.followers, Some(12450));
    assert_eq!(
        bili_prof.avatar_url.as_deref(),
        Some("https://i0.hdslb.com/bfs/face/mock_bili_avatar.jpg")
    );
    let bili_p1 = gw
        .fetch_account_works(Platform::Bilibili, "10000001", WorksOperation::Videos, None)
        .await
        .unwrap();
    assert!(bili_p1.next_cursor.is_some());
    let bili_p2 = gw
        .fetch_account_works(
            Platform::Bilibili,
            "10000001",
            WorksOperation::Videos,
            bili_p1.next_cursor.as_ref(),
        )
        .await
        .unwrap();
    assert_ne!(bili_p1.works[0].id, bili_p2.works[0].id);
    let bili_det = gw
        .fetch_work_detail(
            Platform::Bilibili,
            "https://www.bilibili.com/video/BV1mock000001",
        )
        .await
        .unwrap();
    assert_eq!(bili_det.metrics.coins, Some(140));
    assert_eq!(bili_det.metrics.danmaku, Some(45));

    // 3. Xiaohongshu: search, profile, works, detail + `+` -> `%2B` query encoding check
    let _ = gw
        .search_users(Platform::Xiaohongshu, "测试", None)
        .await
        .unwrap();
    let xhs_prof = gw
        .fetch_account_profile(Platform::Xiaohongshu, "640000000000000001000001", false)
        .await
        .unwrap();
    assert_eq!(xhs_prof.followers, Some(6800));
    let xhs_p1 = gw
        .fetch_account_works(
            Platform::Xiaohongshu,
            "640000000000000001000001",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    let xhs_p2 = gw
        .fetch_account_works(
            Platform::Xiaohongshu,
            "640000000000000001000001",
            WorksOperation::Videos,
            xhs_p1.next_cursor.as_ref(),
        )
        .await
        .unwrap();
    assert_ne!(xhs_p1.works[0].id, xhs_p2.works[0].id);
    let xhs_det = gw
        .fetch_work_detail(
            Platform::Xiaohongshu,
            "https://www.xiaohongshu.com/explore/670000000000000001000001?xsec_token=ab+cd",
        )
        .await
        .unwrap();
    assert_eq!(
        xhs_det.no_watermark_video_url.as_deref(),
        Some("https://sns-video-bd.xhscdn.com/stream/mock_h264.mp4")
    );

    // 4. Douyin: search v2, missing unique_id (10202) fallback to search v2, v.douyin.com resolve, profile, works, detail
    let _ = gw
        .search_users(Platform::Douyin, "测试", None)
        .await
        .unwrap();
    let dy_missing_fb = gw
        .resolve_account(Platform::Douyin, "missing_user")
        .await
        .unwrap();
    assert_eq!(dy_missing_fb[0].id, "MS4wLjABAAAAmockDouyinSecUid0001");
    let dy_short = gw
        .resolve_account(Platform::Douyin, "https://v.douyin.com/mockSlug123/")
        .await
        .unwrap();
    assert_eq!(dy_short[0].id, "MS4wLjABAAAAmockDouyinSecUid0001");
    let dy_prof = gw
        .fetch_account_profile(Platform::Douyin, "MS4wLjABAAAAmockDouyinSecUid0001", false)
        .await
        .unwrap();
    assert_eq!(dy_prof.followers, Some(45200));
    let dy_works = gw
        .fetch_account_works(
            Platform::Douyin,
            "MS4wLjABAAAAmockDouyinSecUid0001",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    assert_eq!(dy_works.works[0].id, "7440000000000000001");
    let dy_works_p2 = gw
        .fetch_account_works(
            Platform::Douyin,
            "MS4wLjABAAAAmockDouyinSecUid0001",
            WorksOperation::Videos,
            dy_works.next_cursor.as_ref(),
        )
        .await
        .unwrap();
    assert_eq!(dy_works_p2.works[0].id, "7440000000000000002");
    let dy_det = gw
        .fetch_work_detail(Platform::Douyin, "https://v.douyin.com/mock")
        .await
        .unwrap();
    assert_eq!(
        dy_det.no_watermark_video_url.as_deref(),
        Some("https://v26.douyincdn.com/mock/video_1.mp4")
    );

    // 5. WeChat Channels: all 5 POST + raw:false, gh_ filtered, 0-follower rejected, tokenized cover + stream rejected
    let wx_search = gw
        .search_users(Platform::WeChatChannels, "测试", None)
        .await
        .unwrap();
    assert_eq!(wx_search.len(), 1);
    assert!(is_wechat_finder_username(&wx_search[0].id));
    let wx_sph = gw
        .resolve_account(Platform::WeChatChannels, "sph12345678")
        .await
        .unwrap();
    assert_eq!(
        wx_sph[0].id,
        "v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder"
    );
    let wx_zero = gw
        .fetch_account_profile(
            Platform::WeChatChannels,
            "v2_zero_placeholder@finder",
            false,
        )
        .await
        .unwrap();
    assert_eq!(wx_zero.followers, None);
    assert!(wx_zero.followers_hidden);
    assert!(matches!(
        parse_followers(
            Platform::WeChatChannels,
            &platforms["routes"]["/api/v1/wechat_channels/v2/fetch_user_profile"]
                ["zeroPlaceholder"]["data"]
        ),
        Err(GatewayError::WeChatFollowersHidden)
    ));
    let wx_p1 = gw
        .fetch_account_works(
            Platform::WeChatChannels,
            "v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    assert_eq!(
        wx_p1.works[0].cover_url.as_deref(),
        Some(
            "https://finder.video.qq.com/251/20304/stodownload?m=mockcover1&token=mockTokenABC123"
        )
    );
    let wx_p2 = gw
        .fetch_account_works(
            Platform::WeChatChannels,
            "v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder",
            WorksOperation::Videos,
            wx_p1.next_cursor.as_ref(),
        )
        .await
        .unwrap();
    assert_eq!(
        wx_p2.works[0].cover_url.as_deref(),
        Some(
            "https://finder.video.qq.com/251/20304/stodownload?m=mockthumb2&token=mockTokenXYZ789"
        )
    );
    let _ = gw
        .fetch_work_detail(
            Platform::WeChatChannels,
            "https://weixin.qq.com/sph/mock123",
        )
        .await
        .unwrap();

    // 6. YouTube: search, @handle -> get_channel_id, video -> get_video_info_v2, profile (9.84万位订阅者), videos, shorts (number_of_views)
    let _ = gw
        .search_users(Platform::YouTube, "MockCreator", None)
        .await
        .unwrap();
    let yt_handle = gw
        .resolve_account(Platform::YouTube, "@mockcreatoryt")
        .await
        .unwrap();
    assert_eq!(yt_handle[0].id, "UCmockChannel0000000001");
    let yt_vid_res = gw
        .resolve_account(
            Platform::YouTube,
            "https://www.youtube.com/watch?v=TKOg6RiC96g",
        )
        .await
        .unwrap();
    assert_eq!(yt_vid_res[0].id, "UCmockChannel0000000001");
    let yt_prof = gw
        .fetch_account_profile(Platform::YouTube, "UCmockChannel0000000001", false)
        .await
        .unwrap();
    assert_eq!(yt_prof.followers, Some(98_400));
    let yt_shorts = gw
        .fetch_account_works(
            Platform::YouTube,
            "UCmockChannel0000000001",
            WorksOperation::Shorts,
            None,
        )
        .await
        .unwrap();
    assert_eq!(yt_shorts.works[0].views, Some(48_000));
    assert_eq!(
        yt_shorts.works[0].url.as_deref(),
        Some("https://www.youtube.com/shorts/ShtMock0001")
    );
    let yt_long = gw
        .fetch_account_works(
            Platform::YouTube,
            "UCmockChannel0000000001",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    assert!(yt_long.next_cursor.is_some());

    // 7. TikTok: search, 10202 fallback, profile, works (EU CDN + photo post), detail
    let tt_missing = gw
        .resolve_account(Platform::TikTok, "missing_user")
        .await
        .unwrap();
    assert_eq!(tt_missing[0].id, "MS4wLjABAAAAmockTikTokSecUid0001");
    let tt_prof = gw
        .fetch_account_profile(Platform::TikTok, "tiktok_mock_01", false)
        .await
        .unwrap();
    assert_eq!(tt_prof.followers, Some(76500));
    let tt_p1 = gw
        .fetch_account_works(
            Platform::TikTok,
            "MS4wLjABAAAAmockTikTokSecUid0001",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    assert_eq!(
        tt_p1.works[0].cover_url.as_deref(),
        Some("https://p16-pu-sign-no.tiktokcdn-eu.com/mock_tt_cover_1.jpeg")
    );
    let tt_p2 = gw
        .fetch_account_works(
            Platform::TikTok,
            "MS4wLjABAAAAmockTikTokSecUid0001",
            WorksOperation::Videos,
            tt_p1.next_cursor.as_ref(),
        )
        .await
        .unwrap();
    assert_eq!(
        tt_p2.works[0].cover_url.as_deref(),
        Some("https://p16-sign.ibyteimg.com/mock_tt_img_cover.jpeg")
    );
    let _ = gw
        .fetch_work_detail(Platform::TikTok, "https://vm.tiktok.com/mock")
        .await
        .unwrap();

    // Verify exact URL encoding (`+` -> `%2B`), WeChat POST + raw:false, and YouTube Shorts without need_format
    {
        let recorded = server.requests.lock().unwrap();
        let xhs_req = recorded
            .iter()
            .find(|r| r.path == "/api/v1/xiaohongshu/app_v2/get_image_note_detail")
            .unwrap();
        assert!(
            xhs_req.query.contains("%2B"),
            "expected + encoded as %2B in query: {}",
            xhs_req.query
        );

        for wx_req in recorded
            .iter()
            .filter(|r| r.path.starts_with("/api/v1/wechat_"))
        {
            assert_eq!(wx_req.method, "POST");
            let v: Value = serde_json::from_str(&wx_req.body).unwrap();
            assert_eq!(v.get("raw"), Some(&Value::Bool(false)));
        }

        let yt_shorts_req = recorded
            .iter()
            .find(|r| r.path == "/api/v1/youtube/web/get_channel_short_videos")
            .unwrap();
        assert!(!yt_shorts_req.query.contains("need_format"));

        let dy_requests: Vec<_> = recorded
            .iter()
            .filter(|r| r.path == "/api/v1/douyin/app/v3/fetch_user_post_videos")
            .collect();
        assert_eq!(dy_requests.len(), 2);
        assert!(dy_requests[0].query.contains("sort_type=0"));
        assert!(dy_requests[0].query.contains("channel=normal"));
    }

    // Verify 32 of 33 paths were exercised above (only Douyin v1 search fallback remains; test it directly via parse_account_candidates!)
    let dy_v1_payload = &platforms["routes"]["/api/v1/douyin/search/fetch_user_search"]["data"];
    let dy_v1_cands = parse_account_candidates(Platform::Douyin, dy_v1_payload);
    assert_eq!(dy_v1_cands[0].id, "MS4wLjABAAAAmockDouyinSecUid0001");
    assert_eq!(dy_v1_cands[0].followers, Some(45200));

    // Verify unsupported platforms X / Instagram
    assert!(matches!(
        gw.search_users(Platform::X, "test", None).await,
        Err(GatewayError::UnsupportedPlatform(Platform::X))
    ));
    assert!(matches!(
        gw.fetch_account_profile(Platform::Instagram, "123", false)
            .await,
        Err(GatewayError::UnsupportedPlatform(Platform::Instagram))
    ));
}

#[tokio::test]
async fn tikhub_account_lookup_surfaces_friendly_upstream_failure_with_request_id() {
    // 用户实际遇到的场景：在「添加账号 → 查找主页」里输入小红书昵称，
    // TikHub 的抓取节点临时失败，回了 400 + 英文模板。以前这条路径会把
    // `Request failed. Please retry. ...` 原文直接抛给用户，看着像自己填错了。
    let server = start_mock_server(|req, _| match req.path.as_str() {
        "/api/v1/xiaohongshu/app_v2/search_users" => MockReply::json(
            400,
            &json!({
                "detail": {
                    "code": 400,
                    "request_id": "6babc896-6dc5-49c5-82d4-3246ffc43a44",
                    "message": "Request failed. Please retry. Check the docs below to verify your parameters.",
                    "message_zh": "请求失败，请重试。请查看下方文档核对参数。"
                }
            }),
        ),
        _ => MockReply::json(404, &json!({})),
    })
    .await;

    let gw = TikHubGateway::with_base_url(
        SecretString::new("tikhub_lookup_key".to_string()),
        &server.base_url,
        None,
    )
    .unwrap();

    let err = gw
        .resolve_account(Platform::Xiaohongshu, "纸巾Paper 小红书")
        .await
        .unwrap_err();
    assert_eq!(err.http_status_code(), Some(400));
    let text = err.to_string();
    assert!(
        text.contains("上游抓取节点临时失败（上游建议重试）"),
        "expected friendly wording, got: {text}"
    );
    assert!(
        text.contains("request_id: 6babc896-6dc5-49c5-82d4-3246ffc43a44"),
        "expected request_id preserved, got: {text}"
    );
    assert!(!text.contains("Please retry"), "raw english leaked: {text}");
    assert!(!text.contains("tikhub_lookup_key"), "secret leaked: {text}");

    // 搜索关键词路径同样要给出中文提示。
    let search_err = gw
        .search_users(Platform::Xiaohongshu, "纸巾Paper", None)
        .await
        .unwrap_err();
    assert!(search_err
        .to_string()
        .contains("上游抓取节点临时失败（上游建议重试）"));
}

#[tokio::test]
async fn tikhub_account_lookup_keeps_other_400_details_verbatim() {
    // 只有「上游建议重试」的 400 才改写文案；其它 400（例如参数确实不对）
    // 必须保留上游给的具体说明，否则用户无从修正输入。
    let server = start_mock_server(|req, _| match req.path.as_str() {
        "/api/v1/xiaohongshu/app_v2/search_users" => MockReply::json(
            400,
            &json!({"detail": {"code": 400, "message_zh": "keyword 不能包含特殊字符"}}),
        ),
        _ => MockReply::json(404, &json!({})),
    })
    .await;

    let gw = TikHubGateway::with_base_url(
        SecretString::new("tikhub_lookup_key".to_string()),
        &server.base_url,
        None,
    )
    .unwrap();

    let err = gw
        .resolve_account(Platform::Xiaohongshu, "纸巾Paper 小红书")
        .await
        .unwrap_err();
    let text = err.to_string();
    assert!(
        text.contains("keyword 不能包含特殊字符"),
        "specific upstream detail must survive, got: {text}"
    );
    assert!(!text.contains("上游抓取节点临时失败"), "got: {text}");
}

#[tokio::test]
async fn tikhub_rejects_redirects_and_upstream_base_response_errors_and_redacts_secrets() {
    let server = start_mock_server(|req, _| match req.path.as_str() {
        "/api/v1/douyin/web/fetch_one_video_by_share_url" => MockReply::json(
            400,
            &json!({
                "detail": {
                    "message": "request failed. PLEASE RETRY",
                    "request_id": "tikhub-req-1"
                }
            }),
        ),
        "/api/v1/bilibili/web/fetch_user_relation_stat" => MockReply {
            status: 302,
            content_type: "text/plain".to_string(),
            headers: vec![(
                "Location".to_string(),
                "https://evil.example.com/steal".to_string(),
            )],
            body: Vec::new(),
            delay: Duration::ZERO,
        },
        "/api/v1/wechat_channels/v2/fetch_user_profile" => MockReply::json(
            200,
            &json!({"code": 200, "data": {"baseResponse": {"ret": "-1", "errMsg": "err"}}}),
        ),
        _ => MockReply::json(404, &json!({})),
    })
    .await;

    let gw = TikHubGateway::with_base_url(
        SecretString::new("tikhub_secret_do_not_leak".to_string()),
        &server.base_url,
        None,
    )
    .unwrap();

    // Redirect must NOT be followed
    let redir_err = gw
        .fetch_account_profile(Platform::Bilibili, "10000001", false)
        .await
        .unwrap_err();
    assert_eq!(redir_err.http_status_code(), Some(302));
    assert_eq!(server.requests.lock().unwrap().len(), 1);

    let friendly_err = gw
        .fetch_work_detail(Platform::Douyin, "https://v.douyin.com/mock")
        .await
        .unwrap_err();
    assert_eq!(friendly_err.http_status_code(), Some(400));
    assert!(friendly_err
        .to_string()
        .contains("上游抓取节点临时失败（上游建议重试）"));
    assert!(friendly_err
        .to_string()
        .contains("request_id: tikhub-req-1"));

    // baseResponse.ret == "-1" must fail
    let ret_err = gw
        .fetch_account_profile(Platform::WeChatChannels, "v2_test_finder@finder", false)
        .await
        .unwrap_err();
    assert!(matches!(ret_err, GatewayError::MalformedResponse { .. }));

    // Secret redaction check
    let debug_str = format!("{gw:?}");
    assert!(!debug_str.contains("tikhub_secret_do_not_leak"));
    let redacted = redact_sensitive(
        "Bearer tikhub_secret_do_not_leak at https://api.tikhub.io/v1?token=abc123",
        &["tikhub_secret_do_not_leak"],
    );
    assert!(!redacted.contains("tikhub_secret_do_not_leak"));
    assert!(!redacted.contains("https://"));
    assert!(!redacted.contains("abc123"));
}

#[tokio::test]
async fn tikhub_budget_ledger_readonly_atomic_reserve_and_5000_ceiling() {
    let tmp = TempDirGuard::new("budget_5000");
    let budget_root = tmp.0.join("budget");
    let ledger = Arc::new(BudgetLedger::new(&budget_root));
    let now = Local::now();

    // Read-only monthly_usage before directory exists must create zero files or lockfiles
    let (used, limit) = ledger.monthly_usage(now).unwrap();
    assert_eq!((used, limit), (0, 5_000));
    assert!(!budget_root.exists());

    // Unknown path fails closed before mutating ledger
    assert!(ledger.reserve("/api/v1/unknown/path", now).is_err());
    assert!(is_known_tikhub_path("/api/v1/tikhub/user/get_user_info"));

    // Write 4999 plain integer (Swift-compatible format) for the active local calendar month
    std::fs::create_dir_all(&budget_root).unwrap();
    let month_file = budget_root.join(format!("{}.json", now.format("%Y-%m")));
    std::fs::write(&month_file, b"4999").unwrap();
    assert_eq!(ledger.monthly_usage(now).unwrap(), (4999, 5_000));

    let server = start_mock_server(|_, _| {
        MockReply::json(
            200,
            &json!({"code": 200, "data": {"mid": 1, "follower": 42}}),
        )
    })
    .await;
    let gw = TikHubGateway::with_base_url(
        SecretString::new("tk_budget_key".to_string()),
        &server.base_url,
        Some(Arc::clone(&ledger)),
    )
    .unwrap();

    // 5000th request succeeds (or check reserve -> 5000)
    let next = ledger
        .reserve("/api/v1/bilibili/web/fetch_user_relation_stat", now)
        .unwrap();
    assert_eq!(next, 5000);
    assert_eq!(std::fs::read_to_string(&month_file).unwrap(), "5000");

    // Next request through TikHubGateway fails closed with QuotaExhausted BEFORE HTTP call
    let err = gw
        .fetch_account_profile(Platform::Bilibili, "10000001", false)
        .await
        .unwrap_err();
    assert!(matches!(err, GatewayError::QuotaExhausted { .. }));
    assert_eq!(server.requests.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn monid_protocol_async_polling_unwrap_422_timeout_no_retry_and_64bit_fidelity() {
    let whoami = read_fixture("monid_whoami.json");
    let balance = read_fixture("monid_wallet_balance.json");
    let discover = read_fixture("monid_discover.json");
    let inspect = read_fixture("monid_inspect_bilibili.json");
    let run_202 = read_fixture("monid_run_202_running.json");
    let run_unwrapped = read_fixture("monid_run_completed_unwrapped.json");
    let run_wrapped = read_fixture("monid_run_completed_wrapped.json");
    let run_422 = read_fixture("monid_run_completed_upstream_422.json");
    let run_failed = read_fixture("monid_run_failed.json");
    let run_wx_64 = read_fixture("monid_run_wechat_search_64bit.json");
    let run_wx_works = read_fixture("monid_run_wechat_works_token_cover.json");

    let run_hits = Arc::new(AtomicUsize::new(0));
    let poll_hits = Arc::new(AtomicUsize::new(0));
    let run_hits_srv = Arc::clone(&run_hits);
    let poll_hits_srv = Arc::clone(&poll_hits);

    let server = start_mock_server(
        move |req, _| match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/v1/auth/whoami") => MockReply::json_str(200, &whoami),
            ("GET", "/v1/wallet/balance") => MockReply::json_str(200, &balance),
            ("POST", "/v1/discover") => MockReply::json_str(200, &discover),
            ("POST", "/v1/inspect") => MockReply::json_str(200, &inspect),
            ("GET", "/v1/discover") | ("GET", "/v1/inspect") => {
                MockReply::json(404, &json!({"error": {"message": "POST required"}}))
            }
            ("POST", "/v1/run") => {
                run_hits_srv.fetch_add(1, Ordering::SeqCst);
                let body: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
                let ep = body.get("endpoint").and_then(|v| v.as_str()).unwrap_or("");
                match ep {
                    "/api/v1/douyin/web/handler_user_profile" => {
                        let q = body
                            .pointer("/input/queryParams/sec_user_id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if q == "stall_timeout" {
                            let mut r = MockReply::json_str(202, &run_202);
                            r.delay = Duration::from_millis(300);
                            r
                        } else if q == "wrapped" {
                            MockReply::json_str(200, &run_wrapped)
                        } else {
                            MockReply::json_str(202, &run_202)
                        }
                    }
                    "/api/v1/bilibili/web/fetch_user_profile" => MockReply::json_str(200, &run_422),
                    "/api/v1/bilibili/web/fetch_user_relation_stat" => {
                        MockReply::json_str(200, &run_failed)
                    }
                    "/api/v1/wechat_search/v2/fetch_search" => MockReply::json_str(200, &run_wx_64),
                    "/api/v1/wechat_channels/v2/fetch_user_videos" => {
                        MockReply::json_str(200, &run_wx_works)
                    }
                    _ => MockReply::json(404, &json!({"error": {"code": "NOT_FOUND"}})),
                }
            }
            ("GET", "/v1/runs/run_mock_async_001") => {
                let n = poll_hits_srv.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    MockReply::json_str(200, &run_202)
                } else {
                    MockReply::json_str(200, &run_unwrapped)
                }
            }
            _ => MockReply::json(404, &json!({})),
        },
    )
    .await;

    let gw = MonidGateway::with_base_url(
        SecretString::new("monid_mock_key_001".to_string()),
        &server.base_url,
    )
    .unwrap()
    .with_timeouts(
        Some(Duration::from_millis(80)),
        Duration::from_secs(5),
        Duration::from_millis(20),
    );

    // 1. Connectivity + balance
    let status = gw.check_connectivity_and_balance().await.unwrap();
    assert!(status.ok);
    assert_eq!(status.balance_usd, Some(18.75));
    assert_eq!(status.held_usd, Some(0.25));
    assert_eq!(status.currency, "USD");
    assert_eq!(
        status.account_label.as_deref(),
        Some("InchwiseMockMonidKey")
    );

    // 2. Discover & Inspect (strictly POST)
    let disc = gw.discover("bilibili", Some(2)).await.unwrap();
    assert_eq!(disc["results"].as_array().unwrap().len(), 2);
    let insp = gw
        .inspect("tikhub", "/api/v1/bilibili/web/fetch_user_relation_stat")
        .await
        .unwrap();
    assert_eq!(insp["method"], "GET");

    // 3. 202 RUNNING -> multi-poll -> COMPLETED unwrapped
    let async_prof = gw
        .fetch_account_profile(Platform::Douyin, "async_user", false)
        .await
        .unwrap();
    assert_eq!(async_prof.followers, Some(45200));
    assert_eq!(poll_hits.load(Ordering::SeqCst), 2);

    // 4. Wrapped `{"code": 200, "data": ...}` produces identical result
    let wrapped_prof = gw
        .fetch_account_profile(Platform::Douyin, "wrapped", false)
        .await
        .unwrap();
    assert_eq!(wrapped_prof.followers, Some(45200));

    // Also test Bilibili/Douyin `{"code": 0, "data": ...}` unwrapping directly
    let (env_code, up_code, _, _, bili_val) =
        unwrap_monid_payload(json!({"code": 0, "message": "0", "data": {"follower": 999}}));
    assert_eq!(env_code, Some(200));
    assert_eq!(up_code, Some(0));
    assert_eq!(bili_val["data"]["follower"], 999);

    // 5. Upstream 422 (`status == COMPLETED`, `httpStatus == 422`, `output == null`) -> UpstreamHttpError
    let err_422 = gw
        .run_endpoint(
            "/api/v1/bilibili/web/fetch_user_profile",
            MonidRunInput::default(),
            Duration::from_secs(30),
            false,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err_422,
        GatewayError::UpstreamHttpError { status: 422, .. }
    ));

    // 6. FAILED -> RunTerminalFailure
    let err_failed = gw
        .fetch_account_profile(Platform::Bilibili, "1", false)
        .await
        .unwrap_err();
    assert!(matches!(
        err_failed,
        GatewayError::RunTerminalFailure { ref status, .. } if status == "FAILED"
    ));

    // 7. 64-bit docID (`18446744073709551615`) & feedNonceId (`9007199254740993`) precision preservation
    let raw_64 = preserve_large_json_integers(
        r#"{"docID": 18446744073709551615, "feedNonceId": 9007199254740993, "small": 42}"#,
    )
    .unwrap();
    assert_eq!(
        raw_64["docID"],
        Value::String("18446744073709551615".to_string())
    );
    assert_eq!(
        raw_64["feedNonceId"],
        Value::String("9007199254740993".to_string())
    );
    assert_eq!(raw_64["small"], json!(42));

    let wx_raw = gw
        .run_endpoint(
            "/api/v1/wechat_search/v2/fetch_search",
            MonidRunInput::default(),
            Duration::from_secs(30),
            false,
        )
        .await
        .unwrap();
    let finder = wx_raw.payload["accounts"][1].as_object().unwrap();
    assert_eq!(
        finder["docID"],
        Value::String("18446744073709551615".to_string())
    );
    assert_eq!(
        finder["feedNonceId"],
        Value::String("9007199254740993".to_string())
    );

    let wx_cands = gw
        .search_users(Platform::WeChatChannels, "测试", None)
        .await
        .unwrap();
    assert_eq!(wx_cands.len(), 1);
    assert!(is_wechat_finder_username(&wx_cands[0].id));

    let wx_works = gw
        .fetch_account_works(
            Platform::WeChatChannels,
            "v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    assert_eq!(wx_works.works.len(), 3);
    assert_eq!(
        wx_works.works[0].cover_url.as_deref(),
        Some(
            "https://finder.video.qq.com/251/20304/stodownload?m=mockcover1&token=mockTokenABC123"
        )
    );
    assert_eq!(
        wx_works.works[1].cover_url.as_deref(),
        Some(
            "https://finder.video.qq.com/251/20304/stodownload?m=mockthumb2&token=mockTokenXYZ789"
        )
    );
    assert_eq!(wx_works.works[2].cover_url, None);

    // 8. Timeout on POST /v1/run -> RunTimeoutNoRetry with ZERO auto-retry (exact call count == 1!)
    let before_timeout_hits = run_hits.load(Ordering::SeqCst);
    let timeout_err = gw
        .fetch_account_profile(Platform::Douyin, "stall_timeout", false)
        .await
        .unwrap_err();
    tokio::time::sleep(Duration::from_millis(350)).await;
    assert!(timeout_err.is_ambiguous_charge());
    assert!(matches!(
        timeout_err,
        GatewayError::RunTimeoutNoRetry { .. }
    ));
    assert_eq!(
        run_hits.load(Ordering::SeqCst),
        before_timeout_hits + 1,
        "non-idempotent POST /v1/run MUST NEVER auto-retry"
    );
}

#[tokio::test]
async fn monid_zero_cost_retry_and_douyin_v3_integer_input_are_strictly_scoped() {
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_server = Arc::clone(&hits);
    let server = start_mock_server(move |req, _| {
        if req.path != "/v1/run" {
            return MockReply::json(404, &json!({}));
        }
        let body: Value = serde_json::from_str(&req.body).unwrap();
        let endpoint = body["endpoint"].as_str().unwrap_or_default();
        let attempt = hits_server.fetch_add(1, Ordering::SeqCst);
        match endpoint {
            "retry_zero" if attempt == 0 => MockReply::json(
                200,
                &json!({
                    "runId": "retry_zero_1",
                    "status": "COMPLETED",
                    "cost": {"value": 0.0},
                    "providerResponse": {
                        "httpStatus": 400,
                        "error": {"message": "Request failed. PLEASE RETRY", "request_id": "req-zero-1"}
                    }
                }),
            ),
            "retry_zero" => MockReply::json(
                200,
                &json!({
                    "runId": "retry_zero_2",
                    "status": "COMPLETED",
                    "cost": {"value": 0.0},
                    "providerResponse": {"httpStatus": 200, "data": {"ok": true}}
                }),
            ),
            "retry_paid" | "retry_none" => MockReply::json(
                200,
                &json!({
                    "runId": "retry_rejected",
                    "status": "COMPLETED",
                    "cost": if endpoint == "retry_paid" { json!({"value": 0.001}) } else { Value::Null },
                    "providerResponse": {
                        "httpStatus": 400,
                        "error": {"message": "request failed. please retry", "request_id": "req-rejected"}
                    }
                }),
            ),
            "/api/v1/douyin/app/v3/fetch_user_post_videos" => {
                let query = body.pointer("/input/queryParams").unwrap();
                assert!(query["max_cursor"].is_i64());
                assert!(query["sort_type"].is_i64());
                assert!(query["count"].is_i64());
                MockReply::json(
                    200,
                    &json!({
                        "runId": "dy_works_1",
                        "status": "COMPLETED",
                        "cost": {"value": 0.0},
                        "providerResponse": {
                            "httpStatus": 200,
                            "data": {"code": 200, "data": {"has_more": false, "max_cursor": "0", "aweme_list": [{"aweme_id": "dy-1", "desc": "mock", "create_time": 1}]}}
                        }
                    }),
                )
            }
            _ => MockReply::json(404, &json!({})),
        }
    })
    .await;

    let gw = MonidGateway::with_base_url(
        SecretString::new("monid_retry_test_key".to_string()),
        &server.base_url,
    )
    .unwrap()
    .with_zero_cost_retry_delay(Duration::ZERO);

    let retried = gw
        .run_endpoint(
            "retry_zero",
            MonidRunInput::default(),
            Duration::from_secs(1),
            false,
        )
        .await
        .unwrap();
    assert_eq!(retried.payload["ok"], true);
    assert_eq!(hits.load(Ordering::SeqCst), 2);

    hits.store(0, Ordering::SeqCst);
    for endpoint in ["retry_paid", "retry_none"] {
        let err = gw
            .run_endpoint(
                endpoint,
                MonidRunInput::default(),
                Duration::from_secs(1),
                false,
            )
            .await
            .unwrap_err();
        assert_eq!(err.http_status_code(), Some(400));
        assert!(err.to_string().contains("上游抓取节点临时失败"));
        assert!(!err.to_string().contains("monid_retry_test_key"));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        hits.store(0, Ordering::SeqCst);
    }

    let works = gw
        .fetch_account_works(
            Platform::Douyin,
            "MS4wLjABAAAAmockDouyinSecUid0001",
            WorksOperation::Videos,
            None,
        )
        .await
        .unwrap();
    assert_eq!(works.works[0].id, "dy-1");
}

#[tokio::test]
async fn monid_allowed_http_error_body_retries_only_zero_cost_and_formats_friendly_error() {
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_server = Arc::clone(&hits);
    let server = start_mock_server(move |req, _| {
        if req.path != "/v1/run" {
            return MockReply::json(404, &json!({}));
        }
        let body: Value = serde_json::from_str(&req.body).unwrap();
        let endpoint = body["endpoint"].as_str().unwrap_or_default();
        let attempt = hits_server.fetch_add(1, Ordering::SeqCst);
        let cost = if endpoint == "allowed_paid" {
            json!({"value": 0.001})
        } else if endpoint == "allowed_none" {
            Value::Null
        } else {
            json!({"value": 0.0})
        };
        if endpoint == "allowed_zero" && attempt > 0 {
            return MockReply::json(
                200,
                &json!({
                    "runId": "allowed_success",
                    "status": "COMPLETED",
                    "cost": {"value": 0.0},
                    "providerResponse": {"httpStatus": 200, "data": {"ok": true}}
                }),
            );
        }
        MockReply::json(
            200,
            &json!({
                "runId": "allowed_error",
                "status": "COMPLETED",
                "cost": cost,
                "providerResponse": {
                    "httpStatus": 400,
                    "error": {
                        "detail": {"message": "Request failed. Please retry", "request_id": "allowed-req-1"}
                    }
                }
            }),
        )
    })
    .await;
    let gw = MonidGateway::with_base_url(
        SecretString::new("monid_allowed_key".to_string()),
        &server.base_url,
    )
    .unwrap()
    .with_zero_cost_retry_delay(Duration::ZERO);

    let success = gw
        .run_endpoint(
            "allowed_zero",
            MonidRunInput::default(),
            Duration::from_secs(1),
            true,
        )
        .await
        .unwrap();
    assert_eq!(success.payload["ok"], true);
    assert_eq!(hits.load(Ordering::SeqCst), 2);

    for endpoint in ["allowed_paid", "allowed_none"] {
        hits.store(0, Ordering::SeqCst);
        let outcome = gw
            .run_endpoint(
                endpoint,
                MonidRunInput::default(),
                Duration::from_secs(1),
                true,
            )
            .await
            .unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert!(outcome
            .outer_message
            .as_deref()
            .is_some_and(|message| message.contains("上游抓取节点临时失败")
                && message.contains("request_id: allowed-req-1")));
    }
}

#[tokio::test]
async fn router_auto_fallback_vs_run_timeout_no_fallback_and_explicit_modes() {
    let monid_mode = Arc::new(AtomicUsize::new(0)); // 0=429, 1=402, 2=timeout, 3/4=unknown cost
    let mm = Arc::clone(&monid_mode);
    let monid_srv = start_mock_server(move |req, _| {
        if req.path == "/v1/run" {
            match mm.load(Ordering::SeqCst) {
                0 => MockReply::json(429, &json!({"error": {"code": "RATE_LIMITED"}})),
                1 => MockReply::json(402, &json!({"error": {"code": "INSUFFICIENT_BALANCE"}})),
                3 => MockReply::json(
                    200,
                    &json!({
                        "runId": "run_failed_unknown_cost",
                        "status": "FAILED",
                        "cost": null,
                        "error": {"message": "failed"}
                    }),
                ),
                4 => MockReply::json(
                    200,
                    &json!({
                        "runId": "run_upstream_unknown_cost",
                        "status": "COMPLETED",
                        "cost": null,
                        "providerResponse": {
                            "httpStatus": 500,
                            "error": {"message": "upstream failed"}
                        }
                    }),
                ),
                _ => {
                    let mut r =
                        MockReply::json(202, &json!({"runId": "run_slow", "status": "RUNNING"}));
                    r.delay = Duration::from_millis(250);
                    r
                }
            }
        } else {
            MockReply::json(404, &json!({}))
        }
    })
    .await;

    let tikhub_hits = Arc::new(AtomicUsize::new(0));
    let th = Arc::clone(&tikhub_hits);
    let tikhub_srv = start_mock_server(move |_, _| {
        th.fetch_add(1, Ordering::SeqCst);
        MockReply::json(
            200,
            &json!({"code": 200, "data": {"mid": 1, "follower": 777}}),
        )
    })
    .await;

    let monid_gw: Arc<dyn DataGateway> = Arc::new(
        MonidGateway::with_base_url(
            SecretString::new("monid_router_key".to_string()),
            &monid_srv.base_url,
        )
        .unwrap()
        .with_timeouts(
            Some(Duration::from_millis(80)),
            Duration::from_secs(2),
            Duration::from_millis(20),
        ),
    );
    let tikhub_gw: Arc<dyn DataGateway> = Arc::new(
        TikHubGateway::with_base_url(
            SecretString::new("tikhub_router_key".to_string()),
            &tikhub_srv.base_url,
            None,
        )
        .unwrap(),
    );

    // Auto fallback on 429
    let auto_router = GatewayRouter::new(
        DataSourcePreference::Auto,
        Some(Arc::clone(&monid_gw)),
        Some(Arc::clone(&tikhub_gw)),
    );
    let prof_429 = auto_router
        .fetch_account_profile(Platform::Bilibili, "1", false)
        .await
        .unwrap();
    assert_eq!(prof_429.source, GatewaySource::TikHub);
    assert_eq!(prof_429.followers, Some(777));
    assert_eq!(tikhub_hits.load(Ordering::SeqCst), 1);

    // Auto fallback on 402
    monid_mode.store(1, Ordering::SeqCst);
    let prof_402 = auto_router
        .fetch_account_profile(Platform::Bilibili, "1", false)
        .await
        .unwrap();
    assert_eq!(prof_402.source, GatewaySource::TikHub);
    assert_eq!(tikhub_hits.load(Ordering::SeqCst), 2);

    // Auto NEVER falls back on RunTimeoutNoRetry
    monid_mode.store(2, Ordering::SeqCst);
    let timeout_res = auto_router
        .fetch_account_profile(Platform::Bilibili, "1", false)
        .await
        .unwrap_err();
    assert!(matches!(
        timeout_res,
        GatewayError::RunTimeoutNoRetry { .. }
    ));
    assert_eq!(
        tikhub_hits.load(Ordering::SeqCst),
        2,
        "RunTimeoutNoRetry must NOT fall back to TikHub"
    );

    // Unknown cost must never fall back to TikHub after a terminal or upstream failure.
    for mode in [3, 4] {
        monid_mode.store(mode, Ordering::SeqCst);
        let unknown_cost_err = auto_router
            .fetch_account_profile(Platform::Bilibili, "1", false)
            .await
            .unwrap_err();
        assert!(!unknown_cost_err.is_safe_to_fallback());
        assert_eq!(tikhub_hits.load(Ordering::SeqCst), 2);
    }

    // Explicit Monid mode NEVER falls back to TikHub even on 429
    monid_mode.store(0, Ordering::SeqCst);
    let explicit_monid = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::clone(&monid_gw)),
        Some(Arc::clone(&tikhub_gw)),
    );
    let explicit_err = explicit_monid
        .fetch_account_profile(Platform::Bilibili, "1", false)
        .await
        .unwrap_err();
    assert!(matches!(explicit_err, GatewayError::RateLimited { .. }));
    assert_eq!(tikhub_hits.load(Ordering::SeqCst), 2);

    // CredentialStore integration check (no SecretString leakage)
    let tmp = TempDirGuard::new("router_creds");
    let mut env = BTreeMap::new();
    env.insert(
        "MONID_API_KEY".to_string(),
        "monid_env_secret_123".to_string(),
    );
    env.insert(
        "TIKHUB_API_KEY".to_string(),
        "tikhub_env_secret_456".to_string(),
    );
    let store = Arc::new(CredentialStore::new(CredentialStoreOptions {
        root_dir: Some(tmp.0.clone()),
        is_isolated_root: true,
        allow_keychain: false,
        env,
    }));
    let cred_router = GatewayRouter::from_credential_store(store, Some(tmp.0.join("budget")))
        .with_base_urls(
            Some(monid_srv.base_url.clone()),
            Some(tikhub_srv.base_url.clone()),
        );
    let router_dbg = format!("{cred_router:?}");
    assert!(!router_dbg.contains("monid_env_secret_123"));
    assert!(!router_dbg.contains("tikhub_env_secret_456"));
    let via_cred = cred_router
        .fetch_account_profile(Platform::Bilibili, "1", false)
        .await
        .unwrap();
    assert_eq!(via_cred.followers, Some(777));
}

#[tokio::test]
async fn youtube_rss_xxe_oversize_ssrf_and_merge_semantics() {
    let sample_xml = read_fixture("youtube_rss_sample.xml");
    let xxe_xml = read_fixture("youtube_rss_xxe.xml");

    assert!(is_youtube_channel_id("UCmockChannel0000000001"));
    assert!(!is_youtube_channel_id("../etc/passwd"));
    assert!(!is_youtube_channel_id("not_a_uc_id"));

    let entries = parse_youtube_rss_works(sample_xml.as_bytes()).unwrap();
    assert_eq!(entries.len(), 15);
    let shorts_count = entries
        .iter()
        .filter(|e| e.url.as_deref().is_some_and(|u| u.contains("/shorts/")))
        .count();
    assert_eq!(shorts_count, 5);
    assert_eq!(entries[0].id, "ShtMock0001");
    assert_eq!(entries[0].likes, Some(1234));
    assert_eq!(entries[0].views, Some(42000));
    assert!(entries[0].published_at.is_some());

    // XXE rejection
    let xxe_err = parse_youtube_rss_works(xxe_xml.as_bytes()).unwrap_err();
    assert!(xxe_err.to_string().contains("XML_EXTERNAL_ENTITY_BLOCKED"));

    // > 2 MiB rejection
    let oversize = vec![b'a'; 2 * 1024 * 1024 + 1];
    let size_err = parse_youtube_rss_works(&oversize).unwrap_err();
    assert!(size_err.to_string().contains("RSS_OVERSIZE"));

    // Live HTTP mock SSRF / XXE check
    let callback_hits = Arc::new(AtomicUsize::new(0));
    let cb = Arc::clone(&callback_hits);
    let xxe_clone = xxe_xml.clone();
    let sample_clone = sample_xml.clone();
    let rss_srv = start_mock_server(move |req, _| {
        if req.path == "/xxe-callback" {
            cb.fetch_add(1, Ordering::SeqCst);
            return MockReply::bytes(200, "text/plain", b"pwned".to_vec());
        }
        if req.query.contains("UCxxeChannel00000001") {
            MockReply::bytes(200, "application/atom+xml", xxe_clone.as_bytes().to_vec())
        } else {
            MockReply::bytes(
                200,
                "application/atom+xml",
                sample_clone.as_bytes().to_vec(),
            )
        }
    })
    .await;

    let fetched = YouTubeRss::fetch_works_from_base(
        &format!("{}/feeds/videos.xml", rss_srv.base_url),
        "UCmockChannel0000000001",
    )
    .await
    .unwrap();
    assert_eq!(fetched.len(), 15);
    assert!(YouTubeRss::fetch_works_from_base(
        &format!("{}/feeds/videos.xml", rss_srv.base_url),
        "UCxxeChannel00000001",
    )
    .await
    .is_err());
    assert_eq!(callback_hits.load(Ordering::SeqCst), 0);

    // Merge YouTube videos + shorts + RSS (`max(views)`, `/shorts/` URL, exact publishedAt)
    let tikhub_short = GatewayWork {
        id: "ShtMock0001".to_string(),
        title: "Mock Short Clip #1".to_string(),
        url: Some("https://www.youtube.com/shorts/ShtMock0001".to_string()),
        published_at: None,
        views: Some(48_000),
        likes: Some(900),
        comments: Some(12),
        shares: None,
        collects: None,
        cover_url: None,
    };
    let merged = merge_youtube_works(Vec::new(), vec![tikhub_short], entries);
    let first = merged.iter().find(|w| w.id == "ShtMock0001").unwrap();
    assert_eq!(first.views, Some(48_000));
    assert_eq!(first.likes, Some(1234));
    assert_eq!(first.comments, Some(12));
    assert!(first.published_at.is_some());
    assert_eq!(
        first.url.as_deref(),
        Some("https://www.youtube.com/shorts/ShtMock0001")
    );
}

#[test]
fn cdn_allowlist_31_domains_wechat_rules_and_stream_extraction() {
    assert_eq!(TIKTOK_CDN_DOMAINS.len(), 16);
    assert_eq!(ALLOWED_IMAGE_CDN_DOMAINS.len(), 31);

    for domain in TIKTOK_CDN_DOMAINS {
        let http = format!("http://p16-sign.{domain}/cover.jpg");
        let proto = format!("//p16-sign.{domain}/cover.jpg");
        assert_eq!(
            normalize_remote_media_url(&http).unwrap().as_str(),
            format!("https://p16-sign.{domain}/cover.jpg")
        );
        assert_eq!(
            normalize_remote_media_url(&proto).unwrap().as_str(),
            format!("https://p16-sign.{domain}/cover.jpg")
        );
        assert!(is_allowed_cdn_host(domain));
    }

    // Explicit port 443 allowed, non-443 rejected, userinfo/whitespace/oversize/lookalikes rejected
    assert!(normalize_remote_media_url("https://p16.tiktokcdn.com:443/a.jpg").is_some());
    for bad in [
        "https://evil-tiktokcdn.com/a.jpg",
        "https://p16-sign-sg.tiktokcdn.com:8443/a.jpg",
        "http://p16.tiktokcdn.com:8080/a.jpg",
        "javascript:alert(1)",
        "https://user:pass@tiktokcdn.com/a.jpg",
        "ftp://tiktokcdn.com/a.jpg",
        "https://tiktokcdn.com/has space.jpg",
        &format!("https://tiktokcdn.com/{}", "a".repeat(8200)),
    ] {
        assert!(
            normalize_remote_media_url(bad).is_none(),
            "expected rejection for {bad}"
        );
    }

    assert_eq!(
        referer_for_cdn_host("wxapp.tc.qq.com"),
        Some("https://channels.weixin.qq.com/")
    );
    assert_eq!(
        referer_for_cdn_host("p16-pu-sign-no.tiktokcdn-eu.com"),
        Some("https://www.tiktok.com/")
    );
    assert_eq!(
        referer_for_cdn_host("i0.hdslb.com"),
        Some("https://www.bilibili.com/")
    );
    assert_eq!(
        referer_for_cdn_host("sns-img-qc.xhscdn.com"),
        Some("https://www.xiaohongshu.com/")
    );

    // WeChat token concatenation collision guard & idempotency
    let colliding = "https://finder.video.qq.com/251/20304/stodownload?m=mockTokenABC123";
    let once = append_wechat_token(colliding, Some("mockTokenABC123"));
    assert_eq!(
        once,
        "https://finder.video.qq.com/251/20304/stodownload?m=mockTokenABC123&token=mockTokenABC123"
    );
    assert_eq!(append_wechat_token(&once, Some("mockTokenABC123")), once);

    // WeChat video stream rejection
    assert!(is_likely_wechat_video_stream_url(
        &url::Url::parse("https://wxapp.tc.qq.com/251/20302/stodownload?encfilekey=vid999")
            .unwrap()
    ));
    assert!(is_likely_wechat_video_stream_url(
        &url::Url::parse("https://finder.video.qq.com/251/20302/mock.mp4").unwrap()
    ));
    assert!(!is_likely_wechat_video_stream_url(
        &url::Url::parse("https://wxapp.tc.qq.com/251/20304/cover.jpg").unwrap()
    ));

    // WeChat tokenized cover from IntegrationSelfTests.swift:449-458
    let wx_payload = json!({
        "videos": [{
            "id": "15062467461860040018",
            "title": "闻到花露水想起的事",
            "create_time": 1795586045,
            "like_count": 2,
            "media": {
                "cover_url": "https://wxapp.tc.qq.com/251/20304/stodownload?encfilekey=abc123",
                "cover_url_token": "tok_xyz",
                "url": "https://wxapp.tc.qq.com/251/20302/stodownload?encfilekey=vid999"
            }
        }]
    });
    let parsed_wx = parse_works(Platform::WeChatChannels, &wx_payload, Utc::now());
    assert_eq!(
        parsed_wx[0].cover_url.as_deref(),
        Some("https://wxapp.tc.qq.com/251/20304/stodownload?encfilekey=abc123&token=tok_xyz")
    );

    // Stream extraction & request headers
    let dy_streams = extract_video_stream_urls(
        Platform::Douyin,
        &json!({"video": {"play_addr_h264": {"url_list": ["http://v26.douyincdn.com/a.mp4", "http://v26.douyincdn.com/a.mp4"]}}}),
    );
    assert_eq!(dy_streams.len(), 1);
    assert_eq!(dy_streams[0].as_str(), "https://v26.douyincdn.com/a.mp4");
    assert!(stream_request_headers(Platform::Douyin)
        .iter()
        .any(|(k, v)| *k == "Referer" && *v == "https://www.douyin.com/"));

    // WeChat zero-follower skip when nested positive exists + candidate ranking
    let nested_pos = json!({"fans_count": 0, "stats": {"fans_count": 888}});
    assert_eq!(
        parse_followers(Platform::WeChatChannels, &nested_pos).unwrap(),
        888
    );
    let ranked = ranked_exact_first(
        vec![
            GatewayCandidate {
                id: "1".into(),
                name: "墨点实验室Plus".into(),
                handle: "other".into(),
                avatar_url: None,
                followers: None,
                profile_url: None,
            },
            GatewayCandidate {
                id: "2".into(),
                name: "墨点实验室".into(),
                handle: "modian".into(),
                avatar_url: None,
                followers: None,
                profile_url: None,
            },
        ],
        "墨点实验室",
    );
    assert_eq!(ranked[0].id, "2");

    // Exact-name ties lift higher-follower accounts first
    let tied = ranked_exact_first(
        vec![
            GatewayCandidate {
                id: "MS4wLow".into(),
                name: "小五狼".into(),
                handle: "MS4wLow".into(),
                avatar_url: None,
                followers: Some(12),
                profile_url: None,
            },
            GatewayCandidate {
                id: "MS4wReal".into(),
                name: "小五狼".into(),
                handle: "xiaowulang88".into(),
                avatar_url: None,
                followers: Some(482_000),
                profile_url: None,
            },
        ],
        "小五狼",
    );
    assert_eq!(tied[0].id, "MS4wReal");
}

#[tokio::test]
async fn works_paging_engine_cap_30_expired_cursor_empty_cooldown_and_youtube_shorts_cooldown() {
    // 1. 35-page server stops cleanly at 30 pages and saves resume cursor = "31"
    let server_35 = start_mock_server(|req, _| {
        let page: usize = req
            .query
            .split('&')
            .find_map(|kv| kv.strip_prefix("pn="))
            .and_then(|v| v.parse().ok())
            .unwrap_or(1);
        MockReply::json(
            200,
            &json!({
                "code": 200,
                "data": {
                    "list": {
                        "vlist": [{
                            "bvid": format!("BV1page{page:04}"),
                            "title": format!("Video {page}"),
                            "created": 1763942400 - (page as i64 * 100),
                            "play": 100
                        }]
                    },
                    "page": { "pn": page, "ps": 1, "count": 35 }
                }
            }),
        )
    })
    .await;

    let gw35 = TikHubGateway::with_base_url(
        SecretString::new("paging_key".to_string()),
        &server_35.base_url,
        None,
    )
    .unwrap();
    let initial = WorksListState {
        binding: "10000001".to_string(),
        seen: Vec::new(),
        seen_count_hint: None,
        complete: false,
        resume: None,
        retry_after: None,
    };
    let res = fetch_works_list(
        &gw35,
        Platform::Bilibili,
        "10000001",
        WorksOperation::Videos,
        initial,
        FOLLOWER_WORKS_KEPT,
        Utc::now(),
    )
    .await
    .unwrap();
    assert_eq!(res.pages, WORKS_PAGE_LIMIT);
    assert_eq!(res.works.len(), 30);
    assert!(!res.state.complete);
    assert_eq!(
        res.state
            .resume
            .as_ref()
            .and_then(|m| m.get("pn"))
            .map(String::as_str),
        Some("31")
    );

    // 2. Empty initial page sets 24h retry_after cooldown; expired cursor 410 resets resume; YT Shorts 500 sets 24h cooldown while keeping regular + RSS
    let sample_xml = read_fixture("youtube_rss_sample.xml");
    let server_edge = start_mock_server(move |req, _| match req.path.as_str() {
        "/api/v1/bilibili/web/fetch_user_post_videos" => {
            if req.query.contains("uid=empty_user") {
                MockReply::json(
                    200,
                    &json!({"code": 200, "data": {"list": {"vlist": []}, "page": {"pn": 1, "ps": 50, "count": 0}}}),
                )
            } else if req.query.contains("pn=99") {
                MockReply::json(410, &json!({"code": 410, "message": "cursor expired"}))
            } else if req.query.contains("pn=3") {
                MockReply::json(
                    200,
                    &json!({
                        "code": 200,
                        "data": {
                            "list": {"vlist": [{"bvid": "BV_OLDER_2", "title": "Older 2", "created": 1763942200}]},
                            "page": {"pn": 3, "ps": 1, "count": 3}
                        }
                    }),
                )
            } else if req.query.contains("pn=2") {
                MockReply::json(
                    200,
                    &json!({
                        "code": 200,
                        "data": {
                            "list": {"vlist": [{"bvid": "BV_OLD_1", "title": "Old 1", "created": 1763942300}]},
                            "page": {"pn": 2, "ps": 1, "count": 3}
                        }
                    }),
                )
            } else {
                MockReply::json(
                    200,
                    &json!({
                        "code": 200,
                        "data": {
                            "list": {"vlist": [{"bvid": "BV_NEW_1", "title": "New", "created": 1763942400}]},
                            "page": {"pn": 1, "ps": 1, "count": 3}
                        }
                    }),
                )
            }
        }
        "/api/v1/youtube/web_v2/get_channel_videos" => MockReply::json(
            200,
            &json!({
                "code": 200,
                "data": {
                    "continuation_token": null,
                    "videos": [{
                        "video_id": "TKOg6RiC96g",
                        "title": "Long Video",
                        "published_time": "2 days ago",
                        "view_count": "12340"
                    }]
                }
            }),
        ),
        "/api/v1/youtube/web/get_channel_short_videos" => {
            MockReply::json(500, &json!({"code": 500}))
        }
        "/feeds/videos.xml" => MockReply::bytes(
            200,
            "application/atom+xml",
            sample_xml.as_bytes().to_vec(),
        ),
        _ => MockReply::json(404, &json!({})),
    })
    .await;

    let gw_edge = TikHubGateway::with_base_url(
        SecretString::new("edge_key".to_string()),
        &server_edge.base_url,
        None,
    )
    .unwrap();
    let now = Utc.with_ymd_and_hms(2026, 11, 26, 10, 0, 0).unwrap();

    let empty_res = fetch_works_list(
        &gw_edge,
        Platform::Bilibili,
        "empty_user",
        WorksOperation::Videos,
        WorksListState {
            binding: "empty_user".into(),
            seen: Vec::new(),
            seen_count_hint: None,
            complete: false,
            resume: None,
            retry_after: None,
        },
        500,
        now,
    )
    .await
    .unwrap();
    assert!(empty_res.works.is_empty());
    assert_eq!(
        empty_res.state.retry_after,
        Some(now + chrono::Duration::seconds(86_400))
    );

    // Expired cursor (pn=99 -> 410) clears resume and completes cleanly
    let mut resume_map = BTreeMap::new();
    resume_map.insert("pn".to_string(), "99".to_string());
    let expired_res = fetch_works_list(
        &gw_edge,
        Platform::Bilibili,
        "regular_user",
        WorksOperation::Videos,
        WorksListState {
            binding: "regular_user".into(),
            seen: vec!["BV_OLD_1".into()],
            seen_count_hint: None,
            complete: false,
            resume: Some(resume_map),
            retry_after: None,
        },
        500,
        now,
    )
    .await
    .unwrap();
    assert_eq!(expired_res.works[0].id, "BV_NEW_1");
    assert!(expired_res.works.iter().any(|w| w.id == "BV_OLDER_2"));
    assert_eq!(expired_res.pages, 3);
    assert!(expired_res.state.complete);
    assert!(expired_res.state.resume.is_none());
    let recorded_edge = server_edge.requests.lock().unwrap().clone();
    assert!(
        recorded_edge.iter().any(|r| r.query.contains("pn=99")),
        "expected Phase 2 to attempt expired resume cursor pn=99 before falling back"
    );
    assert!(
        recorded_edge.iter().any(|r| r.query.contains("pn=3")),
        "expected Phase 2 to fall back to below cursor pn=3 after 410 on pn=99"
    );

    // YouTube Shorts failure sets 24h retry_after while preserving regular + RSS works
    let yt_bundle = fetch_youtube_works_with_shorts_and_rss(
        &gw_edge,
        "UCmockChannel0000000001",
        WorksListState {
            binding: "UCmockChannel0000000001".into(),
            seen: Vec::new(),
            seen_count_hint: None,
            complete: false,
            resume: None,
            retry_after: None,
        },
        WorksListState {
            binding: "UCmockChannel0000000001".into(),
            seen: Vec::new(),
            seen_count_hint: None,
            complete: false,
            resume: None,
            retry_after: None,
        },
        500,
        now,
        Some(&format!("{}/feeds/videos.xml", server_edge.base_url)),
    )
    .await
    .unwrap();
    assert_eq!(yt_bundle.works.len(), 15);
    assert_eq!(
        yt_bundle.shorts_state.retry_after,
        Some(now + chrono::Duration::seconds(86_400))
    );

    // Next call within 24h skips Shorts HTTP request completely
    let reqs_before = server_edge.requests.lock().unwrap().len();
    let _ = fetch_youtube_works_with_shorts_and_rss(
        &gw_edge,
        "UCmockChannel0000000001",
        yt_bundle.videos_state,
        yt_bundle.shorts_state,
        500,
        now + chrono::Duration::seconds(60),
        Some(&format!("{}/feeds/videos.xml", server_edge.base_url)),
    )
    .await
    .unwrap();
    let new_reqs = &server_edge.requests.lock().unwrap()[reqs_before..];
    assert!(
        !new_reqs
            .iter()
            .any(|r| r.path == "/api/v1/youtube/web/get_channel_short_videos"),
        "Shorts fetch must be skipped within 24h cooldown"
    );
}

fn assert_no_secret_in_gateway_error(err: &GatewayError, secret: &str) {
    let disp = format!("{err}");
    let dbg = format!("{err:?}");
    let json_str = serde_json::to_string(err).unwrap();
    for text in [disp, dbg, json_str] {
        assert!(
            !text.contains(secret),
            "GatewayError leaked secret `{secret}` in: {text}"
        );
    }
}

#[tokio::test]
async fn upstream_error_echoes_secrets_are_redacted_across_monid_and_tikhub() {
    let monid_secret = ["monid", "live", "ECHO_TEST_SECRET_001"].join("_");
    let tikhub_secret = ["tikhub", "ECHO_TEST_SECRET_002"].join("_");
    let ms = monid_secret.clone();
    let ts = tikhub_secret.clone();

    let monid_srv = start_mock_server(move |req, _| {
        if req.path != "/v1/run" {
            return MockReply::json(404, &json!({"error": {"message": "not found"}}));
        }
        let body: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
        let uid = body
            .pointer("/input/queryParams/uid")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        match uid {
            "http_401" => MockReply::json(
                401,
                &json!({"error": {"message": format!("Invalid Bearer {ms}")}}),
            ),
            "http_422" => MockReply::json(
                422,
                &json!({"detail": format!("Bad token {ms} at https://api.monid.ai/v1/run?api_key={ms}")}),
            ),
            "provider_422" => MockReply::json(
                200,
                &json!({
                    "runId": "run_err_422",
                    "status": "COMPLETED",
                    "providerResponse": {
                        "httpStatus": 422,
                        "error": {"message": format!("Upstream rejected Bearer {ms}")}
                    }
                }),
            ),
            "run_failed" => MockReply::json(
                200,
                &json!({
                    "runId": "run_err_fail",
                    "status": "FAILED",
                    "error": {"message": format!("Worker failed with Bearer {ms}")}
                }),
            ),
            _ => MockReply::json(500, &json!({"message": format!("Internal error Bearer {ms}")})),
        }
    })
    .await;

    let tikhub_srv = start_mock_server(move |req, _| {
        if req.path == "/api/v1/bilibili/web/fetch_user_relation_stat" {
            if req.query.contains("uid=http_401") {
                return MockReply::json(
                    401,
                    &json!({"code": 401, "message": format!("Unauthorized Bearer {ts}")}),
                );
            }
            return MockReply::json(
                200,
                &json!({"code": 500, "message": format!("upstream failed for Bearer {ts}")}),
            );
        }
        if req.path == "/api/v1/bilibili/web/fetch_user_post_videos" {
            return MockReply::json(
                200,
                &json!({"code": 500, "message": format!("works failed for Bearer {ts}")}),
            );
        }
        MockReply::json(404, &json!({}))
    })
    .await;

    let monid_gw =
        MonidGateway::with_base_url(SecretString::new(monid_secret.clone()), &monid_srv.base_url)
            .unwrap();
    for uid in [
        "http_401",
        "http_422",
        "provider_422",
        "run_failed",
        "http_500",
    ] {
        let err = monid_gw
            .fetch_account_profile(Platform::Bilibili, uid, false)
            .await
            .unwrap_err();
        assert_no_secret_in_gateway_error(&err, &monid_secret);
    }

    let tikhub_gw = TikHubGateway::with_base_url(
        SecretString::new(tikhub_secret.clone()),
        &tikhub_srv.base_url,
        None,
    )
    .unwrap();
    let tk_prof_200_500 = tikhub_gw
        .fetch_account_profile(Platform::Bilibili, "code_500", false)
        .await
        .unwrap_err();
    assert_no_secret_in_gateway_error(&tk_prof_200_500, &tikhub_secret);

    let tk_prof_401 = tikhub_gw
        .fetch_account_profile(Platform::Bilibili, "http_401", false)
        .await
        .unwrap_err();
    assert_no_secret_in_gateway_error(&tk_prof_401, &tikhub_secret);

    let tk_works_200_500 = tikhub_gw
        .fetch_account_works(Platform::Bilibili, "10000001", WorksOperation::Videos, None)
        .await
        .unwrap_err();
    assert_no_secret_in_gateway_error(&tk_works_200_500, &tikhub_secret);
}

#[tokio::test]
async fn monid_async_poll_respects_poll_deadline_and_preserves_over_u64_max() {
    // 1. Stalled GET /v1/runs/{runId} (600ms) with poll_deadline = 120ms must return RunTimeoutNoRetry < 300ms
    let stall_srv = start_mock_server(|req, _| match (req.method.as_str(), req.path.as_str()) {
        ("POST", "/v1/run") => MockReply::json(
            202,
            &json!({"runId": "run_poll_stall", "status": "RUNNING"}),
        ),
        ("GET", "/v1/runs/run_poll_stall") => {
            let mut r = MockReply::json(
                200,
                &json!({"runId": "run_poll_stall", "status": "RUNNING"}),
            );
            r.delay = Duration::from_millis(600);
            r
        }
        _ => MockReply::json(404, &json!({})),
    })
    .await;

    let stall_gw = MonidGateway::with_base_url(
        SecretString::new("monid_mock_key_stall".to_string()),
        &stall_srv.base_url,
    )
    .unwrap()
    .with_timeouts(
        Some(Duration::from_millis(500)),
        Duration::from_millis(120),
        Duration::from_millis(20),
    );

    let started = std::time::Instant::now();
    let err = stall_gw
        .run_endpoint(
            "/api/v1/bilibili/web/fetch_user_relation_stat",
            MonidRunInput::default(),
            Duration::from_secs(30),
            false,
        )
        .await
        .unwrap_err();
    let elapsed = started.elapsed();
    assert!(
        matches!(err, GatewayError::RunTimeoutNoRetry { .. }),
        "expected RunTimeoutNoRetry, got {err:?}"
    );
    assert!(
        elapsed < Duration::from_millis(300),
        "poll HTTP stall overran poll_deadline: elapsed={elapsed:?}"
    );

    // 2. Async GET /v1/runs/{runId} returning > u64::MAX (18446744073709551616) preserves exact string fidelity
    let async_64_srv = start_mock_server(|req, _| match (req.method.as_str(), req.path.as_str()) {
        ("POST", "/v1/run") => MockReply::json(
            202,
            &json!({"runId": "run_async_over_u64", "status": "RUNNING"}),
        ),
        ("GET", "/v1/runs/run_async_over_u64") => MockReply::json_str(
            200,
            r#"{
                "runId": "run_async_over_u64",
                "status": "COMPLETED",
                "providerResponse": { "httpStatus": 200 },
                "output": {
                    "accounts": [
                        {
                            "username": "v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder",
                            "docID": 18446744073709551616,
                            "feedNonceId": 9007199254740993
                        }
                    ]
                }
            }"#,
        ),
        _ => MockReply::json(404, &json!({})),
    })
    .await;

    let async_64_gw = MonidGateway::with_base_url(
        SecretString::new("monid_mock_key_async64".to_string()),
        &async_64_srv.base_url,
    )
    .unwrap()
    .with_timeouts(
        Some(Duration::from_millis(500)),
        Duration::from_secs(2),
        Duration::from_millis(10),
    );

    let outcome = async_64_gw
        .run_endpoint(
            "/api/v1/wechat_search/v2/fetch_search",
            MonidRunInput::default(),
            Duration::from_secs(30),
            false,
        )
        .await
        .unwrap();
    let acc = outcome.payload["accounts"][0].as_object().unwrap();
    assert_eq!(
        acc["docID"],
        Value::String("18446744073709551616".to_string())
    );
    assert_eq!(
        acc["feedNonceId"],
        Value::String("9007199254740993".to_string())
    );
}

#[tokio::test]
async fn full_6_platform_refresh_covers_shorts_rss_and_media_protocol_e2e() {
    use inchwise_desktop_lib::commands::gateway::{refresh_account_data_with_store, RefreshMode};
    use inchwise_desktop_lib::commands::workspace::build_workspace_snapshot_from_store;
    use inchwise_desktop_lib::media::image_cache::TestImageTransportOverrides;
    use inchwise_desktop_lib::media::protocol::handle_media_request;
    use inchwise_desktop_lib::media::{ImageFolder, RemoteImageCache};
    use inchwise_desktop_lib::state::WorkspaceStore;
    use inchwise_desktop_lib::WorkspaceStartupStatus;
    use std::net::SocketAddr;
    use tauri::http::{Method, Request, StatusCode};

    const TINY_JPEG: &[u8] = &[
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    ];

    let platforms = read_fixture_json("tikhub_platforms.json");
    let platforms_clone = platforms.clone();
    let sample_xml = read_fixture("youtube_rss_sample.xml");
    let expected_key = "tikhub_mock_e2e_6p_key";

    let api_srv = start_mock_server(move |req, _idx| {
        if req.path == "/feeds/videos.xml" {
            return MockReply::bytes(200, "application/atom+xml", sample_xml.as_bytes().to_vec());
        }
        if req.headers.get("authorization").map(String::as_str)
            != Some(&format!("Bearer {expected_key}"))
        {
            return MockReply::json(401, &json!({"code": 401, "message": "unauthorized"}));
        }
        let routes = &platforms_clone["routes"];
        match req.path.as_str() {
            "/api/v1/bilibili/web/fetch_user_post_videos" => {
                if req.query.contains("pn=2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/xiaohongshu/app_v2/get_user_posted_notes" => {
                if req.query.contains("cursor=xhs_cursor_2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/douyin/app/v3/fetch_user_post_videos" => {
                if req.query.contains("max_cursor=1763900000000") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/douyin/web/handler_user_profile_v2" => {
                MockReply::json(200, &routes[&req.path]["found"])
            }
            "/api/v1/wechat_channels/v2/fetch_user_profile" => {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
                if body.get("username").and_then(|v| v.as_str())
                    == Some("v2_zero_placeholder@finder")
                {
                    MockReply::json(200, &routes[&req.path]["zeroPlaceholder"])
                } else {
                    MockReply::json(200, &routes[&req.path]["valid"])
                }
            }
            "/api/v1/wechat_channels/v2/fetch_user_videos" => {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
                if body.get("last_buffer").and_then(|v| v.as_str()) == Some("mock_wx_buffer_2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/youtube/web_v2/get_channel_videos" => {
                if req.query.contains("continuation_token=yt_cont_page2") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            "/api/v1/youtube/web/get_channel_short_videos" => {
                MockReply::json(200, &routes[&req.path]["page1"])
            }
            "/api/v1/tiktok/web/fetch_user_profile" => {
                MockReply::json(200, &routes[&req.path]["found"])
            }
            "/api/v1/tiktok/app/v3/fetch_user_post_videos" => {
                if req.query.contains("max_cursor=1763900000000") {
                    MockReply::json(200, &routes[&req.path]["page2"])
                } else {
                    MockReply::json(200, &routes[&req.path]["page1"])
                }
            }
            _ => {
                if let Some(val) = routes.get(&req.path) {
                    MockReply::json(200, val)
                } else {
                    MockReply::json(404, &json!({"code": 404}))
                }
            }
        }
    })
    .await;

    // Mock CDN server enforcing 403 -> Referer retry for WeChat & TikTok regional CDNs
    let cdn_srv = start_mock_server(|req, _idx| {
        let host = req
            .headers
            .get("host")
            .map(|h| h.split(':').next().unwrap_or(h.as_str()))
            .unwrap_or("");
        let referer = req.headers.get("referer").map(String::as_str);

        if host == "wxapp.tc.qq.com" {
            return MockReply::bytes(403, "text/plain", b"video stream rejected".to_vec());
        }
        if host == "finder.video.qq.com" {
            if !req.query.contains("token=mockTokenABC123")
                && !req.query.contains("token=mockTokenXYZ789")
            {
                return MockReply::bytes(403, "text/plain", b"missing token".to_vec());
            }
            if referer != Some("https://channels.weixin.qq.com/") {
                return MockReply::bytes(403, "text/plain", b"referer required".to_vec());
            }
            return MockReply::bytes(200, "image/jpeg", TINY_JPEG.to_vec());
        }
        if host == "p16-pu-sign-no.tiktokcdn-eu.com" || host == "p16-sign.ibyteimg.com" {
            if referer != Some("https://www.tiktok.com/") {
                return MockReply::bytes(403, "text/plain", b"tiktok referer required".to_vec());
            }
            return MockReply::bytes(200, "image/jpeg", TINY_JPEG.to_vec());
        }
        MockReply::bytes(200, "image/jpeg", TINY_JPEG.to_vec())
    })
    .await;

    let cdn_addr: SocketAddr = cdn_srv
        .base_url
        .strip_prefix("http://")
        .unwrap()
        .parse()
        .unwrap();

    let mut host_addrs = HashMap::new();
    for h in [
        "i0.hdslb.com",
        "sns-avatar-qc.xhscdn.com",
        "sns-img-qc.xhscdn.com",
        "p3.douyinpic.com",
        "wx.qlogo.cn",
        "finder.video.qq.com",
        "wxapp.tc.qq.com",
        "yt3.ggpht.com",
        "i1.ytimg.com",
        "p16-pu-sign-no.tiktokcdn-eu.com",
        "p16-sign.ibyteimg.com",
        "p16-sign-va.tiktokcdn-us.com",
    ] {
        host_addrs.insert(h.to_string(), cdn_addr);
    }

    let tmp = TempDirGuard::new("full_6p_e2e");
    let mut store = WorkspaceStore::open(&tmp.0, true).unwrap();
    let specs = [
        ("B站", "10000001"),
        ("小红书", "640000000000000001000001"),
        ("抖音", "MS4wLjABAAAAmockDouyinSecUid0001"),
        (
            "视频号",
            "v2_060000231003b20faec8c0ec8c1dc6d4cc053230b077@finder",
        ),
        ("YouTube", "UCmockChannel0000000001"),
        ("TikTok", "MS4wLjABAAAAmockTikTokSecUid0001"),
    ];
    let mut created_ids = Vec::new();
    for (plat, binding_id) in specs {
        let acct = store
            .create_account(
                "墨点实验室",
                plat,
                &format!("{plat}主号"),
                None,
                None,
                Some(binding_id),
            )
            .unwrap();
        created_ids.push((plat.to_string(), acct.id));
    }
    let wx_zero_acct = store
        .create_account(
            "墨点实验室",
            "视频号",
            "视频号零粉占位",
            None,
            None,
            Some("v2_zero_placeholder@finder"),
        )
        .unwrap();

    let store_mutex = Mutex::new(Some(store));

    let mut env = BTreeMap::new();
    env.insert("TIKHUB_API_KEY".to_string(), expected_key.to_string());
    let cred_store = Arc::new(CredentialStore::new(CredentialStoreOptions {
        root_dir: Some(tmp.0.clone()),
        is_isolated_root: true,
        allow_keychain: false,
        env,
    }));
    let router =
        GatewayRouter::from_credential_store(Arc::clone(&cred_store), Some(tmp.0.join("budget")))
            .with_base_urls(None, Some(api_srv.base_url.clone()))
            .with_youtube_rss_base_url(Some(format!("{}/feeds/videos.xml", api_srv.base_url)));

    let image_cache = RemoteImageCache::with_test_overrides(
        &tmp.0,
        TestImageTransportOverrides {
            host_addrs,
            allow_http_for_overridden_hosts: true,
        },
        Some(Duration::from_secs(5)),
    );

    // Execute refresh_account_data_with_store across all 6 platforms
    for (plat, acct_id) in &created_ids {
        let res = refresh_account_data_with_store(
            &store_mutex,
            None,
            &router,
            &image_cache,
            acct_id,
            RefreshMode::Smart,
            |_, _, _, _| {},
        )
        .await
        .unwrap_or_else(|e| panic!("refresh failed for {plat}: {e}"));
        assert!(res.followers.is_some(), "expected followers for {plat}");
        assert!(res.works_kept >= 2, "expected works for {plat}");
    }

    // Verify WeChat 0-follower placeholder sets warning & followers=None while rejecting video-stream cover
    let wx_zero_res = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &wx_zero_acct.id,
        RefreshMode::Smart,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(wx_zero_res.followers.is_none());
    assert!(wx_zero_res
        .warning
        .as_deref()
        .unwrap_or("")
        .contains("视频号"));

    // Verify 403 -> Referer retry happened on CDN for WeChat & TikTok, and wxapp video stream was NEVER requested
    {
        let cdn_reqs = cdn_srv.requests.lock().unwrap();
        let host_of = |r: &RecordedRequest| -> String {
            r.headers
                .get("host")
                .map(|h| h.split(':').next().unwrap_or(h.as_str()).to_string())
                .unwrap_or_default()
        };
        assert!(
            !cdn_reqs.iter().any(|r| host_of(r) == "wxapp.tc.qq.com"),
            "wxapp video stream URL must be rejected before fetching as cover"
        );
        assert!(
            cdn_reqs.iter().any(|r| {
                host_of(r) == "finder.video.qq.com"
                    && r.headers.get("referer").map(String::as_str)
                        == Some("https://channels.weixin.qq.com/")
            }),
            "expected finder.video.qq.com 403 -> Referer retry"
        );
        assert!(
            cdn_reqs.iter().any(|r| {
                host_of(r) == "p16-pu-sign-no.tiktokcdn-eu.com"
                    && r.headers.get("referer").map(String::as_str)
                        == Some("https://www.tiktok.com/")
            }),
            "expected TikTok EU CDN 403 -> Referer retry"
        );
        assert!(
            cdn_reqs.iter().any(|r| {
                host_of(r) == "p16-sign.ibyteimg.com"
                    && r.headers.get("referer").map(String::as_str)
                        == Some("https://www.tiktok.com/")
            }),
            "expected TikTok ibyteimg CDN 403 -> Referer retry"
        );
    }

    // Verify WeChat .meta.json omits raw token=... query secret
    let wx_key = RemoteImageCache::work_cover_file_key("视频号", "1489000000000000001");
    let wx_meta_path = image_cache
        .sidecar_meta_path(ImageFolder::WorkCovers, &wx_key)
        .unwrap();
    let wx_meta_raw = std::fs::read_to_string(&wx_meta_path).unwrap();
    assert!(!wx_meta_raw.contains("mockTokenABC123"));
    assert!(!wx_meta_raw.contains("token="));

    // Build WorkspaceSnapshot and verify every platform work cover serves 200 OK via inchwise-media://
    let snapshot = {
        let guard = store_mutex.lock().unwrap();
        let store_ref = guard.as_ref().unwrap();
        build_workspace_snapshot_from_store(
            store_ref,
            WorkspaceStartupStatus {
                ready: true,
                startup_error: None,
            },
            &cred_store,
            Some(&image_cache),
            None,
        )
    };

    for (plat, acct_id) in &created_ids {
        let works = snapshot
            .follower_works
            .get(acct_id)
            .unwrap_or_else(|| panic!("missing snapshot followerWorks for {plat}"));
        assert!(!works.is_empty());

        if plat == "YouTube" {
            let short = works
                .iter()
                .find(|w| w.id == "ShtMock0001")
                .expect("YouTube Shorts work ShtMock0001 missing from snapshot");
            assert_eq!(
                short.url.as_deref(),
                Some("https://www.youtube.com/shorts/ShtMock0001")
            );
            assert_eq!(short.views, Some(48_000));
            assert_eq!(short.likes, Some(1234));
            assert_eq!(short.published_at.as_deref(), Some("2026-11-20T12:00:00Z"));
            for required_yt in ["TKOg6RiC96g", "M0ckLong002", "ShtMock0001"] {
                assert!(
                    works
                        .iter()
                        .find(|w| w.id == required_yt)
                        .and_then(|w| w.cover_url.as_ref())
                        .is_some(),
                    "missing cached coverUrl for YouTube work {required_yt}"
                );
            }
        } else {
            for w in works {
                assert!(
                    w.cover_url.is_some(),
                    "missing cached coverUrl for {plat} work {}",
                    w.id
                );
            }
        }

        for w in works {
            let Some(raw_cover) = w.cover_url.as_deref() else {
                continue;
            };
            // Normalize Windows http(s)://inchwise-media.localhost/ -> inchwise-media://localhost/
            let media_uri = if let Some(rest) = raw_cover
                .strip_prefix("http://inchwise-media.localhost/")
                .or_else(|| raw_cover.strip_prefix("https://inchwise-media.localhost/"))
            {
                format!("inchwise-media://localhost/{rest}")
            } else {
                raw_cover.to_string()
            };
            assert!(
                media_uri.starts_with("inchwise-media://localhost/covers/works/"),
                "unexpected media URI for {plat}: {media_uri}"
            );
            let req = Request::builder()
                .method(Method::GET)
                .uri(&media_uri)
                .body(Vec::new())
                .unwrap();
            let resp = handle_media_request(&tmp.0, req).await;
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "inchwise-media:// failed for {plat} ({media_uri})"
            );
            assert_eq!(resp.body().as_ref(), TINY_JPEG);
        }
    }
}
