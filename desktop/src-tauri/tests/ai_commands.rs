use chrono::{DateTime, Duration as ChronoDuration, TimeZone, Utc};
use inchwise_desktop_lib::ai::asr::{
    build_ffmpeg_asr_args, transcribe_video_file_with_ffmpeg, ASR_SAMPLE_RATE,
};
use inchwise_desktop_lib::ai::benchmark_study::analyze_benchmark_structure;
use inchwise_desktop_lib::ai::client::validate_wav_container;
use inchwise_desktop_lib::ai::comment_insights_ai::{
    parse_ai_comment_insight_response, sanitized_comment_payload, summarize_work_comments_ai,
};
use inchwise_desktop_lib::ai::comments::{
    load_work_comments, safe_name, save_work_comments, LocalCommentInsights, WorkComment,
    WorkCommentFile,
};
use inchwise_desktop_lib::ai::{AiError, DeepSeekClient};
use inchwise_desktop_lib::commands::credentials::{
    get_credential_status_inner, save_credentials_inner, test_ai_connection_inner,
    TestAiConnectionInput,
};
use inchwise_desktop_lib::commands::environment::{
    check_local_environment_with_host, extract_macos_plist_version,
    extract_windows_browser_dir_version, is_node_version_supported, parse_semver_tuple,
    EnvironmentProbeHost, ToolAvailability,
};
use inchwise_desktop_lib::commands::gateway::{
    compute_tikhub_usage, refresh_account_data_with_store, RefreshMode,
};
use inchwise_desktop_lib::commands::media::get_media_playback_url_inner;
use inchwise_desktop_lib::commands::scheduler::{
    execute_scheduler_refresh_followers, execute_scheduler_refresh_works,
};
use inchwise_desktop_lib::commands::workspace::{
    build_workspace_snapshot_from_store, restore_backup_inner,
};
use inchwise_desktop_lib::credentials::{
    CredentialStore, CredentialStoreOptions, DataSourcePreference, SaveCredentialsInput,
    SecretFieldUpdate, SecretString, TextFieldUpdate,
};
use inchwise_desktop_lib::gateway::paging::{
    fetch_youtube_works_with_shorts_and_rss_via_router, FOLLOWER_WORKS_KEPT,
};
use inchwise_desktop_lib::gateway::{
    BoxFuture, ConnectivityStatus, DataGateway, GatewayCandidate, GatewayError, GatewayProfile,
    GatewayRouter, GatewaySource, GatewayWork, GatewayWorkDetail, Platform, WorksCursor,
    WorksOperation, WorksPage,
};
use inchwise_desktop_lib::media::protocol::build_media_url_for_platform;
use inchwise_desktop_lib::media::{DownloadCancelToken, RemoteImageCache};
use inchwise_desktop_lib::scheduler::{
    DailyRefreshExecutor, DailyRefreshScheduler, DailyRefreshSettings, FollowersRefreshOutcome,
    WorksRefreshOutcome,
};
use inchwise_desktop_lib::state::numeric::is_valid_civil_day;
use inchwise_desktop_lib::state::{
    compute_review_checklist, AccountCsvMapping, AccountSnapshotStatus, BenchmarkVideo,
    BenchmarkVideoDownloadState, ChineseNumberParser, DelimitedTable, FollowerWork,
    RecordSnapshotParams, ReviewStepStatus, WorksListState, WorkspaceStore,
};
use inchwise_desktop_lib::{AppConfig, AppPaths, WorkspaceStartupStatus};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Debug, Clone)]
struct RecordedAiRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

#[derive(Debug, Clone)]
struct MockAiResponse {
    status: u16,
    content_type: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl MockAiResponse {
    fn json(status: u16, val: Value) -> Self {
        Self {
            status,
            content_type: "application/json".into(),
            headers: Vec::new(),
            body: serde_json::to_vec(&val).unwrap(),
        }
    }
}

async fn spawn_mock_http<F>(handler: F) -> (SocketAddr, Arc<Mutex<Vec<RecordedAiRequest>>>)
where
    F: Fn(&RecordedAiRequest) -> MockAiResponse + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let rec_clone = Arc::clone(&recorded);
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let rec_clone = Arc::clone(&rec_clone);
            let handler = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut raw = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut header_end = None;
                let mut content_length = 0usize;

                loop {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&tmp[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let head_str = String::from_utf8_lossy(&raw[..pos]);
                            for line in head_str.split("\r\n").skip(1) {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        content_length = v.trim().parse::<usize>().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if raw.len() >= end + content_length {
                            break;
                        }
                    }
                }

                let end = header_end.unwrap_or(raw.len());
                let head_str = String::from_utf8_lossy(&raw[..end]);
                let mut lines = head_str.split("\r\n");
                let req_line = lines.next().unwrap_or("");
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("GET").to_string();
                let path = parts.next().unwrap_or("/").to_string();
                let mut headers = HashMap::new();
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                    }
                }
                let body = raw[end..].to_vec();
                let req = RecordedAiRequest {
                    method,
                    path,
                    headers,
                    body,
                };
                rec_clone.lock().unwrap().push(req.clone());

                let resp = handler(&req);
                let reason = match resp.status {
                    200 => "OK",
                    302 => "Found",
                    400 => "Bad Request",
                    401 => "Unauthorized",
                    422 => "Unprocessable Entity",
                    _ => "Status",
                };
                let mut header_block = format!(
                    "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    resp.status,
                    reason,
                    resp.content_type,
                    resp.body.len()
                );
                for (k, v) in resp.headers {
                    header_block.push_str(&format!("{k}: {v}\r\n"));
                }
                header_block.push_str("\r\n");
                let _ = stream.write_all(header_block.as_bytes()).await;
                let _ = stream.write_all(&resp.body).await;
                let _ = stream.shutdown().await;
            });
        }
    });

    (addr, recorded)
}

fn encode_pcm16_mono_wav(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(data_len + 36).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // Mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

fn utc_hms(y: i32, m: u32, d: u32, h: u32, min: u32, s: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(y, m, d, h, min, s).unwrap()
}

// ============================================================================
// 1. DeepSeekClient Tests
// ============================================================================

#[tokio::test]
async fn deepseek_client_url_validation_redirects_and_secret_redaction() {
    let secret = SecretString::new("sk-test-supersecret-998877".into());

    // Remote insecure http:// must be rejected
    let err = DeepSeekClient::new("http://api.deepseek.com", "deepseek-flash", secret.clone())
        .unwrap_err();
    assert!(matches!(err, AiError::InvalidInput(_)));
    assert!(!err.to_string().contains("sk-test-supersecret"));

    // Userinfo / query / fragment rejected
    for bad in [
        "https://user:pass@api.deepseek.com",
        "https://api.deepseek.com?key=1",
        "https://api.deepseek.com#frag",
        "https://api.deepseek.com/ path",
    ] {
        assert!(DeepSeekClient::new(bad, "deepseek-flash", secret.clone()).is_err());
    }

    // Loopback http:// allowed; redirects rejected without following
    let (addr, recorded) = spawn_mock_http(|req| {
        if req.path == "/models" {
            MockAiResponse {
                status: 302,
                content_type: "text/plain".into(),
                headers: vec![("Location".into(), "https://evil.example.com".into())],
                body: b"redirect".to_vec(),
            }
        } else {
            MockAiResponse::json(401, json!({ "error": { "message": "sk-test-supersecret-998877 bad" } }))
        }
    })
    .await;

    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}", addr.port()),
        "deepseek-flash",
        secret,
    )
    .unwrap();

    let redir_err = client.test_connection().await.unwrap_err();
    assert!(matches!(redir_err, AiError::HttpStatus { status: 302, .. }));
    assert_eq!(recorded.lock().unwrap().len(), 1);

    // Ensure 401 error never exposes raw body or secret
    let auth_err = client.generate_script("sys", "user").await.unwrap_err();
    assert!(matches!(auth_err, AiError::HttpStatus { status: 401, .. }));
    assert!(!auth_err.to_string().contains("sk-test-supersecret"));
}

#[tokio::test]
async fn deepseek_client_models_chat_fallback_truncation_and_asr_v1_dedup() {
    let secret = SecretString::new("sk-mock-key-123456".into());

    let (addr, recorded) = spawn_mock_http(|req| match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/v1/models") => MockAiResponse::json(
            200,
            json!({ "data": [{ "id": "deepseek-flash" }, { "id": "gpt-4o-mini" }] }),
        ),
        ("POST", "/v1/chat/completions") => {
            let body_val: Value = serde_json::from_slice(&req.body).unwrap();
            if body_val.get("safety_check").is_some() || body_val.get("thinking").is_some() {
                // Simulate OpenAI-compatible provider rejecting DeepSeek-only fields with 422
                return MockAiResponse::json(422, json!({ "error": { "message": "unknown field" } }));
            }
            let user_msg = body_val["messages"]
                .as_array()
                .and_then(|arr| arr.last())
                .and_then(|m| m["content"].as_str())
                .unwrap_or("");
            if user_msg.contains("TRUNCATE") {
                MockAiResponse::json(
                    200,
                    json!({
                        "choices": [{
                            "finish_reason": "length",
                            "message": { "content": "half written..." }
                        }]
                    }),
                )
            } else if user_msg.contains("FILTER") {
                MockAiResponse::json(
                    200,
                    json!({
                        "choices": [{
                            "finish_reason": "content_filter",
                            "message": { "content": "blocked" }
                        }]
                    }),
                )
            } else {
                MockAiResponse::json(
                    200,
                    json!({
                        "choices": [{
                            "finish_reason": "stop",
                            "message": { "content": "OK_RESPONSE" }
                        }]
                    }),
                )
            }
        }
        ("POST", "/v1/tools/asr") => {
            let ctype = req.headers.get("content-type").cloned().unwrap_or_default();
            assert!(ctype.starts_with("multipart/form-data; boundary=Inchwise-"));
            let body_lossy = String::from_utf8_lossy(&req.body);
            assert!(body_lossy.contains("name=\"file\"; filename=\"speech.wav\""));
            assert!(body_lossy.contains("Content-Type: audio/wav"));
            MockAiResponse::json(200, json!({ "text": "  第一段语音识别结果  " }))
        }
        other => MockAiResponse::json(404, json!({ "unexpected": format!("{other:?}") })),
    })
    .await;

    // Base URL with trailing /v1 -> /v1/models, /v1/chat/completions, and /v1/tools/asr (NO /v1/v1/)
    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}/v1", addr.port()),
        "gpt-4o-mini",
        secret,
    )
    .unwrap();

    assert_eq!(client.test_connection().await.unwrap(), "连接正常（可用模型 2 个）");

    // 422 OpenAI-compat fallback retry succeeds
    assert_eq!(client.generate_script("sys", "hello").await.unwrap(), "OK_RESPONSE");

    // Truncated response rejected
    let trunc_err = client.generate_script("sys", "TRUNCATE").await.unwrap_err();
    assert!(matches!(trunc_err, AiError::Truncated(_)));

    // Content-filtered response rejected
    let filter_err = client.generate_script("sys", "FILTER").await.unwrap_err();
    assert!(matches!(filter_err, AiError::ContentFiltered(_)));

    // WAV validation & ASR upload
    let wav = encode_pcm16_mono_wav(&[100, -100, 200, -200], ASR_SAMPLE_RATE);
    assert!(validate_wav_container(&wav).is_ok());
    assert!(validate_wav_container(b"RIFF_BAD").is_err());
    assert!(validate_wav_container(&vec![0u8; 8 * 1024 * 1024 + 10]).is_err());
    assert_eq!(client.transcribe_wav(&wav).await.unwrap(), "第一段语音识别结果");

    let reqs = recorded.lock().unwrap();
    assert!(reqs.iter().any(|r| r.path == "/v1/tools/asr"));
    assert!(!reqs.iter().any(|r| r.path.contains("/v1/v1/")));
}

