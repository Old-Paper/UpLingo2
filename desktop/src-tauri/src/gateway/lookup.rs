use super::parser::{
    extract_avatar, has_tikhub_inner_error, is_wechat_finder_username, non_bool_i64,
    parse_account_candidates, parse_followers, parse_work_detail, redact_sensitive, rows_recursive,
    text, work_count,
};
use super::{
    BoxFuture, GatewayCandidate, GatewayError, GatewayProfile, GatewaySource, Platform, WorksCursor,
};
use chrono::Utc;
use regex::Regex;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

pub const TIMEOUT_FOLLOWER_REQUEST: Duration = Duration::from_secs(15);
pub const TIMEOUT_WORKS_REQUEST: Duration = Duration::from_secs(45);
pub const TIMEOUT_QUICK_DETAIL: Duration = Duration::from_secs(30);
pub const TIMEOUT_WECHAT_MIN: Duration = Duration::from_secs(30);

pub fn effective_timeout(base: Duration, platform: Option<Platform>) -> Duration {
    if platform == Some(Platform::WeChatChannels) {
        base.max(TIMEOUT_WECHAT_MIN)
    } else {
        base
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndpointMethod {
    Get,
    Post,
}

#[derive(Debug, Clone)]
pub struct EndpointRequest<'a> {
    pub path: &'a str,
    pub method: EndpointMethod,
    pub query: Vec<(String, String)>,
    pub body: Option<Value>,
    pub timeout: Duration,
    pub platform: Option<Platform>,
    pub allow_http_error_body: bool,
    pub is_homepage_resolve: bool,
}

#[derive(Debug, Clone)]
pub struct EndpointResponse {
    pub http_status: u16,
    pub envelope_code: Option<i64>,
    pub upstream_code: Option<i64>,
    pub outer_message: Option<String>,
    pub inner_message: Option<String>,
    /// 网关自己在错误体里给的 request_id（TikHub 的 `detail.request_id`）。客服排查要靠它，
    /// 所以即使我们把文案换成中文提示，也要把它保留下来。
    pub request_id: Option<String>,
    pub payload: Option<Value>,
}

pub trait EndpointInvoker: Send + Sync {
    fn gateway_source(&self) -> GatewaySource;
    fn secret_terms(&self) -> Vec<String>;
    fn invoke<'a>(
        &'a self,
        req: EndpointRequest<'a>,
    ) -> BoxFuture<'a, Result<EndpointResponse, GatewayError>>;
}

pub fn bilibili_uid(value: &str) -> Option<String> {
    let trimmed = value.trim();
    static SPACE_RE: OnceLock<Regex> = OnceLock::new();
    let space_re = SPACE_RE.get_or_init(|| Regex::new(r"space\.bilibili\.com/(\d{1,20})").unwrap());
    if let Some(caps) = space_re.captures(trimmed) {
        return caps.get(1).map(|m| m.as_str().to_string());
    }
    static UID_PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let prefix_re = UID_PREFIX_RE.get_or_init(|| Regex::new(r"(?i)^uid[\s:：]*").unwrap());
    let stripped = prefix_re.replace(trimmed, "");
    if !stripped.is_empty() && stripped.len() <= 20 && stripped.bytes().all(|b| b.is_ascii_digit())
    {
        Some(stripped.into_owned())
    } else {
        None
    }
}

pub fn is_sec_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn is_tiktok_handle(value: &str) -> bool {
    static HANDLE_RE: OnceLock<Regex> = OnceLock::new();
    let re = HANDLE_RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_.]{2,32}$").unwrap());
    if !re.is_match(value) || !value.bytes().any(|b| b.is_ascii_alphanumeric()) {
        return false;
    }
    !(value.starts_with("MS4") && value.len() > 24)
}

pub fn first_url_in_text(value: &str) -> Option<Url> {
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    let re = URL_RE.get_or_init(|| {
        Regex::new(
            r#"(?i)https?://[^\s<>\u{3000}-\u{303F}，。！？；：“”‘’「」『』【】《》()（）\[\]]+"#,
        )
        .unwrap()
    });
    let m = re.find(value)?;
    let cleaned = m
        .as_str()
        .trim_end_matches(['.', ',', ';', '!', ')', ']', '}', '"', '\'']);
    parse_web_url(cleaned)
}

pub fn parse_web_url(raw: &str) -> Option<Url> {
    if raw.len() > 8192 || raw.chars().any(char::is_whitespace) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?;
    if host.is_empty() {
        return None;
    }
    Some(url)
}

pub fn douyin_link(value: &str) -> Option<Url> {
    static DY_RE: OnceLock<Regex> = OnceLock::new();
    let re = DY_RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:https?://)?(?:v\.douyin\.com|(?:www\.)?douyin\.com)[^\s<>“”‘’「」『』《》【】（）。，；：！？]*"#).unwrap()
    });
    for m in re.find_iter(value) {
        let start = m.start();
        if start > 0 {
            let prev = value[..start].chars().next_back().unwrap_or(' ');
            if prev.is_ascii_alphanumeric() || matches!(prev, '.' | '_' | '@' | '/' | '-') {
                continue;
            }
        }
        let cleaned = m
            .as_str()
            .trim_end_matches(['.', ',', ';', '!', ')', ']', '}', '"', '\'']);
        let with_scheme = if cleaned.contains("://") {
            cleaned.to_string()
        } else {
            format!("https://{cleaned}")
        };
        if let Some(url) = parse_web_url(&with_scheme) {
            return Some(url);
        }
    }
    None
}

pub fn douyin_homepage_candidate(value: &str) -> Option<GatewayCandidate> {
    let link = douyin_link(value)?;
    let host = link.host_str()?.to_ascii_lowercase();
    if host != "www.douyin.com" && host != "douyin.com" {
        return None;
    }
    let segments: Vec<&str> = link.path_segments()?.filter(|s| !s.is_empty()).collect();
    if segments.len() == 2 && segments[0] == "user" && is_sec_id(segments[1]) {
        let id = segments[1].to_string();
        return Some(GatewayCandidate {
            id: id.clone(),
            name: id.clone(),
            handle: id,
            avatar_url: None,
            followers: None,
            profile_url: None,
        });
    }
    None
}

pub fn tiktok_homepage_handle(value: &str) -> Option<String> {
    let url = first_url_in_text(value)?;
    let host = url.host_str()?.to_ascii_lowercase();
    if host != "tiktok.com" && !host.ends_with(".tiktok.com") {
        return None;
    }
    let segments: Vec<&str> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
    if segments.len() == 1 && segments[0].starts_with('@') {
        let handle = &segments[0][1..];
        if is_tiktok_handle(handle) {
            return Some(handle.to_string());
        }
    }
    None
}

pub fn xiaohongshu_homepage_user_id(value: &str) -> Option<String> {
    let url = first_url_in_text(value)?;
    let host = url.host_str()?.to_ascii_lowercase();
    if host != "xiaohongshu.com" && !host.ends_with(".xiaohongshu.com") {
        return None;
    }
    let segments: Vec<&str> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
    if segments.len() == 3 && segments[0] == "user" && segments[1] == "profile" {
        let id = segments[2];
        if (12..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(id.to_string());
        }
    }
    None
}

pub fn wechat_channel_id(value: &str) -> Option<String> {
    static SPH_RE: OnceLock<Regex> = OnceLock::new();
    let re = SPH_RE.get_or_init(|| Regex::new(r"^sph[A-Za-z0-9_-]{6,64}$").unwrap());
    let trimmed = value.trim();
    re.is_match(trimmed).then(|| trimmed.to_string())
}

pub fn youtube_video_url(value: &str) -> Option<String> {
    let url = first_url_in_text(value)?;
    let host = url.host_str()?.to_ascii_lowercase();
    let path = url.path();
    if host == "youtu.be" && path.len() > 1 {
        return Some(url.to_string());
    }
    if host == "youtube.com" || host.ends_with(".youtube.com") {
        if path.starts_with("/watch") && url.query().is_some_and(|q| q.contains("v=")) {
            return Some(url.to_string());
        }
        if path.starts_with("/shorts/") || path.starts_with("/live/") {
            return Some(url.to_string());
        }
    }
    None
}

