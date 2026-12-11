use chrono::{DateTime, FixedOffset, TimeZone, Utc};
use inchwise_desktop_lib::credentials::DataSourcePreference;
use inchwise_desktop_lib::gateway::{
    BoxFuture, ConnectivityStatus, DataGateway, GatewayCandidate, GatewayError, GatewayProfile,
    GatewayRouter, GatewaySource, GatewayWorkDetail, Platform, WorkDetailMetrics, WorksCursor,
    WorksOperation, WorksPage,
};
use inchwise_desktop_lib::media::downloader::{
    is_blocked_host, is_blocked_ip, is_blocked_ipv4, is_blocked_ipv6, is_safe_cdn_url,
    parse_info_json, parse_progress_line, validate_stream_file_sync, TestDownloaderConfig,
    MAX_VIDEO_BYTES,
};
use inchwise_desktop_lib::media::image_cache::{
    detect_and_validate_raster_image, TestImageTransportOverrides, MAX_IMAGE_BYTES,
};
use inchwise_desktop_lib::media::protocol::{
    build_media_url, build_media_url_for_platform, handle_media_request, MAX_RANGE_CHUNK_BYTES,
};
use inchwise_desktop_lib::media::{
    BenchmarkDownloader, BenchmarkVideoLink, DownloadCancelToken, ImageFolder, MediaError,
    RemoteImageCache, SsrfSafeDnsResolver,
};
use inchwise_desktop_lib::scheduler::{
    decide_with_minute, status_text_for_in_tz, DailyRefreshExecutor, DailyRefreshRecord,
    DailyRefreshScheduler, DailyRefreshSettings, FollowersRefreshOutcome, RefreshDecision,
    WorksRefreshOutcome,
};
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::http::{header, Method, Request, StatusCode};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

const TINY_JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01];
const TINY_PNG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D];
const TINY_WEBP: &[u8] = b"RIFF\x24\x00\x00\x00WEBPVP8 ";
const TINY_GIF: &[u8] = b"GIF89a\x01\x00\x01\x00\x80\x00\x00";

#[derive(Debug, Clone)]
struct RecordedHttpRequest {
    path: String,
    headers: HashMap<String, String>,
}

#[derive(Debug, Clone)]
struct MockHttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    delay: Duration,
}

impl MockHttpResponse {
    fn ok(content_type: &str, body: Vec<u8>) -> Self {
        Self {
            status: 200,
            headers: vec![("Content-Type".into(), content_type.into())],
            body,
            delay: Duration::ZERO,
        }
    }

    fn redirect(status: u16, location: &str) -> Self {
        Self {
            status,
            headers: vec![("Location".into(), location.into())],
            body: Vec::new(),
            delay: Duration::ZERO,
        }
    }

    fn status(status: u16) -> Self {
        Self {
            status,
            headers: vec![("Content-Type".into(), "text/plain".into())],
            body: Vec::new(),
            delay: Duration::ZERO,
        }
    }
}

async fn spawn_mock_http_server<F>(handler: F) -> (SocketAddr, Arc<Mutex<Vec<RecordedHttpRequest>>>)
where
    F: Fn(&RecordedHttpRequest) -> MockHttpResponse + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind loopback");
    let addr = listener.local_addr().expect("local addr");
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let recorded_clone = Arc::clone(&recorded);
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let recorded_req = Arc::clone(&recorded_clone);
            let handler = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16384];
                let mut total = 0usize;
                loop {
                    let Ok(n) = stream.read(&mut buf[total..]).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    total += n;
                    if buf[..total].windows(4).any(|w| w == b"\r\n\r\n") || total == buf.len() {
                        break;
                    }
                }
                let raw = String::from_utf8_lossy(&buf[..total]);
                let mut lines = raw.split("\r\n");
                let req_line = lines.next().unwrap_or("");
                let mut parts = req_line.split_whitespace();
                let _method = parts.next().unwrap_or("GET");
                let raw_target = parts.next().unwrap_or("/");
                let path = raw_target.split('?').next().unwrap_or("/").to_string();
                let mut headers = HashMap::new();
                for line in lines {
                    if line.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                    }
                }
                let rec = RecordedHttpRequest {
                    path,
                    headers,
                };
                recorded_req.lock().unwrap().push(rec.clone());
                let reply = handler(&rec);
                if !reply.delay.is_zero() {
                    tokio::time::sleep(reply.delay).await;
                }
                let reason = match reply.status {
                    200 => "OK",
                    301 => "Moved Permanently",
                    302 => "Found",
                    307 => "Temporary Redirect",
                    403 => "Forbidden",
                    404 => "Not Found",
                    _ => "Status",
                };
                let mut head = format!(
                    "HTTP/1.1 {} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    reply.status,
                    reply.body.len()
                );
                for (k, v) in reply.headers {
                    head.push_str(&format!("{k}: {v}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(&reply.body).await;
                let _ = stream.shutdown().await;
            });
        }
    });

    (addr, recorded)
}

// ============================================================================
// 1. RemoteImageCache Tests
// ============================================================================

#[test]
fn image_cache_file_key_and_magic_bytes_validation() {
    assert_eq!(RemoteImageCache::file_key("acct_123"), "acct_123");
    assert_eq!(
        RemoteImageCache::work_cover_file_key("抖音", "739912345"),
        "抖音-739912345"
    );

    // Traversal, hidden, empty, colon, slash must hash to ~<sha256>
    for unsafe_id in ["", ".hidden", "../etc/passwd", "a/b", "a\\b", "a:b", "a\0b", "a..b"] {
        let key = RemoteImageCache::file_key(unsafe_id);
        assert!(key.starts_with('~'), "expected hashed key for {unsafe_id:?}, got {key}");
        assert_eq!(key.len(), 65);
    }

    assert_eq!(
        detect_and_validate_raster_image(TINY_JPEG, Some("image/jpeg")).unwrap(),
        ("jpg", "image/jpeg")
    );
    assert_eq!(
        detect_and_validate_raster_image(TINY_PNG, Some("image/png")).unwrap(),
        ("png", "image/png")
    );
    assert_eq!(
        detect_and_validate_raster_image(TINY_GIF, Some("image/gif")).unwrap(),
        ("gif", "image/gif")
    );
    assert_eq!(
        detect_and_validate_raster_image(TINY_WEBP, Some("image/webp")).unwrap(),
        ("webp", "image/webp")
    );

    // AVIF ftyp
    let mut avif = vec![0, 0, 0, 16];
    avif.extend_from_slice(b"ftypavif");
    assert_eq!(
        detect_and_validate_raster_image(&avif, Some("image/avif")).unwrap(),
        ("avif", "image/avif")
    );

    // Reject SVG / HTML / XML / JSON even with image/jpeg content-type or BOM
    for bad in [
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".as_slice(),
        b"\xEF\xBB\xBF  <!DOCTYPE html><html></html>".as_slice(),
        b"  <html><body>error</body></html>".as_slice(),
        b"<?xml version=\"1.0\"?><Error/>".as_slice(),
        b"{\"error\": \"denied\"}".as_slice(),
        b"[1, 2, 3]".as_slice(),
    ] {
        assert!(matches!(
            detect_and_validate_raster_image(bad, Some("image/jpeg")),
            Err(MediaError::InvalidMedia(_))
        ));
    }
    assert!(matches!(
        detect_and_validate_raster_image(TINY_PNG, Some("image/svg+xml")),
        Err(MediaError::InvalidMedia(_))
    ));
}