// ============================================================================
// 2. Local & Cloud Comment Insights Tests
// ============================================================================

#[test]
fn local_comment_insights_wordlists_threshold_sort_and_file_security() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(safe_name(".."), "__");
    assert_eq!(safe_name("a/b:c"), "a_b_c");

    let comments = vec![
        WorkComment {
            id: "c1".into(),
            author: "张三".into(),
            text: "这个光影教程讲得清楚，太棒了！光影教程光影教程".into(),
            time: Some(utc_hms(2026, 11, 1, 10, 0, 0)),
            time_approximate: None,
            time_text: None,
            likes: Some(50),
            ip: Some("上海".into()),
            reply_total: None,
            replies: Some(vec![WorkComment {
                id: "r1".into(),
                author: "李四".into(),
                text: "请问光影教程参数怎么调？".into(),
                time: Some(utc_hms(2026, 11, 1, 10, 5, 0)),
                time_approximate: None,
                time_text: None,
                likes: Some(20),
                ip: Some("北京".into()),
                reply_total: None,
                replies: None,
            }]),
        },
        WorkComment {
            id: "c2".into(),
            author: "王五".into(),
            text: "有点啰嗦，但是字幕节奏可以".into(),
            time: Some(utc_hms(2026, 11, 2, 10, 0, 0)),
            time_approximate: None,
            time_text: None,
            likes: Some(5),
            ip: Some("广东".into()),
            reply_total: None,
            replies: None,
        },
    ];

    let file = WorkCommentFile {
        platform: "B站".into(),
        account_id: "acct_1".into(),
        work_id: "BV1xx".into(),
        fetched_at: utc_hms(2026, 11, 2, 12, 0, 0),
        total: Some(3),
        truncated: false,
        closed: Some(false),
        comments: comments.clone(),
        ai_insight: None,
    };
    save_work_comments(dir.path(), &file).unwrap();
    let loaded = load_work_comments(dir.path(), "acct_1", "BV1xx").unwrap().unwrap();
    assert_eq!(loaded.comments.len(), 2);

    let insights = LocalCommentInsights::make(&loaded.comments, 8, 5);
    assert_eq!(insights.total, 3);
    assert_eq!(insights.praise, 1);
    assert_eq!(insights.complaints, 1);
    assert_eq!(insights.question_count, 1);
    assert_eq!(insights.questions[0].likes, 20);
    // "光影教程" appeared in c1 and r1 -> count 2 (per-comment dedup prevented 3x in c1!)
    assert!(insights
        .keywords
        .iter()
        .any(|k| k.word == "光影教程" && k.count == 2));
    // Single-comment words like "字幕" must be filtered out
    assert!(!insights.keywords.iter().any(|k| k.word == "字幕"));
    assert_eq!(
        insights.summary,
        "3 条评论里 1 条在提问 · 夸的 1 条、吐槽 1 条"
    );

    // Symlink rejection check
    #[cfg(unix)]
    {
        let sym_target = dir.path().join("outside.json");
        std::fs::write(&sym_target, b"{}").unwrap();
        let account_dir = dir.path().join("comments").join("acct_sym");
        std::fs::create_dir_all(&account_dir).unwrap();
        std::os::unix::fs::symlink(&sym_target, account_dir.join("w1.json")).unwrap();
        assert!(load_work_comments(dir.path(), "acct_sym", "w1").is_err());
    }
}

#[tokio::test]
async fn cloud_comment_insights_pii_stripping_limits_and_fence_parsing() {
    // 1. Verify PII stripping, ordering (likes DESC, time DESC), 240/160 truncation, and 80 lines / 8000 chars cap
    let mut big_comments = Vec::new();
    for i in 0..90 {
        let mut replies = Vec::new();
        for r in 0..4 {
            replies.push(WorkComment {
                id: format!("rep_{i}_{r}"),
                author: format!("SECRET_REPLY_AUTHOR_{i}_{r}"),
                text: format!("回复内容_{i}_{r}_{}", "字".repeat(200)),
                time: Some(utc_hms(2026, 11, 1, 0, 0, 0)),
                time_approximate: None,
                time_text: None,
                likes: None,
                ip: Some("10.0.0.99".into()),
                reply_total: None,
                replies: None,
            });
        }
        big_comments.push(WorkComment {
            id: format!("cid_{i}"),
            author: format!("SECRET_AUTHOR_{i}"),
            text: format!("评论_{i}_{}", "文".repeat(300)),
            time: Some(utc_hms(2026, 11, 1, 0, 0, 0) + ChronoDuration::seconds(i)),
            time_approximate: None,
            time_text: None,
            likes: Some(i),
            ip: Some("192.168.1.50".into()),
            reply_total: Some(4),
            replies: Some(replies),
        });
    }

    let (lines, count) = sanitized_comment_payload(&big_comments, 80, 8_000);
    assert!(count <= 80);
    let joined = lines.join("\n");
    assert!(joined.chars().count() <= 8_000);
    assert!(!joined.contains("SECRET_AUTHOR"));
    assert!(!joined.contains("SECRET_REPLY_AUTHOR"));
    assert!(!joined.contains("192.168.1.50"));
    assert!(!joined.contains("10.0.0.99"));
    assert!(!joined.contains("cid_"));
    // Highest likes first (89)
    assert!(lines[0].starts_with("[赞 89] "));

    // 2. Verify fenced & prose balanced-brace parsing
    let fenced_prose = "以下是分析结果：\n```json\n{\"praisePoints\":[\"节奏稳\"],\"painPoints\":[],\"topicIdeas\":[\"下期讲剪辑\"],\"nextImprovement\":\"开头直接给结论\"}\n```\n祝好！";
    let parsed =
        parse_ai_comment_insight_response(fenced_prose, 12, utc_hms(2026, 11, 5, 8, 0, 0))
            .unwrap();
    assert_eq!(parsed.praise_points, vec!["节奏稳"]);
    assert_eq!(parsed.topic_ideas, vec!["下期讲剪辑"]);
    assert_eq!(parsed.next_improvement, "开头直接给结论");
    assert_eq!(parsed.analyzed_comment_count, 12);

    let prose_only = "分析如下：{\"praisePoints\":[],\"painPoints\":[\"声音偏小\"],\"topicIdeas\":[],\"nextImprovement\":\"提高人声增益\"}";
    let parsed2 =
        parse_ai_comment_insight_response(prose_only, 5, utc_hms(2026, 11, 5, 8, 0, 0)).unwrap();
    assert_eq!(parsed2.pain_points, vec!["声音偏小"]);

    // 3. End-to-end call against mock server
    let (addr, recorded) = spawn_mock_http(|_req| {
        MockAiResponse::json(
            200,
            json!({
                "choices": [{
                    "finish_reason": "stop",
                    "message": {
                        "content": "```json\n{\"praisePoints\":[\"干货多\"],\"painPoints\":[\"节奏快\"],\"topicIdeas\":[\"进阶篇\"],\"nextImprovement\":\"放慢语速\"}\n```"
                    }
                }]
            }),
        )
    })
    .await;

    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}", addr.port()),
        "deepseek-flash",
        SecretString::new("sk-comment-test-key".into()),
    )
    .unwrap();
    let res = summarize_work_comments_ai(
        &client,
        "测试视频",
        "B站",
        &big_comments[..2],
        utc_hms(2026, 11, 5, 8, 0, 0),
    )
    .await
    .unwrap();
    assert_eq!(res.next_improvement, "放慢语速");
    let body_str = String::from_utf8_lossy(&recorded.lock().unwrap()[0].body).to_string();
    assert!(!body_str.contains("SECRET_AUTHOR"));
}

// ============================================================================
// 3. 5-Module Benchmark Study Tests
// ============================================================================

#[tokio::test]
async fn benchmark_study_truncates_at_12000_chars_and_sends_5_modules() {
    let (addr, recorded) = spawn_mock_http(|_req| {
        MockAiResponse::json(
            200,
            json!({
                "choices": [{
                    "finish_reason": "stop",
                    "message": { "content": "1. 前3秒钩子...\n2. 内容结构...\n3. 情绪转折...\n4. 互动引导...\n5. 可迁移清单..." }
                }]
            }),
        )
    })
    .await;

    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}", addr.port()),
        "deepseek-flash",
        SecretString::new("sk-study-test-key".into()),
    )
    .unwrap();

    let empty_video = BenchmarkVideo {
        id: "bvid_111111111111".into(),
        platform: "抖音".into(),
        source_url: "https://www.douyin.com/video/1".into(),
        canonical_id: Some("1".into()),
        author: "作者".into(),
        title: "   ".into(),
        summary_text: "".into(),
        published_at: None,
        views: None,
        likes: None,
        comments: None,
        shares: None,
        collects: None,
        duration_seconds: None,
        local_video_filename: None,
        cover_filename: None,
        file_size_bytes: None,
        download_state: BenchmarkVideoDownloadState::Pending,
        download_error: None,
        notes: String::new(),
        transcript: "  ".into(),
        ai_breakdown: String::new(),
        source_benchmark_account_id: None,
        added_at: utc_hms(2026, 11, 1, 0, 0, 0),
        updated_at: utc_hms(2026, 11, 1, 0, 0, 0),
    };
    assert!(matches!(
        analyze_benchmark_structure(&client, &empty_video).await,
        Err(AiError::InvalidInput(_))
    ));

    let mut video = empty_video;
    video.title = "测试对标标题".into();
    video.transcript = "字".repeat(12_500);

    let out = analyze_benchmark_structure(&client, &video).await.unwrap();
    assert!(out.contains("前3秒钩子"));

    let req_json: Value = serde_json::from_slice(&recorded.lock().unwrap()[0].body).unwrap();
    let user_prompt = req_json["messages"][1]["content"].as_str().unwrap();
    assert!(user_prompt.contains("[逐字稿已截断，以上为前 12000 字]"));
    assert!(user_prompt.contains("1. 前 3 秒钩子与留人机制"));
    assert!(user_prompt.contains("5. 可迁移借鉴清单（3 条具体可执行动作）"));
    assert!(!user_prompt.contains(&"字".repeat(12_100)));
}