pub fn youtube_channel_id_from_input(value: &str) -> Option<String> {
    static UC_RE: OnceLock<Regex> = OnceLock::new();
    let re = UC_RE.get_or_init(|| Regex::new(r"^UC[A-Za-z0-9_-]{20,30}$").unwrap());
    let trimmed = value.trim();
    if re.is_match(trimmed) {
        return Some(trimmed.to_string());
    }
    let url = first_url_in_text(trimmed)?;
    let host = url.host_str()?.to_ascii_lowercase();
    if host == "youtube.com" || host.ends_with(".youtube.com") {
        let segments: Vec<&str> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
        if segments.len() >= 2 && segments[0] == "channel" && segments[1].starts_with("UC") {
            return Some(segments[1].to_string());
        }
    }
    None
}

pub fn youtube_handle_homepage_url(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.starts_with('@') && trimmed.len() > 1 && !trimmed.chars().any(char::is_whitespace) {
        return Some(format!("https://www.youtube.com/{trimmed}"));
    }
    let url = first_url_in_text(trimmed)?;
    let host = url.host_str()?.to_ascii_lowercase();
    if host == "youtube.com" || host.ends_with(".youtube.com") {
        let segments: Vec<&str> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
        if let Some(first) = segments.first() {
            if first.starts_with('@') {
                return Some(format!("https://www.youtube.com/{first}"));
            }
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedShareLink {
    pub platform: Platform,
    pub url: Url,
}

/// Detects a supported single-work share link (mirrors `TikHubClient.link(in:)`).
pub fn detect_share_link(text_input: &str) -> Result<DetectedShareLink, GatewayError> {
    if text_input.len() > 8192 {
        return Err(GatewayError::InvalidInput {
            detail: "分享文案太长，请只粘贴作品链接。".to_string(),
        });
    }
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    let re = URL_RE.get_or_init(|| {
        Regex::new(
            r#"(?i)https?://[^\s<>\u{3000}-\u{303F}，。！？；：“”‘’「」『』【】《》()（）\[\]]+"#,
        )
        .unwrap()
    });

    let mut matched = Vec::new();
    for m in re.find_iter(text_input) {
        let cleaned = m
            .as_str()
            .trim_end_matches(['.', ',', ';', '!', ')', ']', '}', '"', '\'']);
        let Some(parsed) = parse_web_url(cleaned) else {
            continue;
        };
        let scheme = parsed.scheme().to_ascii_lowercase();
        if scheme == "https" {
            if parsed.port().is_some_and(|p| p != 443) {
                continue;
            }
        } else if parsed.port().is_some_and(|p| p != 80) {
            continue;
        }
        let Some(host) = parsed.host_str().map(str::to_ascii_lowercase) else {
            continue;
        };
        let in_domain = |d: &str| host == d || host.ends_with(&format!(".{d}"));
        let path = parsed.path().to_ascii_lowercase();
        let has_path = !path.is_empty() && path != "/";

        let platform = if (host == "v.douyin.com" && has_path)
            || (in_domain("iesdouyin.com") && path.starts_with("/share/video/"))
            || (in_domain("douyin.com")
                && (path.starts_with("/video/")
                    || path.starts_with("/note/")
                    || parsed
                        .query()
                        .is_some_and(|q| q.to_ascii_lowercase().contains("modal_id="))))
        {
            Platform::Douyin
        } else if ((in_domain("xhslink.com") || in_domain("xhslink.cn")) && has_path)
            || (in_domain("xiaohongshu.com")
                && (path.starts_with("/explore/")
                    || path.starts_with("/discovery/item/")
                    || (path.starts_with("/user/profile/")
                        && parsed.path_segments().map_or(0, |s| s.count()) >= 3)))
        {
            Platform::Xiaohongshu
        } else if ((host == "b23.tv" || host == "bili2233.cn") && has_path)
            || (in_domain("bilibili.com") && path.starts_with("/video/"))
        {
            Platform::Bilibili
        } else if host == "weixin.qq.com" && path.starts_with("/sph/") && path.len() > 5 {
            Platform::WeChatChannels
        } else if ((host == "vm.tiktok.com" || host == "vt.tiktok.com") && has_path)
            || (in_domain("tiktok.com")
                && (path.starts_with("/t/")
                    || path.starts_with("/video/")
                    || (path.starts_with("/@") && path.contains("/video/"))))
        {
            Platform::TikTok
        } else {
            continue;
        };

        let upgraded = if scheme == "http" {
            let mut copy = parsed.clone();
            let _ = copy.set_scheme("https");
            if copy.port() == Some(80) {
                let _ = copy.set_port(None);
            }
            copy
        } else {
            parsed
        };
        matched.push(DetectedShareLink {
            platform,
            url: upgraded,
        });
    }

    let first = matched
        .first()
        .cloned()
        .ok_or_else(|| GatewayError::InvalidInput {
            detail: "未识别到受支持的 HTTPS 作品链接（小红书、抖音、B站、视频号或 TikTok）。"
                .to_string(),
        })?;
    if !matched.iter().all(|l| l.url == first.url) {
        return Err(GatewayError::InvalidInput {
            detail: "一次只查询一个作品，请保留要查询的那条链接。".to_string(),
        });
    }
    Ok(first)
}

pub fn ranked_exact_first(
    candidates: Vec<GatewayCandidate>,
    keyword: &str,
) -> Vec<GatewayCandidate> {
    let key = keyword.trim().to_ascii_lowercase();
    let is_exact = |c: &GatewayCandidate| {
        c.handle.to_ascii_lowercase() == key || c.name.to_ascii_lowercase() == key
    };
    let mut exact = Vec::new();
    let mut rest = Vec::new();
    for c in candidates {
        if is_exact(&c) {
            exact.push(c);
        } else {
            rest.push(c);
        }
    }
    exact.sort_by_key(|a| std::cmp::Reverse(a.followers.unwrap_or(-1)));
    rest.sort_by_key(|a| std::cmp::Reverse(a.followers.unwrap_or(-1)));
    exact.extend(rest);
    exact
}

fn backfill_candidate_profile_urls(
    platform: Platform,
    mut candidates: Vec<GatewayCandidate>,
) -> Vec<GatewayCandidate> {
    for c in &mut candidates {
        if c.profile_url.is_none() {
            c.profile_url = canonical_profile_url(platform, &c.id, &c.handle);
        }
    }
    candidates
}

pub fn canonical_profile_url(platform: Platform, id: &str, handle: &str) -> Option<String> {
    match platform {
        Platform::Bilibili => Some(format!("https://space.bilibili.com/{id}")),
        Platform::Xiaohongshu => Some(format!("https://www.xiaohongshu.com/user/profile/{id}")),
        Platform::Douyin => Some(format!("https://www.douyin.com/user/{id}")),
        Platform::YouTube => {
            if handle.starts_with('@') {
                Some(format!("https://www.youtube.com/{handle}"))
            } else {
                Some(format!("https://www.youtube.com/channel/{id}"))
            }
        }
        Platform::TikTok => {
            let clean = handle.strip_prefix('@').unwrap_or(handle);
            if clean.is_empty() || clean.starts_with("MS4") {
                None
            } else {
                Some(format!("https://www.tiktok.com/@{clean}"))
            }
        }
        Platform::WeChatChannels | Platform::X | Platform::Instagram => None,
    }
}

fn explains_missing_unique_id(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    let phrases = [
        "合法抖音号",
        "有效抖音号",
        "抖音号不合法",
        "抖音号无效",
        "抖音号不存在",
        "用户不存在",
        "valid douyin id",
        "invalid unique_id",
        "invalid unique id",
        "user not found",
        "user doesn't exist",
        "user not exist",
        "account doesn't exist",
    ];
    phrases
        .iter()
        .any(|p| message.contains(p) || lower.contains(p))
}

struct CheckedInvokeSpec<'a, F> {
    platform: Platform,
    input: &'a str,
    path: &'static str,
    method: EndpointMethod,
    query: Vec<(String, String)>,
    body: Option<Value>,
    is_homepage_resolve: bool,
    select: F,
}

async fn invoke_checked<F>(
    invoker: &dyn EndpointInvoker,
    spec: CheckedInvokeSpec<'_, F>,
) -> Result<Vec<GatewayCandidate>, GatewayError>
where
    F: FnOnce(&Value) -> Vec<GatewayCandidate>,
{
    let CheckedInvokeSpec {
        platform,
        input,
        path,
        method,
        query,
        body,
        is_homepage_resolve,
        select,
    } = spec;
    let source = invoker.gateway_source();
    let timeout = effective_timeout(TIMEOUT_FOLLOWER_REQUEST, Some(platform));
    let req = EndpointRequest {
        path,
        method,
        query,
        body,
        timeout,
        platform: Some(platform),
        allow_http_error_body: true,
        is_homepage_resolve,
    };
    let resp = invoker.invoke(req).await?;

    let is_profile_unique_route = path == "/api/v1/douyin/web/handler_user_profile_v2"
        || path == "/api/v1/tiktok/web/fetch_user_profile";
    let upstream_error = resp.upstream_code.is_some_and(|c| c != 0 && c != 200);
    let msgs: Vec<&str> = [resp.outer_message.as_deref(), resp.inner_message.as_deref()]
        .into_iter()
        .flatten()
        .collect();

    if is_profile_unique_route
        && ((200..=299).contains(&resp.http_status) || resp.http_status == 404)
        && (resp.upstream_code == Some(10202) || msgs.iter().any(|m| explains_missing_unique_id(m)))
    {
        return Err(GatewayError::NotFound {
            gateway: source,
            detail: "account not found".to_string(),
        });
    }

    if !(200..=299).contains(&resp.http_status) {
        let mut secrets = invoker.secret_terms();
        secrets.push(input.to_string());
        let secret_refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
        let raw_detail = msgs
            .first()
            .map(|m| redact_sensitive(m, &secret_refs))
            .unwrap_or_else(|| format!("HTTP {}", resp.http_status));
        let detail = friendly_upstream_failure(&resp, &raw_detail);
        return Err(match resp.http_status {
            401 | 403 => GatewayError::AuthFailed {
                gateway: source,
                detail,
            },
            402 => GatewayError::InsufficientBalance {
                gateway: source,
                detail,
            },
            404 => GatewayError::EndpointNotFound {
                gateway: source,
                endpoint: path.to_string(),
            },
            429 => GatewayError::RateLimited {
                gateway: source,
                detail,
            },
            502..=504 => GatewayError::GatewayServerBeforeRun {
                gateway: source,
                status: resp.http_status,
                detail,
            },
            _ => GatewayError::HttpStatus {
                gateway: source,
                status: resp.http_status,
                detail,
            },
        });
    }

    if let Some(code) = resp.envelope_code {
        if code != 200 {
            return Err(GatewayError::UpstreamHttpError {
                gateway: source,
                status: u16::try_from(code).unwrap_or(502),
                cost_usd: None,
                detail: "gateway envelope error".to_string(),
            });
        }
    }

    if upstream_error {
        let mut secrets = invoker.secret_terms();
        secrets.push(input.to_string());
        let secret_refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
        let detail = msgs
            .first()
            .map(|m| redact_sensitive(m, &secret_refs))
            .unwrap_or_else(|| format!("upstream code {}", resp.upstream_code.unwrap_or(-1)));
        return Err(GatewayError::HttpStatus {
            gateway: source,
            status: 502,
            detail,
        });
    }

    let Some(payload) = resp.payload else {
        return Err(GatewayError::MalformedResponse {
            gateway: source,
            detail: "missing payload".to_string(),
        });
    };

    if let Some(obj) = payload.as_object() {
        if has_tikhub_inner_error(Some(platform), obj) {
            return Err(GatewayError::HttpStatus {
                gateway: source,
                status: 502,
                detail: "upstream error inside payload".to_string(),
            });
        }
    }

    let valid_shape = payload.is_object()
        || payload.is_array()
        || payload.is_null()
        || (is_homepage_resolve && payload.is_string());
    if !valid_shape {
        return Err(GatewayError::MalformedResponse {
            gateway: source,
            detail: "unexpected payload shape".to_string(),
        });
    }

    let result = select(&payload);
    if result.is_empty() {
        return Err(GatewayError::NotFound {
            gateway: source,
            detail: "no matching accounts returned".to_string(),
        });
    }
    Ok(result)
}

/// 上游（TikHub / Monid）在某些抓取节点挂掉时会回一个 400，body 里是
/// `Request failed. Please retry. ...` 这种英文模板。直接把原文丢给用户既看不懂，
/// 也让人以为是自己填错了参数，所以统一换成中文提示，并保留 `request_id` 供客服排查。
fn is_retryable_upstream_text(text: &str) -> bool {
    let lowered = text.to_ascii_lowercase();
    lowered.contains("request failed. please retry") || text.contains("请求失败，请重试")
}

fn friendly_upstream_failure(resp: &EndpointResponse, raw_detail: &str) -> String {
    // 信封里 `message_zh` 的优先级高于英文 `message`，所以不能只看最终选中的那条文案，
    // 要把上游给的每条消息都过一遍。
    let retryable = resp.http_status == 400
        && (is_retryable_upstream_text(raw_detail)
            || resp
                .outer_message
                .as_deref()
                .is_some_and(is_retryable_upstream_text)
            || resp
                .inner_message
                .as_deref()
                .is_some_and(is_retryable_upstream_text));
    if !retryable {
        return raw_detail.to_string();
    }
    let base = "上游抓取节点临时失败（上游建议重试），请稍后单独重试该账号，或点顶部「用登录账号拉取」通过本地浏览器采集";
    match resp.request_id.as_deref().filter(|id| !id.trim().is_empty()) {
        Some(id) => format!("{base}（request_id: {id}）"),
        None => base.to_string(),
    }
}

async fn invoke_data_payload(
    invoker: &dyn EndpointInvoker,
    path: &'static str,
    method: EndpointMethod,
    query: Vec<(String, String)>,
    body: Option<Value>,
    timeout: Duration,
    platform: Option<Platform>,
) -> Result<Value, GatewayError> {
    let source = invoker.gateway_source();
    let resp = invoker
        .invoke(EndpointRequest {
            path,
            method,
            query,
            body,
            timeout: effective_timeout(timeout, platform),
            platform,
            allow_http_error_body: false,
            is_homepage_resolve: false,
        })
        .await?;

    if let Some(code) = resp.envelope_code {
        if code != 200 {
            let secrets = invoker.secret_terms();
            let secret_refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
            let raw_detail = resp
                .outer_message
                .or(resp.inner_message)
                .unwrap_or_else(|| format!("TikHub code {code}"));
            return Err(GatewayError::HttpStatus {
                gateway: source,
                status: u16::try_from(code).unwrap_or(502),
                detail: redact_sensitive(&raw_detail, &secret_refs),
            });
        }
    }

    let payload = resp
        .payload
        .ok_or_else(|| GatewayError::MalformedResponse {
            gateway: source,
            detail: "missing payload".to_string(),
        })?;

    if let Some(obj) = payload.as_object() {
        if has_tikhub_inner_error(platform, obj) {
            return Err(GatewayError::MalformedResponse {
                gateway: source,
                detail: format!("{} upstream rejected request", source.display_name()),
            });
        }
    }

    Ok(payload)
}

pub async fn search_users_via_invoker(
    invoker: &dyn EndpointInvoker,
    platform: Platform,
    keyword: &str,
    cursor: Option<&WorksCursor>,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    if !platform.is_api_supported() {
        return Err(GatewayError::UnsupportedPlatform(platform));
    }
    let trimmed = keyword.trim();
    if trimmed.is_empty() {
        return Err(GatewayError::InvalidInput {
            detail: "搜索关键词不能为空。".to_string(),
        });
    }

    let extra: Vec<(String, String)> = cursor
        .map(|c| c.0.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();

    let (path, method, query, body): (&str, EndpointMethod, Vec<(String, String)>, Option<Value>) =
        match platform {
            Platform::Bilibili => {
                let mut query = vec![
                    ("keyword".to_string(), trimmed.to_string()),
                    ("search_type".to_string(), "user".to_string()),
                ];
                query.extend(extra);
                ("/api/v1/bilibili/app/fetch_search_by_type", EndpointMethod::Get, query, None)
            }
            Platform::Xiaohongshu => {
                let mut query = vec![
                    ("keyword".to_string(), trimmed.to_string()),
                    ("page".to_string(), "1".to_string()),
                ];
                query.extend(extra);
                ("/api/v1/xiaohongshu/app_v2/search_users", EndpointMethod::Get, query, None)
            }
            Platform::Douyin => {
                let mut body = serde_json::Map::new();
                body.insert("keyword".to_string(), json!(trimmed));
                body.insert("cursor".to_string(), json!(0));
                for (k, v) in extra {
                    body.insert(k, json!(v));
                }
                ("/api/v1/douyin/search/fetch_user_search_v2", EndpointMethod::Post, Vec::new(), Some(Value::Object(body)))
            }
            Platform::WeChatChannels => {
                let mut body = serde_json::Map::new();
                body.insert("keyword".to_string(), json!(trimmed));
                body.insert("business_type".to_string(), json!("account"));
                body.insert("raw".to_string(), json!(false));
                for (k, v) in extra {
                    body.insert(k, json!(v));
                }
                ("/api/v1/wechat_search/v2/fetch_search", EndpointMethod::Post, Vec::new(), Some(Value::Object(body)))
            }
            Platform::YouTube => {
                let mut query = vec![
                    ("keyword".to_string(), trimmed.to_string()),
                    ("need_format".to_string(), "true".to_string()),
                ];
                query.extend(extra);
                ("/api/v1/youtube/web_v2/search_channels", EndpointMethod::Get, query, None)
            }
            Platform::TikTok => {
                let mut query = vec![
                    ("keyword".to_string(), trimmed.to_string()),
                    ("offset".to_string(), "0".to_string()),
                    ("count".to_string(), "20".to_string()),
                ];
                for (k, v) in extra {
                    if let Some(existing) = query.iter_mut().find(|(ek, _)| ek == &k) {
                        existing.1 = v;
                    } else {
                        query.push((k, v));
                    }
                }
                ("/api/v1/tiktok/app/v3/fetch_user_search_result", EndpointMethod::Get, query, None)
            }
            Platform::X | Platform::Instagram => {
                return Err(GatewayError::UnsupportedPlatform(platform));
            }
        };

    let payload = invoke_data_payload(
        invoker,
        path,
        method,
        query,
        body,
        TIMEOUT_FOLLOWER_REQUEST,
        Some(platform),
    )
    .await?;

    Ok(backfill_candidate_profile_urls(
        platform,
        parse_account_candidates(platform, &payload),
    ))
}

pub async fn fetch_work_detail_via_invoker(
    invoker: &dyn EndpointInvoker,
    platform: Platform,
    share_url_or_id: &str,
) -> Result<super::GatewayWorkDetail, GatewayError> {
    if !platform.is_api_supported() {
        return Err(GatewayError::UnsupportedPlatform(platform));
    }
    let trimmed = share_url_or_id.trim();
    if trimmed.is_empty() {
        return Err(GatewayError::InvalidInput {
            detail: "作品链接或 ID 不能为空。".to_string(),
        });
    }

    let url_str = if let Ok(detected) = detect_share_link(trimmed) {
        detected.url.to_string()
    } else {
        trimmed.to_string()
    };

    let payload = match platform {
        Platform::Douyin => {
            invoke_data_payload(
                invoker,
                "/api/v1/douyin/web/fetch_one_video_by_share_url",
                EndpointMethod::Get,
                vec![("share_url".to_string(), url_str.clone())],
                None,
                TIMEOUT_QUICK_DETAIL,
                Some(platform),
            )
            .await?
        }
        Platform::Xiaohongshu => {
            invoke_data_payload(
                invoker,
                "/api/v1/xiaohongshu/app_v2/get_image_note_detail",
                EndpointMethod::Get,
                vec![("share_text".to_string(), url_str.clone())],
                None,
                TIMEOUT_QUICK_DETAIL,
                Some(platform),
            )
            .await?
        }
        Platform::Bilibili => {
            invoke_data_payload(
                invoker,
                "/api/v1/bilibili/web/fetch_one_video_v3",
                EndpointMethod::Get,
                vec![("url".to_string(), url_str.clone())],
                None,
                TIMEOUT_QUICK_DETAIL,
                Some(platform),
            )
            .await?
        }
        Platform::WeChatChannels => {
            invoke_data_payload(
                invoker,
                "/api/v1/wechat_channels/v2/fetch_video_detail",
                EndpointMethod::Post,
                Vec::new(),
                Some(json!({ "share_url": url_str, "raw": false })),
                TIMEOUT_QUICK_DETAIL,
                Some(platform),
            )
            .await?
        }
        Platform::TikTok => {
            invoke_data_payload(
                invoker,
                "/api/v1/tiktok/app/v3/fetch_one_video_by_share_url",
                EndpointMethod::Get,
                vec![("share_url".to_string(), url_str.clone())],
                None,
                TIMEOUT_QUICK_DETAIL,
                Some(platform),
            )
            .await?
        }
        Platform::YouTube => {
            invoke_data_payload(
                invoker,
                "/api/v1/youtube/web_v2/get_video_info_v2",
                EndpointMethod::Get,
                vec![
                    ("video_url".to_string(), url_str.clone()),
                    ("need_format".to_string(), "true".to_string()),
                ],
                None,
                TIMEOUT_QUICK_DETAIL,
                Some(platform),
            )
            .await?
        }
        Platform::X | Platform::Instagram => {
            return Err(GatewayError::UnsupportedPlatform(platform));
        }
    };

    parse_work_detail(
        platform,
        &url_str,
        &payload,
        invoker.gateway_source(),
        Utc::now(),
    )
}

async fn reverse_lookup_candidate(
    invoker: &dyn EndpointInvoker,
    link: &DetectedShareLink,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    let detail = fetch_work_detail_via_invoker(invoker, link.platform, link.url.as_str()).await?;
    let Some(author_id) = detail
        .author_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return Err(GatewayError::Message(format!(
            "已解析到作品「{}」，但接口未返回作者主页 ID，请改用主页链接或昵称搜索。",
            detail.title
        )));
    };
    if link.platform == Platform::WeChatChannels && !is_wechat_finder_username(&author_id) {
        return Err(GatewayError::Message(
            "作品接口未返回视频号账号 ID（v2_...@finder），请尝试其他视频号分享链接或扫码登录视频号助手。"
                .to_string(),
        ));
    }
    let name = detail.author.clone().unwrap_or_else(|| author_id.clone());
    let handle = detail
        .author_handle
        .clone()
        .unwrap_or_else(|| author_id.clone());
    let profile_url = canonical_profile_url(link.platform, &author_id, &handle);
    Ok(vec![GatewayCandidate {
        id: author_id,
        name,
        handle,
        avatar_url: detail.author_avatar_url,
        followers: None,
        profile_url,
    }])
}

pub async fn resolve_account_via_invoker(
    invoker: &dyn EndpointInvoker,
    platform: Platform,
    input: &str,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    if !platform.is_api_supported() {
        return Err(GatewayError::UnsupportedPlatform(platform));
    }
    let value = input.trim();
    if value.is_empty() {
        return Err(GatewayError::InvalidInput {
            detail: "请输入主页链接、单条作品链接、账号 ID 或昵称。".to_string(),
        });
    }

    match platform {
        Platform::WeChatChannels => find_wechat(invoker, value).await,
        Platform::Bilibili => {
            if let Some(uid) = bilibili_uid(value) {
                return invoke_checked(
                    invoker,
                    CheckedInvokeSpec {
                        platform,
                        input: value,
                        path: "/api/v1/bilibili/web/fetch_user_profile",
                        method: EndpointMethod::Get,
                        query: vec![("uid".to_string(), uid.clone())],
                        body: None,
                        is_homepage_resolve: false,
                        select: |payload: &Value| {
                            let found: Vec<GatewayCandidate> =
                                parse_account_candidates(Platform::Bilibili, payload)
                                    .into_iter()
                                    .filter(|c| c.id == uid)
                                    .take(1)
                                    .collect();
                            if !found.is_empty() {
                                return found;
                            }
                            let rows = rows_recursive(payload);
                            let name = rows.iter().find_map(|r| text(r, &["name", "uname"]));
                            let avatar_url =
                                rows.iter().find_map(extract_avatar).map(|u| u.to_string());
                            name.map(|n| {
                                vec![GatewayCandidate {
                                    id: uid.clone(),
                                    name: n,
                                    handle: uid.clone(),
                                    avatar_url,
                                    followers: None,
                                    profile_url: canonical_profile_url(
                                        Platform::Bilibili,
                                        &uid,
                                        &uid,
                                    ),
                                }]
                            })
                            .unwrap_or_default()
                        },
                    },
                )
                .await;
            }
            if let Ok(link) = detect_share_link(value) {
                if link.platform == Platform::Bilibili {
                    return reverse_lookup_candidate(invoker, &link).await;
                }
            }
            invoke_checked(
                invoker,
                CheckedInvokeSpec {
                    platform,
                    input: value,
                    path: "/api/v1/bilibili/app/fetch_search_by_type",
                    method: EndpointMethod::Get,
                    query: vec![
                        ("keyword".to_string(), value.to_string()),
                        ("search_type".to_string(), "user".to_string()),
                    ],
                    body: None,
                    is_homepage_resolve: false,
                    select: |payload: &Value| {
                        backfill_candidate_profile_urls(
                            Platform::Bilibili,
                            parse_account_candidates(Platform::Bilibili, payload),
                        )
                    },
                },
            )
            .await
        }
        Platform::Douyin => {
            if let Some(candidate) = douyin_homepage_candidate(value) {
                return Ok(vec![candidate]);
            }
            if let Ok(link) = detect_share_link(value) {
                if link.platform == Platform::Douyin {
                    if link
                        .url
                        .host_str()
                        .is_some_and(|h| h.eq_ignore_ascii_case("v.douyin.com"))
                    {
                        match find_douyin(invoker, value).await {
                            Ok(direct) if !direct.is_empty() => return Ok(direct),
                            Err(e) if e.is_ambiguous_charge() => return Err(e),
                            _ => {}
                        }
                    }
                    return reverse_lookup_candidate(invoker, &link).await;
                }
            }
            find_douyin(invoker, value).await
        }
        Platform::Xiaohongshu => {
            if let Some(uid) = xiaohongshu_homepage_user_id(value) {
                return invoke_checked(
                    invoker,
                    CheckedInvokeSpec {
                        platform,
                        input: value,
                        path: "/api/v1/xiaohongshu/app_v2/get_user_info",
                        method: EndpointMethod::Get,
                        query: vec![("user_id".to_string(), uid.clone())],
                        body: None,
                        is_homepage_resolve: false,
                        select: |payload: &Value| {
                            let found = parse_account_candidates(Platform::Xiaohongshu, payload);
                            if !found.is_empty() {
                                return found;
                            }
                            let rows = rows_recursive(payload);
                            let name = rows.iter().find_map(|r| text(r, &["nickname", "name"]));
                            let avatar_url =
                                rows.iter().find_map(extract_avatar).map(|u| u.to_string());
                            name.map(|n| {
                                vec![GatewayCandidate {
                                    id: uid.clone(),
                                    name: n,
                                    handle: uid.clone(),
                                    avatar_url,
                                    followers: None,
                                    profile_url: canonical_profile_url(
                                        Platform::Xiaohongshu,
                                        &uid,
                                        &uid,
                                    ),
                                }]
                            })
                            .unwrap_or_default()
                        },
                    },
                )
                .await;
            }
            if let Ok(link) = detect_share_link(value) {
                if link.platform == Platform::Xiaohongshu {
                    match reverse_lookup_candidate(invoker, &link).await {
                        Ok(res) => return Ok(res),
                        Err(err) => {
                            if err.is_ambiguous_charge() {
                                return Err(err);
                            }
                            if link
                                .url
                                .host_str()
                                .is_some_and(|h| h.to_ascii_lowercase().contains("xhslink"))
                            {
                                return resolve_xhs_share_link(invoker, &link.url, value).await;
                            }
                            return Err(err);
                        }
                    }
                }
            }
            if let Some(url) = first_url_in_text(value) {
                if url
                    .host_str()
                    .is_some_and(|h| h.to_ascii_lowercase().contains("xhslink"))
                {
                    return resolve_xhs_share_link(invoker, &url, value).await;
                }
            }
            invoke_checked(
                invoker,
                CheckedInvokeSpec {
                    platform,
                    input: value,
                    path: "/api/v1/xiaohongshu/app_v2/search_users",
                    method: EndpointMethod::Get,
                    query: vec![
                        ("keyword".to_string(), value.to_string()),
                        ("page".to_string(), "1".to_string()),
                    ],
                    body: None,
                    is_homepage_resolve: false,
                    select: |payload: &Value| {
                        backfill_candidate_profile_urls(
                            Platform::Xiaohongshu,
                            parse_account_candidates(Platform::Xiaohongshu, payload),
                        )
                    },
                },
            )
            .await
        }
        Platform::YouTube => {
            if let Some(video_url) = youtube_video_url(value) {
                return invoke_checked(
                    invoker,
                    CheckedInvokeSpec {
                        platform,
                        input: value,
                        path: "/api/v1/youtube/web_v2/get_video_info_v2",
                        method: EndpointMethod::Get,
                        query: vec![
                            ("video_url".to_string(), video_url),
                            ("need_format".to_string(), "true".to_string()),
                        ],
                        body: None,
                        is_homepage_resolve: false,
                        select: |payload: &Value| {
                            for row in rows_recursive(payload) {
                                let Some(cid) = text(&row, &["channel_id", "channelId"])
                                    .filter(|s| !s.is_empty())
                                else {
                                    continue;
                                };
                                let name = text(
                                    &row,
                                    &["channel_name", "author", "channel_title", "name"],
                                )
                                .unwrap_or_else(|| cid.clone());
                                let handle = text(&row, &["channel_handle", "handle"])
                                    .unwrap_or_else(|| cid.clone());
                                let fans = [
                                    "channel_follower_count",
                                    "subscriber_count",
                                    "follower_count",
                                ]
                                .iter()
                                .find_map(|k| work_count(row.get(*k)));
                                let profile_url = text(&row, &["channel_url"])
                                    .and_then(|s| parse_web_url(&s).map(|u| u.to_string()))
                                    .or_else(|| {
                                        canonical_profile_url(Platform::YouTube, &cid, &handle)
                                    });
                                return vec![GatewayCandidate {
                                    id: cid,
                                    name,
                                    handle,
                                    avatar_url: extract_avatar(&row).map(|u| u.to_string()),
                                    followers: fans,
                                    profile_url,
                                }];
                            }
                            Vec::new()
                        },
                    },
                )
                .await;
            }
            if let Some(cid) = youtube_channel_id_from_input(value) {
                let res = invoke_checked(
                    invoker,
                    CheckedInvokeSpec {
                        platform,
                        input: value,
                        path: "/api/v1/youtube/web_v2/get_channel_description",
                        method: EndpointMethod::Get,
                        query: vec![
                            ("channel_id".to_string(), cid.clone()),
                            ("need_format".to_string(), "true".to_string()),
                        ],
                        body: None,
                        is_homepage_resolve: false,
                        select: |payload: &Value| {
                            let found = parse_account_candidates(Platform::YouTube, payload);
                            if !found.is_empty() {
                                return found;
                            }
                            for row in rows_recursive(payload) {
                                let title =
                                    text(&row, &["title", "name", "channel_name", "author"]);
                                let row_val = Value::Object(row.clone());
                                let fans = parse_followers(Platform::YouTube, &row_val).ok();
                                if title.is_some() || fans.is_some() {
                                    return vec![GatewayCandidate {
                                        id: cid.clone(),
                                        name: title.unwrap_or_else(|| cid.clone()),
                                        handle: cid.clone(),
                                        avatar_url: extract_avatar(&row).map(|u| u.to_string()),
                                        followers: fans,
                                        profile_url: canonical_profile_url(
                                            Platform::YouTube,
                                            &cid,
                                            &cid,
                                        ),
                                    }];
                                }
                            }
                            Vec::new()
                        },
                    },
                )
                .await;
                return match res {
                    Err(GatewayError::NotFound { .. }) => Ok(vec![GatewayCandidate {
                        id: cid.clone(),
                        name: cid.clone(),
                        handle: cid.clone(),
                        avatar_url: None,
                        followers: None,
                        profile_url: canonical_profile_url(Platform::YouTube, &cid, &cid),
                    }]),
                    other => other,
                };
            }
            if let Some(channel_url) = youtube_handle_homepage_url(value) {
                return invoke_checked(
                    invoker,
                    CheckedInvokeSpec {
                        platform,
                        input: value,
                        path: "/api/v1/youtube/web_v2/get_channel_id",
                        method: EndpointMethod::Get,
                        query: vec![("channel_url".to_string(), channel_url)],
                        body: None,
                        is_homepage_resolve: true,
                        select: |payload: &Value| {
                            let found = parse_account_candidates(Platform::YouTube, payload);
                            if !found.is_empty() {
                                return found;
                            }
                            for row in rows_recursive(payload) {
                                if let Some(cid) = text(&row, &["channel_id", "channelId"]) {
                                    let title = text(&row, &["title", "name", "channel_name"])
                                        .unwrap_or_else(|| cid.clone());
                                    return vec![GatewayCandidate {
                                        id: cid.clone(),
                                        name: title,
                                        handle: cid.clone(),
                                        avatar_url: extract_avatar(&row).map(|u| u.to_string()),
                                        followers: None,
                                        profile_url: canonical_profile_url(
                                            Platform::YouTube,
                                            &cid,
                                            &cid,
                                        ),
                                    }];
                                }
                            }
                            Vec::new()
                        },
                    },
                )
                .await;
            }
            invoke_checked(
                invoker,
                CheckedInvokeSpec {
                    platform,
                    input: value,
                    path: "/api/v1/youtube/web_v2/search_channels",
                    method: EndpointMethod::Get,
                    query: vec![
                        ("keyword".to_string(), value.to_string()),
                        ("need_format".to_string(), "true".to_string()),
                    ],
                    body: None,
                    is_homepage_resolve: false,
                    select: |payload: &Value| {
                        backfill_candidate_profile_urls(
                            Platform::YouTube,
                            parse_account_candidates(Platform::YouTube, payload),
                        )
                    },
                },
            )
            .await
        }
        Platform::TikTok => find_tiktok(invoker, value).await,
        Platform::X | Platform::Instagram => Err(GatewayError::UnsupportedPlatform(platform)),
    }
}

async fn resolve_xhs_share_link(
    invoker: &dyn EndpointInvoker,
    url: &Url,
    input: &str,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    invoke_checked(
        invoker,
        CheckedInvokeSpec {
            platform: Platform::Xiaohongshu,
            input,
            path: "/api/v1/xiaohongshu/app_v2/get_user_info",
            method: EndpointMethod::Get,
            query: vec![("share_text".to_string(), url.to_string())],
            body: None,
            is_homepage_resolve: true,
            select: |payload: &Value| {
                let found = parse_account_candidates(Platform::Xiaohongshu, payload);
                if !found.is_empty() {
                    return found;
                }
                for row in rows_recursive(payload) {
                    if let Some(uid) = text(&row, &["user_id", "userid"]) {
                        let name = text(&row, &["nickname", "name"]).unwrap_or_else(|| uid.clone());
                        return vec![GatewayCandidate {
                            id: uid.clone(),
                            name,
                            handle: uid.clone(),
                            avatar_url: extract_avatar(&row).map(|u| u.to_string()),
                            followers: None,
                            profile_url: canonical_profile_url(Platform::Xiaohongshu, &uid, &uid),
                        }];
                    }
                }
                Vec::new()
            },
        },
    )
    .await
}

async fn find_douyin(
    invoker: &dyn EndpointInvoker,
    value: &str,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    if let Some(link) = douyin_link(value) {
        if let Some(candidate) = douyin_homepage_candidate(value) {
            return Ok(vec![candidate]);
        }
        let host_ok = link
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("v.douyin.com"));
        let segments: Vec<&str> = link
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        if !host_ok || segments.len() != 1 || !is_sec_id(segments[0]) {
            return Err(GatewayError::InvalidInput {
                detail: "没认出抖音账号主页。请从抖音账号主页复制分享文本或主页链接。".to_string(),
            });
        }
        let clean_url = format!("https://v.douyin.com/{}/", segments[0]);
        return invoke_checked(
            invoker,
            CheckedInvokeSpec {
                platform: Platform::Douyin,
                input: value,
                path: "/api/v1/douyin/web/get_sec_user_id",
                method: EndpointMethod::Get,
                query: vec![("url".to_string(), clean_url)],
                body: None,
                is_homepage_resolve: true,
                select: |payload: &Value| {
                    let candidates = parse_account_candidates(Platform::Douyin, payload);
                    if !candidates.is_empty() {
                        return candidates;
                    }
                    let mut ids = Vec::new();
                    if let Some(s) = payload.as_str() {
                        ids.push(s.to_string());
                    } else {
                        for r in rows_recursive(payload) {
                            if let Some(id) = text(&r, &["sec_uid", "sec_user_id"]) {
                                ids.push(id);
                            }
                        }
                    }
                    if let Some(id) = ids.into_iter().find(|i| is_sec_id(i)) {
                        vec![GatewayCandidate {
                            id: id.clone(),
                            name: id.clone(),
                            handle: id,
                            avatar_url: None,
                            followers: None,
                            profile_url: None,
                        }]
                    } else {
                        Vec::new()
                    }
                },
            },
        )
        .await;
    }

    if value.contains("://") {
        return Err(GatewayError::InvalidInput {
            detail: "没认出抖音账号主页。请从抖音账号主页复制分享文本或主页链接。".to_string(),
        });
    }

    let unique_id = value.strip_prefix('@').unwrap_or(value);
    static DY_UNIQUE_RE: OnceLock<Regex> = OnceLock::new();
    let dy_unique_re = DY_UNIQUE_RE
        .get_or_init(|| Regex::new(r"^[A-Za-z0-9_.]*[A-Za-z0-9][A-Za-z0-9_.]*$").unwrap());
    let is_unique_id = dy_unique_re.is_match(unique_id);

    if is_unique_id {
        match invoke_checked(
            invoker,
            CheckedInvokeSpec {
                platform: Platform::Douyin,
                input: value,
                path: "/api/v1/douyin/web/handler_user_profile_v2",
                method: EndpointMethod::Get,
                query: vec![("unique_id".to_string(), unique_id.to_string())],
                body: None,
                is_homepage_resolve: false,
                select: |payload: &Value| {
                    backfill_candidate_profile_urls(
                        Platform::Douyin,
                        parse_account_candidates(Platform::Douyin, payload)
                            .into_iter()
                            .filter(|c| c.handle == c.id || c.handle.eq_ignore_ascii_case(unique_id))
                            .take(1)
                            .collect(),
                    )
                },
            },
        )
        .await
        {
            Ok(res) => return Ok(res),
            Err(e) if e.is_ambiguous_charge() => return Err(e),
            Err(GatewayError::NotFound { .. })
            | Err(GatewayError::HttpStatus { .. })
            | Err(GatewayError::UpstreamHttpError { .. }) => {}
            Err(e) => return Err(e),
        }
    }

    let keyword = if is_unique_id { unique_id } else { value };
    match invoke_checked(
        invoker,
        CheckedInvokeSpec {
            platform: Platform::Douyin,
            input: value,
            path: "/api/v1/douyin/search/fetch_user_search_v2",
            method: EndpointMethod::Post,
            query: Vec::new(),
            body: Some(json!({ "keyword": keyword, "cursor": 0 })),
            is_homepage_resolve: false,
            select: |payload: &Value| {
                backfill_candidate_profile_urls(
                    Platform::Douyin,
                    ranked_exact_first(parse_account_candidates(Platform::Douyin, payload), keyword),
                )
            },
        },
    )
    .await
    {
        Ok(res) => Ok(res),
        Err(e) if e.is_ambiguous_charge() => Err(e),
        Err(GatewayError::QuotaExhausted { gateway, detail }) => {
            Err(GatewayError::QuotaExhausted { gateway, detail })
        }
        Err(GatewayError::NotConfigured(src)) => Err(GatewayError::NotConfigured(src)),
        Err(GatewayError::NotFound { .. }) => {
            invoke_checked(
                invoker,
                CheckedInvokeSpec {
                    platform: Platform::Douyin,
                    input: value,
                    path: "/api/v1/douyin/search/fetch_user_search",
                    method: EndpointMethod::Post,
                    query: Vec::new(),
                    body: Some(json!({
                        "keyword": keyword,
                        "cursor": 0,
                        "search_id": "",
                        "douyin_user_fans": "",
                        "douyin_user_type": ""
                    })),
                    is_homepage_resolve: false,
                    select: |payload: &Value| {
                        backfill_candidate_profile_urls(
                            Platform::Douyin,
                            ranked_exact_first(
                                parse_account_candidates(Platform::Douyin, payload),
                                keyword,
                            ),
                        )
                    },
                },
            )
            .await
        }
        Err(_) => {
            invoke_checked(
                invoker,
                CheckedInvokeSpec {
                    platform: Platform::Douyin,
                    input: value,
                    path: "/api/v1/douyin/search/fetch_user_search",
                    method: EndpointMethod::Post,
                    query: Vec::new(),
                    body: Some(json!({
                        "keyword": keyword,
                        "cursor": 0,
                        "search_id": "",
                        "douyin_user_fans": "",
                        "douyin_user_type": ""
                    })),
                    is_homepage_resolve: false,
                    select: |payload: &Value| {
                        backfill_candidate_profile_urls(
                            Platform::Douyin,
                            ranked_exact_first(
                                parse_account_candidates(Platform::Douyin, payload),
                                keyword,
                            ),
                        )
                    },
                },
            )
            .await
        }
    }
}

async fn find_wechat(
    invoker: &dyn EndpointInvoker,
    value: &str,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    if is_wechat_finder_username(value) {
        return invoke_checked(
            invoker,
            CheckedInvokeSpec {
                platform: Platform::WeChatChannels,
                input: value,
                path: "/api/v1/wechat_channels/v2/fetch_user_profile",
                method: EndpointMethod::Post,
                query: Vec::new(),
                body: Some(json!({ "username": value, "raw": false })),
                is_homepage_resolve: false,
                select: |payload: &Value| {
                    let found = parse_account_candidates(Platform::WeChatChannels, payload);
                    if !found.is_empty() {
                        return found;
                    }
                    let empty_map = serde_json::Map::new();
                    let row = payload.as_object().unwrap_or(&empty_map);
                    let name = text(row, &["nickname", "nickName", "name"])
                        .unwrap_or_else(|| value.to_string());
                    let fans = parse_followers(Platform::WeChatChannels, payload).ok();
                    vec![GatewayCandidate {
                        id: value.to_string(),
                        name,
                        handle: value.to_string(),
                        avatar_url: extract_avatar(row).map(|u| u.to_string()),
                        followers: fans,
                        profile_url: None,
                    }]
                },
            },
        )
        .await;
    }

    if let Ok(link) = detect_share_link(value) {
        if link.platform == Platform::WeChatChannels {
            return reverse_lookup_candidate(invoker, &link).await;
        }
    }

    if let Some(channel_id) = wechat_channel_id(value) {
        return invoke_checked(
            invoker,
            CheckedInvokeSpec {
                platform: Platform::WeChatChannels,
                input: value,
                path: "/api/v1/wechat_channels/v2/fetch_channel_id_to_username",
                method: EndpointMethod::Post,
                query: Vec::new(),
                body: Some(json!({ "channel_id": channel_id, "raw": false })),
                is_homepage_resolve: true,
                select: |payload: &Value| {
                    let found = parse_account_candidates(Platform::WeChatChannels, payload);
                    if !found.is_empty() {
                        return found;
                    }
                    for row in rows_recursive(payload) {
                        if let Some(username) = text(&row, &["username", "userName"]) {
                            if is_wechat_finder_username(&username) {
                                let name = text(&row, &["nickname", "nickName", "name"])
                                    .unwrap_or_else(|| username.clone());
                                return vec![GatewayCandidate {
                                    id: username.clone(),
                                    name,
                                    handle: username,
                                    avatar_url: extract_avatar(&row).map(|u| u.to_string()),
                                    followers: None,
                                    profile_url: None,
                                }];
                            }
                        }
                    }
                    Vec::new()
                },
            },
        )
        .await;
    }

    if value.contains("://") {
        return Err(GatewayError::InvalidInput {
            detail: "没认出视频号链接。请粘贴微信视频号分享链接（https://weixin.qq.com/sph/...）或昵称。"
                .to_string(),
        });
    }

    invoke_checked(
        invoker,
        CheckedInvokeSpec {
            platform: Platform::WeChatChannels,
            input: value,
            path: "/api/v1/wechat_search/v2/fetch_search",
            method: EndpointMethod::Post,
            query: Vec::new(),
            body: Some(json!({ "keyword": value, "business_type": "account", "raw": false })),
            is_homepage_resolve: false,
            select: |payload: &Value| {
                ranked_exact_first(
                    parse_account_candidates(Platform::WeChatChannels, payload),
                    value,
                )
            },
        },
    )
    .await
}

async fn find_tiktok(
    invoker: &dyn EndpointInvoker,
    value: &str,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    if let Ok(link) = detect_share_link(value) {
        if link.platform == Platform::TikTok {
            return match reverse_lookup_candidate(invoker, &link).await {
                Ok(res) => Ok(res),
                Err(GatewayError::Message(msg)) if msg.contains("未返回可读") => {
                    let host = link
                        .url
                        .host_str()
                        .map(str::to_ascii_lowercase)
                        .unwrap_or_default();
                    let is_short = host == "vm.tiktok.com"
                        || host == "vt.tiktok.com"
                        || link.url.path().to_ascii_lowercase().starts_with("/t/");
                    if is_short {
                        Err(GatewayError::Message(
                            "未能从该短链读取视频或作者；若这是主页短链，请改用 @handle 或完整主页链接（tiktok.com/@...）。"
                                .to_string(),
                        ))
                    } else {
                        Err(GatewayError::Message(msg))
                    }
                }
                Err(e) => Err(e),
            };
        }
    }

    if let Some(handle) = tiktok_homepage_handle(value) {
        return fetch_tiktok_profile_candidate(
            invoker,
            value,
            vec![("uniqueId".to_string(), handle.clone())],
            Some(&handle),
        )
        .await;
    }

    if value.starts_with("MS4") && is_sec_id(value) {
        return fetch_tiktok_profile_candidate(
            invoker,
            value,
            vec![("secUid".to_string(), value.to_string())],
            None,
        )
        .await;
    }

    if value.contains("://") {
        return Err(GatewayError::InvalidInput {
            detail: "没认出 TikTok 链接。请粘贴 tiktok.com/@... 主页链接、vm.tiktok.com / vt.tiktok.com 视频链接，或直接输入 @handle / 昵称。"
                .to_string(),
        });
    }

    let trimmed_handle = value.strip_prefix('@').unwrap_or(value);
    let is_handle = is_tiktok_handle(trimmed_handle);
    if is_handle {
        match fetch_tiktok_profile_candidate(
            invoker,
            value,
            vec![("uniqueId".to_string(), trimmed_handle.to_string())],
            Some(trimmed_handle),
        )
        .await
        {
            Ok(found) if !found.is_empty() => return Ok(found),
            Err(e) if e.is_ambiguous_charge() => return Err(e),
            Err(GatewayError::NotFound { .. })
            | Err(GatewayError::HttpStatus { .. })
            | Err(GatewayError::UpstreamHttpError { .. }) => {}
            Err(e) => return Err(e),
            Ok(_) => {}
        }
    }

    let keyword = if is_handle { trimmed_handle } else { value };
    invoke_checked(
        invoker,
        CheckedInvokeSpec {
            platform: Platform::TikTok,
            input: value,
            path: "/api/v1/tiktok/app/v3/fetch_user_search_result",
            method: EndpointMethod::Get,
            query: vec![
                ("keyword".to_string(), keyword.to_string()),
                ("offset".to_string(), "0".to_string()),
                ("count".to_string(), "20".to_string()),
            ],
            body: None,
            is_homepage_resolve: false,
            select: |payload: &Value| {
                let mapped = parse_account_candidates(Platform::TikTok, payload)
                    .into_iter()
                    .map(|mut c| {
                        if c.profile_url.is_none() {
                            c.profile_url =
                                canonical_profile_url(Platform::TikTok, &c.id, &c.handle);
                        }
                        c
                    })
                    .collect();
                ranked_exact_first(mapped, keyword)
            },
        },
    )
    .await
}

async fn fetch_tiktok_profile_candidate(
    invoker: &dyn EndpointInvoker,
    input: &str,
    query: Vec<(String, String)>,
    fallback_handle: Option<&str>,
) -> Result<Vec<GatewayCandidate>, GatewayError> {
    invoke_checked(
        invoker,
        CheckedInvokeSpec {
            platform: Platform::TikTok,
            input,
            path: "/api/v1/tiktok/web/fetch_user_profile",
            method: EndpointMethod::Get,
            query,
            body: None,
            is_homepage_resolve: false,
            select: |payload: &Value| {
                let found: Vec<GatewayCandidate> =
                    parse_account_candidates(Platform::TikTok, payload)
                        .into_iter()
                        .map(|mut c| {
                            if c.profile_url.is_none() {
                                c.profile_url =
                                    canonical_profile_url(Platform::TikTok, &c.id, &c.handle);
                            }
                            c
                        })
                        .take(1)
                        .collect();
                if !found.is_empty() {
                    return found;
                }
                for row in rows_recursive(payload) {
                    if let Some(sec_uid) = text(&row, &["secUid", "sec_uid", "sec_user_id"]) {
                        if !sec_uid.is_empty() {
                            let handle = text(&row, &["uniqueId", "unique_id"])
                                .or_else(|| fallback_handle.map(str::to_string))
                                .unwrap_or_else(|| sec_uid.clone());
                            let name =
                                text(&row, &["nickname", "name"]).unwrap_or_else(|| handle.clone());
                            let row_val = Value::Object(row.clone());
                            let fans = parse_followers(Platform::TikTok, payload)
                                .ok()
                                .or_else(|| parse_followers(Platform::TikTok, &row_val).ok());
                            return vec![GatewayCandidate {
                                id: sec_uid.clone(),
                                name,
                                handle: handle.clone(),
                                avatar_url: extract_avatar(&row).map(|u| u.to_string()),
                                followers: fans,
                                profile_url: canonical_profile_url(
                                    Platform::TikTok,
                                    &sec_uid,
                                    &handle,
                                ),
                            }];
                        }
                    }
                }
                Vec::new()
            },
        },
    )
    .await
}

pub async fn fetch_profile_via_invoker(
    invoker: &dyn EndpointInvoker,
    platform: Platform,
    account_id: &str,
    include_avatar_backfill: bool,
) -> Result<GatewayProfile, GatewayError> {
    if !platform.is_api_supported() {
        return Err(GatewayError::UnsupportedPlatform(platform));
    }
    let clean_id = account_id.trim();
    if clean_id.is_empty() {
        return Err(GatewayError::InvalidInput {
            detail: "账号 ID 不能为空。".to_string(),
        });
    }

    let (path, method, query, body) = match platform {
        Platform::Bilibili => (
            "/api/v1/bilibili/web/fetch_user_relation_stat",
            EndpointMethod::Get,
            vec![("uid".to_string(), clean_id.to_string())],
            None,
        ),
        Platform::Xiaohongshu => (
            "/api/v1/xiaohongshu/app_v2/get_user_info",
            EndpointMethod::Get,
            vec![("user_id".to_string(), clean_id.to_string())],
            None,
        ),
        Platform::Douyin => (
            "/api/v1/douyin/web/handler_user_profile",
            EndpointMethod::Get,
            vec![("sec_user_id".to_string(), clean_id.to_string())],
            None,
        ),
        Platform::WeChatChannels => (
            "/api/v1/wechat_channels/v2/fetch_user_profile",
            EndpointMethod::Post,
            Vec::new(),
            Some(json!({ "username": clean_id, "raw": false })),
        ),
        Platform::YouTube => (
            "/api/v1/youtube/web_v2/get_channel_description",
            EndpointMethod::Get,
            vec![
                ("channel_id".to_string(), clean_id.to_string()),
                ("need_format".to_string(), "true".to_string()),
            ],
            None,
        ),
        Platform::TikTok => {
            let q = if clean_id.starts_with("MS4") {
                vec![("secUid".to_string(), clean_id.to_string())]
            } else {
                let handle = clean_id.strip_prefix('@').unwrap_or(clean_id);
                vec![("uniqueId".to_string(), handle.to_string())]
            };
            (
                "/api/v1/tiktok/web/fetch_user_profile",
                EndpointMethod::Get,
                q,
                None,
            )
        }
        Platform::X | Platform::Instagram => {
            return Err(GatewayError::UnsupportedPlatform(platform));
        }
    };

    let payload = invoke_data_payload(
        invoker,
        path,
        method,
        query,
        body,
        TIMEOUT_FOLLOWER_REQUEST,
        Some(platform),
    )
    .await?;

    let (followers, followers_hidden) = match parse_followers(platform, &payload) {
        Ok(count) => (Some(count), false),
        Err(GatewayError::WeChatFollowersHidden) => (None, true),
        Err(err) => return Err(err),
    };

    let candidates = parse_account_candidates(platform, &payload);
    let matched = candidates
        .iter()
        .find(|c| c.id == clean_id)
        .or_else(|| candidates.first());
    let mut name = matched.map(|c| c.name.clone());
    let handle = matched.map(|c| c.handle.clone());
    let mut avatar_url = matched
        .and_then(|c| c.avatar_url.clone())
        .or_else(|| {
            payload
                .as_object()
                .and_then(extract_avatar)
                .map(|u| u.to_string())
        })
        .or_else(|| {
            rows_recursive(&payload)
                .iter()
                .find_map(extract_avatar)
                .map(|u| u.to_string())
        });

    if platform == Platform::Bilibili && include_avatar_backfill && avatar_url.is_none() {
        if let Ok(card) = invoke_data_payload(
            invoker,
            "/api/v1/bilibili/web/fetch_user_profile",
            EndpointMethod::Get,
            vec![("uid".to_string(), clean_id.to_string())],
            None,
            TIMEOUT_FOLLOWER_REQUEST,
            Some(Platform::Bilibili),
        )
        .await
        {
            let card_rows = rows_recursive(&card);
            if name.is_none() {
                name = card_rows.iter().find_map(|r| text(r, &["name", "uname"]));
            }
            avatar_url = card_rows
                .iter()
                .find_map(extract_avatar)
                .map(|u| u.to_string());
        }
    }

    Ok(GatewayProfile {
        account_id: clean_id.to_string(),
        name,
        handle,
        avatar_url,
        followers,
        followers_hidden,
        source: invoker.gateway_source(),
    })
}

pub type EnvelopeFields = (
    Option<i64>,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<Value>,
);

/// 从网关错误信封里取 `request_id`（TikHub 放在 `detail.request_id`，也有平铺在顶层的）。
pub fn extract_request_id(envelope: &Value) -> Option<String> {
    fn walk(value: &Value, depth: usize) -> Option<String> {
        if depth > 4 {
            return None;
        }
        let object = value.as_object()?;
        for key in ["request_id", "requestId"] {
            if let Some(id) = object
                .get(key)
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|id| !id.is_empty())
            {
                return Some(id.to_string());
            }
        }
        for key in ["detail", "error"] {
            if let Some(found) = object.get(key).and_then(|v| walk(v, depth + 1)) {
                return Some(found);
            }
        }
        None
    }
    walk(envelope, 0)
}