#[tokio::test]
async fn image_cache_hit_fingerprint_update_cleanup_403_referer_redirects_and_limits() {
    let dir = tempfile::tempdir().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_srv = Arc::clone(&hits);

    let (addr, recorded) = spawn_mock_http_server(move |req| {
        hits_srv.fetch_add(1, Ordering::SeqCst);
        match req.path.as_str() {
            "/avatar1.jpg" => MockHttpResponse::ok("image/jpeg", TINY_JPEG.to_vec()),
            "/avatar2.png" => MockHttpResponse::ok("image/png", TINY_PNG.to_vec()),
            "/need-referer.jpg" => {
                if req.headers.get("referer").map(String::as_str)
                    == Some("https://www.bilibili.com/")
                {
                    MockHttpResponse::ok("image/jpeg", TINY_JPEG.to_vec())
                } else {
                    MockHttpResponse::status(403)
                }
            }
            "/redir-ok" => MockHttpResponse::redirect(302, "https://i1.hdslb.com/avatar1.jpg"),
            "/redir-evil" => MockHttpResponse::redirect(302, "https://evil.example.com/x.jpg"),
            "/redir-loop" => MockHttpResponse::redirect(302, "https://i0.hdslb.com/redir-loop"),
            "/too-big" => MockHttpResponse::ok("image/jpeg", {
                let mut big = TINY_JPEG.to_vec();
                big.resize(MAX_IMAGE_BYTES + 1024, 0xAA);
                big
            }),
            "/svg-fake" => MockHttpResponse::ok(
                "image/jpeg",
                b"<svg onload=alert(1)></svg>".to_vec(),
            ),
            "/slow-old.jpg" => MockHttpResponse {
                status: 200,
                headers: vec![("Content-Type".into(), "image/jpeg".into())],
                body: TINY_JPEG.to_vec(),
                delay: Duration::from_millis(250),
            },
            _ => MockHttpResponse::status(404),
        }
    })
    .await;

    let mut host_addrs = HashMap::new();
    host_addrs.insert("i0.hdslb.com".into(), addr);
    host_addrs.insert("i1.hdslb.com".into(), addr);

    let cache = Arc::new(RemoteImageCache::with_test_overrides(
        dir.path(),
        TestImageTransportOverrides {
            host_addrs,
            allow_http_for_overridden_hosts: true,
        },
        Some(Duration::from_secs(5)),
    ));

    // Reject non-allowlisted domain immediately without network
    let err_disallowed = cache
        .ensure_cached(ImageFolder::Avatars, "acct_bad", "https://evil.com/a.jpg")
        .await
        .unwrap_err();
    assert!(matches!(err_disallowed, MediaError::NotAllowed(_)));

    // 1. Download JPEG, verify 0600 & hidden sidecar meta JSON (NO raw token URL in meta!)
    let secret_url = "https://i0.hdslb.com/avatar1.jpg?token=SECRET_DO_NOT_SAVE";
    let p1 = cache
        .ensure_cached(ImageFolder::Avatars, "acct_1", secret_url)
        .await
        .unwrap();
    assert!(p1.ends_with("acct_1.jpg"));
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    let meta_path = cache.sidecar_meta_path(ImageFolder::Avatars, "acct_1").unwrap();
    assert!(meta_path.file_name().unwrap().to_str().unwrap().starts_with('.'));
    let meta_raw = std::fs::read_to_string(&meta_path).unwrap();
    assert!(!meta_raw.contains("SECRET_DO_NOT_SAVE"));
    assert!(!meta_raw.contains("avatar1.jpg"));
    assert!(meta_raw.contains("sourceFingerprint"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&p1).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(
            std::fs::metadata(&meta_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            std::fs::metadata(cache.directory_for(ImageFolder::Avatars))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }

    // 2. Cache hit (same fingerprint -> zero new HTTP requests)
    let p1_hit = cache
        .ensure_cached(ImageFolder::Avatars, "acct_1", secret_url)
        .await
        .unwrap();
    assert_eq!(p1_hit, p1);
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    // Scanning directory ignores hidden sidecar .acct_1.meta.json
    let listed = cache.files(ImageFolder::Avatars);
    assert_eq!(listed.len(), 1);
    assert!(listed.contains_key("acct_1"));

    // 3. Fingerprint change -> downloads PNG and cleans up old .jpg
    let p2 = cache
        .ensure_cached(
            ImageFolder::Avatars,
            "acct_1",
            "https://i0.hdslb.com/avatar2.png",
        )
        .await
        .unwrap();
    assert!(p2.ends_with("acct_1.png"));
    assert!(!p1.exists(), "old .jpg extension must be cleaned up");

    // 4. 403 Referer retry
    let p_ref = cache
        .ensure_cached(
            ImageFolder::WorkCovers,
            "bili-1",
            "https://i0.hdslb.com/need-referer.jpg",
        )
        .await
        .unwrap();
    assert!(p_ref.ends_with("bili-1.jpg"));
    let reqs = recorded.lock().unwrap().clone();
    let ref_reqs: Vec<_> = reqs
        .iter()
        .filter(|r| r.path == "/need-referer.jpg")
        .collect();
    assert_eq!(ref_reqs.len(), 2);
    assert!(!ref_reqs[0].headers.contains_key("referer"));
    assert_eq!(
        ref_reqs[1].headers.get("referer").map(String::as_str),
        Some("https://www.bilibili.com/")
    );

    // 5. Redirect within allowlist succeeds; redirect to disallowed domain fails; >5 redirects fails
    let p_redir = cache
        .ensure_cached(
            ImageFolder::Avatars,
            "redir_ok",
            "https://i0.hdslb.com/redir-ok",
        )
        .await
        .unwrap();
    assert!(p_redir.ends_with("redir_ok.jpg"));

    assert!(matches!(
        cache
            .ensure_cached(
                ImageFolder::Avatars,
                "redir_evil",
                "https://i0.hdslb.com/redir-evil",
            )
            .await,
        Err(MediaError::NotAllowed(_))
    ));
    assert!(matches!(
        cache
            .ensure_cached(
                ImageFolder::Avatars,
                "redir_loop",
                "https://i0.hdslb.com/redir-loop",
            )
            .await,
        Err(MediaError::NotAllowed(_))
    ));

    // 6. Reject > 2 MiB and SVG/HTML
    assert!(matches!(
        cache
            .ensure_cached(
                ImageFolder::Avatars,
                "too_big",
                "https://i0.hdslb.com/too-big",
            )
            .await,
        Err(MediaError::TooLarge { .. })
    ));
    assert!(matches!(
        cache
            .ensure_cached(
                ImageFolder::Avatars,
                "svg_fake",
                "https://i0.hdslb.com/svg-fake",
            )
            .await,
        Err(MediaError::InvalidMedia(_))
    ));

    // 7. Concurrent deduplication (same key & fingerprint -> 1 HTTP request)
    let before_hits = hits.load(Ordering::SeqCst);
    let c1 = Arc::clone(&cache);
    let c2 = Arc::clone(&cache);
    let (r1, r2) = tokio::join!(
        c1.ensure_cached(
            ImageFolder::Avatars,
            "dedup",
            "https://i0.hdslb.com/slow-old.jpg"
        ),
        c2.ensure_cached(
            ImageFolder::Avatars,
            "dedup",
            "https://i0.hdslb.com/slow-old.jpg"
        ),
    );
    assert_eq!(r1.unwrap(), r2.unwrap());
    assert_eq!(hits.load(Ordering::SeqCst) - before_hits, 1);

    // 8. Concurrent different fingerprint cancels older task
    let c_old = Arc::clone(&cache);
    let c_new = Arc::clone(&cache);
    let old_fut = tokio::spawn(async move {
        c_old
            .ensure_cached(
                ImageFolder::Avatars,
                "race_key",
                "https://i0.hdslb.com/slow-old.jpg",
            )
            .await
    });
    tokio::time::sleep(Duration::from_millis(30)).await;
    let new_res = c_new
        .ensure_cached(
            ImageFolder::Avatars,
            "race_key",
            "https://i0.hdslb.com/avatar2.png",
        )
        .await
        .unwrap();
    assert!(new_res.ends_with("race_key.png"));
    assert!(matches!(old_fut.await.unwrap(), Err(MediaError::Cancelled)));
}

// ============================================================================
// 2. BenchmarkDownloader Tests (Links, SSRF, Direct Stream, Process-Tree Cancel)
// ============================================================================

#[test]
fn benchmark_video_link_extracts_all_6_platforms_and_rejects_multi_or_oversize() {
    let dy = BenchmarkVideoLink::extract(
        "看看这条抖音视频 https://www.douyin.com/video/7399123456789012345?from=app 太棒了！",
    )
    .unwrap();
    assert_eq!(dy.platform, Platform::Douyin);
    assert_eq!(dy.canonical_id.as_deref(), Some("7399123456789012345"));

    let bili = BenchmarkVideoLink::extract("http://www.bilibili.com/video/BV1xx411c7mD/").unwrap();
    assert_eq!(bili.platform, Platform::Bilibili);
    assert_eq!(bili.canonical_id.as_deref(), Some("BV1xx411c7mD"));
    assert!(bili.url.starts_with("https://"));

    let xhs = BenchmarkVideoLink::extract("https://www.xiaohongshu.com/explore/65a1b2c3d4e5").unwrap();
    assert_eq!(xhs.platform, Platform::Xiaohongshu);
    assert_eq!(xhs.canonical_id.as_deref(), Some("65a1b2c3d4e5"));

    let yt_watch = BenchmarkVideoLink::extract("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap();
    assert_eq!(yt_watch.platform, Platform::YouTube);
    assert_eq!(yt_watch.canonical_id.as_deref(), Some("dQw4w9WgXcQ"));

    let yt_shorts = BenchmarkVideoLink::extract("https://www.youtube.com/shorts/AbCdEf12345").unwrap();
    assert_eq!(yt_shorts.platform, Platform::YouTube);
    assert_eq!(yt_shorts.canonical_id.as_deref(), Some("AbCdEf12345"));

    let yt_live = BenchmarkVideoLink::extract("https://www.youtube.com/live/LiveId_999").unwrap();
    assert_eq!(yt_live.platform, Platform::YouTube);
    assert_eq!(yt_live.canonical_id.as_deref(), Some("LiveId_999"));

    let yt_short_host = BenchmarkVideoLink::extract("https://youtu.be/ShortHost12").unwrap();
    assert_eq!(yt_short_host.platform, Platform::YouTube);
    assert_eq!(yt_short_host.canonical_id.as_deref(), Some("ShortHost12"));

    let tt = BenchmarkVideoLink::extract("https://www.tiktok.com/@creator/video/7123456789012345678").unwrap();
    assert_eq!(tt.platform, Platform::TikTok);
    assert_eq!(tt.canonical_id.as_deref(), Some("7123456789012345678"));

    let wx = BenchmarkVideoLink::extract("https://weixin.qq.com/sph/Abc123XYZ").unwrap();
    assert_eq!(wx.platform, Platform::WeChatChannels);
    assert_eq!(wx.canonical_id.as_deref(), Some("Abc123XYZ"));

    // Multi-link rejection
    assert!(BenchmarkVideoLink::extract(
        "https://youtu.be/AAAAAAAAAAA https://youtu.be/BBBBBBBBBBB"
    )
    .is_err());

    // Oversize > 8192 rejection
    let huge = format!("https://youtu.be/abc {}", "a".repeat(8200));
    assert!(BenchmarkVideoLink::extract(&huge).is_err());
}

#[tokio::test]
async fn ssrf_blocks_all_reserved_ipv4_ipv6_and_dns_rebinding() {
    let blocked_v4 = [
        "0.0.0.1",
        "10.0.0.1",
        "100.64.0.1",
        "100.127.255.254",
        "127.0.0.1",
        "169.254.169.254",
        "172.16.0.1",
        "172.31.255.255",
        "192.0.0.1",
        "192.0.2.1",
        "192.168.1.1",
        "198.18.0.1",
        "198.19.255.255",
        "198.51.100.1",
        "203.0.113.1",
        "224.0.0.1",
        "240.0.0.1",
        "255.255.255.255",
    ];
    for ip_str in blocked_v4 {
        let ip: Ipv4Addr = ip_str.parse().unwrap();
        assert!(is_blocked_ipv4(ip), "expected blocked IPv4 {ip_str}");
        assert!(is_blocked_host(ip_str), "expected blocked host {ip_str}");
    }
    assert!(!is_blocked_ipv4("1.1.1.1".parse().unwrap()));
    assert!(!is_blocked_ipv4("8.8.8.8".parse().unwrap()));
    assert!(!is_blocked_ipv4("100.63.255.255".parse().unwrap()));
    assert!(!is_blocked_ipv4("172.32.0.1".parse().unwrap()));

    // Legacy inet_aton integer/hex/short forms
    for legacy in ["2130706433", "0x7f000001", "127.1", "0177.0.0.1", "localhost", "a.localhost", "svc.internal", "mac.local"] {
        assert!(is_blocked_host(legacy), "expected blocked host {legacy}");
    }

    let blocked_v6 = [
        "::",
        "::1",
        "fc00::1",
        "fd12:3456:789a::1",
        "fe80::1",
        "fec0::1",
        "ff02::1",
        "64:ff9b:1::1234",
        "100::1",
        "2001:db8::1",
        // Embedded IPv4 forms pointing to private/loopback
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::10.0.0.1",
        "::ffff:0:192.168.1.1",
        "64:ff9b::127.0.0.1",
    ];
    for ip_str in blocked_v6 {
        let ip: Ipv6Addr = ip_str.parse().unwrap();
        assert!(is_blocked_ipv6(ip), "expected blocked IPv6 {ip_str}");
        assert!(is_blocked_host(&format!("[{ip_str}]")), "expected blocked [{ip_str}]");
    }
    // Public IPv6 and embedded public IPv4 must be allowed
    assert!(!is_blocked_ipv6("2606:4700:4700::1111".parse().unwrap()));
    assert!(!is_blocked_ip(IpAddr::V6("::ffff:8.8.8.8".parse().unwrap())));

    // URL rules
    assert!(!is_safe_cdn_url(&Url::parse("http://cdn.example.com/a.mp4").unwrap()));
    assert!(!is_safe_cdn_url(&Url::parse("https://user:pass@cdn.example.com/a.mp4").unwrap()));
    assert!(!is_safe_cdn_url(&Url::parse("https://cdn.example.com:8443/a.mp4").unwrap()));
    assert!(!is_safe_cdn_url(&Url::parse("https://169.254.169.254/latest").unwrap()));
    assert!(is_safe_cdn_url(&Url::parse("https://cdn.example.com/a.mp4").unwrap()));

    // Production SsrfSafeDnsResolver rejects mixed DNS answer if ANY IP is private
    let mut mixed = HashMap::new();
    mixed.insert(
        "rebind.example.com".into(),
        vec![
            SocketAddr::new(IpAddr::V4(Ipv4Addr::new(93, 184, 216, 34)), 443),
            SocketAddr::new(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5)), 443),
        ],
    );
    let prod_resolver = SsrfSafeDnsResolver::new_for_test(mixed, false);
    assert!(matches!(
        prod_resolver.resolve_and_validate("rebind.example.com").await,
        Err(MediaError::NotAllowed(_))
    ));
}

struct MockWorkDetailGateway {
    detail: GatewayWorkDetail,
}

impl DataGateway for MockWorkDetailGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
    }

    fn search_users<'a>(
        &'a self,
        _platform: Platform,
        _keyword: &'a str,
        _cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { unreachable!() })
    }

    fn resolve_account<'a>(
        &'a self,
        _platform: Platform,
        _input: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(async { unreachable!() })
    }

    fn fetch_account_profile<'a>(
        &'a self,
        _platform: Platform,
        _account_id: &'a str,
        _include_avatar_backfill: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        Box::pin(async { unreachable!() })
    }

    fn fetch_account_works<'a>(
        &'a self,
        _platform: Platform,
        _account_id: &'a str,
        _operation: WorksOperation,
        _cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        Box::pin(async { unreachable!() })
    }

    fn fetch_work_detail<'a>(
        &'a self,
        _platform: Platform,
        _share_url_or_id: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        let detail = self.detail.clone();
        Box::pin(async move { Ok(detail) })
    }

    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async { unreachable!() })
    }
}

