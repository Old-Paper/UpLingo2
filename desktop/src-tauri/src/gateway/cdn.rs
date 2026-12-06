use super::Platform;
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

pub const TIKTOK_CDN_DOMAINS: [&str; 16] = [
    "tiktokcdn.com",
    "tiktokcdn-us.com",
    "tiktokcdn-eu.com",
    "tiktokcdn-in.com",
    "tiktokcdn-sg.com",
    "tiktokcdn-ap.com",
    "tiktokv.com",
    "tiktokv.eu",
    "tiktokv.us",
    "tiktok.com",
    "musical.ly",
    "muscdn.com",
    "ibytedtos.com",
    "ibyteimg.com",
    "byteoversea.com",
    "ttwstatic.com",
];

pub const OTHER_CDN_DOMAINS: [&str; 15] = [
    "hdslb.com",
    "ytimg.com",
    "ggpht.com",
    "googleusercontent.com",
    "douyinpic.com",
    "douyincdn.com",
    "byteimg.com",
    "xhscdn.com",
    "xhscdn.net",
    "xiaohongshu.com",
    "rednotecdn.com",
    "qpic.cn",
    "qlogo.cn",
    "finder.video.qq.com",
    "tc.qq.com",
];

pub const ALLOWED_IMAGE_CDN_DOMAINS: [&str; 31] = [
    // Other platforms (15)
    "hdslb.com",
    "ytimg.com",
    "ggpht.com",
    "googleusercontent.com",
    "douyinpic.com",
    "douyincdn.com",
    "byteimg.com",
    "xhscdn.com",
    "xhscdn.net",
    "xiaohongshu.com",
    "rednotecdn.com",
    "qpic.cn",
    "qlogo.cn",
    "finder.video.qq.com",
    "tc.qq.com",
    // TikTok (16)
    "tiktokcdn.com",
    "tiktokcdn-us.com",
    "tiktokcdn-eu.com",
    "tiktokcdn-in.com",
    "tiktokcdn-sg.com",
    "tiktokcdn-ap.com",
    "tiktokv.com",
    "tiktokv.eu",
    "tiktokv.us",
    "tiktok.com",
    "musical.ly",
    "muscdn.com",
    "ibytedtos.com",
    "ibyteimg.com",
    "byteoversea.com",
    "ttwstatic.com",
];

const MAX_REMOTE_URL_BYTES: usize = 8192;
const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn host_matches_domain(host: &str, domain: &str) -> bool {
    let clean = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if clean.is_empty() {
        return false;
    }
    clean == domain || clean.ends_with(&format!(".{domain}"))
}

/// Case-insensitive ASCII prefix strip that never splits a UTF-8 character.
/// `str::get(..prefix.len())` returns `None` instead of panicking when the byte
/// index falls inside a multi-byte character.
fn strip_ascii_prefix_ci<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    let head = value.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        value.get(prefix.len()..)
    } else {
        None
    }
}

pub fn is_allowed_cdn_host(host: &str) -> bool {
    ALLOWED_IMAGE_CDN_DOMAINS
        .iter()
        .any(|domain| host_matches_domain(host, domain))
}

/// Upgrades `http://` and protocol-relative `//` URLs to `https://`, validates port is empty or 443,
/// rejects userinfo, rejects whitespace, and enforces `<= 8192` UTF-8 bytes.
pub fn https_upgrade_url(raw: &str) -> Option<Url> {
    if raw.is_empty() || raw.len() > MAX_REMOTE_URL_BYTES || raw.chars().any(char::is_whitespace) {
        return None;
    }
    let secured = if raw.starts_with("//") {
        format!("https:{raw}")
    } else if let Some(rest) = strip_ascii_prefix_ci(raw, "http://") {
        // `raw[..7]` would panic when byte 7 lands inside a multi-byte character
        // (e.g. `"http:中"`), and this input comes straight from upstream JSON.
        format!("https://{rest}")
    } else {
        raw.to_string()
    };
    if secured.len() > MAX_REMOTE_URL_BYTES {
        return None;
    }
    let parsed = Url::parse(&secured).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    // `Url::port()` is `None` when omitted or matching the scheme default (443 for https).
    if let Some(port) = parsed.port() {
        if port != 443 {
            return None;
        }
    }
    let host = parsed.host_str()?;
    if host.is_empty() {
        return None;
    }
    Some(parsed)
}

