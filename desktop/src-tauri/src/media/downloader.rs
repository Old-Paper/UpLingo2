use crate::process_tree::{self, Command};
use super::image_cache::detect_and_validate_raster_image;
use super::{
    atomic_move_file_sync, atomic_write_bytes_sync, ensure_controlled_subdir_0700_sync,
    set_file_0600_sync, MediaError, BENCHMARK_VIDEOS_SUBDIR,
};
use crate::gateway::cdn::{https_upgrade_url, normalize_remote_media_url, stream_request_headers};
use crate::gateway::{GatewayError, GatewayRouter, GatewayWorkDetail, Platform};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use regex::Regex;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::watch;
use url::Url;
use uuid::Uuid;

pub const MAX_VIDEO_BYTES: u64 = 500 * 1024 * 1024;
pub const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;
pub const STREAM_CHUNK_BUFFER_BYTES: usize = 64 * 1024;
pub const PROGRESS_REPORT_INTERVAL_BYTES: u64 = 262_144;
pub const MAX_STREAM_REDIRECTS: usize = 5;
pub const STREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
pub const STREAM_TOTAL_TIMEOUT: Duration = Duration::from_secs(300);
pub const COVER_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
pub const DEFAULT_YTDLP_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkVideoLink {
    pub url: String,
    pub platform: Platform,
    pub canonical_id: Option<String>,
}

impl BenchmarkVideoLink {
    pub fn extract(input: &str) -> Result<Self, MediaError> {
        if input.len() > 8192 {
            return Err(MediaError::InvalidInput(
                "分享文案太长，请只粘贴作品链接。".into(),
            ));
        }

        static URL_RE: OnceLock<Regex> = OnceLock::new();
        let re = URL_RE.get_or_init(|| {
            Regex::new(r#"(?i)https?://[^\s<>\u{3000}-\u{303F}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}，。！？；：“”‘’「」『』【】《》()（）\[\]"]+"#)
                .expect("valid url extraction regex")
        });

        let mut candidates = Vec::new();
        for m in re.find_iter(input) {
            let trimmed = m.as_str().trim_end_matches(['.', ',', ';', '!']);
            if let Some(parsed) = Self::parse_single(trimmed) {
                candidates.push(parsed);
            }
        }

        let Some(first) = candidates.first().cloned() else {
            return Err(MediaError::InvalidInput(
                "未识别到受支持的视频链接（支持抖音、TikTok、B站、小红书、YouTube、视频号）。"
                    .into(),
            ));
        };

        let mut identities = HashSet::new();
        for c in &candidates {
            let key = format!(
                "{}|{}",
                c.platform.as_str(),
                c.canonical_id.as_deref().unwrap_or(&c.url)
            );
            identities.insert(key);
        }
        if identities.len() != 1 {
            return Err(MediaError::InvalidInput(
                "一次只添加一个视频，请保留要学习的那条链接。".into(),
            ));
        }
        Ok(first)
    }

    fn parse_single(raw: &str) -> Option<Self> {
        if raw.len() > 8192 {
            return None;
        }
        let original = Url::parse(raw).ok()?;
        let scheme = original.scheme().to_ascii_lowercase();
        if scheme != "http" && scheme != "https" {
            return None;
        }
        if !original.username().is_empty() || original.password().is_some() {
            return None;
        }
        if original.port().is_some() {
            return None;
        }
        let host = original.host_str()?.to_ascii_lowercase();
        if host.is_empty() {
            return None;
        }

        let mut normalized = original.clone();
        normalized.set_scheme("https").ok()?;
        let path = normalized.path().to_string();
        let query: Vec<(String, String)> = normalized
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();

        let domain = |name: &str| host == name || host.ends_with(&format!(".{name}"));
        let non_empty_path = !path.is_empty() && path != "/";

        // 1. Douyin
        if host == "v.douyin.com" && non_empty_path {
            return Some(Self {
                url: normalized.into(),
                platform: Platform::Douyin,
                canonical_id: None,
            });
        }
        if domain("douyin.com") {
            static DY_PATH_RE: OnceLock<Regex> = OnceLock::new();
            let re = DY_PATH_RE
                .get_or_init(|| Regex::new(r"(?i)^/(?:video|note)/([0-9]+)(?:/|$)").unwrap());
            if let Some(cap) = re.captures(&path) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::Douyin,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
            if let Some((_, id)) = query
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("modal_id"))
            {
                if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
                    return Some(Self {
                        url: normalized.into(),
                        platform: Platform::Douyin,
                        canonical_id: Some(id.clone()),
                    });
                }
            }
        }
        if domain("iesdouyin.com") {
            static IES_RE: OnceLock<Regex> = OnceLock::new();
            let re = IES_RE
                .get_or_init(|| Regex::new(r"(?i)^/share/video/([0-9]+)(?:/|$)").unwrap());
            if let Some(cap) = re.captures(&path) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::Douyin,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
        }

        // 2. Bilibili
        if (host == "b23.tv" || host == "bili2233.cn") && non_empty_path {
            return Some(Self {
                url: normalized.into(),
                platform: Platform::Bilibili,
                canonical_id: None,
            });
        }
        if domain("bilibili.com") {
            static BILI_RE: OnceLock<Regex> = OnceLock::new();
            let re = BILI_RE.get_or_init(|| {
                Regex::new(r"(?i)^/video/(BV[A-Za-z0-9]+|av[0-9]+)(?:/|$)").unwrap()
            });
            if let Some(cap) = re.captures(&path) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::Bilibili,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
        }