#[tokio::test]
async fn benchmark_downloader_engine1_direct_stream_redirects_ssrf_and_streaming() {
    let dir = tempfile::tempdir().unwrap();
    // Prepare > 512 KiB fake MP4 payload to exercise 64 KiB buffered writes & progress events
    let mut mp4_bytes = Vec::with_capacity(600_000);
    mp4_bytes.extend_from_slice(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom");
    mp4_bytes.resize(600_000, 0x55);
    let mp4_srv = mp4_bytes.clone();

    let (addr, recorded) = spawn_mock_http_server(move |req| match req.path.as_str() {
        "/html-error.mp4" => MockHttpResponse::ok("text/html", b"<html>nope</html>".to_vec()),
        "/fake-json-mp4" => {
            MockHttpResponse::ok("video/mp4", b"\xEF\xBB\xBF {\"error\":1}".to_vec())
        }
        "/ssrf-redirect.mp4" => {
            MockHttpResponse::redirect(302, "https://169.254.169.254/latest/meta-data")
        }
        "/redir1.mp4" => MockHttpResponse::redirect(302, "https://cdn2.douyincdn.com/video-ok.mp4"),
        "/video-ok.mp4" => MockHttpResponse::ok("video/mp4", mp4_srv.clone()),
        "/cover.jpg" => MockHttpResponse::ok("image/jpeg", TINY_JPEG.to_vec()),
        _ => MockHttpResponse::status(404),
    })
    .await;

    let detail = GatewayWorkDetail {
        platform: Platform::Douyin,
        source_url: "https://www.douyin.com/video/7399123456789012345".into(),
        title: "直接流测试作品".into(),
        author: Some("测试作者".into()),
        author_id: Some("uid1".into()),
        author_handle: None,
        author_avatar_url: None,
        description: Some("作品简介".into()),
        published_at: None,
        cover_url: Some("https://p3-pc.douyinpic.com/cover.jpg".into()),
        no_watermark_video_url: Some("https://cdn1.douyincdn.com/html-error.mp4".into()),
        video_stream_urls: vec![
            "https://cdn1.douyincdn.com/fake-json-mp4".into(),
            "https://cdn1.douyincdn.com/ssrf-redirect.mp4".into(),
            "https://cdn1.douyincdn.com/redir1.mp4".into(),
        ],
        metrics: WorkDetailMetrics {
            views: Some(1234),
            likes: Some(56),
            ..Default::default()
        },
        source: GatewaySource::Monid,
    };

    let router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(MockWorkDetailGateway { detail })),
        None,
    ));

    let mut host_addrs = HashMap::new();
    host_addrs.insert("cdn1.douyincdn.com".into(), vec![addr]);
    host_addrs.insert("cdn2.douyincdn.com".into(), vec![addr]);
    host_addrs.insert("p3-pc.douyinpic.com".into(), vec![addr]);

    let downloader = BenchmarkDownloader::with_test_config(
        Some(router),
        TestDownloaderConfig {
            host_addrs,
            allow_http_for_overridden_hosts: true,
            allow_loopback_for_test: true,
            ..Default::default()
        },
    );

    let link = BenchmarkVideoLink::extract("https://www.douyin.com/video/7399123456789012345")
        .unwrap();
    let cancel = DownloadCancelToken::new();
    let stages = Arc::new(Mutex::new(Vec::new()));
    let stages_cb = Arc::clone(&stages);

    let result = downloader
        .download("bvid_abc123def456", &link, dir.path(), &cancel, move |p| {
            stages_cb.lock().unwrap().push(p);
        })
        .await
        .unwrap();

    assert_eq!(result.video_filename, "bvid_abc123def456.mp4");
    assert_eq!(result.cover_filename.as_deref(), Some("bvid_abc123def456.jpg"));
    assert_eq!(result.file_size_bytes, 600_000);
    assert_eq!(result.title, "直接流测试作品");
    assert_eq!(result.views, Some(1234));

    let video_on_disk = dir.path().join("benchmarks/videos/bvid_abc123def456.mp4");
    assert_eq!(std::fs::read(&video_on_disk).unwrap(), mp4_bytes);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&video_on_disk)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    // Ensure no Authorization header leaked to stream or redirect hops
    let reqs = recorded.lock().unwrap().clone();
    assert!(reqs.iter().any(|r| r.path == "/video-ok.mp4"));
    for r in &reqs {
        assert!(!r.headers.contains_key("authorization"));
        assert!(!r.headers.contains_key("cookie"));
        assert!(!r.headers.contains_key("proxy-authorization"));
    }
    // Verify progress callback reported intermediate fraction < 1.0 and final 1.0
    let prog = stages.lock().unwrap();
    assert!(prog.iter().any(|p| p.fraction.is_some_and(|f| f > 0.0 && f < 1.0)));
    assert_eq!(prog.last().unwrap().fraction, Some(1.0));
}

#[tokio::test]
async fn benchmark_downloader_engine2_process_tree_cancellation_kills_grandchild() {
    let dir = tempfile::tempdir().unwrap();
    let pid_file = dir.path().join("grandchild.pid");

    #[cfg(unix)]
    let script_path = {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.path().join("mock-yt-dlp.sh");
        let body = format!(
            "#!/bin/sh\necho '[download]  25.0% of 10.00MiB'\nsleep 30 &\nCHILD=$!\necho $CHILD > \"{}\"\nwait $CHILD\n",
            pid_file.display()
        );
        std::fs::write(&p, body).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    };

    #[cfg(windows)]
    let script_path = {
        let p = dir.path().join("mock-yt-dlp.cmd");
        // The mock runs under cmd.exe, where PowerShell's CLI flag parsing is slow to start
        // and `Start-Process` plus a second `powershell.exe` makes the grandchild appear well
        // past the 5s budget on a loaded CI runner. `ping` keeps the child alive for ~30s
        // (Windows' sleep with sub-second granularity), and the PID comes from .NET instead.
        let ps_cmd = format!(
            "$child = Start-Process -FilePath 'ping.exe' -ArgumentList '-n','31','127.0.0.1' -PassThru -WindowStyle Hidden; Set-Content -Path '{}' -Value $child.Id; Wait-Process -Id $child.Id",
            pid_file.display()
        );
        let body = format!(
            "@echo off\r\necho [download]  25.0%% of 10.00MiB\r\npowershell -NoProfile -NonInteractive -Command \"{}\"\r\n",
            ps_cmd
        );
        std::fs::write(&p, body).unwrap();
        p
    };

    let downloader = BenchmarkDownloader::with_test_config(
        None,
        TestDownloaderConfig {
            ytdlp_binary_override: Some(script_path),
            ytdlp_timeout: Some(Duration::from_secs(30)),
            ..Default::default()
        },
    );

    let link = BenchmarkVideoLink::extract("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap();
    let cancel = DownloadCancelToken::new();
    let cancel_trigger = cancel.clone();
    let stages = Arc::new(Mutex::new(Vec::new()));
    let stages_cb = Arc::clone(&stages);

    let dir_path = dir.path().to_path_buf();
    let dl_task = tokio::spawn(async move {
        downloader
            .download("bvid_cancel000001", &link, &dir_path, &cancel, move |p| {
                stages_cb.lock().unwrap().push(p);
            })
            .await
    });

    // Wait until grandchild PID file appears (timeout 5s)
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let grandchild_pid: u32 = loop {
        if let Ok(text) = std::fs::read_to_string(&pid_file) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                break pid;
            }
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "mock yt-dlp did not spawn grandchild in time"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    };

    cancel_trigger.cancel();
    let outcome = tokio::time::timeout(Duration::from_secs(5), dl_task)
        .await
        .expect("cancel must return quickly")
        .unwrap();
    assert!(matches!(outcome, Err(MediaError::Cancelled)));

    // Verify grandchild process is dead!
    tokio::time::sleep(Duration::from_millis(100)).await;
    #[cfg(unix)]
    {
        let rc = unsafe { libc::kill(grandchild_pid as libc::pid_t, 0) };
        assert_ne!(rc, 0, "grandchild process {grandchild_pid} must be dead after cancel");
    }
    #[cfg(windows)]
    {
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {grandchild_pid}"), "/NH"])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(
            !text.contains(&grandchild_pid.to_string()),
            "grandchild process {grandchild_pid} must be dead: {text}"
        );
    }
}

#[test]
fn ytdlp_progress_and_info_json_parsing_and_max_constant() {
    assert_eq!(MAX_VIDEO_BYTES, 500 * 1024 * 1024);
    let p = parse_progress_line("[download]  42.5% of 10.00MiB at 2.00MiB/s").unwrap();
    assert!((p.fraction.unwrap() - 0.425).abs() < 0.001);
    assert_eq!(p.stage_text, "下载 42.5%");
    assert_eq!(parse_progress_line("[Merger] Merging formats").unwrap().stage_text, "正在合并视频");
    assert_eq!(parse_progress_line("[ffmpeg] Post-process").unwrap().stage_text, "正在处理媒体");

    let meta = parse_info_json(
        r#"{
            "title": "  测试标题  ",
            "channel": "创作者A",
            "description": "简介",
            "duration": 65.5,
            "view_count": 1000,
            "like_count": 50,
            "comment_count": 12,
            "repost_count": 5,
            "favorite_count": 20,
            "timestamp": 1700000000000
        }"#
        .as_bytes(),
    );
    assert_eq!(meta.title, "测试标题");
    assert_eq!(meta.author, "创作者A");
    assert_eq!(meta.views, Some(1000));
    assert_eq!(meta.collects, Some(20));
    assert_eq!(meta.published_at.unwrap().timestamp(), 1_700_000_000);
}