// ============================================================================
// 4. ffmpeg ASR Tests (Mock Native Binary)
// ============================================================================

fn compile_mock_ffmpeg(dir: &Path) -> PathBuf {
    let src = dir.join("mock_ffmpeg.rs");
    let exe_name = if cfg!(windows) {
        "mock_ffmpeg.exe"
    } else {
        "mock_ffmpeg"
    };
    let bin = dir.join(exe_name);
    let code = r#"
use std::path::PathBuf;
fn write_wav(path: &std::path::Path, samples: &[i16]) {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(data_len + 36).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&16000u32.to_le_bytes());
    out.extend_from_slice(&32000u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples { out.extend_from_slice(&s.to_le_bytes()); }
    std::fs::write(path, out).unwrap();
}
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = args.windows(2).find(|w| w[0] == "-i").map(|w| w[1].clone()).unwrap_or_default();
    let pattern = args.last().cloned().unwrap_or_default();
    if input.contains("slow_cancel") {
        std::thread::sleep(std::time::Duration::from_secs(20));
        return;
    }
    let out0 = PathBuf::from(pattern.replace("%04d", "0000"));
    let out1 = PathBuf::from(pattern.replace("%04d", "0001"));
    write_wav(&out0, &[10, 20, 30, 40]);
    write_wav(&out1, &[50, 60, 70, 80]);
}
"#;
    std::fs::write(&src, code).unwrap();
    let status = std::process::Command::new("rustc")
        .arg(&src)
        .arg("-o")
        .arg(&bin)
        .status()
        .expect("rustc must be available to build mock ffmpeg");
    assert!(status.success());
    bin
}

#[tokio::test]
async fn ffmpeg_asr_chunks_progress_stitching_and_cancel_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let mock_ffmpeg = compile_mock_ffmpeg(dir.path());
    let video_file = dir.path().join("sample.mp4");
    std::fs::write(&video_file, b"fake mp4").unwrap();
    let slow_file = dir.path().join("slow_cancel.mp4");
    std::fs::write(&slow_file, b"fake slow mp4").unwrap();

    // Verify exact ffmpeg args
    let args = build_ffmpeg_asr_args(&video_file, dir.path());
    assert!(args.windows(2).any(|w| w == ["-segment_time", "110"]));
    assert!(args.windows(2).any(|w| w == ["-ar", "16000"]));
    assert!(args.windows(2).any(|w| w == ["-ac", "1"]));
    assert!(args.windows(2).any(|w| w == ["-t", "1801"]));

    let call_idx = Arc::new(Mutex::new(0usize));
    let call_idx_srv = Arc::clone(&call_idx);
    let (addr, _) = spawn_mock_http(move |_req| {
        let mut n = call_idx_srv.lock().unwrap();
        *n += 1;
        MockAiResponse::json(200, json!({ "text": format!("片段{}", *n) }))
    })
    .await;

    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}", addr.port()),
        "deepseek-flash",
        SecretString::new("sk-asr-test-key".into()),
    )
    .unwrap();

    let progress = Arc::new(Mutex::new(Vec::new()));
    let prog_cb = Arc::clone(&progress);
    let cancel = DownloadCancelToken::new();

    let text = transcribe_video_file_with_ffmpeg(
        &video_file,
        &mock_ffmpeg,
        &client,
        &cancel,
        move |done, total| prog_cb.lock().unwrap().push((done, total)),
    )
    .await
    .unwrap();

    assert_eq!(text, "[00:00] 片段1\n[00:00] 片段2");
    assert_eq!(*progress.lock().unwrap(), vec![(1, 2), (2, 2)]);

    // Cancellation kills ffmpeg & cleans up temp dir
    let cancel_tok = DownloadCancelToken::new();
    let trigger = cancel_tok.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        trigger.cancel();
    });
    let cancel_res = transcribe_video_file_with_ffmpeg(
        &slow_file,
        &mock_ffmpeg,
        &client,
        &cancel_tok,
        |_, _| {},
    )
    .await;
    assert!(matches!(cancel_res, Err(AiError::Cancelled)));
}

#[test]
fn asr_timed_chunk_offsets_and_sentence_segmentation() {
    use inchwise_desktop_lib::ai::asr::format_chunk_with_timestamps;
    use inchwise_desktop_lib::ai::client::{AsrSegment, AsrTranscription};

    // 1. Plain-text ASR fallback splits sentences cleanly and distributes across chunk duration
    let chunk0 = AsrTranscription {
        text: "朋友们大家好。我今天来到墨西哥！这里有很多辣椒。".to_string(),
        segments: Vec::new(),
    };
    let chunk1 = AsrTranscription {
        text: "第二段开始测试。".to_string(),
        segments: Vec::new(),
    };
    let lines0 = format_chunk_with_timestamps(&chunk0, 0.0, 110.0);
    assert_eq!(lines0.len(), 3);
    assert!(lines0[0].starts_with("[00:00] 朋友们大家好。"));
    assert!(lines0[1].starts_with("[00:"));
    assert_ne!(&lines0[1][..7], "[00:00]");
    assert!(lines0[2].starts_with("[01:"));

    let lines1 = format_chunk_with_timestamps(&chunk1, 110.0, 60.0);
    assert_eq!(lines1, vec!["[01:50] 第二段开始测试。".to_string()]);

    // 2. Native API segments offset accurately by chunk_start_secs
    let structured = AsrTranscription {
        text: "ignored".to_string(),
        segments: vec![
            AsrSegment {
                start: 3.2,
                end: Some(8.0),
                text: "原生时间段一。".to_string(),
            },
            AsrSegment {
                start: 14.5,
                end: Some(20.0),
                text: "原生时间段二。".to_string(),
            },
        ],
    };
    let seg_lines = format_chunk_with_timestamps(&structured, 110.0, 60.0);
    assert_eq!(
        seg_lines,
        vec![
            "[01:53] 原生时间段一。".to_string(),
            "[02:04] 原生时间段二。".to_string(),
        ]
    );
}

// ============================================================================
// 5. Full state.json CRUD, Guards, CSV, Reviews, Schedules & Benchmarks
// ============================================================================