        // 3. Xiaohongshu
        if (host == "xhslink.com" || host == "xhslink.cn") && non_empty_path {
            return Some(Self {
                url: normalized.into(),
                platform: Platform::Xiaohongshu,
                canonical_id: None,
            });
        }
        if domain("xiaohongshu.com") {
            static XHS_EXPLORE_RE: OnceLock<Regex> = OnceLock::new();
            static XHS_ITEM_RE: OnceLock<Regex> = OnceLock::new();
            static XHS_PROFILE_RE: OnceLock<Regex> = OnceLock::new();
            let r1 = XHS_EXPLORE_RE
                .get_or_init(|| Regex::new(r"(?i)^/explore/([^/?#]+)(?:/|$)").unwrap());
            let r2 = XHS_ITEM_RE
                .get_or_init(|| Regex::new(r"(?i)^/discovery/item/([^/?#]+)(?:/|$)").unwrap());
            let r3 = XHS_PROFILE_RE.get_or_init(|| {
                Regex::new(r"(?i)^/user/profile/[^/?#]+/([^/?#]+)(?:/|$)").unwrap()
            });
            if let Some(cap) = r1
                .captures(&path)
                .or_else(|| r2.captures(&path))
                .or_else(|| r3.captures(&path))
            {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::Xiaohongshu,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
        }

        // 4. YouTube
        if host == "youtu.be" {
            static YT_SHORT_RE: OnceLock<Regex> = OnceLock::new();
            let re = YT_SHORT_RE
                .get_or_init(|| Regex::new(r"^/([A-Za-z0-9_-]{1,64})(?:/|$)").unwrap());
            if let Some(cap) = re.captures(&path) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::YouTube,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
        }
        if domain("youtube.com") {
            if path == "/watch" {
                if let Some((_, v)) = query.iter().find(|(k, _)| k == "v") {
                    static YT_ID_RE: OnceLock<Regex> = OnceLock::new();
                    let re = YT_ID_RE
                        .get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{1,64}$").unwrap());
                    if re.is_match(v) {
                        return Some(Self {
                            url: normalized.into(),
                            platform: Platform::YouTube,
                            canonical_id: Some(v.clone()),
                        });
                    }
                }
            }
            static YT_PATH_RE: OnceLock<Regex> = OnceLock::new();
            let re = YT_PATH_RE
                .get_or_init(|| Regex::new(r"(?i)^/(?:shorts|live)/([A-Za-z0-9_-]{1,64})(?:/|$)").unwrap());
            if let Some(cap) = re.captures(&path) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::YouTube,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
        }

        // 5. TikTok
        if (host == "vm.tiktok.com" || host == "vt.tiktok.com") && non_empty_path {
            return Some(Self {
                url: normalized.into(),
                platform: Platform::TikTok,
                canonical_id: None,
            });
        }
        if domain("tiktok.com") {
            static TT_USER_RE: OnceLock<Regex> = OnceLock::new();
            static TT_VID_RE: OnceLock<Regex> = OnceLock::new();
            let r1 = TT_USER_RE
                .get_or_init(|| Regex::new(r"(?i)^/@[^/?#]+/video/([0-9]+)(?:/|$)").unwrap());
            let r2 = TT_VID_RE
                .get_or_init(|| Regex::new(r"(?i)^/video/([0-9]+)(?:/|$)").unwrap());
            if let Some(cap) = r1.captures(&path).or_else(|| r2.captures(&path)) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::TikTok,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
            if path.to_ascii_lowercase().starts_with("/t/") && non_empty_path {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::TikTok,
                    canonical_id: None,
                });
            }
        }

        // 6. WeChat Channels
        if host == "weixin.qq.com" {
            static WX_RE: OnceLock<Regex> = OnceLock::new();
            let re = WX_RE.get_or_init(|| Regex::new(r"(?i)^/sph/([^/?#]+)(?:/|$)").unwrap());
            if let Some(cap) = re.captures(&path) {
                return Some(Self {
                    url: normalized.into(),
                    platform: Platform::WeChatChannels,
                    canonical_id: Some(cap[1].to_string()),
                });
            }
        }

        None
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkDownloadProgress {
    pub fraction: Option<f64>,
    pub stage_text: String,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkVideoMetadata {
    pub title: String,
    pub author: String,
    pub summary_text: String,
    pub published_at: Option<DateTime<Utc>>,
    pub duration_seconds: Option<f64>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkDownloadedMedia {
    pub video_filename: String,
    pub cover_filename: Option<String>,
    pub file_size_bytes: i64,
    pub title: String,
    pub author: String,
    pub summary_text: String,
    pub published_at: Option<DateTime<Utc>>,
    pub duration_seconds: Option<f64>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct DownloadCancelToken {
    tx: Arc<watch::Sender<bool>>,
    rx: watch::Receiver<bool>,
}

impl Default for DownloadCancelToken {
    fn default() -> Self {
        Self::new()
    }
}

impl DownloadCancelToken {
    pub fn new() -> Self {
        let (tx, rx) = watch::channel(false);
        Self {
            tx: Arc::new(tx),
            rx,
        }
    }

    pub fn cancel(&self) {
        let _ = self.tx.send(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.rx.borrow()
    }

    pub async fn cancelled(&self) {
        let mut rx = self.rx.clone();
        while !*rx.borrow() {
            if rx.changed().await.is_err() {
                break;
            }
        }
    }
}

pub fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let [b0, b1, b2, _b3] = ip.octets();
    // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
    if b0 == 0 || b0 == 10 || b0 == 127 {
        return true;
    }
    // 100.64.0.0/10 (CGNAT)
    if b0 == 100 && (64..=127).contains(&b1) {
        return true;
    }
    // 169.254.0.0/16 (link-local)
    if b0 == 169 && b1 == 254 {
        return true;
    }
    // 172.16.0.0/12
    if b0 == 172 && (16..=31).contains(&b1) {
        return true;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if b0 == 192 && b1 == 0 && b2 == 0 {
        return true;
    }
    // 192.0.2.0/24 (TEST-NET-1)
    if b0 == 192 && b1 == 0 && b2 == 2 {
        return true;
    }
    // 192.168.0.0/16
    if b0 == 192 && b1 == 168 {
        return true;
    }
    // 198.18.0.0/15 (benchmarking)
    if b0 == 198 && (18..=19).contains(&b1) {
        return true;
    }
    // 198.51.100.0/24 (TEST-NET-2)
    if b0 == 198 && b1 == 51 && b2 == 100 {
        return true;
    }
    // 203.0.113.0/24 (TEST-NET-3)
    if b0 == 203 && b1 == 0 && b2 == 113 {
        return true;
    }
    // 224.0.0.0/4 multicast and >= 240.0.0.0 reserved/broadcast
    if b0 >= 224 {
        return true;
    }
    false
}

pub fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    let bytes = ip.octets();
    let is_unspecified = bytes.iter().all(|&b| b == 0);
    let is_loopback = bytes[..15].iter().all(|&b| b == 0) && bytes[15] == 1;
    let is_unique_local = (bytes[0] & 0xFE) == 0xFC; // fc00::/7
    let is_link_local = bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0x80; // fe80::/10
    let is_site_local = bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0xC0; // fec0::/10
    let is_multicast = bytes[0] == 0xFF; // ff00::/8
    let is_nat64_local = bytes[0..6] == [0x00, 0x64, 0xFF, 0x9B, 0x00, 0x01]; // 64:ff9b:1::/48
    let is_discard = bytes[0..8] == [0x01, 0x00, 0, 0, 0, 0, 0, 0]; // 100::/64
    let is_documentation = bytes[0..4] == [0x20, 0x01, 0x0D, 0xB8]; // 2001:db8::/32

    if is_unspecified
        || is_loopback
        || is_unique_local
        || is_link_local
        || is_site_local
        || is_multicast
        || is_nat64_local
        || is_discard
        || is_documentation
    {
        return true;
    }

    // 4 embedded IPv4 forms
    let is_ipv4_mapped = bytes[0..10].iter().all(|&b| b == 0) && bytes[10] == 0xFF && bytes[11] == 0xFF;
    let is_ipv4_compatible =
        bytes[0..12].iter().all(|&b| b == 0) && bytes[12..16].iter().any(|&b| b != 0);
    let is_ipv4_translated = bytes[0..8].iter().all(|&b| b == 0)
        && bytes[8] == 0xFF
        && bytes[9] == 0xFF
        && bytes[10] == 0
        && bytes[11] == 0;
    let is_nat64_well_known = bytes[0..12] == [0x00, 0x64, 0xFF, 0x9B, 0, 0, 0, 0, 0, 0, 0, 0];

    if is_ipv4_mapped || is_ipv4_compatible || is_ipv4_translated || is_nat64_well_known {
        let embedded = Ipv4Addr::new(bytes[12], bytes[13], bytes[14], bytes[15]);
        return is_blocked_ipv4(embedded);
    }

    // 6to4 (2002::/16) carries the IPv4 destination in bytes 2..6, and Teredo
    // (2001:0::/32) carries the IPv4 server in bytes 4..8 plus the obfuscated
    // (XOR 0xFF) client in bytes 12..16. Both are reachable over the public IPv6
    // internet and tunnel straight to the embedded IPv4, so a host literal such as
    // `2002:a9fe:a9fe::` would otherwise slip past the checks above and reach
    // 169.254.169.254.
    if bytes[0] == 0x20 && bytes[1] == 0x02 {
        return is_blocked_ipv4(Ipv4Addr::new(bytes[2], bytes[3], bytes[4], bytes[5]));
    }
    if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0x00 && bytes[3] == 0x00 {
        let server = Ipv4Addr::new(bytes[4], bytes[5], bytes[6], bytes[7]);
        let client = Ipv4Addr::new(
            !bytes[12],
            !bytes[13],
            !bytes[14],
            !bytes[15],
        );
        return is_blocked_ipv4(server) || is_blocked_ipv4(client);
    }

    false
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

pub(crate) fn is_tun_fake_ip(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V4(v4) if {
        let [b0, b1, _, _] = v4.octets();
        b0 == 198 && (18..=19).contains(&b1)
    })
}

fn parse_inet_aton_part(part: &str) -> Option<u32> {
    if part.is_empty() {
        return None;
    }
    if let Some(hex) = part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
        if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        return u32::from_str_radix(hex, 16).ok();
    }
    if part.starts_with('0') && part.len() > 1 {
        if !part.bytes().all(|b| (b'0'..=b'7').contains(&b)) {
            return None;
        }
        return u32::from_str_radix(part, 8).ok();
    }
    if !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    part.parse::<u32>().ok()
}

fn parse_inet_aton_ipv4(host: &str) -> Option<Ipv4Addr> {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut vals = Vec::with_capacity(parts.len());
    for p in &parts {
        vals.push(parse_inet_aton_part(p)?);
    }
    let addr = match vals.as_slice() {
        [a] => *a,
        [a, b] => {
            if *a > 0xFF || *b > 0x00FF_FFFF {
                return None;
            }
            (*a << 24) | *b
        }
        [a, b, c] => {
            if *a > 0xFF || *b > 0xFF || *c > 0xFFFF {
                return None;
            }
            (*a << 24) | (*b << 16) | *c
        }
        [a, b, c, d] => {
            if *a > 0xFF || *b > 0xFF || *c > 0xFF || *d > 0xFF {
                return None;
            }
            (*a << 24) | (*b << 16) | (*c << 8) | *d
        }
        _ => return None,
    };
    Some(Ipv4Addr::from(addr))
}

pub fn is_blocked_host(raw_host: &str) -> bool {
    let mut host = raw_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if let Some(zone_idx) = host.find('%') {
        host.truncate(zone_idx);
    }
    while host.ends_with('.') {
        host.pop();
    }
    if host.is_empty()
        || host.chars().any(char::is_whitespace)
        || host == "localhost"
        || host == "localhost.localdomain"
        || host.ends_with(".localhost.localdomain")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".localhost")
    {
        return true;
    }
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return is_blocked_ipv4(v4);
    }
    if let Some(v4) = parse_inet_aton_ipv4(&host) {
        return is_blocked_ipv4(v4);
    }
    if let Ok(v6) = host.parse::<Ipv6Addr>() {
        return is_blocked_ipv6(v6);
    }
    false
}