// ============================================================================
// 3. inchwise-media:// Async Range Stream Protocol Tests
// ============================================================================

#[tokio::test]
async fn media_protocol_200_206_416_head_options_405_and_security_rejections() {
    let dir = tempfile::tempdir().unwrap();
    let videos_dir = dir.path().join("benchmarks/videos");
    let avatars_dir = dir.path().join("avatars");
    std::fs::create_dir_all(&videos_dir).unwrap();
    std::fs::create_dir_all(&avatars_dir).unwrap();

    // Small video (100 bytes) + large video (> MAX_RANGE_CHUNK_BYTES = 2 MiB + 1024)
    let small_data: Vec<u8> = (0u8..100).collect();
    std::fs::write(videos_dir.join("small.mp4"), &small_data).unwrap();
    let large_len = (MAX_RANGE_CHUNK_BYTES as usize) + 1024;
    let large_data = vec![0x7Au8; large_len];
    std::fs::write(videos_dir.join("large.mp4"), &large_data).unwrap();
    std::fs::write(videos_dir.join("empty.mp4"), b"").unwrap();
    std::fs::write(avatars_dir.join("a.jpg"), TINY_JPEG).unwrap();
    std::fs::write(avatars_dir.join(".a.meta.json"), b"{}").unwrap();
    std::fs::write(dir.path().join("state.json"), b"{}").unwrap();

    // Symlink escape setup
    let outside_dir = tempfile::tempdir().unwrap();
    let outside_file = outside_dir.path().join("secret.mp4");
    std::fs::write(&outside_file, b"SECRET_OUTSIDE").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside_file, videos_dir.join("sym_file.mp4")).unwrap();
        std::os::unix::fs::symlink(outside_dir.path(), dir.path().join("benchmarks/sym_sub")).unwrap();
    }

    // 1. 200 OK
    let req_200 = Request::builder()
        .method(Method::GET)
        .uri("inchwise-media://localhost/benchmarks/videos/small.mp4")
        .body(Vec::new())
        .unwrap();
    let resp_200 = handle_media_request(dir.path(), req_200).await;
    assert_eq!(resp_200.status(), StatusCode::OK);
    assert_eq!(resp_200.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");
    assert_eq!(resp_200.headers().get(header::CONTENT_TYPE).unwrap(), "video/mp4");
    assert_eq!(resp_200.headers().get(header::CACHE_CONTROL).unwrap(), "no-store");
    assert_eq!(resp_200.body().as_ref(), small_data.as_slice());

    // 2. HEAD 200 (empty body, full Content-Length)
    let req_head = Request::builder()
        .method(Method::HEAD)
        .uri("inchwise-media://localhost/avatars/a.jpg")
        .body(Vec::new())
        .unwrap();
    let resp_head = handle_media_request(dir.path(), req_head).await;
    assert_eq!(resp_head.status(), StatusCode::OK);
    assert_eq!(resp_head.headers().get(header::CONTENT_TYPE).unwrap(), "image/jpeg");
    assert_eq!(
        resp_head.headers().get(header::CONTENT_LENGTH).unwrap(),
        &TINY_JPEG.len().to_string()
    );
    assert!(resp_head.body().is_empty());

    // 3. OPTIONS 204 & POST 405
    let req_opt = Request::builder()
        .method(Method::OPTIONS)
        .uri("inchwise-media://localhost/benchmarks/videos/small.mp4")
        .body(Vec::new())
        .unwrap();
    assert_eq!(handle_media_request(dir.path(), req_opt).await.status(), StatusCode::NO_CONTENT);

    let req_post = Request::builder()
        .method(Method::POST)
        .uri("inchwise-media://localhost/benchmarks/videos/small.mp4")
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        handle_media_request(dir.path(), req_post).await.status(),
        StatusCode::METHOD_NOT_ALLOWED
    );

    // 4. 206 Closed range bytes=10-19
    let req_closed = Request::builder()
        .method(Method::GET)
        .uri("inchwise-media://localhost/benchmarks/videos/small.mp4")
        .header(header::RANGE, "bytes=10-19")
        .body(Vec::new())
        .unwrap();
    let resp_closed = handle_media_request(dir.path(), req_closed).await;
    assert_eq!(resp_closed.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(resp_closed.headers().get(header::CONTENT_RANGE).unwrap(), "bytes 10-19/100");
    assert_eq!(resp_closed.headers().get(header::CONTENT_LENGTH).unwrap(), "10");
    assert_eq!(resp_closed.body().as_ref(), &small_data[10..20]);

    // 5. 206 Open range bytes=0- capped to MAX_RANGE_CHUNK_BYTES (2 MiB)
    let req_open = Request::builder()
        .method(Method::GET)
        .uri("inchwise-media://localhost/benchmarks/videos/large.mp4")
        .header(header::RANGE, "bytes=0-")
        .body(Vec::new())
        .unwrap();
    let resp_open = handle_media_request(dir.path(), req_open).await;
    assert_eq!(resp_open.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(resp_open.body().len() as u64, MAX_RANGE_CHUNK_BYTES);
    assert_eq!(
        resp_open.headers().get(header::CONTENT_RANGE).unwrap(),
        &format!("bytes 0-{}/{large_len}", MAX_RANGE_CHUNK_BYTES - 1)
    );

    // 6. 206 Suffix range bytes=-15
    let req_suffix = Request::builder()
        .method(Method::GET)
        .uri("inchwise-media://localhost/benchmarks/videos/small.mp4")
        .header(header::RANGE, "bytes=-15")
        .body(Vec::new())
        .unwrap();
    let resp_suffix = handle_media_request(dir.path(), req_suffix).await;
    assert_eq!(resp_suffix.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(resp_suffix.headers().get(header::CONTENT_RANGE).unwrap(), "bytes 85-99/100");
    assert_eq!(resp_suffix.body().as_ref(), &small_data[85..100]);

    // 7. 416 Range Not Satisfiable
    for bad_range in ["bytes=100-105", "bytes=20-10", "bytes=-0", "items=0-5", "bytes=0-1,2-3"] {
        let req_416 = Request::builder()
            .method(Method::GET)
            .uri("inchwise-media://localhost/benchmarks/videos/small.mp4")
            .header(header::RANGE, bad_range)
            .body(Vec::new())
            .unwrap();
        let resp_416 = handle_media_request(dir.path(), req_416).await;
        assert_eq!(resp_416.status(), StatusCode::RANGE_NOT_SATISFIABLE, "range {bad_range}");
        assert_eq!(resp_416.headers().get(header::CONTENT_RANGE).unwrap(), "bytes */100");
    }
    let req_empty_416 = Request::builder()
        .method(Method::GET)
        .uri("inchwise-media://localhost/benchmarks/videos/empty.mp4")
        .header(header::RANGE, "bytes=0-0")
        .body(Vec::new())
        .unwrap();
    let resp_empty_416 = handle_media_request(dir.path(), req_empty_416).await;
    assert_eq!(resp_empty_416.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(resp_empty_416.headers().get(header::CONTENT_RANGE).unwrap(), "bytes */0");

    // 8. Security rejections (traversal, null byte, hidden meta.json, state.json, wrong host, symlink)
    let forbidden_uris = [
        "inchwise-media://evil/avatars/a.jpg",
        "inchwise-media://benchmarks/videos/small.mp4",
        "inchwise-media://localhost/state.json",
        "inchwise-media://localhost/backups/state.json",
        "inchwise-media://localhost/avatars/.a.meta.json",
        "inchwise-media://localhost/avatars/..%2Fstate.json",
        "inchwise-media://localhost/avatars/%2e%2e/state.json",
        "inchwise-media://localhost/avatars/a%5Cb.jpg",
        "inchwise-media://localhost/avatars/a%00.jpg",
        "inchwise-media://localhost/avatars/C:secret.jpg",
        #[cfg(unix)]
        "inchwise-media://localhost/benchmarks/videos/sym_file.mp4",
        #[cfg(unix)]
        "inchwise-media://localhost/benchmarks/sym_sub/secret.mp4",
    ];
    for uri in forbidden_uris {
        let req = Request::builder().method(Method::GET).uri(uri).body(Vec::new()).unwrap();
        let resp = handle_media_request(dir.path(), req).await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "expected 403 for {uri}");
    }

    // 9. Cross-platform URL builder helpers
    assert_eq!(
        build_media_url_for_platform("covers/works/抖音-123.jpg", false, false).unwrap(),
        "inchwise-media://localhost/covers/works/%E6%8A%96%E9%9F%B3-123.jpg"
    );
    assert_eq!(
        build_media_url_for_platform("benchmarks/videos/bvid_123.mp4", true, false).unwrap(),
        "http://inchwise-media.localhost/benchmarks/videos/bvid_123.mp4"
    );
    assert_eq!(
        build_media_url_for_platform("benchmarks/videos/bvid_123.mp4", true, true).unwrap(),
        "https://inchwise-media.localhost/benchmarks/videos/bvid_123.mp4"
    );
    assert!(build_media_url("benchmarks\\videos\\a.mp4", false).is_err());
    assert!(build_media_url("benchmarks/../state.json", false).is_err());
    assert!(build_media_url("avatars/.hidden.meta.json", false).is_err());
}

// ============================================================================
// 4. DailyRefreshScheduler Tests
// ============================================================================

struct MockSchedulerState {
    pending_followers: bool,
    bound_ids: Vec<String>,
    has_benchmarks: bool,
    followers_queue: VecDeque<FollowersRefreshOutcome>,
    works_queue: VecDeque<WorksRefreshOutcome>,
    benchmark_reply: Option<String>,
    follower_calls: usize,
    work_calls: Vec<Vec<String>>,
    benchmark_calls: usize,
}

impl Default for MockSchedulerState {
    fn default() -> Self {
        Self {
            pending_followers: false,
            bound_ids: vec!["acct_1".into()],
            has_benchmarks: false,
            followers_queue: VecDeque::new(),
            works_queue: VecDeque::new(),
            benchmark_reply: Some("已更新 1 个".into()),
            follower_calls: 0,
            work_calls: Vec::new(),
            benchmark_calls: 0,
        }
    }
}

struct MockExecutor(Arc<Mutex<MockSchedulerState>>);

impl DailyRefreshExecutor for MockExecutor {
    fn has_pending_followers(&self) -> BoxFuture<'_, bool> {
        let state = Arc::clone(&self.0);
        Box::pin(async move { state.lock().unwrap().pending_followers })
    }

    fn bound_account_ids(&self) -> BoxFuture<'_, Vec<String>> {
        let state = Arc::clone(&self.0);
        Box::pin(async move { state.lock().unwrap().bound_ids.clone() })
    }

    fn has_benchmark_accounts(&self) -> BoxFuture<'_, bool> {
        let state = Arc::clone(&self.0);
        Box::pin(async move { state.lock().unwrap().has_benchmarks })
    }

    fn refresh_followers(&self) -> BoxFuture<'_, FollowersRefreshOutcome> {
        let state = Arc::clone(&self.0);
        Box::pin(async move {
            let mut s = state.lock().unwrap();
            s.follower_calls += 1;
            s.pending_followers = false;
            s.followers_queue
                .pop_front()
                .unwrap_or(FollowersRefreshOutcome::Updated { accounts: 1 })
        })
    }

    fn refresh_works(&self, account_ids: Vec<String>) -> BoxFuture<'_, WorksRefreshOutcome> {
        let state = Arc::clone(&self.0);
        Box::pin(async move {
            let mut s = state.lock().unwrap();
            s.work_calls.push(account_ids);
            s.works_queue.pop_front().unwrap_or(WorksRefreshOutcome {
                summary: "已刷新 1 个账号".into(),
                settled: true,
            })
        })
    }

    fn refresh_benchmarks(&self) -> BoxFuture<'_, Option<String>> {
        let state = Arc::clone(&self.0);
        Box::pin(async move {
            let mut s = state.lock().unwrap();
            s.benchmark_calls += 1;
            s.benchmark_reply.clone()
        })
    }
}