pub fn normalize_remote_media_url(raw: &str) -> Option<Url> {
    let parsed = https_upgrade_url(raw)?;
    let host = parsed.host_str()?;
    if is_allowed_cdn_host(host) {
        Some(parsed)
    } else {
        None
    }
}

pub fn referer_for_cdn_host(host: &str) -> Option<&'static str> {
    if host_matches_domain(host, "tc.qq.com") || host_matches_domain(host, "finder.video.qq.com") {
        return Some("https://channels.weixin.qq.com/");
    }
    if TIKTOK_CDN_DOMAINS[..9]
        .iter()
        .chain(["ibyteimg.com", "byteoversea.com"].iter())
        .any(|d| host_matches_domain(host, d))
    {
        return Some("https://www.tiktok.com/");
    }
    if host_matches_domain(host, "hdslb.com") {
        return Some("https://www.bilibili.com/");
    }
    if [
        "xhscdn.com",
        "xhscdn.net",
        "xiaohongshu.com",
        "rednotecdn.com",
    ]
    .iter()
    .any(|d| host_matches_domain(host, d))
    {
        return Some("https://www.xiaohongshu.com/");
    }
    if host_matches_domain(host, "douyinpic.com") || host_matches_domain(host, "douyincdn.com") {
        return Some("https://www.douyin.com/");
    }
    None
}

pub fn stream_request_headers(platform: Platform) -> Vec<(&'static str, &'static str)> {
    let referer = match platform {
        Platform::Bilibili => Some("https://www.bilibili.com/"),
        Platform::Xiaohongshu => Some("https://www.xiaohongshu.com/"),
        Platform::Douyin => Some("https://www.douyin.com/"),
        Platform::WeChatChannels => Some("https://channels.weixin.qq.com/"),
        Platform::YouTube => Some("https://www.youtube.com/"),
        Platform::TikTok => Some("https://www.tiktok.com/"),
        Platform::X => Some("https://x.com/"),
        Platform::Instagram => Some("https://www.instagram.com/"),
    };
    let mut headers = vec![("User-Agent", BROWSER_USER_AGENT)];
    if let Some(r) = referer {
        headers.push(("Referer", r));
    }
    headers
}

pub(crate) fn path_extension_lower(url: &Url) -> String {
    let path = url.path();
    let last_seg = path.rsplit('/').next().unwrap_or("");
    match last_seg.rsplit_once('.') {
        Some((_, ext)) => ext.to_ascii_lowercase(),
        None => String::new(),
    }
}

pub fn is_likely_wechat_video_stream_url(url: &Url) -> bool {
    let ext = path_extension_lower(url);
    if matches!(
        ext.as_str(),
        "mp4" | "m3u8" | "mov" | "flv" | "webm" | "avi" | "mkv"
    ) {
        return true;
    }
    let lower = url.as_str().to_ascii_lowercase();
    if lower.contains(".mp4") || lower.contains(".m3u8") {
        return true;
    }
    if let Some(host) = url.host_str().map(str::to_ascii_lowercase) {
        if (host == "finder.video.qq.com"
            || host == "wxapp.tc.qq.com"
            || host.ends_with(".tc.qq.com"))
            && !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif")
        {
            return true;
        }
    }
    false
}