pub fn is_safe_cdn_url(url: &Url) -> bool {
    if !url.scheme().eq_ignore_ascii_case("https") {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if let Some(port) = url.port() {
        if port != 443 {
            return false;
        }
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    !host.is_empty() && !is_blocked_host(host)
}

#[derive(Debug, Clone)]
pub struct SsrfSafeDnsResolver {
    test_overrides: Option<HashMap<String, Vec<SocketAddr>>>,
    allow_loopback_for_test: bool,
}

impl Default for SsrfSafeDnsResolver {
    fn default() -> Self {
        Self::new()
    }
}

impl SsrfSafeDnsResolver {
    pub fn new() -> Self {
        Self {
            test_overrides: None,
            allow_loopback_for_test: false,
        }
    }

    #[doc(hidden)]
    pub fn new_for_test(
        overrides: HashMap<String, Vec<SocketAddr>>,
        allow_loopback_for_test: bool,
    ) -> Self {
        Self {
            test_overrides: Some(overrides),
            allow_loopback_for_test,
        }
    }

    pub async fn resolve_and_validate(&self, host: &str) -> Result<Vec<SocketAddr>, MediaError> {
        let clean = host.trim().trim_end_matches('.').to_ascii_lowercase();
        if is_blocked_host(&clean) {
            return Err(MediaError::NotAllowed(format!(
                "SSRF blocked host '{clean}'"
            )));
        }
        if let Some(ref overrides) = self.test_overrides {
            if let Some(addrs) = overrides.get(&clean) {
                if !self.allow_loopback_for_test {
                    for addr in addrs {
                        if is_blocked_ip(addr.ip()) && !is_tun_fake_ip(addr.ip()) {
                            return Err(MediaError::NotAllowed(format!(
                                "SSRF blocked resolved IP {} for '{}'",
                                addr.ip(),
                                clean
                            )));
                        }
                    }
                }
                return Ok(addrs.clone());
            }
        }

        let resolved: Vec<SocketAddr> = tokio::net::lookup_host((clean.as_str(), 0))
            .await
            .map_err(|err| MediaError::Network(format!("DNS lookup failed for '{clean}': {err}")))?
            .collect();
        if resolved.is_empty() {
            return Err(MediaError::Network(format!(
                "DNS returned no addresses for '{clean}'"
            )));
        }
        for addr in &resolved {
            if is_blocked_ip(addr.ip()) && !is_tun_fake_ip(addr.ip()) {
                return Err(MediaError::NotAllowed(format!(
                    "SSRF blocked resolved IP {} for '{}'",
                    addr.ip(),
                    clean
                )));
            }
        }
        Ok(resolved)
    }
}

impl Resolve for SsrfSafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let resolver = self.clone();
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs = resolver
                .resolve_and_validate(&host)
                .await
                .map_err(|err| Box::new(err) as Box<dyn std::error::Error + Send + Sync>)?;
            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct TestDownloaderConfig {
    pub host_addrs: HashMap<String, Vec<SocketAddr>>,
    pub allow_http_for_overridden_hosts: bool,
    pub allow_loopback_for_test: bool,
    pub ytdlp_binary_override: Option<PathBuf>,
    pub ffmpeg_binary_override: Option<PathBuf>,
    pub ytdlp_timeout: Option<Duration>,
}

pub struct StagedBenchmarkDownload {
    _staging_guard: StagingDirGuard,
    destination_dir: PathBuf,
    video_id: String,
    staged_video: PathBuf,
    video_ext: String,
    staged_cover: Option<(PathBuf, String)>,
    file_size_bytes: i64,
    metadata: BenchmarkVideoMetadata,
}

impl StagedBenchmarkDownload {
    /// Atomically publishes staged video & cover files into `benchmarks/videos/` and cleans up
    /// superseded extensions for `video_id`. Dropping without calling `commit()` automatically
    /// removes the staging directory with zero side effects on `benchmarks/videos/`.
    pub fn commit(self) -> Result<BenchmarkDownloadedMedia, MediaError> {
        let final_video = self
            .destination_dir
            .join(format!("{}.{}", self.video_id, self.video_ext));
        atomic_move_file_sync(&self.staged_video, &final_video)?;
        cleanup_old_video_files_sync(&self.destination_dir, &self.video_id, &final_video);

        let mut cover_filename = None;
        if let Some((cover_source, cover_ext)) = self.staged_cover {
            let final_cover = self
                .destination_dir
                .join(format!("{}.{cover_ext}", self.video_id));
            if atomic_move_file_sync(&cover_source, &final_cover).is_ok() {
                cover_filename = Some(format!("{}.{cover_ext}", self.video_id));
            }
        }

        Ok(BenchmarkDownloadedMedia {
            video_filename: format!("{}.{}", self.video_id, self.video_ext),
            cover_filename,
            file_size_bytes: self.file_size_bytes,
            title: self.metadata.title,
            author: self.metadata.author,
            summary_text: self.metadata.summary_text,
            published_at: self.metadata.published_at,
            duration_seconds: self.metadata.duration_seconds,
            views: self.metadata.views,
            likes: self.metadata.likes,
            comments: self.metadata.comments,
            shares: self.metadata.shares,
            collects: self.metadata.collects,
        })
    }
}

pub struct BenchmarkDownloader {
    gateway_router: Option<Arc<GatewayRouter>>,
    ytdlp_timeout: Duration,
    test_config: Option<TestDownloaderConfig>,
}

impl BenchmarkDownloader {
    pub fn new(gateway_router: Option<Arc<GatewayRouter>>) -> Self {
        Self {
            gateway_router,
            ytdlp_timeout: DEFAULT_YTDLP_TIMEOUT,
            test_config: None,
        }
    }

    #[doc(hidden)]
    pub fn with_test_config(
        gateway_router: Option<Arc<GatewayRouter>>,
        config: TestDownloaderConfig,
    ) -> Self {
        Self {
            gateway_router,
            ytdlp_timeout: config.ytdlp_timeout.unwrap_or(DEFAULT_YTDLP_TIMEOUT),
            test_config: Some(config),
        }
    }

    pub async fn download<F>(
        &self,
        video_id: &str,
        link: &BenchmarkVideoLink,
        workspace_root: &Path,
        cancel: &DownloadCancelToken,
        progress: F,
    ) -> Result<BenchmarkDownloadedMedia, MediaError>
    where
        F: Fn(BenchmarkDownloadProgress) + Send + Sync + 'static,
    {
        self.download_staged(video_id, link, workspace_root, cancel, progress)
            .await?
            .commit()
    }

    pub async fn download_staged<F>(
        &self,
        video_id: &str,
        link: &BenchmarkVideoLink,
        workspace_root: &Path,
        cancel: &DownloadCancelToken,
        progress: F,
    ) -> Result<StagedBenchmarkDownload, MediaError>
    where
        F: Fn(BenchmarkDownloadProgress) + Send + Sync + 'static,
    {
        if !is_valid_downloader_video_id(video_id) {
            return Err(MediaError::InvalidInput("对标视频编号无效。".into()));
        }
        let parsed_link_url = Url::parse(&link.url)
            .map_err(|_| MediaError::InvalidInput("下载链接无效。".into()))?;
        if !parsed_link_url.scheme().eq_ignore_ascii_case("https") {
            return Err(MediaError::InvalidInput("下载链接必须使用 HTTPS。".into()));
        }

        let destination_dir =
            ensure_controlled_subdir_0700_sync(workspace_root, &["benchmarks", "videos"])?;
        let staging_name = format!(".staging-{video_id}-{}", Uuid::new_v4().simple());
        let staging_dir = destination_dir.join(staging_name);
        super::ensure_dir_0700_sync(&staging_dir)?;
        let staging_guard = StagingDirGuard(staging_dir.clone());

        let progress_cb: Arc<dyn Fn(BenchmarkDownloadProgress) + Send + Sync> = Arc::new(progress);
        let mut prefetched_detail: Option<GatewayWorkDetail> = None;
        let mut attempted_gateway = false;
        let mut gateway_failure: Option<String> = None;

        // Engine 1: Direct stream for non-YouTube when gateway router is available and configured.
        if link.platform != Platform::YouTube {
            if let Some(ref router) = self.gateway_router {
                if cancel.is_cancelled() {
                    return Err(MediaError::Cancelled);
                }
                progress_cb(BenchmarkDownloadProgress {
                    fraction: None,
                    stage_text: "正在解析无水印直链…".into(),
                });
                match tokio::select! {
                    _ = cancel.cancelled() => return Err(MediaError::Cancelled),
                    res = router.fetch_work_detail(link.platform, &link.url) => res,
                } {
                    Ok(detail) => {
                        attempted_gateway = true;
                        let candidate_urls = collect_candidate_stream_urls(&detail);
                        if candidate_urls.is_empty() {
                            gateway_failure = Some("网关未返回可用的视频直链".into());
                        } else {
                            let headers = stream_request_headers(link.platform);
                            for (idx, stream_url) in candidate_urls.iter().enumerate() {
                                if cancel.is_cancelled() {
                                    return Err(MediaError::Cancelled);
                                }
                                let part_path =
                                    staging_dir.join(format!("stream-{idx}.mp4.part"));
                                progress_cb(BenchmarkDownloadProgress {
                                    fraction: None,
                                    stage_text: "正在通过无水印直链下载…".into(),
                                });
                                match self
                                    .download_direct_stream(
                                        stream_url,
                                        &headers,
                                        &part_path,
                                        cancel,
                                        &progress_cb,
                                    )
                                    .await
                                    .and_then(|(content_type, final_url, _written)| {
                                        validate_stream_file_sync(
                                            &part_path,
                                            content_type.as_deref(),
                                            &final_url,
                                        )
                                    })
                                {
                                    Ok((size, ext)) => {
                                        let staged_cover = self
                                            .download_cover_best_effort(
                                                detail.cover_url.as_deref(),
                                                link.platform,
                                                &staging_dir,
                                                cancel,
                                            )
                                            .await;
                                        let metadata = metadata_from_detail(&detail);
                                        progress_cb(BenchmarkDownloadProgress {
                                            fraction: Some(1.0),
                                            stage_text: "下载完成".into(),
                                        });
                                        return Ok(StagedBenchmarkDownload {
                                            _staging_guard: staging_guard,
                                            destination_dir,
                                            video_id: video_id.to_string(),
                                            staged_video: part_path,
                                            video_ext: ext.to_string(),
                                            staged_cover,
                                            file_size_bytes: size as i64,
                                            metadata,
                                        });
                                    }
                                    Err(MediaError::Cancelled) => return Err(MediaError::Cancelled),
                                    Err(err) => {
                                        let _ = tokio::fs::remove_file(&part_path).await;
                                        gateway_failure = Some(err.to_string());
                                    }
                                }
                            }
                        }
                        prefetched_detail = Some(detail);
                    }
                    Err(GatewayError::NotConfigured(_)) => {
                        // No gateway key configured: fall through cleanly to Engine 2.
                    }
                    Err(err) => {
                        attempted_gateway = true;
                        gateway_failure = Some(err.to_string());
                    }
                }
            }
        }

        // Engine 2: yt-dlp + ffmpeg fallback
        if cancel.is_cancelled() {
            return Err(MediaError::Cancelled);
        }

        let ytdlp_path = self.resolve_ytdlp_binary().ok_or_else(|| {
            if let Some(ref failure) = gateway_failure {
                MediaError::ExternalTool(format!(
                    "直链下载失败（{failure}），且本机未找到 yt-dlp。可安装 yt-dlp 后重试，或直接导入本地视频。"
                ))
            } else {
                MediaError::ExternalTool(
                    "没有找到 yt-dlp。请先安装 yt-dlp，或直接导入本地视频。".into(),
                )
            }
        })?;
        let ffmpeg_path = self.resolve_ffmpeg_binary();

        let args = build_ytdlp_arguments(&staging_dir, &link.url, ffmpeg_path.as_deref());
        progress_cb(BenchmarkDownloadProgress {
            fraction: None,
            stage_text: "准备下载".into(),
        });

        let cmd_result =
            run_ytdlp_with_process_tree_kill(&ytdlp_path, &args, self.ytdlp_timeout, cancel, &progress_cb)
                .await?;
        if cmd_result.exit_code != 0 {
            return Err(MediaError::ExternalTool(translate_ytdlp_failure(
                &cmd_result.stderr_tail,
            )));
        }
        if cancel.is_cancelled() {
            return Err(MediaError::Cancelled);
        }

        let (video_source, video_ext, video_size) = find_staging_video_sync(&staging_dir)?;
        let staged_cover = find_staging_cover_sync(&staging_dir);

        let mut metadata = read_staging_info_json_sync(&staging_dir).unwrap_or_default();
        if prefetched_detail.is_none() && !attempted_gateway && link.platform != Platform::YouTube {
            if let Some(ref router) = self.gateway_router {
                if let Ok(detail) = router.fetch_work_detail(link.platform, &link.url).await {
                    prefetched_detail = Some(detail);
                }
            }
        }
        if let Some(ref detail) = prefetched_detail {
            merge_detail_into_metadata(detail, &mut metadata);
        }

        progress_cb(BenchmarkDownloadProgress {
            fraction: Some(1.0),
            stage_text: "下载完成".into(),
        });

        Ok(StagedBenchmarkDownload {
            _staging_guard: staging_guard,
            destination_dir,
            video_id: video_id.to_string(),
            staged_video: video_source,
            video_ext,
            staged_cover,
            file_size_bytes: video_size as i64,
            metadata,
        })
    }

    fn resolve_ytdlp_binary(&self) -> Option<PathBuf> {
        if let Some(ref cfg) = self.test_config {
            if let Some(ref p) = cfg.ytdlp_binary_override {
                return is_executable_file(p).then(|| p.clone());
            }
        }
        find_binary("yt-dlp")
    }

    fn resolve_ffmpeg_binary(&self) -> Option<PathBuf> {
        if let Some(ref cfg) = self.test_config {
            if let Some(ref p) = cfg.ffmpeg_binary_override {
                return is_executable_file(p).then(|| p.clone());
            }
        }
        find_binary("ffmpeg")
    }

    fn build_ssrf_client(&self, timeout: Duration) -> Result<reqwest::Client, MediaError> {
        let resolver = if let Some(ref cfg) = self.test_config {
            SsrfSafeDnsResolver::new_for_test(cfg.host_addrs.clone(), cfg.allow_loopback_for_test)
        } else {
            SsrfSafeDnsResolver::new()
        };
        reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(STREAM_CONNECT_TIMEOUT)
            .timeout(timeout)
            .dns_resolver(Arc::new(resolver))
            .build()
            .map_err(|err| MediaError::Network(format!("failed to build download client: {err}")))
    }

    fn rewrite_url_for_transport(&self, logical_url: &Url) -> (Url, Option<String>) {
        if let Some(ref cfg) = self.test_config {
            if cfg.allow_http_for_overridden_hosts {
                if let Some(host) = logical_url.host_str() {
                    let clean = host.trim_end_matches('.').to_ascii_lowercase();
                    if let Some(addrs) = cfg.host_addrs.get(&clean) {
                        if let Some(addr) = addrs.first() {
                            let mut transport = logical_url.clone();
                            let _ = transport.set_scheme("http");
                            let _ = transport.set_host(Some(&addr.ip().to_string()));
                            let _ = transport.set_port(Some(addr.port()));
                            return (transport, Some(clean));
                        }
                    }
                }
            }
        }
        (logical_url.clone(), None)
    }

    fn check_url_ssrf(&self, url: &Url) -> Result<(), MediaError> {
        if let Some(ref cfg) = self.test_config {
            if cfg.allow_loopback_for_test {
                if let Some(host) = url.host_str() {
                    let clean = host.trim_end_matches('.').to_ascii_lowercase();
                    if cfg.host_addrs.contains_key(&clean) {
                        if !url.scheme().eq_ignore_ascii_case("https") {
                            return Err(MediaError::NotAllowed("URL must use HTTPS".into()));
                        }
                        if !url.username().is_empty() || url.password().is_some() {
                            return Err(MediaError::NotAllowed("URL must not contain userinfo".into()));
                        }
                        if url.port().is_some_and(|p| p != 443) {
                            return Err(MediaError::NotAllowed("URL port must be 443".into()));
                        }
                        return Ok(());
                    }
                }
            }
        }
        if !is_safe_cdn_url(url) {
            return Err(MediaError::NotAllowed(
                "直链地址不安全，已拦截。".into(),
            ));
        }
        Ok(())
    }

    async fn send_following_safe_redirects(
        &self,
        client: &reqwest::Client,
        initial_url: &Url,
        base_headers: &[(&'static str, &'static str)],
        cancel: &DownloadCancelToken,
    ) -> Result<(reqwest::Response, Url), MediaError> {
        let mut current_url = initial_url.clone();
        let mut redirects = 0usize;

        loop {
            if cancel.is_cancelled() {
                return Err(MediaError::Cancelled);
            }
            self.check_url_ssrf(&current_url)?;
            let (transport_url, host_header) = self.rewrite_url_for_transport(&current_url);

            let mut req = client.get(transport_url);
            for (key, value) in base_headers {
                // Unconditionally strip sensitive auth/cookie headers across all hops.
                if key.eq_ignore_ascii_case("authorization")
                    || key.eq_ignore_ascii_case("cookie")
                    || key.eq_ignore_ascii_case("proxy-authorization")
                {
                    continue;
                }
                req = req.header(*key, *value);
            }
            if let Some(host) = host_header {
                req = req.header(reqwest::header::HOST, host);
            }

            let resp = tokio::select! {
                _ = cancel.cancelled() => return Err(MediaError::Cancelled),
                res = req.send() => res.map_err(|err| MediaError::Network(err.to_string()))?,
            };
            let status = resp.status();
            if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
                redirects += 1;
                if redirects > MAX_STREAM_REDIRECTS {
                    return Err(MediaError::NotAllowed(format!(
                        "直链重定向超过最大限制（{MAX_STREAM_REDIRECTS} 跳）"
                    )));
                }
                let loc = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        MediaError::Network("重定向响应缺少 Location 头".into())
                    })?;
                let next_url = current_url.join(loc).map_err(|err| {
                    MediaError::NotAllowed(format!("重定向 URL 无效：{err}"))
                })?;
                self.check_url_ssrf(&next_url)?;
                current_url = next_url;
                continue;
            }
            return Ok((resp, current_url));
        }
    }

    async fn download_direct_stream(
        &self,
        stream_url: &Url,
        headers: &[(&'static str, &'static str)],
        part_path: &Path,
        cancel: &DownloadCancelToken,
        progress: &Arc<dyn Fn(BenchmarkDownloadProgress) + Send + Sync>,
    ) -> Result<(Option<String>, Url, u64), MediaError> {
        let client = self.build_ssrf_client(STREAM_TOTAL_TIMEOUT)?;
        let (mut resp, final_url) = self
            .send_following_safe_redirects(&client, stream_url, headers, cancel)
            .await?;

        let status = resp.status();
        if !status.is_success() {
            return Err(MediaError::HttpStatus {
                status: status.as_u16(),
                detail: format!("直链返回 HTTP {}", status.as_u16()),
            });
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);
        if let Some(ref ct) = content_type {
            if is_rejected_stream_content_type(ct) {
                return Err(MediaError::InvalidMedia(format!(
                    "直链返回了非视频内容（{ct}）"
                )));
            }
        }

        let expected_length = resp.content_length();
        if let Some(len) = expected_length {
            if len > MAX_VIDEO_BYTES {
                return Err(MediaError::TooLarge {
                    max_bytes: MAX_VIDEO_BYTES,
                    actual_bytes: Some(len),
                });
            }
        }

        let mut opts = tokio::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let mut file = opts.open(part_path).await.map_err(|err| {
            MediaError::Io(format!("unable to create '{}': {err}", part_path.display()))
        })?;
        set_file_0600_sync(part_path)?;

        let mut written: u64 = 0;
        let mut last_report: u64 = 0;
        let mut buf: Vec<u8> = Vec::with_capacity(STREAM_CHUNK_BUFFER_BYTES);

        loop {
            let chunk_opt = tokio::select! {
                _ = cancel.cancelled() => return Err(MediaError::Cancelled),
                c = resp.chunk() => c.map_err(|err| MediaError::Network(err.to_string()))?,
            };
            let Some(chunk) = chunk_opt else {
                break;
            };
            let next_total = written
                .saturating_add(buf.len() as u64)
                .saturating_add(chunk.len() as u64);
            if next_total > MAX_VIDEO_BYTES {
                return Err(MediaError::TooLarge {
                    max_bytes: MAX_VIDEO_BYTES,
                    actual_bytes: Some(next_total),
                });
            }
            buf.extend_from_slice(&chunk);
            if buf.len() >= STREAM_CHUNK_BUFFER_BYTES {
                file.write_all(&buf).await.map_err(|err| {
                    MediaError::Io(format!("failed writing '{}': {err}", part_path.display()))
                })?;
                written += buf.len() as u64;
                buf.clear();
                if written.saturating_sub(last_report) >= PROGRESS_REPORT_INTERVAL_BYTES {
                    last_report = written;
                    let fraction = expected_length.and_then(|exp| {
                        if exp > 0 {
                            Some(((written as f64) / (exp as f64)).min(0.99))
                        } else {
                            None
                        }
                    });
                    let stage_text = match fraction {
                        Some(f) => format!("直链下载 {:.1}%", f * 100.0),
                        None => "正在通过无水印直链下载…".into(),
                    };
                    progress(BenchmarkDownloadProgress {
                        fraction,
                        stage_text,
                    });
                }
            }
        }

        if !buf.is_empty() {
            file.write_all(&buf).await.map_err(|err| {
                MediaError::Io(format!("failed writing '{}': {err}", part_path.display()))
            })?;
            written += buf.len() as u64;
        }
        file.flush().await.map_err(|err| {
            MediaError::Io(format!("failed flushing '{}': {err}", part_path.display()))
        })?;
        file.sync_all().await.map_err(|err| {
            MediaError::Io(format!("failed syncing '{}': {err}", part_path.display()))
        })?;

        Ok((content_type, final_url, written))
    }

    async fn download_cover_best_effort(
        &self,
        cover_url_raw: Option<&str>,
        platform: Platform,
        staging_dir: &Path,
        cancel: &DownloadCancelToken,
    ) -> Option<(PathBuf, String)> {
        if cancel.is_cancelled() {
            return None;
        }
        let raw = cover_url_raw?;
        let cover_url = normalize_remote_media_url(raw)?;
        self.check_url_ssrf(&cover_url).ok()?;
        let client = self.build_ssrf_client(COVER_FETCH_TIMEOUT).ok()?;
        let headers = stream_request_headers(platform);
        let (mut resp, _) = self
            .send_following_safe_redirects(&client, &cover_url, &headers, cancel)
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);
        if let Some(len) = resp.content_length() {
            if len > MAX_COVER_BYTES as u64 {
                return None;
            }
        }
        let mut bytes = Vec::new();
        while let Ok(Some(chunk)) = resp.chunk().await {
            if cancel.is_cancelled() || bytes.len().saturating_add(chunk.len()) > MAX_COVER_BYTES {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        let (ext, _) = detect_and_validate_raster_image(&bytes, content_type.as_deref()).ok()?;
        let staged_cover = staging_dir.join(format!("cover.{ext}"));
        atomic_write_bytes_sync(&staged_cover, ".cover-", &bytes).ok()?;
        Some((staged_cover, ext.to_string()))
    }
}