fn utc_at(day: u32, hour: u32, min: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 3, day, hour, min, 0).unwrap()
}

#[tokio::test]
async fn daily_refresh_scheduler_rules_isolation_backoff_and_persistence() {
    let tz = FixedOffset::east_opt(0).unwrap();

    // 1. Default settings & out-of-range fallback to 540
    let dir_cfg = tempfile::tempdir().unwrap();
    let mock_cfg = Arc::new(Mutex::new(MockSchedulerState::default()));
    let sched_cfg = DailyRefreshScheduler::new(dir_cfg.path(), false, Arc::new(MockExecutor(mock_cfg)));
    assert_eq!(sched_cfg.load_state().await.settings, DailyRefreshSettings::default());
    std::fs::write(
        sched_cfg.state_file_path(),
        br#"{"version":1,"settings":{"enabled":true,"minuteOfDay":5000,"includeWorks":true,"includeBenchmarks":true}}"#,
    )
    .unwrap();
    assert_eq!(sched_cfg.load_state().await.settings.minute_of_day, 540);
    assert!(!dir_cfg.path().join("state.json").exists());

    // 2. Isolated --root mode strictly disables background start & automatic tick
    let dir_iso = tempfile::tempdir().unwrap();
    let mock_iso = Arc::new(Mutex::new(MockSchedulerState::default()));
    let sched_iso = Arc::new(DailyRefreshScheduler::new(
        dir_iso.path(),
        true,
        Arc::new(MockExecutor(Arc::clone(&mock_iso))),
    ));
    sched_iso.start().await;
    assert_eq!(
        sched_iso.tick_at_in_tz(utc_at(10, 12, 0), &tz).await,
        RefreshDecision::Wait
    );
    assert_eq!(mock_iso.lock().unwrap().follower_calls, 0);
    sched_iso.stop().await;

    // 3. 09:00 gate, deduplication, new account immediate catch-up, missed day catch-up
    let dir_main = tempfile::tempdir().unwrap();
    let mock_main = Arc::new(Mutex::new(MockSchedulerState::default()));
    let sched_main = DailyRefreshScheduler::new(
        dir_main.path(),
        false,
        Arc::new(MockExecutor(Arc::clone(&mock_main))),
    );
    assert_eq!(
        sched_main.tick_at_in_tz(utc_at(10, 8, 59), &tz).await,
        RefreshDecision::Wait
    );
    assert_eq!(
        sched_main.tick_at_in_tz(utc_at(10, 9, 0), &tz).await,
        RefreshDecision::Refresh {
            followers: true,
            works: true,
            benchmarks: false,
        }
    );
    assert_eq!(mock_main.lock().unwrap().follower_calls, 1);
    assert_eq!(mock_main.lock().unwrap().work_calls.len(), 1);
    assert!(!dir_main.path().join("state.json").exists());
    assert!(dir_main.path().join("daily-refresh.json").exists());

    // Same day repeat -> Wait
    assert_eq!(
        sched_main.tick_at_in_tz(utc_at(10, 9, 15), &tz).await,
        RefreshDecision::Wait
    );
    // New account bound later same day -> immediate followers-only catch-up
    mock_main.lock().unwrap().pending_followers = true;
    assert_eq!(
        sched_main.tick_at_in_tz(utc_at(10, 9, 20), &tz).await,
        RefreshDecision::Refresh {
            followers: true,
            works: false,
            benchmarks: false,
        }
    );
    assert_eq!(mock_main.lock().unwrap().follower_calls, 2);
    assert_eq!(mock_main.lock().unwrap().work_calls.len(), 1);

    // Benchmark added later same day -> runs once & preserves earlier note
    mock_main.lock().unwrap().has_benchmarks = true;
    assert_eq!(
        sched_main.tick_at_in_tz(utc_at(10, 9, 25), &tz).await,
        RefreshDecision::Refresh {
            followers: false,
            works: false,
            benchmarks: true,
        }
    );
    assert_eq!(mock_main.lock().unwrap().benchmark_calls, 1);
    let snap = sched_main.status_snapshot_in_tz(utc_at(10, 10, 0), &tz).await;
    assert!(snap.today_record.unwrap().note.contains("粉丝："));
    assert_eq!(
        sched_main.tick_at_in_tz(utc_at(10, 12, 0), &tz).await,
        RefreshDecision::Wait
    );

    // 4. Failure 1h cooldown + max 3 attempts per day + next day reset
    let dir_fail = tempfile::tempdir().unwrap();
    let mock_fail = Arc::new(Mutex::new(MockSchedulerState {
        followers_queue: VecDeque::from([
            FollowersRefreshOutcome::Failed("网络不可用".into()),
            FollowersRefreshOutcome::Failed("网络不可用".into()),
            FollowersRefreshOutcome::Failed("网络不可用".into()),
            FollowersRefreshOutcome::Updated { accounts: 1 },
        ]),
        ..Default::default()
    }));
    let sched_fail = DailyRefreshScheduler::new(
        dir_fail.path(),
        false,
        Arc::new(MockExecutor(Arc::clone(&mock_fail))),
    );
    for (h, m) in [(9, 5), (9, 40), (10, 5), (10, 30), (11, 6), (12, 30), (20, 0)] {
        let _ = sched_fail.tick_at_in_tz(utc_at(10, h, m), &tz).await;
    }
    assert_eq!(mock_fail.lock().unwrap().follower_calls, 3);
    assert_eq!(mock_fail.lock().unwrap().work_calls.len(), 0);
    // Next day resets attempts
    assert_eq!(
        sched_fail.tick_at_in_tz(utc_at(11, 9, 1), &tz).await,
        RefreshDecision::Refresh {
            followers: true,
            works: true,
            benchmarks: false,
        }
    );
    assert_eq!(mock_fail.lock().unwrap().follower_calls, 4);
    assert_eq!(mock_fail.lock().unwrap().work_calls.len(), 1);

    // 5. Pure decide & status text sanity
    let settings = DailyRefreshSettings::default();
    let rec = DailyRefreshRecord {
        day: "2026-03-10".into(),
        attempts: 1,
        last_attempt: utc_at(10, 9, 0),
        followers_done: true,
        works_done: true,
        benchmarks_done: false,
        failed: false,
        note: "粉丝：已更新 1 个账号".into(),
    };
    assert_eq!(
        decide_with_minute(&settings, 540, utc_at(10, 9, 0), "2026-03-10", Some(&rec), false, false),
        RefreshDecision::Wait
    );
    let text = status_text_for_in_tz(&settings, Some(&rec), utc_at(10, 15, 0), &tz);
    assert!(text.starts_with("今天 09:00 自动刷新"));
}