#[test]
fn state_mutations_full_crud_guards_csv_schedules_and_benchmarks() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let now = utc_hms(2026, 11, 20, 10, 0, 0);

    // 1. Accounts + Brand Rename + Bindings + Delete/Undo
    let acct = store
        .create_account(
            "BrandA",
            "B站",
            "UP主A",
            Some("https://space.bilibili.com/123"),
            Some("note"),
            Some("123"),
        )
        .unwrap();
    let acct2 = store
        .create_account("BrandA", "YouTube", "YT-A", None, None, Some("UC1234567890123456789012"))
        .unwrap();
    let renamed = store.rename_brand("BrandA", "BrandB").unwrap();
    assert!(renamed.iter().all(|a| a.brand == "BrandB"));
    assert!(!store.set_account_enabled(&acct2.id, false).unwrap().enabled);
    store
        .state_mut()
        .set_works_fetched_day(&acct.id, "2026-11-20");
    store.persist("test_works_fetched_day").unwrap();

    let tomb = store.delete_account_for_undo(&acct.id).unwrap();
    assert!(store.state().find_account(&acct.id).is_none());
    assert!(!store.state().works_fetched_days().contains_key(&acct.id));
    let restored = store.restore_deleted_account(&tomb).unwrap();
    assert_eq!(restored.id, acct.id);
    assert_eq!(
        store.state().works_fetched_days().get(&acct.id),
        Some(&"2026-11-20".to_string())
    );
    assert_eq!(
        store.state().platform_bindings().get(&acct.id).unwrap().id,
        "123"
    );

    // Unbind & rebind
    assert!(store.unbind_account(&acct.id).unwrap());
    store
        .bind_account(&acct.id, "B站", "456", Some("UP主A改"), None)
        .unwrap();

    // 2. ChineseNumberParser + Snapshot Guards
    assert_eq!(ChineseNumberParser::parse_int("2.5万", "粉丝").unwrap(), 25_000);
    assert_eq!(ChineseNumberParser::normalize_date("2026/11/5").unwrap(), "2026-11-05");

    // Active snapshot on 2026-11-18 with 1000 followers
    let manual = store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: acct.id.clone(),
                date: "2026-11-18".into(),
                followers: 1000,
                views: Some(5000),
                likes: None,
                works: None,
                source: "manual".into(),
                captured_at: Some("2026-11-18T10:00:00Z".into()),
                status_override: None,
                submitted_by: None,
                submitted_at: None,
            replace_snapshot_id: None,
            },
            now,
        )
        .unwrap();
    assert_eq!(manual.snapshot.unwrap().status, AccountSnapshotStatus::Active);

    // Zero guard: api:Monid reporting 0 followers after non-zero -> demoted to pending!
    let zero_guard = store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: acct.id.clone(),
                date: "2026-11-19".into(),
                followers: 0,
                views: None,
                likes: None,
                works: None,
                source: "api:Monid".into(),
                captured_at: Some("2026-11-19T10:00:00Z".into()),
                status_override: None,
                submitted_by: None,
                submitted_at: None,
            replace_snapshot_id: None,
            },
            now,
        )
        .unwrap();
    assert!(zero_guard.conflict_pending);
    assert_eq!(
        zero_guard.snapshot.unwrap().status,
        AccountSnapshotStatus::Pending
    );

    // Browser capture on manual day with different count -> pending, newerActive conflict on approve!
    let browser_conflict = store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: acct.id.clone(),
                date: "2026-11-18".into(),
                followers: 1050,
                views: None,
                likes: None,
                works: None,
                source: "browser:bilibili".into(),
                captured_at: Some("2026-11-18T09:00:00Z".into()),
                status_override: None,
                submitted_by: None,
                submitted_at: None,
            replace_snapshot_id: None,
            },
            now,
        )
        .unwrap();
    let pending_id = browser_conflict.snapshot.unwrap().id;
    let pending_list = store.list_pending_snapshots(Some(&acct.id));
    assert!(pending_list
        .iter()
        .any(|p| p.snapshot.id == pending_id && p.newer_active_conflict.is_some()));

    // Non-forced approve rejects due to newerActive
    let rejected = store.approve_pending_snapshot(&pending_id, false, now).unwrap();
    assert_eq!(rejected.status, AccountSnapshotStatus::Rejected);
    assert!(rejected.previous_values_note.contains("没有采用"));

    // 3. CSV parser + preview + commit
    let table = DelimitedTable::parse("\u{FEFF}日期,粉丝,播放\r\n2026-11-18,1200,8000\r\n2026-11-20,1.5万,\r\n", None).unwrap();
    assert_eq!(table.headers, vec!["日期", "粉丝", "播放"]);
    assert_eq!(table.rows.len(), 2);

    let mapping = AccountCsvMapping {
        name: "B站模板".into(),
        platform: "B站".into(),
        date_column: "日期".into(),
        followers_column: "粉丝".into(),
        views_column: "播放".into(),
        likes_column: String::new(),
        works_column: String::new(),
    };
    store.save_csv_mapping(mapping.clone()).unwrap();
    let preview = store
        .preview_csv_import(
            "日期,粉丝,播放\n2026-11-18,1200,8000\n2026-11-20,1.5万,\n坏日期,100,\n",
            &acct.id,
            &mapping,
        )
        .unwrap();
    assert_eq!(preview.will_overwrite_count, 1);
    assert_eq!(preview.will_insert_count, 1);
    assert_eq!(preview.invalid_rows.len(), 1);
    let imported = store
        .commit_csv_import(
            "日期,粉丝,播放\n2026-11-18,1200,8000\n2026-11-20,1.5万,\n",
            &acct.id,
            &mapping,
            "data.csv",
            None,
            None,
            now,
        )
        .unwrap();
    assert_eq!(imported, 2);

    // 4. Work reviews (auto-prune empty + checklist) + followerWorks merge + growth history
    let review = store
        .save_work_review("B站:w1", None, "节奏慢", "", now)
        .unwrap()
        .unwrap();
    let checklist = compute_review_checklist(dir.path(), Some(&review));
    assert_eq!(checklist.step1_compare, ReviewStepStatus::Done);
    assert_eq!(checklist.step2_watch, ReviewStepStatus::Todo);
    assert_eq!(checklist.step3_notes, ReviewStepStatus::Partial);
    // Auto-prune when emptied
    assert!(store.save_work_review("B站:w1", None, "  ", "", now).unwrap().is_none());
    assert!(!store.state().work_reviews().contains_key("B站:w1"));

    store.state_mut().merge_follower_works(
        &acct.id,
        "B站",
        "456",
        None,
        vec![FollowerWork {
            id: "w1".into(),
            title: "教程发布".into(),
            url: None,
            published_at: Some(utc_hms(2026, 11, 19, 12, 0, 0)),
            views: Some(2000),
            likes: Some(100),
            comments: None,
            shares: None,
            collects: None,
        }],
        WorksListState {
            binding: "456".into(),
            seen: vec!["w1".into()],
            seen_count_hint: None,
            complete: true,
            resume: None,
            retry_after: None,
        },
        now,
    );
    assert_eq!(
        store.state().follower_work_history()[&acct.id]["w1"].len(),
        1
    );

    // 5. Publish schedules CRUD + ±1 day reconciliation
    let sched = store
        .create_publish_schedule(
            "教程发布",
            "BrandB",
            vec!["B站".into(), "YouTube".into()],
            "2026-11-20",
            Some("已排期"),
            None,
            None,
            None,
            now,
        )
        .unwrap();
    let rec_res = store.state().reconcile_publish_schedules(None);
    assert_eq!(
        rec_res.reconciled.get(&sched.id).unwrap().get("B站").unwrap().work_id,
        "w1"
    );
    // Unmatched YouTube slot remains in calendar_entries
    assert_eq!(rec_res.calendar_entries.len(), 1);
    assert_eq!(rec_res.calendar_entries[0].platform, "YouTube");

    // 6. Benchmark accounts (20 cap) & videos (200 cap + local attach/remove preserving notes)
    let ba = store
        .add_benchmark_account("抖音", "MS4_BENCH_1", "对标博主", None, now)
        .unwrap();
    store
        .record_benchmark_refresh(&ba.id, Some(99_000), None, None, now)
        .unwrap();
    assert_eq!(store.state().benchmark_snapshots()[&ba.id][0].followers, 99_000);

    let bv = store
        .add_benchmark_video(
            "抖音",
            "https://www.douyin.com/video/7399123456789012345",
            Some("7399123456789012345"),
            "对标博主",
            "测试视频",
            "",
            None,
            None,
            None,
            None,
            None,
            None,
            Some(&ba.id),
            now,
        )
        .unwrap();
    store
        .update_benchmark_video(&bv.id, now, |v| {
            v.notes = "[00:10] 黄金钩子".into();
            v.transcript = "逐字稿".into();
        })
        .unwrap();

    let local_mp4 = dir.path().join("import.mp4");
    std::fs::write(&local_mp4, b"MP4_BYTES_DATA").unwrap();
    let attached = store.attach_local_benchmark_video(&bv.id, &local_mp4, now).unwrap();
    assert_eq!(attached.download_state, BenchmarkVideoDownloadState::Ready);
    assert!(dir
        .path()
        .join("benchmarks/videos")
        .join(attached.local_video_filename.as_ref().unwrap())
        .is_file());

    let stripped = store.remove_benchmark_video_local_file(&bv.id, now).unwrap();
    assert_eq!(stripped.download_state, BenchmarkVideoDownloadState::Pending);
    assert_eq!(stripped.notes, "[00:10] 黄金钩子");
    assert_eq!(stripped.transcript, "逐字稿");

    // 7. Backups & restore traversal guard
    let backup_path = store.create_backup().unwrap();
    let backup_name = backup_path.file_name().unwrap().to_str().unwrap().to_string();
    assert!(restore_backup_inner(&mut store, "../state.json").is_err());
    assert!(restore_backup_inner(&mut store, &backup_name).is_ok());
}

// ============================================================================
// 6. Gateway Refresh, Credentials Masking, Media URLs & Environment Check
// ============================================================================

struct MockGatewayImpl;

impl DataGateway for MockGatewayImpl {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }

    fn search_users<'a>(
        &'a self,
        _platform: Platform,
        _keyword: &'a str,
        _cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn resolve_account<'a>(
        &'a self,
        _platform: Platform,
        _input: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn fetch_account_profile<'a>(
        &'a self,
        _platform: Platform,
        account_id: &'a str,
        _include_avatar_backfill: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        let aid = account_id.to_string();
        Box::pin(async move {
            Ok(GatewayProfile {
                account_id: aid,
                name: Some("YT频道".into()),
                handle: Some("@yt".into()),
                avatar_url: None,
                followers: Some(42_000),
                followers_hidden: false,
                source: GatewaySource::Monid,
            })
        })
    }

    fn fetch_account_works<'a>(
        &'a self,
        _platform: Platform,
        _account_id: &'a str,
        op: WorksOperation,
        _cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        Box::pin(async move {
            let id = match op {
                WorksOperation::Videos => "vid_1",
                WorksOperation::Shorts => "short_1",
            };
            Ok(WorksPage {
                works: vec![GatewayWork {
                    id: id.into(),
                    title: format!("Work {id}"),
                    url: None,
                    published_at: Some(utc_hms(2026, 11, 18, 8, 0, 0)),
                    views: Some(500),
                    likes: Some(40),
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                }],
                next_cursor: None,
                author_name: Some("YT频道".into()),
                author_avatar_url: None,
                source: GatewaySource::Monid,
            })
        })
    }

    fn fetch_work_detail<'a>(
        &'a self,
        _platform: Platform,
        _share_url_or_id: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        Box::pin(async { Err(GatewayError::UnsupportedPlatform(Platform::YouTube)) })
    }

    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async {
            Ok(ConnectivityStatus {
                source: GatewaySource::Monid,
                ok: true,
                balance_usd: Some(5.0),
                held_usd: Some(0.0),
                free_credit_usd: None,
                currency: "USD".into(),
                account_label: Some("mock".into()),
                topup_url: None,
                monthly_quota_used: None,
                monthly_quota_limit: None,
                summary: "连接正常".into(),
            })
        })
    }
}