struct StagingDirGuard(PathBuf);

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn is_valid_downloader_video_id(video_id: &str) -> bool {
    !video_id.is_empty()
        && video_id.len() <= 64
        && video_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn collect_candidate_stream_urls(detail: &GatewayWorkDetail) -> Vec<Url> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in detail
        .no_watermark_video_url
        .iter()
        .chain(detail.video_stream_urls.iter())
    {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(u) = https_upgrade_url(trimmed) {
            if seen.insert(u.as_str().to_string()) {
                out.push(u);
            }
        }
    }
    out
}

fn is_rejected_stream_content_type(ct: &str) -> bool {
    let lower = ct.to_ascii_lowercase();
    ["text/html", "application/json", "application/xml", "text/xml", "text/plain"]
        .iter()
        .any(|bad| lower.contains(bad))
}

pub fn validate_stream_file_sync(
    path: &Path,
    content_type: Option<&str>,
    source_url: &Url,
) -> Result<(u64, &'static str), MediaError> {
    if let Some(ct) = content_type {
        if is_rejected_stream_content_type(ct) {
            return Err(MediaError::InvalidMedia(format!(
                "直链返回了非视频内容（{ct}）"
            )));
        }
    }
    let meta = std::fs::symlink_metadata(path).map_err(|err| {
        MediaError::Io(format!("unable to inspect '{}': {err}", path.display()))
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(MediaError::NotAllowed("直链临时文件无效".into()));
    }
    let size = meta.len();
    if size == 0 || size > MAX_VIDEO_BYTES {
        return Err(MediaError::InvalidMedia(
            "直链视频为空或超过 500 MiB。".into(),
        ));
    }

    let mut file = std::fs::File::open(path).map_err(|err| {
        MediaError::Io(format!("unable to open '{}': {err}", path.display()))
    })?;
    let mut head = [0u8; 4096];
    let mut total_read = 0usize;
    while total_read < head.len() {
        let n = file.read(&mut head[total_read..]).map_err(|err| {
            MediaError::Io(format!("unable to read '{}': {err}", path.display()))
        })?;
        if n == 0 {
            break;
        }
        total_read += n;
    }
    let mut slice = &head[..total_read];
    loop {
        if slice.starts_with(&[0xEF, 0xBB, 0xBF]) {
            slice = &slice[3..];
        } else if let Some((first, rest)) = slice.split_first() {
            if first.is_ascii_whitespace() {
                slice = rest;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    if slice.is_empty() {
        return Err(MediaError::InvalidMedia(
            "直链返回了空白或非视频内容。".into(),
        ));
    }
    let lower_prefix: String = slice
        .iter()
        .take(32)
        .map(|b| (*b as char).to_ascii_lowercase())
        .collect();
    if lower_prefix.starts_with("<html")
        || lower_prefix.starts_with("<!doctype")
        || lower_prefix.starts_with("<?xml")
        || lower_prefix.starts_with('{')
        || lower_prefix.starts_with('[')
    {
        return Err(MediaError::InvalidMedia(
            "直链返回了网页或 JSON 报错内容。".into(),
        ));
    }

    Ok((size, inferred_video_extension(content_type, source_url)))
}

pub fn inferred_video_extension(content_type: Option<&str>, source_url: &Url) -> &'static str {
    let lower = content_type.unwrap_or("").to_ascii_lowercase();
    if lower.contains("video/quicktime") {
        return "mov";
    }
    if lower.contains("video/webm") {
        return "webm";
    }
    if lower.contains("video/x-matroska") {
        return "mkv";
    }
    if lower.contains("video/x-m4v") {
        return "m4v";
    }
    if lower.contains("video/mp4") {
        return "mp4";
    }
    let last_seg = source_url.path().rsplit('/').next().unwrap_or("");
    if let Some((_, ext)) = last_seg.rsplit_once('.') {
        match ext.to_ascii_lowercase().as_str() {
            "mov" => return "mov",
            "webm" => return "webm",
            "mkv" => return "mkv",
            "m4v" => return "m4v",
            "mp4" => return "mp4",
            _ => {}
        }
    }
    "mp4"
}

fn cleanup_old_video_files_sync(dir: &Path, video_id: &str, keep_path: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let prefix = format!("{video_id}.");
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep_path {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !fname.starts_with(&prefix) {
            continue;
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        if matches!(
            ext.to_ascii_lowercase().as_str(),
            "mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi"
        ) {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn find_binary(name: &str) -> Option<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(unix)]
    {
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                dirs.push(PathBuf::from(trimmed).join("homebrew").join("bin"));
            }
        }
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }
    #[cfg(windows)]
    {
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            dirs.push(
                PathBuf::from(local_appdata)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links"),
            );
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            dirs.push(PathBuf::from(user_profile).join("scoop").join("shims"));
        }
        dirs.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin"));
    }

    if let Some(path_os) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_os));
    }

    for dir in dirs {
        #[cfg(windows)]
        let candidates = [dir.join(format!("{name}.exe")), dir.join(name)];
        #[cfg(not(windows))]
        let candidates = [dir.join(name)];

        for candidate in candidates {
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

pub fn build_ytdlp_arguments(
    staging_dir: &Path,
    url: &str,
    ffmpeg_path: Option<&Path>,
) -> Vec<String> {
    let mut args = vec![
        "--no-playlist".into(),
        "--no-warnings".into(),
        "--newline".into(),
        "--progress".into(),
        "--max-filesize".into(),
        "500M".into(),
        "--socket-timeout".into(),
        "30".into(),
        "--retries".into(),
        "2".into(),
        "--write-info-json".into(),
        "--write-thumbnail".into(),
    ];
    if let Some(ffmpeg) = ffmpeg_path {
        if let Some(parent) = ffmpeg.parent() {
            args.push("--ffmpeg-location".into());
            args.push(parent.to_string_lossy().into_owned());
            args.push("--convert-thumbnails".into());
            args.push("jpg".into());
            args.push("--merge-output-format".into());
            args.push("mp4".into());
        }
    }
    args.push("-f".into());
    args.push(
        "bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]/bv*[height<=1080]+ba/b[height<=1080]/best"
            .into(),
    );
    args.push("-o".into());
    args.push(
        staging_dir
            .join("video.%(ext)s")
            .to_string_lossy()
            .into_owned(),
    );
    args.push("--".into());
    args.push(url.to_string());
    args
}

pub fn parse_progress_line(line: &str) -> Option<BenchmarkDownloadProgress> {
    static DOWNLOAD_RE: OnceLock<Regex> = OnceLock::new();
    let re = DOWNLOAD_RE.get_or_init(|| Regex::new(r"\[download\]\s+(\d+(?:\.\d+)?)%").unwrap());
    if let Some(cap) = re.captures(line) {
        let pct = cap[1].parse::<f64>().unwrap_or(0.0);
        let fraction = (pct / 100.0).clamp(0.0, 1.0);
        return Some(BenchmarkDownloadProgress {
            fraction: Some(fraction),
            stage_text: format!("下载 {pct:.1}%"),
        });
    }
    let lower = line.to_ascii_lowercase();
    if lower.contains("[merger]") {
        return Some(BenchmarkDownloadProgress {
            fraction: None,
            stage_text: "正在合并视频".into(),
        });
    }
    if lower.contains("[extractaudio]") || lower.contains("[ffmpeg]") {
        return Some(BenchmarkDownloadProgress {
            fraction: None,
            stage_text: "正在处理媒体".into(),
        });
    }
    None
}

pub fn parse_info_json(bytes: &[u8]) -> BenchmarkVideoMetadata {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_slice(bytes) else {
        return BenchmarkVideoMetadata::default();
    };
    let get_str = |keys: &[&str]| -> String {
        for k in keys {
            if let Some(s) = map.get(*k).and_then(|v| v.as_str()) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
        }
        String::new()
    };
    let get_i64 = |keys: &[&str]| -> Option<i64> {
        for k in keys {
            if let Some(v) = map.get(*k) {
                if let Some(i) = v.as_i64() {
                    return Some(i);
                }
                if let Some(f) = v.as_f64() {
                    if f.is_finite() {
                        return Some(f as i64);
                    }
                }
            }
        }
        None
    };

    let mut meta = BenchmarkVideoMetadata {
        title: get_str(&["title"]),
        author: get_str(&["uploader", "channel", "creator"]),
        summary_text: get_str(&["description"]),
        duration_seconds: map
            .get("duration")
            .and_then(|v| v.as_f64())
            .filter(|d| d.is_finite() && *d >= 0.0),
        views: get_i64(&["view_count"]),
        likes: get_i64(&["like_count"]),
        comments: get_i64(&["comment_count"]),
        shares: get_i64(&["repost_count"]),
        collects: get_i64(&["collect_count", "favorite_count"]),
        published_at: None,
    };

    if let Some(ts) = map.get("timestamp").and_then(|v| v.as_f64()) {
        if ts.is_finite() && ts > 0.0 {
            let secs = if ts > 100_000_000_000.0 {
                (ts / 1000.0) as i64
            } else {
                ts as i64
            };
            meta.published_at = DateTime::<Utc>::from_timestamp(secs, 0);
        }
    } else if let Some(upload) = map.get("upload_date").and_then(|v| v.as_str()) {
        if upload.len() == 8 && upload.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(nd) = NaiveDate::parse_from_str(upload, "%Y%m%d") {
                if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
                    meta.published_at = Some(Utc.from_utc_datetime(&ndt));
                }
            }
        }
    }

    meta
}