#[tokio::test]
async fn benchmark_downloader_engine2_ytdlp_success_args_info_json_and_thumbnail() {
    let dir = tempfile::tempdir().unwrap();
    let args_log = dir.path().join("args.txt");
    let fake_ffmpeg = dir.path().join("ffmpeg");
    std::fs::write(&fake_ffmpeg, b"dummy").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&fake_ffmpeg, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    let script_path = {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.path().join("mock-ytdlp-ok.sh");
        let body = format!(
            r#"#!/bin/sh
printf '%s\n' "$@" > "{}"
OUT_TMPL=""
PREV=""
for ARG in "$@"; do
  if [ "$PREV" = "-o" ]; then
    OUT_TMPL="$ARG"
  fi
  PREV="$ARG"
done
STAGE_DIR=$(dirname "$OUT_TMPL")
echo '[download]  50.0% of 1.00MiB at 1.00MiB/s'
echo '[Merger] Merging formats into "video.mp4"'
printf '\x00\x00\x00\x18ftypmp42' > "$STAGE_DIR/video.mp4"
printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01' > "$STAGE_DIR/video.jpg"
printf '{{"title":"Mock YT Video","uploader":"CreatorX","view_count":9876,"upload_date":"20260315"}}' > "$STAGE_DIR/video.info.json"
"#,
            args_log.display()
        );
        std::fs::write(&p, body).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    };

    #[cfg(windows)]
    let script_path = {
        let src = dir.path().join("mock_ytdlp.rs");
        let exe = dir.path().join("mock-ytdlp.exe");
        let rs_body = format!(
            r##"use std::path::Path;
fn main() {{
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::fs::write(r#"{}"#, args.join("\n")).unwrap();
    let idx = args.iter().position(|a| a == "-o").unwrap();
    let stage = Path::new(&args[idx + 1]).parent().unwrap();
    println!("[download]  50.0% of 1.00MiB at 1.00MiB/s");
    println!("[Merger] Merging formats into video.mp4");
    std::fs::write(stage.join("video.mp4"), b"\x00\x00\x00\x18ftypmp42").unwrap();
    std::fs::write(stage.join("video.jpg"), b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01").unwrap();
    std::fs::write(
        stage.join("video.info.json"),
        r#"{{"title":"Mock YT Video","uploader":"CreatorX","view_count":9876,"upload_date":"20260315"}}"#,
    ).unwrap();
}}
"##,
            args_log.display()
        );
        std::fs::write(&src, rs_body).unwrap();
        let out = std::process::Command::new("rustc")
            .arg(&src)
            .arg("-o")
            .arg(&exe)
            .output()
            .expect("compile mock-ytdlp.exe");
        assert!(
            out.status.success(),
            "rustc failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        exe
    };

    let downloader = BenchmarkDownloader::with_test_config(
        None,
        TestDownloaderConfig {
            ytdlp_binary_override: Some(script_path),
            ffmpeg_binary_override: Some(fake_ffmpeg),
            ytdlp_timeout: Some(Duration::from_secs(15)),
            ..Default::default()
        },
    );

    let link = BenchmarkVideoLink::extract("https://www.youtube.com/shorts/AbCdEf12345").unwrap();
    let cancel = DownloadCancelToken::new();
    let stages = Arc::new(Mutex::new(Vec::new()));
    let stages_cb = Arc::clone(&stages);

    let out = downloader
        .download("bvid_yt0000000001", &link, dir.path(), &cancel, move |p| {
            stages_cb.lock().unwrap().push(p);
        })
        .await
        .unwrap();

    assert_eq!(out.video_filename, "bvid_yt0000000001.mp4");
    assert_eq!(out.cover_filename.as_deref(), Some("bvid_yt0000000001.jpg"));
    assert_eq!(out.title, "Mock YT Video");
    assert_eq!(out.author, "CreatorX");
    assert_eq!(out.views, Some(9876));
    assert_eq!(out.published_at.unwrap().format("%Y%m%d").to_string(), "20260315");

    let args_text = std::fs::read_to_string(&args_log).unwrap();
    for expected_flag in [
        "--no-playlist",
        "--max-filesize",
        "500M",
        "--write-info-json",
        "--write-thumbnail",
        "--ffmpeg-location",
        "--convert-thumbnails",
        "--merge-output-format",
    ] {
        assert!(args_text.contains(expected_flag), "missing arg {expected_flag}");
    }

    // Staging dir must be cleaned up
    let bench_dir = dir.path().join("benchmarks/videos");
    for entry in std::fs::read_dir(&bench_dir).unwrap().flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        assert!(!fname.starts_with(".staging-"), "leftover staging dir {fname}");
    }

    let prog = stages.lock().unwrap();
    assert!(prog.iter().any(|p| p.stage_text == "下载 50.0%"));
    assert!(prog.iter().any(|p| p.stage_text == "正在合并视频"));
    assert_eq!(prog.last().unwrap().fraction, Some(1.0));
}

#[tokio::test]
async fn benchmark_downloader_engine1_rejects_excess_redirects_and_oversize_content_length() {
    let dir = tempfile::tempdir().unwrap();
    let (addr, _) = spawn_mock_http_server(|req| match req.path.as_str() {
        "/loop.mp4" => MockHttpResponse::redirect(302, "https://cdn.douyincdn.com/loop.mp4"),
        "/huge.mp4" => MockHttpResponse {
            status: 200,
            headers: vec![
                ("Content-Type".into(), "video/mp4".into()),
                (
                    "Content-Length".into(),
                    (MAX_VIDEO_BYTES + 1).to_string(),
                ),
            ],
            body: Vec::new(),
            delay: Duration::ZERO,
        },
        _ => MockHttpResponse::status(404),
    })
    .await;

    let detail = GatewayWorkDetail {
        platform: Platform::Douyin,
        source_url: "https://www.douyin.com/video/7399123456789012345".into(),
        title: "fail".into(),
        author: None,
        author_id: None,
        author_handle: None,
        author_avatar_url: None,
        description: None,
        published_at: None,
        cover_url: None,
        no_watermark_video_url: Some("https://cdn.douyincdn.com/loop.mp4".into()),
        video_stream_urls: vec!["https://cdn.douyincdn.com/huge.mp4".into()],
        metrics: Default::default(),
        source: GatewaySource::Monid,
    };

    let router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(MockWorkDetailGateway { detail })),
        None,
    ));

    let mut host_addrs = HashMap::new();
    host_addrs.insert("cdn.douyincdn.com".into(), vec![addr]);

    // Point yt-dlp override to nonexistent binary so we observe the Engine 1 failure fallback message
    let downloader = BenchmarkDownloader::with_test_config(
        Some(router),
        TestDownloaderConfig {
            host_addrs,
            allow_http_for_overridden_hosts: true,
            allow_loopback_for_test: true,
            ytdlp_binary_override: Some(dir.path().join("nonexistent-yt-dlp")),
            ..Default::default()
        },
    );

    let link = BenchmarkVideoLink::extract("https://www.douyin.com/video/7399123456789012345")
        .unwrap();
    let cancel = DownloadCancelToken::new();
    let err = downloader
        .download("bvid_fail00000001", &link, dir.path(), &cancel, |_| {})
        .await
        .unwrap_err();
    match err {
        MediaError::ExternalTool(msg) => {
            assert!(msg.contains("直链下载失败"), "unexpected msg: {msg}");
        }
        other => panic!("expected ExternalTool fallback error, got {other:?}"),
    }
}

#[tokio::test]
async fn daily_refresh_scheduler_works_retry_missing_credentials_and_manual_trigger() {
    let tz = FixedOffset::east_opt(0).unwrap();
    let dir = tempfile::tempdir().unwrap();

    // Test missing credentials -> 1h cooldown -> succeeds later -> turn on works -> immediate works
    let mock = Arc::new(Mutex::new(MockSchedulerState {
        followers_queue: VecDeque::from([
            FollowersRefreshOutcome::MissingCredentials,
            FollowersRefreshOutcome::Updated { accounts: 1 },
        ]),
        works_queue: VecDeque::from([
            WorksRefreshOutcome {
                summary: "账号作品正在刷新。".into(),
                settled: false,
            },
            WorksRefreshOutcome {
                summary: "已更新 1 个账号".into(),
                settled: true,
            },
        ]),
        ..Default::default()
    }));

    let sched = DailyRefreshScheduler::new(dir.path(), false, Arc::new(MockExecutor(Arc::clone(&mock))));
    sched
        .update_settings(DailyRefreshSettings {
            enabled: true,
            minute_of_day: 540,
            include_works: false,
            include_benchmarks: true,
        })
        .await
        .unwrap();

    // 09:30 missing credentials -> failed=true
    assert_eq!(
        sched.tick_at_in_tz(utc_at(10, 9, 30), &tz).await,
        RefreshDecision::Refresh {
            followers: true,
            works: false,
            benchmarks: false,
        }
    );
    // 10:00 within 1h cooldown -> Wait
    assert_eq!(
        sched.tick_at_in_tz(utc_at(10, 10, 0), &tz).await,
        RefreshDecision::Wait
    );
    // 11:00 after 1h cooldown -> followers succeed
    assert_eq!(
        sched.tick_at_in_tz(utc_at(10, 11, 0), &tz).await,
        RefreshDecision::Refresh {
            followers: true,
            works: false,
            benchmarks: false,
        }
    );
    // Turn on works -> runs immediately without waiting 1h!
    sched
        .update_settings(DailyRefreshSettings {
            enabled: true,
            minute_of_day: 540,
            include_works: true,
            include_benchmarks: true,
        })
        .await
        .unwrap();
    assert_eq!(
        sched.tick_at_in_tz(utc_at(10, 11, 5), &tz).await,
        RefreshDecision::Refresh {
            followers: false,
            works: true,
            benchmarks: false,
        }
    );
    // First works try unsettled -> waits 1h
    assert_eq!(
        sched.tick_at_in_tz(utc_at(10, 11, 30), &tz).await,
        RefreshDecision::Wait
    );
    // Wait: attempts is now 3? Let's check: attempts=1 (09:30), 2 (11:00), 3 (11:05) -> maxAttempts=3 reached!
    // Verify maxAttempts=3 blocks automatic retry at 12:30, while manual trigger STILL works!
    assert_eq!(
        sched.tick_at_in_tz(utc_at(10, 12, 30), &tz).await,
        RefreshDecision::Wait
    );
    let manual = sched.trigger_manual_at_in_tz(utc_at(10, 12, 35), &tz).await.unwrap();
    assert!(manual.followers_done);
    assert!(manual.works_done);
    assert!(!manual.failed);
}

// ============================================================================
// 5. Iteration 2 Regression Tests
// ============================================================================

#[tokio::test]
async fn image_cache_ensure_cached_is_cancel_safe_on_abort_and_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let cancel_hits = Arc::new(AtomicUsize::new(0));
    let timeout_hits = Arc::new(AtomicUsize::new(0));
    let cancel_hits_srv = Arc::clone(&cancel_hits);
    let timeout_hits_srv = Arc::clone(&timeout_hits);

    let (addr, recorded) = spawn_mock_http_server(move |req| match req.path.as_str() {
        "/slow-cancel.jpg" => {
            let attempt = cancel_hits_srv.fetch_add(1, Ordering::SeqCst);
            if attempt == 0 {
                MockHttpResponse {
                    status: 200,
                    headers: vec![("Content-Type".into(), "image/jpeg".into())],
                    body: TINY_JPEG.to_vec(),
                    delay: Duration::from_millis(800),
                }
            } else {
                MockHttpResponse::ok("image/jpeg", TINY_JPEG.to_vec())
            }
        }
        "/slow-timeout.jpg" => {
            let attempt = timeout_hits_srv.fetch_add(1, Ordering::SeqCst);
            if attempt == 0 {
                MockHttpResponse {
                    status: 200,
                    headers: vec![("Content-Type".into(), "image/jpeg".into())],
                    body: TINY_JPEG.to_vec(),
                    delay: Duration::from_millis(800),
                }
            } else {
                MockHttpResponse::ok("image/jpeg", TINY_JPEG.to_vec())
            }
        }
        _ => MockHttpResponse::status(404),
    })
    .await;

    let mut host_addrs = HashMap::new();
    host_addrs.insert("i0.hdslb.com".into(), addr);

    let cache = Arc::new(RemoteImageCache::with_test_overrides(
        dir.path(),
        TestImageTransportOverrides {
            host_addrs,
            allow_http_for_overridden_hosts: true,
        },
        Some(Duration::from_secs(5)),
    ));

    // Case A: JoinHandle::abort() on in-flight ensure_cached
    let url_cancel = "https://i0.hdslb.com/slow-cancel.jpg";
    let c1 = Arc::clone(&cache);
    let task1 = tokio::spawn(async move {
        c1.ensure_cached(ImageFolder::Avatars, "abort_key", url_cancel)
            .await
    });

    // Wait until task1's HTTP request has actually reached the server
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while recorded
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.path == "/slow-cancel.jpg")
        .count()
        == 0
    {
        assert!(tokio::time::Instant::now() < deadline, "task1 never hit server");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    // Spawn a concurrent waiter for the same key + URL
    let c2 = Arc::clone(&cache);
    let waiter = tokio::spawn(async move {
        c2.ensure_cached(ImageFolder::Avatars, "abort_key", url_cancel)
            .await
    });
    tokio::time::sleep(Duration::from_millis(30)).await;

    // Abort task1 mid-flight
    task1.abort();
    let t1_join = task1.await.unwrap_err();
    assert!(t1_join.is_cancelled());

    // Waiter must wake up promptly with Cancelled (not hang forever)
    let waiter_res = tokio::time::timeout(Duration::from_secs(1), waiter)
        .await
        .expect("concurrent waiter must not hang when leader aborts")
        .unwrap();
    assert!(matches!(waiter_res, Err(MediaError::Cancelled)));

    // Subsequent call for the exact same key & URL must recover and succeed
    let recovered = cache
        .ensure_cached(ImageFolder::Avatars, "abort_key", url_cancel)
        .await
        .unwrap();
    assert!(recovered.ends_with("abort_key.jpg"));
    assert_eq!(std::fs::read(&recovered).unwrap(), TINY_JPEG);

    // Case B: tokio::time::timeout() drops in-flight ensure_cached future
    let url_timeout = "https://i0.hdslb.com/slow-timeout.jpg";
    let c3 = Arc::clone(&cache);
    let leader_fut = async move {
        tokio::time::timeout(
            Duration::from_millis(80),
            c3.ensure_cached(ImageFolder::Avatars, "timeout_key", url_timeout),
        )
        .await
    };
    let c4 = Arc::clone(&cache);
    let waiter2_fut = async move {
        tokio::time::sleep(Duration::from_millis(30)).await;
        c4.ensure_cached(ImageFolder::Avatars, "timeout_key", url_timeout)
            .await
    };
    let (leader_res, waiter2_res) = tokio::join!(leader_fut, waiter2_fut);
    assert!(leader_res.is_err(), "leader must time out");
    assert!(matches!(waiter2_res, Err(MediaError::Cancelled)));

    let recovered2 = cache
        .ensure_cached(ImageFolder::Avatars, "timeout_key", url_timeout)
        .await
        .unwrap();
    assert!(recovered2.ends_with("timeout_key.jpg"));
    assert_eq!(std::fs::read(&recovered2).unwrap(), TINY_JPEG);
}