#[tokio::test]
async fn gateway_router_refresh_youtube_bundle_and_credential_masking() {
    let dir = tempfile::tempdir().unwrap();
    let store = WorkspaceStore::open(dir.path(), true).unwrap();
    let cred_store = CredentialStore::new(CredentialStoreOptions {
        root_dir: Some(dir.path().to_path_buf()),
        is_isolated_root: true,
        allow_keychain: false,
        env: BTreeMap::new(),
    });

    // Save sensitive keys & verify zero plaintext leak in status/snapshot/errors
    let secret_monid = "monid_live_topsecret_9999";
    let secret_ai = "sk-topsecret-ai-8888";
    let status = save_credentials_inner(
        &cred_store,
        SaveCredentialsInput {
            monid_api_key: Some(SecretFieldUpdate::Set(secret_monid.into())),
            tikhub_api_key: None,
            ai_api_key: Some(SecretFieldUpdate::Set(secret_ai.into())),
            ai_base_url: Some(TextFieldUpdate::Set("http://remote-insecure.example.com".into())),
            ai_model: None,
            data_source: Some(DataSourcePreference::Auto),
            prefer_local_file: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let status_json = serde_json::to_string(&status).unwrap();
    assert!(!status_json.contains(secret_monid));
    assert!(!status_json.contains(secret_ai));
    assert!(!serde_json::to_string(&get_credential_status_inner(&cred_store))
        .unwrap()
        .contains(secret_ai));

    // test_ai_connection_inner rejects remote insecure http:// without leaking key
    let ai_err = test_ai_connection_inner(&cred_store, TestAiConnectionInput::default())
        .await
        .unwrap_err();
    assert!(!ai_err.contains(secret_ai));

    // Mock GatewayRouter refresh + YouTube Shorts+RSS via router
    let router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(MockGatewayImpl)),
        None,
    );
    let yt_bundle = fetch_youtube_works_with_shorts_and_rss_via_router(
        &router,
        "UC1234567890123456789012",
        WorksListState {
            binding: "UC1234567890123456789012".into(),
            seen: Vec::new(),
            seen_count_hint: None,
            complete: false,
            resume: None,
            retry_after: None,
        },
        WorksListState {
            binding: "UC1234567890123456789012".into(),
            seen: Vec::new(),
            seen_count_hint: None,
            complete: false,
            resume: None,
            retry_after: None,
        },
        FOLLOWER_WORKS_KEPT,
        utc_hms(2026, 11, 20, 10, 0, 0),
        Some("http://127.0.0.1:1"),
    )
    .await
    .unwrap();
    assert_eq!(yt_bundle.works.len(), 2);

    let mutex = Mutex::new(Some(store));
    let acct_id = {
        let mut g = mutex.lock().unwrap();
        let s = g.as_mut().unwrap();
        s.create_account("B1", "YouTube", "YT", None, None, Some("UC1234567890123456789012"))
            .unwrap()
            .id
    };
    let image_cache = RemoteImageCache::new(dir.path());
    let refresh_res = refresh_account_data_with_store(
        &mutex,
        None,
        &router,
        &image_cache,
        &acct_id,
        RefreshMode::Smart,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert_eq!(refresh_res.followers, Some(42_000));
    assert!(refresh_res.works_kept >= 1);

    // Snapshot & TikHub usage check
    let config = AppConfig {
        paths: AppPaths {
            root_dir: dir.path().to_path_buf(),
            state_file: dir.path().join("state.json"),
            is_isolated_root: true,
        },
        version: "1.1.2",
    };
    let usage = compute_tikhub_usage(&config).unwrap();
    assert_eq!(usage.used, 0);
    assert_eq!(usage.limit, 5000);

    let g = mutex.lock().unwrap();
    let snap = build_workspace_snapshot_from_store(
        g.as_ref().unwrap(),
        WorkspaceStartupStatus {
            ready: true,
            startup_error: None,
        },
        &cred_store,
        Some(&image_cache),
        None,
    );
    let snap_json = serde_json::to_string(&snap).unwrap();
    assert!(!snap_json.contains(secret_monid));
    assert!(!snap_json.contains(secret_ai));
}

struct MockEnvHost {
    has_ytdlp: bool,
    node_version: Option<&'static str>,
    browser: Option<(&'static str, &'static str, Option<&'static str>)>,
}

impl EnvironmentProbeHost for MockEnvHost {
    fn find_binary_path(&self, name: &str) -> Option<PathBuf> {
        if name == "yt-dlp" && self.has_ytdlp {
            Some(PathBuf::from("/usr/local/bin/yt-dlp"))
        } else if name == "ffmpeg" {
            Some(PathBuf::from("/usr/local/bin/ffmpeg"))
        } else {
            None
        }
    }

    fn run_version_command(
        &self,
        executable: &Path,
        _args: &[&str],
        _timeout: Duration,
    ) -> Option<String> {
        let s = executable.to_string_lossy();
        if s.contains("yt-dlp") {
            Some("2026.10.01".into())
        } else if s.contains("ffmpeg") {
            Some("ffmpeg version 7.1 Copyright".into())
        } else if s.contains("node") {
            self.node_version.map(ToString::to_string)
        } else {
            None
        }
    }

    fn find_node_candidates(&self) -> Vec<PathBuf> {
        if self.node_version.is_some() {
            vec![PathBuf::from("/opt/homebrew/bin/node")]
        } else {
            Vec::new()
        }
    }

    fn find_browser(&self) -> Option<(String, PathBuf, Option<String>)> {
        self.browser
            .map(|(n, p, v)| (n.into(), PathBuf::from(p), v.map(ToString::to_string)))
    }
}

#[test]
fn media_playback_url_and_local_environment_checks() {
    assert_eq!(
        build_media_url_for_platform("benchmarks/videos/bvid_123.mp4", false, false).unwrap(),
        "inchwise-media://localhost/benchmarks/videos/bvid_123.mp4"
    );
    assert_eq!(
        build_media_url_for_platform("benchmarks/videos/bvid_123.mp4", true, false).unwrap(),
        "http://inchwise-media.localhost/benchmarks/videos/bvid_123.mp4"
    );
    assert!(get_media_playback_url_inner("../state.json").is_err());

    assert_eq!(parse_semver_tuple("v22.5.1"), Some((22, 5, 1)));
    assert!(is_node_version_supported(22, 5));
    assert!(!is_node_version_supported(22, 4));
    assert_eq!(
        extract_macos_plist_version(
            "<dict><key>CFBundleShortVersionString</key><string>131.0.6778</string></dict>"
        )
        .as_deref(),
        Some("131.0.6778")
    );

    let report_outdated = check_local_environment_with_host(&MockEnvHost {
        has_ytdlp: false,
        node_version: Some("v20.18.0"),
        browser: Some((
            "Microsoft Edge",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            Some("131.0.0.1"),
        )),
    });
    assert_eq!(report_outdated.ready_count, 2); // ffmpeg + Edge
    assert_eq!(
        report_outdated.tools.iter().find(|t| t.id == "yt-dlp").unwrap().status,
        ToolAvailability::Missing
    );
    assert_eq!(
        report_outdated.tools.iter().find(|t| t.id == "node").unwrap().status,
        ToolAvailability::Outdated
    );
    assert_eq!(
        report_outdated.tools.iter().find(|t| t.id == "chrome").unwrap().status,
        ToolAvailability::Ready
    );
}

#[test]
fn agent_inbox_benchmark_limits_and_force_approve_checks() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let now = utc_hms(2026, 11, 22, 9, 0, 0);

    let acct = store
        .create_account("B1", "抖音", "DY", None, None, Some("MS4_DY_1"))
        .unwrap();

    // Active snapshot at 12:00
    store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: acct.id.clone(),
                date: "2026-11-22".into(),
                followers: 5000,
                views: None,
                likes: None,
                works: None,
                source: "api:Monid".into(),
                captured_at: Some("2026-11-22T12:00:00Z".into()),
                status_override: None,
                submitted_by: None,
                submitted_at: None,
            replace_snapshot_id: None,
            },
            now,
        )
        .unwrap();

    // Agent inbox: one valid JSON + one invalid JSON
    let inbox = dir.path().join("inbox").join("accounts");
    std::fs::create_dir_all(&inbox).unwrap();
    std::fs::write(
        inbox.join("01_valid.json"),
        serde_json::to_vec(&json!({
            "source": "agent:openclaw",
            "snapshots": [{
                "accountId": acct.id,
                "date": "2026-11-22",
                "followers": "5.2千",
                "capturedAt": "2026-11-22T08:00:00Z"
            }]
        }))
        .unwrap(),
    )
    .unwrap();
    std::fs::write(inbox.join("02_bad.json"), b"{bad json").unwrap();

    let report = store.scan_agent_inbox(now).unwrap();
    assert_eq!(report.imported_count, 1);
    assert_eq!(report.processed_files, vec!["01_valid.json"]);
    assert_eq!(report.rejected_files, vec!["02_bad.json"]);
    assert!(dir
        .path()
        .join("inbox/rejected/02_bad.json.reason.txt")
        .is_file());

    let pending = store.list_pending_snapshots(Some(&acct.id));
    assert_eq!(pending.len(), 1);
    assert!(pending[0].newer_active_conflict.is_some());

    // Force approve overrides newerActive and records audit note
    let approved = store
        .approve_pending_snapshot(&pending[0].snapshot.id, true, now)
        .unwrap();
    assert_eq!(approved.status, AccountSnapshotStatus::Active);
    assert_eq!(approved.followers, 5200);
    assert!(approved.previous_values_note.contains("覆盖前"));

    // Benchmark accounts 20-cap
    for i in 0..20 {
        store
            .add_benchmark_account("B站", &format!("1000{i}"), &format!("Up{i}"), None, now)
            .unwrap();
    }
    assert!(store
        .add_benchmark_account("B站", "100020", "Up20", None, now)
        .is_err());

    // Benchmark videos 200-cap + delete cleanup
    for i in 0..200 {
        store
            .add_benchmark_video(
                "B站",
                &format!("https://www.bilibili.com/video/BV1xx411c{i:03}"),
                Some(&format!("BV1xx411c{i:03}")),
                "A",
                "T",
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
    }
    assert!(store
        .add_benchmark_video(
            "B站",
            "https://www.bilibili.com/video/BV1xx411c999",
            Some("BV1xx411c999"),
            "A",
            "T",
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
        .is_err());

    let first_vid = store.state().benchmark_videos()[0].id.clone();
    let local_mp4 = dir.path().join("clip.mp4");
    std::fs::write(&local_mp4, b"CLIP_DATA").unwrap();
    let attached = store
        .attach_local_benchmark_video(&first_vid, &local_mp4, now)
        .unwrap();
    let video_path = dir
        .path()
        .join("benchmarks/videos")
        .join(attached.local_video_filename.unwrap());
    assert!(video_path.is_file());
    assert!(store.delete_benchmark_video(&first_vid, true).unwrap());
    assert!(!video_path.exists());
}

struct HiddenWeChatGateway;

impl DataGateway for HiddenWeChatGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }
    fn search_users<'a>(
        &'a self,
        _p: Platform,
        _k: &'a str,
        _c: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn resolve_account<'a>(
        &'a self,
        _p: Platform,
        _i: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn fetch_account_profile<'a>(
        &'a self,
        _p: Platform,
        _id: &'a str,
        _av: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        Box::pin(async { Err(GatewayError::WeChatFollowersHidden) })
    }
    fn fetch_account_works<'a>(
        &'a self,
        _p: Platform,
        _id: &'a str,
        _op: WorksOperation,
        _c: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        Box::pin(async {
            Ok(WorksPage {
                works: vec![GatewayWork {
                    id: "wx_1".into(),
                    title: "视频号作品".into(),
                    url: None,
                    published_at: Some(utc_hms(2026, 11, 20, 8, 0, 0)),
                    views: Some(0), // Must be hidden -> None on 视频号!
                    likes: Some(88),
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
        _p: Platform,
        _s: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        Box::pin(async { Err(GatewayError::UnsupportedPlatform(Platform::WeChatChannels)) })
    }
    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async { Err(GatewayError::NotConfigured(GatewaySource::Monid)) })
    }
}

#[tokio::test]
async fn wechat_hidden_followers_and_models_error_envelope() {
    // 1. DeepSeekClient GET /models non-null error envelope rejected
    let (addr, _) = spawn_mock_http(|_req| {
        MockAiResponse::json(
            200,
            json!({ "error": { "code": "gateway_timeout_error" }, "data": [] }),
        )
    })
    .await;
    let client = DeepSeekClient::new(
        &format!("http://localhost:{}", addr.port()),
        "deepseek-flash",
        SecretString::new("sk-envelope-test".into()),
    )
    .unwrap();
    assert!(matches!(client.test_connection().await, Err(AiError::Timeout(_))));

    // 2. Refresh account continues works when WeChatFollowersHidden, and views==0 -> None
    let dir = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let acct = store
        .create_account("B1", "视频号", "WX", None, None, Some("v2_abc@finder"))
        .unwrap();
    let mutex = Mutex::new(Some(store));
    let router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(HiddenWeChatGateway)),
        None,
    );
    let cache = RemoteImageCache::new(dir.path());

    let res = refresh_account_data_with_store(
        &mutex,
        None,
        &router,
        &cache,
        &acct.id,
        RefreshMode::Smart,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(res.followers.is_none());
    assert!(res.warning.unwrap().contains("视频号"));
    assert_eq!(res.works_kept, 1);

    let g = mutex.lock().unwrap();
    let works = g.as_ref().unwrap().state().follower_works(&acct.id);
    assert_eq!(works[0].work.views, None);
    assert_eq!(works[0].work.likes, Some(88));
}

// ============================================================================
// 7. Iteration 2 Remediation Regression Tests
// ============================================================================

#[test]
fn remediation_symlink_escapes_and_non_dir_guards_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let now = utc_hms(2026, 11, 25, 10, 0, 0);

    let bv = store
        .add_benchmark_video(
            "抖音",
            "https://www.douyin.com/video/7399123456789012999",
            Some("7399123456789012999"),
            "Tester",
            "Symlink Guard Test",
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

    let src_mp4 = dir.path().join("source.mp4");
    std::fs::write(&src_mp4, b"VALID_MP4_PAYLOAD").unwrap();
    let victim_name = format!("{}.mp4", bv.id);
    let outside_victim = outside.path().join(&victim_name);
    std::fs::write(&outside_victim, b"KEEP_ME").unwrap();

    #[cfg(unix)]
    {
        // 1. Symlinked <root>/benchmarks directory must be rejected by attach
        let bench_path = dir.path().join("benchmarks");
        std::os::unix::fs::symlink(outside.path(), &bench_path).unwrap();
        assert!(store
            .attach_local_benchmark_video(&bv.id, &src_mp4, now)
            .is_err());
        assert_eq!(std::fs::read(&outside_victim).unwrap(), b"KEEP_ME");
        std::fs::remove_file(&bench_path).unwrap();

        // 2. Real <root>/benchmarks + symlinked <root>/benchmarks/videos must be rejected
        // by attach, remove_benchmark_video_local_file, and delete_benchmark_video
        std::fs::create_dir_all(&bench_path).unwrap();
        let videos_path = bench_path.join("videos");
        std::os::unix::fs::symlink(outside.path(), &videos_path).unwrap();

        assert!(store
            .attach_local_benchmark_video(&bv.id, &src_mp4, now)
            .is_err());
        assert_eq!(std::fs::read(&outside_victim).unwrap(), b"KEEP_ME");

        store
            .update_benchmark_video(&bv.id, now, |v| {
                v.local_video_filename = Some(victim_name.clone());
                v.download_state = BenchmarkVideoDownloadState::Ready;
            })
            .unwrap();
        assert!(store.remove_benchmark_video_local_file(&bv.id, now).is_err());
        assert_eq!(std::fs::read(&outside_victim).unwrap(), b"KEEP_ME");
        assert!(store.delete_benchmark_video(&bv.id, true).is_err());
        assert!(outside_victim.exists());
        assert_eq!(std::fs::read(&outside_victim).unwrap(), b"KEEP_ME");
        assert!(store
            .state()
            .benchmark_videos()
            .iter()
            .any(|v| v.id == bv.id));

        std::fs::remove_file(&videos_path).unwrap();
        std::fs::remove_dir_all(&bench_path).unwrap();

        // 3. Symlinked <root>/backups directory must be rejected by restore_backup_inner
        let backup_name = "state-58f371ae-081f-4237-8af9-58b542ba651b.json";
        let real_backup = store.create_backup().unwrap();
        let outside_backup = outside.path().join(backup_name);
        std::fs::copy(&real_backup, &outside_backup).unwrap();

        let backups_dir = dir.path().join("backups");
        std::fs::remove_dir_all(&backups_dir).unwrap();
        std::os::unix::fs::symlink(outside.path(), &backups_dir).unwrap();
        assert!(restore_backup_inner(&mut store, backup_name).is_err());
        std::fs::remove_file(&backups_dir).unwrap();
        std::fs::create_dir_all(&backups_dir).unwrap();
    }

    // Cross-platform non-directory guard on benchmarks/videos and backups/
    let bench_dir = dir.path().join("benchmarks");
    std::fs::create_dir_all(&bench_dir).unwrap();
    std::fs::write(bench_dir.join("videos"), b"not_a_dir").unwrap();
    assert!(store
        .attach_local_benchmark_video(&bv.id, &src_mp4, now)
        .is_err());
    std::fs::remove_file(bench_dir.join("videos")).unwrap();

    // Clean attach + remove + delete lifecycle succeeds
    let attached = store
        .attach_local_benchmark_video(&bv.id, &src_mp4, now)
        .unwrap();
    assert_eq!(attached.download_state, BenchmarkVideoDownloadState::Ready);
    let local_file = dir
        .path()
        .join("benchmarks/videos")
        .join(attached.local_video_filename.unwrap());
    assert!(local_file.is_file());
    assert!(store.delete_benchmark_video(&bv.id, true).unwrap());
    assert!(!local_file.exists());
}

#[test]
fn remediation_strict_civil_day_and_rebind_clears_stale_works_and_history() {
    assert!(is_valid_civil_day("2026-11-05"));
    assert!(!is_valid_civil_day("2026-11- 5"));
    assert!(!is_valid_civil_day("+2026-11-5"));
    assert!(!is_valid_civil_day("2026-02-30"));
    assert!(!is_valid_civil_day("2026-11-5"));

    let dir = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let now = utc_hms(2026, 11, 25, 10, 0, 0);

    // Publish schedules reject space-padded / +-prefixed dates
    assert!(store
        .create_publish_schedule(
            "Bad1",
            "BrandA",
            vec!["B站".into()],
            "2026-11- 5",
            None,
            None,
            None,
            None,
            now,
        )
        .is_err());
    assert!(store
        .create_publish_schedule(
            "Bad2",
            "BrandA",
            vec!["B站".into()],
            "+2026-11-5",
            None,
            None,
            None,
            None,
            now,
        )
        .is_err());

    let sched = store
        .create_publish_schedule(
            "Good",
            "BrandA",
            vec!["B站".into()],
            "2026-11-05",
            None,
            None,
            None,
            None,
            now,
        )
        .unwrap();
    assert!(store
        .update_publish_schedule(
            &sched.id,
            None,
            None,
            None,
            Some("2026-11- 5"),
            None,
            None,
            None,
            None,
            now,
        )
        .is_err());
    assert!(store
        .update_publish_schedule(
            &sched.id,
            None,
            None,
            None,
            Some("+2026-11-5"),
            None,
            None,
            None,
            None,
            now,
        )
        .is_err());

    // Account rebinding hides stale followerWorks in snapshot and clears followerWorkHistory on merge
    let acct = store
        .create_account("BrandA", "B站", "BiliMain", None, None, Some("123"))
        .unwrap();
    store.state_mut().merge_follower_works(
        &acct.id,
        "B站",
        "123",
        None,
        vec![FollowerWork {
            id: "old_bili_work".into(),
            title: "Old Bili".into(),
            url: None,
            published_at: Some(utc_hms(2026, 11, 20, 8, 0, 0)),
            views: Some(1200),
            likes: Some(80),
            comments: None,
            shares: None,
            collects: None,
        }],
        WorksListState {
            binding: "123".into(),
            seen: vec!["old_bili_work".into()],
            seen_count_hint: None,
            complete: true,
            resume: None,
            retry_after: None,
        },
        now,
    );
    store.persist("seed_bili_works").unwrap();

    let cred_store = CredentialStore::new(CredentialStoreOptions {
        root_dir: Some(dir.path().to_path_buf()),
        is_isolated_root: true,
        allow_keychain: false,
        env: BTreeMap::new(),
    });
    let cache = RemoteImageCache::new(dir.path());
    let snap_before = build_workspace_snapshot_from_store(
        &store,
        WorkspaceStartupStatus {
            ready: true,
            startup_error: None,
        },
        &cred_store,
        Some(&cache),
        None,
    );
    assert_eq!(
        snap_before.follower_works[&acct.id][0].id,
        "old_bili_work"
    );

    // Rebind to Douyin remote ID MS4_NEW
    store
        .bind_account(&acct.id, "抖音", "MS4_NEW", None, None)
        .unwrap();
    let snap_rebound = build_workspace_snapshot_from_store(
        &store,
        WorkspaceStartupStatus {
            ready: true,
            startup_error: None,
        },
        &cred_store,
        Some(&cache),
        None,
    );
    assert!(!snap_rebound.follower_works.contains_key(&acct.id));
    assert!(store.state().all_published_works().is_empty());

    // Merge new Douyin works: old_bili_work must be purged from followerWorkHistory
    store.state_mut().merge_follower_works(
        &acct.id,
        "抖音",
        "MS4_NEW",
        None,
        vec![FollowerWork {
            id: "new_dy_work".into(),
            title: "New DY".into(),
            url: None,
            published_at: Some(utc_hms(2026, 11, 24, 9, 0, 0)),
            views: Some(3000),
            likes: Some(150),
            comments: None,
            shares: None,
            collects: None,
        }],
        WorksListState {
            binding: "MS4_NEW".into(),
            seen: vec!["new_dy_work".into()],
            seen_count_hint: None,
            complete: true,
            resume: None,
            retry_after: None,
        },
        now,
    );
    let hist = &store.state().follower_work_history()[&acct.id];
    assert!(hist.contains_key("new_dy_work"));
    assert!(!hist.contains_key("old_bili_work"));

    let snap_after = build_workspace_snapshot_from_store(
        &store,
        WorkspaceStartupStatus {
            ready: true,
            startup_error: None,
        },
        &cred_store,
        Some(&cache),
        None,
    );
    assert_eq!(snap_after.follower_works[&acct.id].len(), 1);
    assert_eq!(snap_after.follower_works[&acct.id][0].id, "new_dy_work");
}

struct CountingSchedulerGateway {
    fail_account_id: Option<String>,
    profile_calls: Arc<AtomicUsize>,
    works_calls: Arc<AtomicUsize>,
    stop_works: bool,
    works_delay_ms: u64,
}

impl DataGateway for CountingSchedulerGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }
    fn search_users<'a>(
        &'a self,
        _p: Platform,
        _k: &'a str,
        _c: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn resolve_account<'a>(
        &'a self,
        _p: Platform,
        _i: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn fetch_account_profile<'a>(
        &'a self,
        _p: Platform,
        account_id: &'a str,
        _av: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        let aid = account_id.to_string();
        let should_fail = self.fail_account_id.as_deref() == Some(account_id);
        let counter = Arc::clone(&self.profile_calls);
        Box::pin(async move {
            counter.fetch_add(1, Ordering::SeqCst);
            if should_fail {
                return Err(GatewayError::Network {
                    gateway: GatewaySource::Monid,
                    detail: "simulated upstream failure".into(),
                });
            }
            Ok(GatewayProfile {
                account_id: aid,
                name: Some("Tester".into()),
                handle: None,
                avatar_url: None,
                followers: Some(10_500),
                followers_hidden: false,
                source: GatewaySource::Monid,
            })
        })
    }
    fn fetch_account_works<'a>(
        &'a self,
        _p: Platform,
        account_id: &'a str,
        _op: WorksOperation,
        _c: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        let wid = format!("work_{account_id}");
        let counter = Arc::clone(&self.works_calls);
        let stop_works = self.stop_works;
        let works_delay_ms = self.works_delay_ms;
        Box::pin(async move {
            if works_delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(works_delay_ms)).await;
            }
            let call_index = counter.fetch_add(1, Ordering::SeqCst);
            if stop_works && call_index > 0 {
                return Err(GatewayError::Network {
                    gateway: GatewaySource::Monid,
                    detail: "simulated mid-refresh failure".into(),
                });
            }
            Ok(WorksPage {
                works: vec![GatewayWork {
                    id: wid,
                    title: "Scheduled Work".into(),
                    url: None,
                    published_at: Some(utc_hms(2026, 11, 24, 12, 0, 0)),
                    views: Some(888),
                    likes: Some(44),
                    comments: None,
                    shares: None,
                    collects: None,
                    cover_url: None,
                }],
                next_cursor: stop_works
                    .then(|| WorksCursor(BTreeMap::from([("page".into(), "2".into())]))),
                author_name: Some("Tester".into()),
                author_avatar_url: None,
                source: GatewaySource::Monid,
            })
        })
    }
    fn fetch_work_detail<'a>(
        &'a self,
        _p: Platform,
        _s: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        Box::pin(async { Err(GatewayError::UnsupportedPlatform(Platform::Bilibili)) })
    }
    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async { Err(GatewayError::NotConfigured(GatewaySource::Monid)) })
    }
}