fn translate_ytdlp_failure(stderr: &str) -> String {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("login") || lower.contains("cookie") || lower.contains("sign in") {
        return "平台要求登录或 Cookie，yt-dlp 无法直接下载这条视频。".into();
    }
    if lower.contains("not found")
        || lower.contains("private video")
        || lower.contains("video unavailable")
    {
        return "视频不存在、已删除或当前不可访问。".into();
    }
    if lower.contains("max-filesize") || lower.contains("too large") {
        return "视频超过 500 MiB 大小限制。".into();
    }
    if lower.contains("timed out") || lower.contains("timeout") {
        return "下载超时，请检查网络后重试。".into();
    }
    "视频下载失败，请检查链接或稍后重试。".into()
}

fn metadata_from_detail(detail: &GatewayWorkDetail) -> BenchmarkVideoMetadata {
    BenchmarkVideoMetadata {
        title: detail.title.clone(),
        author: detail.author.clone().unwrap_or_default(),
        summary_text: detail.description.clone().unwrap_or_default(),
        published_at: detail.published_at,
        duration_seconds: None,
        views: detail.metrics.views,
        likes: detail.metrics.likes,
        comments: detail.metrics.comments,
        shares: detail.metrics.shares,
        collects: detail.metrics.collects,
    }
}