/// Appends WeChat token query parameter (`token=...`) idempotently without colliding with other
/// query params or corrupting `#fragment` suffixes.
pub fn append_wechat_token(base: &str, token: Option<&str>) -> String {
    let Some(raw_token) = token.map(str::trim).filter(|s| !s.is_empty()) else {
        return base.to_string();
    };
    let (without_frag, frag) = match base.find('#') {
        Some(idx) => (&base[..idx], Some(&base[idx..])),
        None => (base, None),
    };
    let cleaned_token = raw_token.trim_start_matches(['&', '?']);
    if cleaned_token.is_empty() {
        return base.to_string();
    }
    if let Ok(parsed) = Url::parse(base) {
        if parsed.query_pairs().any(|(k, _)| {
            k.eq_ignore_ascii_case("token")
                || cleaned_token
                    .split_once('=')
                    .is_some_and(|(tk, _)| !tk.is_empty() && k.eq_ignore_ascii_case(tk))
        }) {
            return base.to_string();
        }
    } else {
        let lower = without_frag.to_ascii_lowercase();
        let key = cleaned_token
            .split_once('=')
            .map(|(tk, _)| tk.to_ascii_lowercase())
            .filter(|tk| !tk.is_empty())
            .unwrap_or_else(|| "token".to_string());
        if lower.contains(&format!("?{key}="))
            || lower.contains(&format!("&{key}="))
            || without_frag.contains(cleaned_token)
        {
            return base.to_string();
        }
    }
    if cleaned_token.contains('=') && without_frag.contains(cleaned_token) {
        return base.to_string();
    }

    let sep = if without_frag.contains('?') { "&" } else { "?" };
    let suffix = frag.unwrap_or("");
    if cleaned_token.contains('=') {
        format!("{without_frag}{sep}{cleaned_token}{suffix}")
    } else {
        format!("{without_frag}{sep}token={cleaned_token}{suffix}")
    }
}