struct BridgedTestSchedulerExecutor {
    store_mutex: Arc<Mutex<Option<WorkspaceStore>>>,
    router: Arc<GatewayRouter>,
    image_cache: Arc<RemoteImageCache>,
    works_synced_in_cycle: Mutex<HashSet<String>>,
    events: Arc<Mutex<Vec<String>>>,
}

impl DailyRefreshExecutor for BridgedTestSchedulerExecutor {
    fn begin_refresh_cycle(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Ok(mut synced) = self.works_synced_in_cycle.lock() {
                synced.clear();
            }
        })
    }
    fn has_pending_followers(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            let today = inchwise_desktop_lib::state::local_civil_day(Utc::now());
            let g = self.store_mutex.lock().unwrap();
            let s = g.as_ref().unwrap();
            let attempts = s.state().follower_attempt_days();
            s.state()
                .accounts()
                .into_iter()
                .any(|a| attempts.get(&a.id).map(String::as_str) != Some(today.as_str()))
        })
    }
    fn bound_account_ids(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async move {
            let g = self.store_mutex.lock().unwrap();
            g.as_ref()
                .unwrap()
                .state()
                .accounts()
                .into_iter()
                .map(|a| a.id)
                .collect()
        })
    }
    fn has_benchmark_accounts(&self) -> BoxFuture<'_, bool> {
        Box::pin(async { false })
    }
    fn refresh_followers(&self) -> BoxFuture<'_, FollowersRefreshOutcome> {
        Box::pin(async move {
            let ev = Arc::clone(&self.events);
            execute_scheduler_refresh_followers(
                &self.store_mutex,
                None,
                &self.router,
                &self.image_cache,
                &self.works_synced_in_cycle,
                move |reason, _| ev.lock().unwrap().push(reason.to_string()),
            )
            .await
        })
    }
    fn refresh_works(&self, account_ids: Vec<String>) -> BoxFuture<'_, WorksRefreshOutcome> {
        Box::pin(async move {
            let ev = Arc::clone(&self.events);
            execute_scheduler_refresh_works(
                &self.store_mutex,
                None,
                &self.router,
                &self.image_cache,
                &self.works_synced_in_cycle,
                account_ids,
                move |reason, _| ev.lock().unwrap().push(reason.to_string()),
            )
            .await
        })
    }
    fn refresh_benchmarks(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { None })
    }
}