#[tokio::test]
async fn image_cache_heic_served_via_media_protocol_200_ok() {
    let dir = tempfile::tempdir().unwrap();
    let mut heic_bytes = vec![0x00, 0x00, 0x00, 0x18];
    heic_bytes.extend_from_slice(b"ftypheic");
    heic_bytes.extend_from_slice(&[0x00; 12]);
    let heic_srv = heic_bytes.clone();

    let (addr, _) = spawn_mock_http_server(move |req| match req.path.as_str() {
        "/avatar.heic" => MockHttpResponse::ok("image/heic", heic_srv.clone()),
        _ => MockHttpResponse::status(404),
    })
    .await;

    let mut host_addrs = HashMap::new();
    host_addrs.insert("i0.hdslb.com".into(), addr);

    let cache = RemoteImageCache::with_test_overrides(
        dir.path(),
        TestImageTransportOverrides {
            host_addrs,
            allow_http_for_overridden_hosts: true,
        },
        Some(Duration::from_secs(5)),
    );

    let cached = cache
        .ensure_cached(
            ImageFolder::Avatars,
            "heic_user",
            "https://i0.hdslb.com/avatar.heic",
        )
        .await
        .unwrap();
    assert!(cached.ends_with("heic_user.heic"));

    let url = build_media_url("avatars/heic_user.heic", false).unwrap();
    if cfg!(any(target_os = "windows", target_os = "android")) {
        assert_eq!(url, "http://inchwise-media.localhost/avatars/heic_user.heic");
    } else {
        assert_eq!(url, "inchwise-media://localhost/avatars/heic_user.heic");
    }

    let req = Request::builder()
        .method(Method::GET)
        .uri("inchwise-media://localhost/avatars/heic_user.heic")
        .body(Vec::new())
        .unwrap();
    let resp = handle_media_request(dir.path(), req).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers().get(header::CONTENT_TYPE).unwrap(), "image/heic");
    assert_eq!(resp.body().as_ref(), heic_bytes.as_slice());
}

#[tokio::test]
async fn benchmark_downloader_rejects_leading_300_plus_spaces_html_and_falls_back() {
    let dir = tempfile::tempdir().unwrap();

    // Direct unit check on validate_stream_file_sync with 350 spaces + HTML and 4200 spaces + HTML
    let probe_url = Url::parse("https://cdn1.douyincdn.com/fake.mp4").unwrap();
    let spaced_file = dir.path().join("spaced.mp4");
    let mut spaced_body = vec![b' '; 350];
    spaced_body.extend_from_slice(b"<html><body>404</body></html>");
    std::fs::write(&spaced_file, &spaced_body).unwrap();
    assert!(matches!(
        validate_stream_file_sync(&spaced_file, Some("video/mp4"), &probe_url),
        Err(MediaError::InvalidMedia(_))
    ));

    let all_ws_prefix_file = dir.path().join("all_ws_prefix.mp4");
    let mut ws_4200 = b"\xEF\xBB\xBF".to_vec();
    ws_4200.extend(std::iter::repeat_n(b' ', 4200));
    ws_4200.extend_from_slice(b"<html><body>404</body></html>");
    std::fs::write(&all_ws_prefix_file, &ws_4200).unwrap();
    assert!(matches!(
        validate_stream_file_sync(&all_ws_prefix_file, Some("video/mp4"), &probe_url),
        Err(MediaError::InvalidMedia(_))
    ));

    // End-to-end Engine 1 candidate fallback + .part cleanup
    let mut mp4_bytes = Vec::with_capacity(64 * 1024);
    mp4_bytes.extend_from_slice(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom");
    mp4_bytes.resize(64 * 1024, 0x42);
    let mp4_srv = mp4_bytes.clone();
    let spaced_srv = spaced_body.clone();

    let (addr, recorded) = spawn_mock_http_server(move |req| match req.path.as_str() {
        "/spaced-html.mp4" => MockHttpResponse::ok("video/mp4", spaced_srv.clone()),
        "/good.mp4" => MockHttpResponse::ok("video/mp4", mp4_srv.clone()),
        _ => MockHttpResponse::status(404),
    })
    .await;

    let mut host_addrs = HashMap::new();
    host_addrs.insert("cdn1.douyincdn.com".into(), vec![addr]);

    // Case 1: Candidate 0 is 350 spaces + HTML with Content-Type: video/mp4; Candidate 1 is valid MP4
    let detail_fallback = GatewayWorkDetail {
        platform: Platform::Douyin,
        source_url: "https://www.douyin.com/video/7399123456789012346".into(),
        title: "前导空格HTML回退测试".into(),
        author: None,
        author_id: None,
        author_handle: None,
        author_avatar_url: None,
        description: None,
        published_at: None,
        cover_url: None,
        no_watermark_video_url: Some("https://cdn1.douyincdn.com/spaced-html.mp4".into()),
        video_stream_urls: vec!["https://cdn1.douyincdn.com/good.mp4".into()],
        metrics: Default::default(),
        source: GatewaySource::Monid,
    };
    let router1 = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(MockWorkDetailGateway {
            detail: detail_fallback,
        })),
        None,
    ));
    let downloader1 = BenchmarkDownloader::with_test_config(
        Some(router1),
        TestDownloaderConfig {
            host_addrs: host_addrs.clone(),
            allow_http_for_overridden_hosts: true,
            allow_loopback_for_test: true,
            ..Default::default()
        },
    );

    let link = BenchmarkVideoLink::extract("https://www.douyin.com/video/7399123456789012346")
        .unwrap();
    let cancel = DownloadCancelToken::new();
    let out = downloader1
        .download("bvid_spaced_ok01", &link, dir.path(), &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!(out.video_filename, "bvid_spaced_ok01.mp4");
    assert_eq!(
        std::fs::read(dir.path().join("benchmarks/videos/bvid_spaced_ok01.mp4")).unwrap(),
        mp4_bytes
    );
    let reqs = recorded.lock().unwrap().clone();
    assert!(reqs.iter().any(|r| r.path == "/spaced-html.mp4"));
    assert!(reqs.iter().any(|r| r.path == "/good.mp4"));

    // Verify no .part or .staging-* leftovers
    for entry in std::fs::read_dir(dir.path().join("benchmarks/videos"))
        .unwrap()
        .flatten()
    {
        let fname = entry.file_name().to_string_lossy().into_owned();
        assert!(!fname.ends_with(".part"), "leftover .part file {fname}");
        assert!(!fname.starts_with(".staging-"), "leftover staging dir {fname}");
    }

    // Case 2: Only disguised spaced HTML stream -> falls back to Engine 2 error message
    let detail_only_bad = GatewayWorkDetail {
        platform: Platform::Douyin,
        source_url: "https://www.douyin.com/video/7399123456789012347".into(),
        title: "仅伪装流回退引擎2".into(),
        author: None,
        author_id: None,
        author_handle: None,
        author_avatar_url: None,
        description: None,
        published_at: None,
        cover_url: None,
        no_watermark_video_url: Some("https://cdn1.douyincdn.com/spaced-html.mp4".into()),
        video_stream_urls: Vec::new(),
        metrics: Default::default(),
        source: GatewaySource::Monid,
    };
    let router2 = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(MockWorkDetailGateway {
            detail: detail_only_bad,
        })),
        None,
    ));
    let downloader2 = BenchmarkDownloader::with_test_config(
        Some(router2),
        TestDownloaderConfig {
            host_addrs,
            allow_http_for_overridden_hosts: true,
            allow_loopback_for_test: true,
            ytdlp_binary_override: Some(dir.path().join("nonexistent-yt-dlp")),
            ..Default::default()
        },
    );
    let link2 = BenchmarkVideoLink::extract("https://www.douyin.com/video/7399123456789012347")
        .unwrap();
    let err2 = downloader2
        .download("bvid_spaced_fail1", &link2, dir.path(), &cancel, |_| {})
        .await
        .unwrap_err();
    match err2 {
        MediaError::ExternalTool(msg) => {
            assert!(msg.contains("直链下载失败"), "unexpected msg: {msg}");
        }
        other => panic!("expected Engine 2 fallback error, got {other:?}"),
    }
}