pub fn extract_video_stream_urls(platform: Platform, root_data: &Value) -> Vec<Url> {
    let mut urls = Vec::new();
    match platform {
        Platform::Douyin | Platform::TikTok => {
            let item = root_data
                .get("aweme_detail")
                .or_else(|| root_data.get("aweme_info"))
                .or_else(|| root_data.get("item"))
                .or_else(|| root_data.get("aweme_details").and_then(|v| v.get(0)))
                .or_else(|| root_data.get("aweme_list").and_then(|v| v.get(0)))
                .or_else(|| root_data.get("item_list").and_then(|v| v.get(0)))
                .unwrap_or(root_data);
            if let Some(video) = item.get("video") {
                for key in ["play_addr", "play_addr_h264", "play_addr_bytevc1"] {
                    if let Some(list) = video
                        .get(key)
                        .and_then(|v| v.get("url_list"))
                        .and_then(|v| v.as_array())
                    {
                        for entry in list {
                            if let Some(s) =
                                entry.as_str().and_then(|s| https_upgrade_url(s.trim()))
                            {
                                urls.push(s);
                            }
                        }
                    }
                }
                if let Some(bit_rates) = video.get("bit_rate").and_then(|v| v.as_array()) {
                    for rate in bit_rates {
                        if let Some(list) = rate
                            .get("play_addr")
                            .and_then(|v| v.get("url_list"))
                            .and_then(|v| v.as_array())
                        {
                            for entry in list {
                                if let Some(s) =
                                    entry.as_str().and_then(|s| https_upgrade_url(s.trim()))
                                {
                                    urls.push(s);
                                }
                            }
                        }
                    }
                }
            }
        }
        Platform::Xiaohongshu => {
            let payload = root_data
                .get("data")
                .and_then(|d| {
                    if d.is_array() {
                        d.get(0)
                    } else if d.is_object() {
                        Some(d)
                    } else {
                        None
                    }
                })
                .unwrap_or(root_data);
            let item = payload
                .get("note_list")
                .and_then(|v| v.get(0))
                .or_else(|| payload.get("note"))
                .unwrap_or(payload);
            let video = item.get("video");
            if let Some(stream) = video
                .and_then(|v| v.get("media"))
                .and_then(|m| m.get("stream"))
            {
                for codec in ["h264", "h265"] {
                    if let Some(val) = stream.get(codec) {
                        let entries: Vec<&Value> = if let Some(arr) = val.as_array() {
                            arr.iter().collect()
                        } else if val.is_object() {
                            vec![val]
                        } else {
                            Vec::new()
                        };
                        for entry in entries {
                            if let Some(master) = entry
                                .get("master_url")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .and_then(https_upgrade_url)
                            {
                                urls.push(master);
                            }
                            if let Some(backups) =
                                entry.get("backup_urls").and_then(|v| v.as_array())
                            {
                                for b in backups {
                                    if let Some(u) =
                                        b.as_str().map(str::trim).and_then(https_upgrade_url)
                                    {
                                        urls.push(u);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for candidate in [
                video.and_then(|v| v.get("url")).and_then(|v| v.as_str()),
                item.get("video_info")
                    .and_then(|v| v.get("url"))
                    .and_then(|v| v.as_str()),
            ]
            .into_iter()
            .flatten()
            {
                if let Some(u) = https_upgrade_url(candidate.trim()) {
                    urls.push(u);
                }
            }
        }
        Platform::WeChatChannels => {
            let desc = root_data.get("objectDesc");
            for media in [root_data.get("media"), desc.and_then(|d| d.get("media"))]
                .into_iter()
                .flatten()
            {
                let rows: Vec<&Value> = if let Some(arr) = media.as_array() {
                    arr.iter().collect()
                } else if media.is_object() {
                    vec![media]
                } else {
                    Vec::new()
                };
                for row in rows {
                    for key in ["full_url", "video_url", "url"] {
                        let Some(raw) = row
                            .get(key)
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        let Some(url) = https_upgrade_url(raw) else {
                            continue;
                        };
                        let ext = path_extension_lower(&url);
                        if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif") {
                            continue;
                        }
                        urls.push(url);
                    }
                }
            }
        }
        Platform::Bilibili | Platform::YouTube | Platform::X | Platform::Instagram => {}
    }

    let mut seen = HashSet::new();
    urls.into_iter()
        .filter(|u| seen.insert(u.as_str().to_string()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_upgrade_url_never_panics_on_multibyte_boundary() {
        // `"http:"` is 5 bytes, so byte index 7 lands inside the 3-byte `中`.
        // The old `raw[..7]` sliced a non-char boundary and aborted the process;
        // upstream JSON controls this string, so a malformed CDN URL must only
        // yield `None`.
        assert!(https_upgrade_url("http:中").is_none());
        assert!(https_upgrade_url("http:中文").is_none());
        assert!(https_upgrade_url("ht中p://example.com/a.jpg").is_none());
        assert!(https_upgrade_url("中中中中中中中中").is_none());
        assert!(https_upgrade_url("http:/").is_none());
    }

    #[test]
    fn https_upgrade_url_still_upgrades_plain_http_and_protocol_relative() {
        let upgraded = https_upgrade_url("http://hdslb.com/a.jpg").expect("http must upgrade");
        assert_eq!(upgraded.scheme(), "https");
        assert_eq!(upgraded.as_str(), "https://hdslb.com/a.jpg");

        let upper = https_upgrade_url("HTTP://hdslb.com/a.jpg").expect("case-insensitive prefix");
        assert_eq!(upper.as_str(), "https://hdslb.com/a.jpg");

        let relative = https_upgrade_url("//hdslb.com/a.jpg").expect("protocol-relative");
        assert_eq!(relative.as_str(), "https://hdslb.com/a.jpg");

        // Already https, but non-default port and userinfo stay rejected.
        assert!(https_upgrade_url("https://hdslb.com:8443/a.jpg").is_none());
        assert!(https_upgrade_url("https://user:pass@hdslb.com/a.jpg").is_none());
    }

    #[test]
    fn strip_ascii_prefix_ci_is_byte_index_safe() {
        assert_eq!(strip_ascii_prefix_ci("http://x", "http://"), Some("x"));
        assert_eq!(strip_ascii_prefix_ci("HtTp://x", "http://"), Some("x"));
        assert_eq!(strip_ascii_prefix_ci("http:中", "http://"), None);
        assert_eq!(strip_ascii_prefix_ci("中", "http://"), None);
        assert_eq!(strip_ascii_prefix_ci("https://x", "http://"), None);
    }
}