#[tokio::test]
async fn remediation_scheduler_refresh_works_partial_followers_and_windows_version_sort() {
    // 1. extract_windows_browser_dir_version picks 131.0.0.0 > 99.0.0.0 numerically
    let browser_dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(browser_dir.path().join("99.0.0.0")).unwrap();
    std::fs::create_dir_all(browser_dir.path().join("131.0.0.0")).unwrap();
    std::fs::create_dir_all(browser_dir.path().join("130.0.9999.1")).unwrap();
    std::fs::create_dir_all(browser_dir.path().join("not-a-version")).unwrap();
    let exe_path = browser_dir.path().join("chrome.exe");
    std::fs::write(&exe_path, b"").unwrap();
    assert_eq!(
        extract_windows_browser_dir_version(&exe_path).as_deref(),
        Some("131.0.0.0")
    );

    // 2. Direct refresh_works without prior refresh_followers actually fetches works and emits event
    let dir = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let acct1 = store
        .create_account("B1", "B站", "Up1", None, None, Some("1001"))
        .unwrap();
    let store_mutex = Arc::new(Mutex::new(Some(store)));
    let profile_calls = Arc::new(AtomicUsize::new(0));
    let works_calls = Arc::new(AtomicUsize::new(0));
    let router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(CountingSchedulerGateway {
            fail_account_id: None,
            profile_calls: Arc::clone(&profile_calls),
            works_calls: Arc::clone(&works_calls),
            stop_works: false,
            works_delay_ms: 0,
        })),
        None,
    ));
    let image_cache = Arc::new(RemoteImageCache::new(dir.path()));
    let synced = Mutex::new(HashSet::new());
    let events = Arc::new(Mutex::new(Vec::<String>::new()));

    let works_only = execute_scheduler_refresh_works(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &synced,
        vec![acct1.id.clone()],
        |reason, _| events.lock().unwrap().push(reason.to_string()),
    )
    .await;
    assert!(works_only.settled);
    assert_eq!(works_calls.load(Ordering::SeqCst), 1);
    assert_eq!(profile_calls.load(Ordering::SeqCst), 0);
    assert_eq!(*events.lock().unwrap(), vec!["scheduler_works"]);
    assert_eq!(
        store_mutex
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .state()
            .follower_works(&acct1.id)[0]
            .work
            .id,
        "work_1001"
    );

    // 2b. A stopped refresh persists the first page, skips today's completion marker,
    // emits the state update callback, and remains unsettled for a retry.
    let partial_dir = tempfile::tempdir().unwrap();
    let mut partial_store = WorkspaceStore::open(partial_dir.path(), true).unwrap();
    let acct_partial = partial_store
        .create_account("B1", "B站", "UpPartial", None, None, Some("1003"))
        .unwrap();
    let partial_store_mutex = Arc::new(Mutex::new(Some(partial_store)));
    let partial_image_cache = Arc::new(RemoteImageCache::new(partial_dir.path()));
    let partial_works_calls = Arc::new(AtomicUsize::new(0));
    let partial_router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(CountingSchedulerGateway {
            fail_account_id: None,
            profile_calls: Arc::new(AtomicUsize::new(0)),
            works_calls: Arc::clone(&partial_works_calls),
            stop_works: true,
            works_delay_ms: 0,
        })),
        None,
    );
    let partial_events = Mutex::new(Vec::<String>::new());
    let partial_outcome = execute_scheduler_refresh_works(
        &partial_store_mutex,
        None,
        &partial_router,
        &partial_image_cache,
        &Mutex::new(HashSet::new()),
        vec![acct_partial.id.clone()],
        |reason, _| partial_events.lock().unwrap().push(reason.to_string()),
    )
    .await;
    assert!(!partial_outcome.settled);
    assert!(partial_outcome
        .summary
        .contains("simulated mid-refresh failure"));
    assert_eq!(*partial_events.lock().unwrap(), vec!["scheduler_works"]);
    let today = inchwise_desktop_lib::state::local_civil_day(Utc::now());
    {
        let guard = partial_store_mutex.lock().unwrap();
        let partial_store = guard.as_ref().unwrap();
        assert_eq!(
            partial_store.state().follower_works(&acct_partial.id)[0]
                .work
                .id,
            "work_1003"
        );
        assert!(!partial_store
            .state()
            .works_fetched_days()
            .contains_key(&acct_partial.id));
        assert_ne!(
            partial_store
                .state()
                .works_fetched_days()
                .get(&acct_partial.id),
            Some(&today)
        );
    }

    // 3. Mid-day include_works toggle (false -> true) triggers genuine works refresh in DailyRefreshScheduler
    let events2 = Arc::new(Mutex::new(Vec::<String>::new()));
    let executor = Arc::new(BridgedTestSchedulerExecutor {
        store_mutex: Arc::clone(&store_mutex),
        router: Arc::clone(&router),
        image_cache: Arc::clone(&image_cache),
        works_synced_in_cycle: Mutex::new(HashSet::new()),
        events: Arc::clone(&events2),
    });
    let sched = DailyRefreshScheduler::new(dir.path(), false, executor);
    sched
        .update_settings(DailyRefreshSettings {
            enabled: true,
            minute_of_day: 9 * 60,
            include_works: false,
            include_benchmarks: false,
        })
        .await
        .unwrap();
    let tz = chrono::FixedOffset::east_opt(8 * 3600).unwrap();
    let morning = chrono::Utc
        .with_ymd_and_hms(2026, 11, 25, 2, 0, 0)
        .unwrap(); // 10:00 +08:00
    sched.tick_at_in_tz(morning, &tz).await;
    assert_eq!(works_calls.load(Ordering::SeqCst), 1);
    assert_eq!(profile_calls.load(Ordering::SeqCst), 1);

    sched
        .update_settings(DailyRefreshSettings {
            enabled: true,
            minute_of_day: 9 * 60,
            include_works: true,
            include_benchmarks: false,
        })
        .await
        .unwrap();
    let afternoon = chrono::Utc
        .with_ymd_and_hms(2026, 11, 25, 6, 0, 0)
        .unwrap(); // 14:00 +08:00
    sched.tick_at_in_tz(afternoon, &tz).await;
    // Followers did NOT re-run, but works DID refresh!
    assert_eq!(profile_calls.load(Ordering::SeqCst), 1);
    assert_eq!(works_calls.load(Ordering::SeqCst), 2);
    let st = sched.status_snapshot_in_tz(afternoon, &tz).await;
    assert!(st.today_record.unwrap().works_done);

    // 3b. Same-day manual trigger refreshes followers without fetching works twice
    sched.trigger_manual_at_in_tz(afternoon, &tz).await.unwrap();
    assert_eq!(profile_calls.load(Ordering::SeqCst), 2);
    assert_eq!(works_calls.load(Ordering::SeqCst), 2);

    // 4. Partial failure in refresh_followers continues to remaining enabled bound accounts
    let acct2 = {
        let mut g = store_mutex.lock().unwrap();
        g.as_mut()
            .unwrap()
            .create_account("B1", "B站", "Up2", None, None, Some("1002"))
            .unwrap()
    };
    let fail_router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(CountingSchedulerGateway {
            fail_account_id: Some("1001".into()),
            profile_calls: Arc::clone(&profile_calls),
            works_calls: Arc::clone(&works_calls),
            stop_works: false,
            works_delay_ms: 0,
        })),
        None,
    );
    let partial_events = Mutex::new(Vec::<String>::new());
    let partial_outcome = execute_scheduler_refresh_followers(
        &store_mutex,
        None,
        &fail_router,
        &image_cache,
        &synced,
        |reason, _| partial_events.lock().unwrap().push(reason.to_string()),
    )
    .await;
    assert!(matches!(partial_outcome, FollowersRefreshOutcome::Failed(ref msg) if msg.contains(&acct1.id)));
    assert_eq!(*partial_events.lock().unwrap(), vec!["scheduler_refresh"]);
    assert_eq!(
        store_mutex
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .state()
            .follower_works(&acct2.id)[0]
            .work
            .id,
        "work_1002"
    );
}