fn merge_detail_into_metadata(detail: &GatewayWorkDetail, metadata: &mut BenchmarkVideoMetadata) {
    if metadata.title.is_empty() {
        metadata.title = detail.title.clone();
    }
    if metadata.author.is_empty() {
        metadata.author = detail.author.clone().unwrap_or_default();
    }
    if metadata.summary_text.is_empty() {
        metadata.summary_text = detail.description.clone().unwrap_or_default();
    }
    if metadata.published_at.is_none() {
        metadata.published_at = detail.published_at;
    }
    if metadata.views.is_none() {
        metadata.views = detail.metrics.views;
    }
    if metadata.likes.is_none() {
        metadata.likes = detail.metrics.likes;
    }
    if metadata.comments.is_none() {
        metadata.comments = detail.metrics.comments;
    }
    if metadata.shares.is_none() {
        metadata.shares = detail.metrics.shares;
    }
    if metadata.collects.is_none() {
        metadata.collects = detail.metrics.collects;
    }
}

fn find_staging_video_sync(staging_dir: &Path) -> Result<(PathBuf, String, u64), MediaError> {
    let entries = std::fs::read_dir(staging_dir).map_err(|err| {
        MediaError::Io(format!(
            "unable to scan staging '{}': {err}",
            staging_dir.display()
        ))
    })?;
    let mut candidates = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if fname.ends_with(".part") {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext_lower = ext.to_ascii_lowercase();
        if matches!(
            ext_lower.as_str(),
            "mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi"
        ) {
            candidates.push((fname.to_string(), path, ext_lower, meta.len()));
        }
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    let Some((_, path, ext, size)) = candidates.into_iter().next() else {
        return Err(MediaError::ExternalTool(
            "yt-dlp 没有产出可用的视频文件。".into(),
        ));
    };
    if size == 0 || size > MAX_VIDEO_BYTES {
        return Err(MediaError::TooLarge {
            max_bytes: MAX_VIDEO_BYTES,
            actual_bytes: Some(size),
        });
    }
    Ok((path, ext, size))
}

fn find_staging_cover_sync(staging_dir: &Path) -> Option<(PathBuf, String)> {
    let entries = std::fs::read_dir(staging_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
            let norm_ext = if ext == "jpeg" {
                "jpg".to_string()
            } else {
                ext
            };
            return Some((path, norm_ext));
        }
    }
    None
}