pub fn extract_envelope_fields(envelope: &Value, is_homepage_resolve: bool) -> EnvelopeFields {
    let Some(obj) = envelope.as_object() else {
        return (None, None, None, None, None, None);
    };
    let detail = obj
        .get("detail")
        .or_else(|| obj.get("error"))
        .and_then(|v| v.as_object());
    let envelope_code =
        non_bool_i64(obj.get("code")).or_else(|| detail.and_then(|d| non_bool_i64(d.get("code"))));
    let payload = obj.get("data").cloned();
    let upstream_obj = payload.as_ref().and_then(|v| v.as_object());
    let upstream_code = upstream_obj.and_then(|u| {
        non_bool_i64(u.get("status_code"))
            .or_else(|| non_bool_i64(u.get("statusCode")))
            .or_else(|| non_bool_i64(u.get("code")))
            .or_else(|| {
                u.get("baseResponse")
                    .and_then(|b| b.as_object())
                    .and_then(|b| non_bool_i64(b.get("ret")))
            })
    });
    let msg_keys = [
        "message_zh",
        "message",
        "status_msg",
        "statusMsg",
        "status_message",
        "detail",
    ];
    let outer_message = text(obj, &msg_keys).or_else(|| detail.and_then(|d| text(d, &msg_keys)));
    let inner_message = upstream_obj.and_then(|u| text(u, &msg_keys));
    let request_id = extract_request_id(envelope);
    let _ = is_homepage_resolve;
    (
        envelope_code,
        upstream_code,
        outer_message,
        inner_message,
        request_id,
        payload,
    )
}