#[tokio::test]
async fn refresh_modes_fetch_and_skip_works_by_local_day() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let account = store
        .create_account("B1", "B站", "Up1", None, None, Some("1001"))
        .unwrap();
    let store_mutex = Mutex::new(Some(store));
    let profile_calls = Arc::new(AtomicUsize::new(0));
    let works_calls = Arc::new(AtomicUsize::new(0));
    let router = GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(CountingSchedulerGateway {
            fail_account_id: None,
            profile_calls: Arc::clone(&profile_calls),
            works_calls: Arc::clone(&works_calls),
            stop_works: false,
            works_delay_ms: 0,
        })),
        None,
    );
    let image_cache = RemoteImageCache::new(dir.path());

    let first = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &account.id,
        RefreshMode::Smart,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(first.works_fetched);
    assert!(!first.skipped_works_today);
    assert_eq!(works_calls.load(Ordering::SeqCst), 1);

    let today = inchwise_desktop_lib::state::local_civil_day(Utc::now());
    assert_eq!(
        store_mutex
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .state()
            .works_fetched_days()
            .get(&account.id),
        Some(&today)
    );

    let second = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &account.id,
        RefreshMode::Smart,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(!second.works_fetched);
    assert!(second.skipped_works_today);
    assert_eq!(works_calls.load(Ordering::SeqCst), 1);

    let followers_only = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &account.id,
        RefreshMode::FollowersOnly,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(!followers_only.works_fetched);
    assert!(!followers_only.skipped_works_today);
    assert_eq!(works_calls.load(Ordering::SeqCst), 1);

    let forced = refresh_account_data_with_store(
        &store_mutex,
        None,
        &router,
        &image_cache,
        &account.id,
        RefreshMode::ForceWithWorks,
        |_, _, _, _| {},
    )
    .await
    .unwrap();
    assert!(forced.works_fetched);
    assert!(!forced.skipped_works_today);
    assert_eq!(works_calls.load(Ordering::SeqCst), 2);
    assert_eq!(profile_calls.load(Ordering::SeqCst), 4);
}

#[tokio::test]
async fn asr_silence_detect_elastic_split_and_resumable_wav_cache() {
    use inchwise_desktop_lib::ai::asr::{
        build_ffmpeg_asr_args_with_splits, choose_elastic_split_points,
        parse_ffmpeg_duration_stderr, parse_silencedetect_stderr,
        transcribe_video_file_with_ffmpeg_options,
    };

    let sample_stderr = "\
  Duration: 00:03:50.50, start: 0.000000, bitrate: 800 kb/s
[silencedetect @ 0x1] silence_start: 42.10
[silencedetect @ 0x1] silence_end: 42.90 | silence_duration: 0.80
[silencedetect @ 0x1] silence_start: 98.00
[silencedetect @ 0x1] silence_end: 98.80 | silence_duration: 0.80
[silencedetect @ 0x1] silence_start: 201.40
[silencedetect @ 0x1] silence_end: 202.20 | silence_duration: 0.80
";
    let dur = parse_ffmpeg_duration_stderr(sample_stderr).unwrap();
    assert!((dur - 230.5).abs() < 0.01);

    let silences = parse_silencedetect_stderr(sample_stderr);
    assert_eq!(silences.len(), 3);
    let splits = choose_elastic_split_points(dur, &silences);
    assert_eq!(splits.len(), 2);
    assert!((splits[0] - 98.4).abs() < 0.05);
    assert!((splits[1] - 201.8).abs() < 0.05);

    let custom_args = build_ffmpeg_asr_args_with_splits(
        Path::new("input.mp4"),
        Path::new("/tmp/out"),
        Some(&splits),
    );
    assert!(custom_args.windows(2).any(|w| w == ["-segment_times", "98.400,201.800"]));

    // Resumable SHA-256 WAV chunk cache: chunk 1 fails on 1st attempt, succeeds on 2nd without re-uploading chunk 0
    let dir = tempfile::tempdir().unwrap();
    let mock_ffmpeg = compile_mock_ffmpeg(dir.path());
    let video_file = dir.path().join("resumable.mp4");
    std::fs::write(&video_file, b"resumable mp4 bytes").unwrap();
    let cache_dir = dir.path().join("asr_cache");

    let asr_calls = Arc::new(AtomicUsize::new(0));
    let fail_second = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let asr_calls_srv = Arc::clone(&asr_calls);
    let fail_second_srv = Arc::clone(&fail_second);
    let (addr, recorded) = spawn_mock_http(move |_req| {
        let count = asr_calls_srv.fetch_add(1, Ordering::SeqCst) + 1;
        if count == 2 && fail_second_srv.swap(false, Ordering::SeqCst) {
            return MockAiResponse::json(500, json!({ "error": "transient error" }));
        }
        MockAiResponse::json(200, json!({ "text": format!("缓存段{count}。") }))
    })
    .await;

    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}", addr.port()),
        "deepseek-flash",
        SecretString::new("sk-asr-cache-test".into()),
    )
    .unwrap();
    let cancel = DownloadCancelToken::new();

    let first_err = transcribe_video_file_with_ffmpeg_options(
        &video_file,
        &mock_ffmpeg,
        &client,
        &cancel,
        false,
        Some(&cache_dir),
        |_, _| {},
    )
    .await;
    assert!(first_err.is_err());
    assert_eq!(asr_calls.load(Ordering::SeqCst), 2);

    // Second run must skip HTTP call for cached chunk 0 (only chunk 1 calls HTTP -> total 3 requests)
    let resumed = transcribe_video_file_with_ffmpeg_options(
        &video_file,
        &mock_ffmpeg,
        &client,
        &cancel,
        false,
        Some(&cache_dir),
        |_, _| {},
    )
    .await
    .unwrap();
    assert_eq!(asr_calls.load(Ordering::SeqCst), 3);
    assert_eq!(recorded.lock().unwrap().len(), 3);
    assert!(resumed.contains("缓存段1。"));
    assert!(resumed.contains("缓存段3。"));
}

#[tokio::test]
async fn benchmark_study_multimodal_falls_back_to_text_on_vision_rejection() {
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_srv = Arc::clone(&calls);
    let (addr, recorded) = spawn_mock_http(move |req| {
        calls_srv.fetch_add(1, Ordering::SeqCst);
        let body_str = String::from_utf8_lossy(&req.body);
        if body_str.contains("image_url") {
            return MockAiResponse::json(400, json!({ "error": "vision not supported" }));
        }
        MockAiResponse::json(
            200,
            json!({
                "choices": [{
                    "finish_reason": "stop",
                    "message": {
                        "content": "{\"hookArchetype\":\"反常识前置\",\"visualHookNotes\":\"首帧字幕对比\",\"modules\":{\"hook\":\"强钩子\",\"pain\":\"直击痛点\",\"proof\":\"数据佐证\",\"turningPoint\":\"节奏反转\",\"cta\":\"评论区领清单\"}}"
                    }
                }]
            }),
        )
    })
    .await;

    let client = DeepSeekClient::new(
        &format!("http://127.0.0.1:{}", addr.port()),
        "deepseek-flash",
        SecretString::new("sk-vision-fallback".into()),
    )
    .unwrap();

    let res = client
        .generate_script_with_images(
            "system prompt",
            "user prompt",
            &["data:image/jpeg;base64,/9j/4AAQSkZJRg==".to_string()],
        )
        .await
        .unwrap();

    assert!(calls.load(Ordering::SeqCst) >= 2);
    let reqs = recorded.lock().unwrap();
    assert!(String::from_utf8_lossy(&reqs[0].body).contains("image_url"));
    assert!(!String::from_utf8_lossy(&reqs.last().unwrap().body).contains("image_url"));
    assert!(res.contains("\"hookArchetype\":\"反常识前置\""));
}