fn read_staging_info_json_sync(staging_dir: &Path) -> Option<BenchmarkVideoMetadata> {
    let entries = std::fs::read_dir(staging_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if fname.ends_with(".info.json") {
            if let Ok(bytes) = std::fs::read(&path) {
                return Some(parse_info_json(&bytes));
            }
        }
    }
    None
}

struct CommandOutcome {
    exit_code: i32,
    stderr_tail: String,
}

async fn run_ytdlp_with_process_tree_kill(
    executable: &Path,
    args: &[String],
    timeout_dur: Duration,
    cancel: &DownloadCancelToken,
    progress: &Arc<dyn Fn(BenchmarkDownloadProgress) + Send + Sync>,
) -> Result<CommandOutcome, MediaError> {
    let mut cmd = Command::new(executable);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    // [FORK-FIX]: stop yt-dlp and its FFmpeg descendants together.
    let (mut child, mut tree) = process_tree::spawn(&mut cmd).map_err(|err| {
        MediaError::ExternalTool(format!(
            "failed to launch '{}': {err}",
            executable.display()
        ))
    })?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let prog_out = Arc::clone(progress);
    let stdout_task = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut lines = BufReader::new(out).lines();
            let mut last = String::new();
            while let Ok(Some(line)) = lines.next_line().await {
                let clean = line.trim();
                if clean.is_empty() || clean == last {
                    continue;
                }
                last = clean.to_string();
                if let Some(p) = parse_progress_line(clean) {
                    prog_out(p);
                }
            }
        }
    });

    let prog_err = Arc::clone(progress);
    let stderr_task = tokio::spawn(async move {
        let mut tail = String::new();
        if let Some(err_io) = stderr {
            let mut lines = BufReader::new(err_io).lines();
            let mut last = String::new();
            while let Ok(Some(line)) = lines.next_line().await {
                let clean = line.trim();
                if clean.is_empty() || clean == last {
                    continue;
                }
                last = clean.to_string();
                tail.push_str(clean);
                tail.push('\n');
                if tail.len() > 4000 {
                    let drop_bytes = tail.len() - 4000;
                    let mut cut = drop_bytes;
                    while !tail.is_char_boundary(cut) {
                        cut += 1;
                    }
                    tail.drain(..cut);
                }
                if let Some(p) = parse_progress_line(clean) {
                    prog_err(p);
                }
            }
        }
        tail
    });

    let sleep_timeout = tokio::time::sleep(timeout_dur);
    tokio::pin!(sleep_timeout);

    let status = tokio::select! {
        _ = cancel.cancelled() => {
            tree.kill(&mut child, false).await;
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            return Err(MediaError::Cancelled);
        }
        _ = &mut sleep_timeout => {
            tree.kill(&mut child, false).await;
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            return Err(MediaError::Timeout("下载超时，请检查网络后重试。".into()));
        }
        wait_res = child.wait() => {
            wait_res.map_err(|err| MediaError::ExternalTool(format!("waiting for child process failed: {err}")))?
        }
    };

    tree.finish();
    let _ = stdout_task.await;
    let stderr_tail = stderr_task.await.unwrap_or_default();

    Ok(CommandOutcome {
        exit_code: status.code().unwrap_or(-1),
        stderr_tail,
    })
}