#[tokio::test]
async fn benchmark_downloader_rejects_3900_spaces_bom_doctype_html_and_falls_back() {
    let dir = tempfile::tempdir().unwrap();
    let probe_url = Url::parse("https://cdn1.douyincdn.com/fake-bom.mp4").unwrap();

    // 3900 spaces + UTF-8 BOM (\u{FEFF}) + "  <!DOCTYPE html><html>err</html>"
    let mut bom_after_ws = vec![b' '; 3900];
    bom_after_ws.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bom_after_ws.extend_from_slice(b"  <!DOCTYPE html><html>err</html>");

    let bom_file = dir.path().join("bom_after_ws.mp4");
    std::fs::write(&bom_file, &bom_after_ws).unwrap();
    assert!(matches!(
        validate_stream_file_sync(&bom_file, Some("video/mp4"), &probe_url),
        Err(MediaError::InvalidMedia(_))
    ));

    // Multiple interleaved whitespace + BOM blocks before JSON/XML error payload
    let multi_bom_ws = b"  \t\xEF\xBB\xBF\n\xEF\xBB\xBF   {\"error\":\"blocked\"}";
    let multi_bom_file = dir.path().join("multi_bom_ws.mp4");
    std::fs::write(&multi_bom_file, multi_bom_ws).unwrap();
    assert!(matches!(
        validate_stream_file_sync(&multi_bom_file, Some("video/mp4"), &probe_url),
        Err(MediaError::InvalidMedia(_))
    ));

    // Also verify detect_and_validate_raster_image rejects whitespace + BOM + <svg>
    let svg_after_ws_bom =
        b"  \r\n\xEF\xBB\xBF  <svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
    assert!(matches!(
        detect_and_validate_raster_image(svg_after_ws_bom, Some("image/png")),
        Err(MediaError::InvalidMedia(msg)) if msg.contains("markup/JSON")
    ));

    // End-to-end Engine 1 candidate fallback with Content-Type: video/mp4
    let mut mp4_bytes = Vec::with_capacity(64 * 1024);
    mp4_bytes.extend_from_slice(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom");
    mp4_bytes.resize(64 * 1024, 0x42);
    let mp4_srv = mp4_bytes.clone();
    let bom_srv = bom_after_ws.clone();

    let (addr, recorded) = spawn_mock_http_server(move |req| match req.path.as_str() {
        "/ws-bom-doctype.mp4" => MockHttpResponse::ok("video/mp4", bom_srv.clone()),
        "/good-fallback.mp4" => MockHttpResponse::ok("video/mp4", mp4_srv.clone()),
        _ => MockHttpResponse::status(404),
    })
    .await;

    let mut host_addrs = HashMap::new();
    host_addrs.insert("cdn1.douyincdn.com".into(), vec![addr]);

    let detail = GatewayWorkDetail {
        platform: Platform::Douyin,
        source_url: "https://www.douyin.com/video/7399123456789012348".into(),
        title: "空白+BOM交替HTML回退测试".into(),
        author: None,
        author_id: None,
        author_handle: None,
        author_avatar_url: None,
        description: None,
        published_at: None,
        cover_url: None,
        no_watermark_video_url: Some("https://cdn1.douyincdn.com/ws-bom-doctype.mp4".into()),
        video_stream_urls: vec!["https://cdn1.douyincdn.com/good-fallback.mp4".into()],
        metrics: Default::default(),
        source: GatewaySource::Monid,
    };
    let router = Arc::new(GatewayRouter::new(
        DataSourcePreference::Monid,
        Some(Arc::new(MockWorkDetailGateway { detail })),
        None,
    ));
    let downloader = BenchmarkDownloader::with_test_config(
        Some(router),
        TestDownloaderConfig {
            host_addrs,
            allow_http_for_overridden_hosts: true,
            allow_loopback_for_test: true,
            ..Default::default()
        },
    );

    let link = BenchmarkVideoLink::extract("https://www.douyin.com/video/7399123456789012348")
        .unwrap();
    let cancel = DownloadCancelToken::new();
    let out = downloader
        .download("bvid_ws_bom_ok1", &link, dir.path(), &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!(out.video_filename, "bvid_ws_bom_ok1.mp4");
    assert_eq!(
        std::fs::read(dir.path().join("benchmarks/videos/bvid_ws_bom_ok1.mp4")).unwrap(),
        mp4_bytes
    );
    let reqs = recorded.lock().unwrap().clone();
    assert!(reqs.iter().any(|r| r.path == "/ws-bom-doctype.mp4"));
    assert!(reqs.iter().any(|r| r.path == "/good-fallback.mp4"));
}

#[tokio::test]
async fn daily_refresh_scheduler_tolerates_negative_and_out_of_range_minute_of_day() {
    for bad_minute in [
        "-1",
        "-99999",
        "1440",
        "5000",
        "100000",
        "12.5",
        "1e20",
        "null",
        r#""bad""#,
        r#""480""#,
        "true",
        "false",
        "[]",
        "[1, 2, 3]",
        "{}",
        r#"{"nested": [1, true]}"#,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mock = Arc::new(Mutex::new(MockSchedulerState::default()));
        let sched = DailyRefreshScheduler::new(dir.path(), false, Arc::new(MockExecutor(mock)));
        let json = format!(
            r#"{{
                "version": 1,
                "settings": {{
                    "enabled": false,
                    "minuteOfDay": {bad_minute},
                    "includeWorks": false,
                    "includeBenchmarks": true
                }},
                "record": {{
                    "day": "2026-03-10",
                    "attempts": 2,
                    "lastAttempt": "2026-03-10T09:05:00Z",
                    "followersDone": true,
                    "worksDone": false,
                    "benchmarksDone": false,
                    "failed": true,
                    "note": "粉丝：已更新 1 个账号"
                }}
            }}"#
        );
        std::fs::write(sched.state_file_path(), json).unwrap();

        let loaded = sched.load_state().await;
        assert!(!loaded.settings.enabled, "enabled=false lost for minuteOfDay={bad_minute}");
        assert!(!loaded.settings.include_works, "includeWorks=false lost for minuteOfDay={bad_minute}");
        assert!(loaded.settings.include_benchmarks);
        assert_eq!(loaded.settings.minute_of_day, 540, "expected 540 fallback for {bad_minute}");
        let rec = loaded.record.expect("record must not be lost");
        assert_eq!(rec.day, "2026-03-10");
        assert_eq!(rec.attempts, 2);
        assert!(rec.followers_done);
        assert_eq!(rec.note, "粉丝：已更新 1 个账号");
    }
}

#[tokio::test]
async fn golden_window_scheduler_selects_and_runs_probes() {
    use inchwise_desktop_lib::commands::scheduler::select_golden_window_accounts;
    use inchwise_desktop_lib::state::{FollowerWork, WorksListState, WorkspaceStore};

    let dir = tempfile::tempdir().unwrap();
    let now = Utc::now();
    let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
    let acc_hot = store
        .create_account("品牌", "B站", "新片号", Some("https://space.bilibili.com/11"), None, Some("11"))
        .unwrap();
    let acc_mid = store
        .create_account("品牌", "B站", "温和号", Some("https://space.bilibili.com/22"), None, Some("22"))
        .unwrap();
    let acc_old = store
        .create_account("品牌", "B站", "老片号", Some("https://space.bilibili.com/33"), None, Some("33"))
        .unwrap();

    store.bind_account(&acc_hot.id, "B站", "11", None, None).unwrap();
    store.bind_account(&acc_mid.id, "B站", "22", None, None).unwrap();
    store.bind_account(&acc_old.id, "B站", "33", None, None).unwrap();

    let ls = |binding: &str, wid: &str| WorksListState {
        binding: binding.into(),
        seen: vec![wid.into()],
        seen_count_hint: Some(1),
        complete: true,
        resume: None,
        retry_after: None,
    };

    // acc_hot: published 45m ago (<2h -> 15m interval)
    store.state_mut().merge_follower_works(
        &acc_hot.id,
        "B站",
        "11",
        None,
        vec![FollowerWork {
            id: "w_hot".into(),
            title: "热片".into(),
            url: None,
            published_at: Some(now - chrono::Duration::minutes(45)),
            views: Some(300),
            likes: Some(20),
            comments: None,
            shares: None,
            collects: None,
        }],
        ls("11", "w_hot"),
        now - chrono::Duration::minutes(20),
    );
    // acc_mid: published 5h ago (2h..24h -> 2h interval)
    store.state_mut().merge_follower_works(
        &acc_mid.id,
        "B站",
        "22",
        None,
        vec![FollowerWork {
            id: "w_mid".into(),
            title: "温和片".into(),
            url: None,
            published_at: Some(now - chrono::Duration::hours(5)),
            views: Some(1200),
            likes: Some(50),
            comments: None,
            shares: None,
            collects: None,
        }],
        ls("22", "w_mid"),
        now - chrono::Duration::minutes(90),
    );
    // acc_old: published 30h ago (>=24h -> not in golden window)
    store.state_mut().merge_follower_works(
        &acc_old.id,
        "B站",
        "33",
        None,
        vec![FollowerWork {
            id: "w_old".into(),
            title: "老片".into(),
            url: None,
            published_at: Some(now - chrono::Duration::hours(30)),
            views: Some(5000),
            likes: Some(200),
            comments: None,
            shares: None,
            collects: None,
        }],
        ls("33", "w_old"),
        now - chrono::Duration::hours(10),
    );

    let mut last_probe = HashMap::new();
    let due_initial = select_golden_window_accounts(&store, now, &last_probe);
    assert_eq!(due_initial, vec![acc_hot.id.clone()]);

    // Mark acc_hot as probed 10m ago (within 15m -> skipped), acc_mid probed 130m ago (>=2h -> due)
    last_probe.insert(acc_hot.id.clone(), now - chrono::Duration::minutes(10));
    last_probe.insert(acc_mid.id.clone(), now - chrono::Duration::minutes(130));
    let due_next = select_golden_window_accounts(&store, now, &last_probe);
    assert_eq!(due_next, vec![acc_mid.id.clone()]);

    // Scheduler tick runs golden_window_account_ids even on wait decision when enabled
    struct GoldenMockExecutor(Arc<Mutex<MockSchedulerState>>, String);
    impl DailyRefreshExecutor for GoldenMockExecutor {
        fn has_pending_followers(&self) -> BoxFuture<'_, bool> {
            let state = Arc::clone(&self.0);
            Box::pin(async move { state.lock().unwrap().pending_followers })
        }
        fn bound_account_ids(&self) -> BoxFuture<'_, Vec<String>> {
            let state = Arc::clone(&self.0);
            Box::pin(async move { state.lock().unwrap().bound_ids.clone() })
        }
        fn has_benchmark_accounts(&self) -> BoxFuture<'_, bool> {
            let state = Arc::clone(&self.0);
            Box::pin(async move { state.lock().unwrap().has_benchmarks })
        }
        fn golden_window_account_ids(&self, _now: DateTime<Utc>) -> BoxFuture<'_, Vec<String>> {
            let target = self.1.clone();
            Box::pin(async move { vec![target] })
        }
        fn refresh_followers(&self) -> BoxFuture<'_, FollowersRefreshOutcome> {
            Box::pin(async { FollowersRefreshOutcome::Updated { accounts: 0 } })
        }
        fn refresh_works(&self, account_ids: Vec<String>) -> BoxFuture<'_, WorksRefreshOutcome> {
            let state = Arc::clone(&self.0);
            Box::pin(async move {
                state.lock().unwrap().work_calls.push(account_ids);
                WorksRefreshOutcome {
                    summary: "golden ok".into(),
                    settled: true,
                }
            })
        }
        fn refresh_benchmarks(&self) -> BoxFuture<'_, Option<String>> {
            Box::pin(async { None })
        }
    }

    let sched_dir = tempfile::tempdir().unwrap();
    let mock = Arc::new(Mutex::new(MockSchedulerState::default()));
    let sched = DailyRefreshScheduler::new(
        sched_dir.path(),
        false,
        Arc::new(GoldenMockExecutor(Arc::clone(&mock), acc_hot.id.clone())),
    );
    let tz = FixedOffset::east_opt(0).unwrap();
    let decision = sched.tick_at_in_tz(utc_at(10, 8, 0), &tz).await;
    assert_eq!(decision, RefreshDecision::Wait);
    assert_eq!(mock.lock().unwrap().work_calls.last().cloned(), Some(vec![acc_hot.id]));
}