pub fn benchmark_videos_dir(workspace_root: &Path) -> PathBuf {
    workspace_root.join(BENCHMARK_VIDEOS_SUBDIR)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tun_fake_ip_is_only_ipv4_benchmark_range() {
        assert!(is_tun_fake_ip("198.18.1.246".parse().unwrap()));
        assert!(is_tun_fake_ip("198.19.255.255".parse().unwrap()));
        assert!(!is_tun_fake_ip("::ffff:198.18.1.246".parse().unwrap()));
        assert!(!is_tun_fake_ip("127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("198.18.1.1".parse().unwrap()));
        assert!(is_blocked_host("198.18.1.1"));
        assert!(is_blocked_ip("::ffff:198.18.1.1".parse().unwrap()));
    }

    #[test]
    fn ipv6_tunnel_forms_cannot_smuggle_blocked_ipv4() {
        // 6to4 (2002::/16) embeds the IPv4 destination in bytes 2..6.
        assert!(is_blocked_ip("2002:a9fe:a9fe::".parse().unwrap())); // 169.254.169.254
        assert!(is_blocked_ip("2002:7f00:1::".parse().unwrap())); // 127.0.0.1
        assert!(is_blocked_ip("2002:0a00:1::".parse().unwrap())); // 10.0.0.1
        // Teredo (2001:0::/32): server in bytes 4..8, obfuscated client in 12..16.
        assert!(is_blocked_ip(
            "2001:0:a9fe:a9fe:ffff:ffff:ff00:fe01".parse().unwrap()
        ));
        assert!(is_blocked_ip(
            "2001:0:0808:0808:ffff:ffff:ff00:fe01".parse().unwrap()
        ));
        // Public addresses in the same forms must still be allowed.
        assert!(!is_blocked_ip("2002:0808:0808::".parse().unwrap())); // 8.8.8.8
        assert!(!is_blocked_ip(
            "2001:0:0808:0808:ffff:ffff:f7f7:f7f7".parse().unwrap()
        )); // server 8.8.8.8, client 8.8.8.8 (obfuscated 0xf7f7f7f7)
        assert!(!is_blocked_ip("2606:4700:4700::1111".parse().unwrap()));
        // And the host-literal path used by `is_safe_cdn_url` rejects them too.
        assert!(is_blocked_host("2002:a9fe:a9fe::"));
        assert!(is_blocked_host("[2002:a9fe:a9fe::]"));
    }

    #[tokio::test]
    async fn ssrf_dns_allows_tun_fake_ip_only_for_domain() {
        let mut overrides = HashMap::new();
        overrides.insert(
            "cdn.example.com".into(),
            vec![SocketAddr::new("198.18.1.246".parse().unwrap(), 443)],
        );
        let resolver = SsrfSafeDnsResolver::new_for_test(overrides, false);
        assert!(resolver.resolve_and_validate("cdn.example.com").await.is_ok());

        for ip in ["127.0.0.1", "169.254.169.254"] {
            let mut blocked = HashMap::new();
            blocked.insert(
                "cdn.example.com".into(),
                vec![SocketAddr::new(ip.parse().unwrap(), 443)],
            );
            let resolver = SsrfSafeDnsResolver::new_for_test(blocked, false);
            assert!(matches!(
                resolver.resolve_and_validate("cdn.example.com").await,
                Err(MediaError::NotAllowed(_))
            ));
        }
        assert!(matches!(
            resolver.resolve_and_validate("198.18.1.1").await,
            Err(MediaError::NotAllowed(_))
        ));
    }
}
