use super::cdn::{
    append_wechat_token, extract_video_stream_urls, is_likely_wechat_video_stream_url,
    normalize_remote_media_url, path_extension_lower,
};
use super::{
    GatewayCandidate, GatewayError, GatewaySource, GatewayWork, GatewayWorkDetail, Platform,
    WorkDetailMetrics, WorksCursor,
};
use crate::state::MetricCeiling;
use chrono::{DateTime, Duration, Local, NaiveDate, NaiveDateTime, TimeZone, Utc};
use regex::Regex;
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::sync::OnceLock;
use url::Url;

/// Parses raw JSON while quoting unquoted integer literals with >= 16 digits (above JS safe integer
/// precision) as strings so 64-bit IDs (`docID`, `feedNonceId`, `aweme_id`, etc.) never lose
/// precision through `f64` even when exceeding `u64::MAX`, without enabling `arbitrary_precision`.
pub fn preserve_large_json_integers(raw: &str) -> Result<Value, serde_json::Error> {
    let rewritten = quote_large_json_integers(raw);
    serde_json::from_str(&rewritten)
}

fn quote_large_json_integers(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0;

    while i < len {
        let b = bytes[i];
        if b == b'"' {
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    if i + 1 < len {
                        i += 2;
                    } else {
                        i += 1;
                    }
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push_str(&raw[start..i]);
            continue;
        }

        // Check for unquoted numeric token starting with optional '-' and ASCII digit.
        let prev_is_ident = i > 0 && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
        if !prev_is_ident
            && (b.is_ascii_digit() || (b == b'-' && i + 1 < len && bytes[i + 1].is_ascii_digit()))
        {
            let start = i;
            if bytes[i] == b'-' {
                i += 1;
            }
            let digit_start = i;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let digit_count = i - digit_start;
            let is_float_or_exp = i < len && matches!(bytes[i], b'.' | b'e' | b'E');
            if is_float_or_exp {
                while i < len
                    && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'.' | b'+' | b'-'))
                {
                    i += 1;
                }
                out.push_str(&raw[start..i]);
            } else if digit_count >= 16 {
                out.push('"');
                out.push_str(&raw[start..i]);
                out.push('"');
            } else {
                out.push_str(&raw[start..i]);
            }
            continue;
        }

        // Copy UTF-8 character boundary safely.
        let ch = raw[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

pub fn json_id_string(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else {
                Some(n.to_string())
            }
        }
        _ => None,
    }
}

pub fn non_bool_i64(value: Option<&Value>) -> Option<i64> {
    let val = value?;
    match val {
        Value::Bool(_) | Value::Null => None,
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()))
            .or_else(|| {
                n.as_f64()
                    .filter(|&f| {
                        f.is_finite()
                            && f.fract() == 0.0
                            && f >= (i64::MIN as f64)
                            && f < 9_223_372_036_854_775_808.0_f64
                    })
                    .map(|f| f as i64)
            }),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

pub fn non_bool_f64(value: Option<&Value>) -> Option<f64> {
    let val = value?;
    match val {
        Value::Bool(_) | Value::Null => None,
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}

pub fn text(row: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        let Some(val) = row.get(*key) else {
            continue;
        };
        match val {
            Value::String(s) if !s.is_empty() => return Some(s.clone()),
            Value::Number(n) => return Some(n.to_string()),
            _ => {}
        }
    }
    None
}

pub fn text_val(val: Option<&Value>) -> Option<String> {
    match val? {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n
            .as_i64()
            .map(|i| i != 0)
            .or_else(|| n.as_u64().map(|u| u != 0))
            .or_else(|| n.as_f64().map(|f| f != 0.0))
            .unwrap_or(false),
        Some(Value::String(s)) => {
            matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
        }
        _ => false,
    }
}

pub fn strip_markup(raw: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    re.replace_all(raw, "").trim().to_string()
}

pub fn embedded_json(value: Option<&Value>) -> Option<Value> {
    let s = value?.as_str()?.trim();
    if s.len() > 1 && (s.starts_with('{') || s.starts_with('[')) {
        preserve_large_json_integers(s).ok()
    } else {
        None
    }
}

pub fn rows_recursive(value: &Value) -> Vec<Map<String, Value>> {
    fn walk(val: &Value, out: &mut Vec<Map<String, Value>>, depth: usize) {
        if depth > 24 {
            return;
        }
        match val {
            Value::Array(arr) => {
                for item in arr {
                    walk(item, out, depth + 1);
                }
            }
            Value::Object(map) => {
                out.push(map.clone());
                for v in map.values() {
                    walk(v, out, depth + 1);
                }
                if let Some(embedded) = embedded_json(map.get("raw_data")) {
                    walk(&embedded, out, depth + 1);
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(value, &mut out, 0);
    out
}

pub fn is_wechat_finder_username(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.starts_with("v2_") && trimmed.ends_with("@finder") && trimmed.len() > 10
}

pub fn extract_avatar(row: &Map<String, Value>) -> Option<Url> {
    let keys = [
        "avatar",
        "upic",
        "face",
        "image",
        "avatar_url",
        "head_url",
        "headUrl",
        "imageb",
        "images",
        "avatar_hd",
        "avatar_thumb",
        "avatar_medium",
        "avatar_larger",
        "avatar_168x168",
        "avatar_300x300",
        "avatarLarger",
        "avatarMedium",
        "avatarThumb",
        "profile_image_url",
        "thumbnails",
    ];
    let mut candidates = Vec::new();
    for key in keys {
        let Some(val) = row.get(key) else {
            continue;
        };
        match val {
            Value::String(s) => candidates.push(s.trim().to_string()),
            Value::Array(arr) => {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        candidates.push(s.trim().to_string());
                    } else if let Some(obj) = item.as_object() {
                        if let Some(u) = text(obj, &["url", "url_default", "url_size_large"]) {
                            candidates.push(u.trim().to_string());
                        }
                    }
                }
            }
            Value::Object(obj) => {
                if let Some(list) = obj.get("url_list").and_then(|v| v.as_array()) {
                    for entry in list {
                        if let Some(s) = entry.as_str() {
                            candidates.push(s.trim().to_string());
                        }
                    }
                }
                if let Some(u) = text(obj, &["url"]) {
                    candidates.push(u.trim().to_string());
                }
            }
            _ => {}
        }
    }
    candidates
        .into_iter()
        .find_map(|s| normalize_remote_media_url(&s))
}

pub fn extract_author_avatar(payload: &Value) -> Option<Url> {
    for row in rows_recursive(payload) {
        for key in ["author", "user", "owner", "user_info", "contact"] {
            if let Some(author) = row.get(key).and_then(|v| v.as_object()) {
                if let Some(url) = extract_avatar(author) {
                    return Some(url);
                }
            }
        }
    }
    None
}

pub fn extract_author_name(payload: &Value) -> Option<String> {
    for row in rows_recursive(payload) {
        for key in ["author", "user", "owner", "user_info", "contact"] {
            if let Some(author) = row.get(key).and_then(|v| v.as_object()) {
                if let Some(name) =
                    text(author, &["nickname", "nickName", "uname", "name", "title"])
                        .map(|s| strip_markup(&s))
                        .filter(|s| !s.is_empty())
                {
                    return Some(name);
                }
            }
        }
    }
    None
}

fn image_from_work_value(val: Option<&Value>, reject_wechat_stream: bool) -> Option<Url> {
    let val = val?;
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            let url = normalize_remote_media_url(trimmed)?;
            if reject_wechat_stream && is_likely_wechat_video_stream_url(&url) {
                None
            } else {
                Some(url)
            }
        }
        Value::Array(arr) => arr
            .iter()
            .find_map(|item| image_from_work_value(Some(item), reject_wechat_stream)),
        Value::Object(obj) => [
            "url_size_large",
            "url",
            "url_default",
            "url_pre",
            "thumb_url",
            "cover_url",
            "thumbUrl",
            "coverUrl",
            "cover_img_url",
            "full_thumb_url",
            "display_image",
            "origin_cover",
            "img_url",
            "img_urls",
            "url_list",
            "urlList",
            "info_list",
        ]
        .iter()
        .find_map(|k| image_from_work_value(obj.get(*k), reject_wechat_stream)),
        _ => None,
    }
}

fn wechat_tokenized_cover(row: &Map<String, Value>) -> Option<Url> {
    let pairs = [
        ("cover_url", "cover_url_token"),
        ("coverUrl", "coverUrlToken"),
        ("thumb_url", "thumb_url_token"),
        ("thumbUrl", "thumbUrlToken"),
    ];
    for (url_key, token_key) in pairs {
        let Some(raw_base) = text(row, &[url_key])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let raw_token = text(row, &[token_key])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let combined = append_wechat_token(&raw_base, raw_token.as_deref());
        let Some(url) = normalize_remote_media_url(&combined) else {
            continue;
        };
        let ext = path_extension_lower(&url);
        if matches!(
            ext.as_str(),
            "mp4" | "m3u8" | "mov" | "flv" | "webm" | "avi" | "mkv"
        ) || combined.to_ascii_lowercase().contains(".mp4")
            || combined.to_ascii_lowercase().contains(".m3u8")
        {
            continue;
        }
        if raw_token.is_none() && is_likely_wechat_video_stream_url(&url) {
            continue;
        }
        return Some(url);
    }
    None
}

fn wechat_media_cover(val: Option<&Value>) -> Option<Url> {
    let val = val?;
    match val {
        Value::Array(arr) => arr.iter().find_map(|entry| wechat_media_cover(Some(entry))),
        Value::String(s) => {
            let url = normalize_remote_media_url(s.trim())?;
            if is_likely_wechat_video_stream_url(&url) {
                None
            } else {
                Some(url)
            }
        }
        Value::Object(row) => {
            if let Some(tokenized) = wechat_tokenized_cover(row) {
                return Some(tokenized);
            }
            let thumb_keys = [
                "full_cover_url",
                "fullCoverUrl",
                "full_thumb_url",
                "fullThumbUrl",
                "thumb_url",
                "cover_url",
                "thumbUrl",
                "coverUrl",
                "cover_img_url",
                "thumb",
                "cover",
            ];
            if let Some(thumb) = thumb_keys
                .iter()
                .find_map(|k| image_from_work_value(row.get(*k), true))
            {
                return Some(thumb);
            }
            let fallback_keys = [
                "url_size_large",
                "url_default",
                "url_pre",
                "url",
                "url_list",
                "urlList",
                "info_list",
            ];
            fallback_keys
                .iter()
                .find_map(|k| wechat_media_cover(row.get(*k)))
        }
        _ => None,
    }
}

pub fn wechat_work_cover(row: &Map<String, Value>) -> Option<Url> {
    let desc = row.get("objectDesc").and_then(|v| v.as_object());
    for source in [Some(row), desc].into_iter().flatten() {
        if let Some(tokenized) = wechat_tokenized_cover(source) {
            return Some(tokenized);
        }
    }
    let direct_keys = [
        "thumb_url",
        "cover_url",
        "thumbUrl",
        "coverUrl",
        "cover_img_url",
        "full_thumb_url",
        "fullThumbUrl",
        "full_cover_url",
        "fullCoverUrl",
    ];
    for source in [Some(row), desc].into_iter().flatten() {
        if let Some(direct) = direct_keys
            .iter()
            .find_map(|k| image_from_work_value(source.get(*k), true))
        {
            return Some(direct);
        }
    }
    if let Some(media_cover) = wechat_media_cover(row.get("media"))
        .or_else(|| wechat_media_cover(desc.and_then(|d| d.get("media"))))
    {
        return Some(media_cover);
    }
    image_from_work_value(row.get("cover"), true)
}

fn tiktok_work_cover(row: &Map<String, Value>) -> Option<Url> {
    let video = row.get("video").and_then(|v| v.as_object());
    let image_post = row.get("image_post_info").and_then(|v| v.as_object());
    let candidates = [
        video.and_then(|v| v.get("cover")),
        video.and_then(|v| v.get("origin_cover")),
        video.and_then(|v| v.get("cover_original_scale")),
        video.and_then(|v| v.get("dynamic_cover")),
        video.and_then(|v| v.get("ai_dynamic_cover")),
        video.and_then(|v| v.get("animated_cover")),
        video.and_then(|v| v.get("big_thumbs")),
        image_post.and_then(|p| p.get("image_post_cover")),
        image_post.and_then(|p| p.get("images")),
        row.get("cover"),
        row.get("cover_url"),
        row.get("coverUrl"),
    ];
    candidates
        .into_iter()
        .find_map(|c| image_from_work_value(c, false))
}

fn wechat_candidates(payload: &Value) -> Vec<GatewayCandidate> {
    let mut candidates: Vec<GatewayCandidate> = Vec::new();
    let mut index_by_id = std::collections::HashMap::<String, usize>::new();
    let id_keys = ["username", "userName", "finderUsername", "finder_username"];
    let name_keys = ["nickname", "nickName", "nick_name", "name", "title"];

    for row in rows_recursive(payload) {
        let mut sub_rows = vec![row.clone()];
        for nested_key in ["contact", "jumpInfo", "noticeParam", "finderInfo"] {
            if let Some(obj) = row.get(nested_key).and_then(|v| v.as_object()) {
                sub_rows.push(obj.clone());
            }
        }
        for item in sub_rows {
            let Some(id) = text(&item, &id_keys).map(|s| s.trim().to_string()) else {
                continue;
            };
            if !is_wechat_finder_username(&id) {
                continue;
            }
            let Some(name) = text(&item, &name_keys)
                .or_else(|| text(&row, &name_keys))
                .map(|s| strip_markup(&s))
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let avatar_url = extract_avatar(&item)
                .or_else(|| extract_avatar(&row))
                .map(|u| u.to_string());
            let follower_count = ["fans_count", "fansCount", "follower_count", "fans"]
                .iter()
                .filter_map(|k| work_count(item.get(*k).or_else(|| row.get(*k))))
                .find(|&c| c > 0);

            if let Some(&idx) = index_by_id.get(&id) {
                let earlier = &mut candidates[idx];
                if earlier.avatar_url.is_none() {
                    earlier.avatar_url = avatar_url;
                }
                if earlier.followers.is_none() {
                    earlier.followers = follower_count;
                }
            } else {
                index_by_id.insert(id.clone(), candidates.len());
                candidates.push(GatewayCandidate {
                    id: id.clone(),
                    name,
                    handle: id,
                    avatar_url,
                    followers: follower_count,
                    profile_url: None,
                });
            }
        }
    }
    candidates
}

fn tiktok_candidate_rows(row: &Map<String, Value>, id_keys: &[&str]) -> Vec<Map<String, Value>> {
    let mut variants = Vec::new();
    if let Some(user) = row.get("user").and_then(|v| v.as_object()) {
        let mut merged = row.clone();
        for (k, v) in user {
            merged.insert(k.clone(), v.clone());
        }
        if let Some(stats) = row.get("stats").and_then(|v| v.as_object()) {
            for (k, v) in stats {
                if merged.get(k).is_none_or(|cur| cur.is_null()) {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
        if let Some(stats_v2) = row.get("statsV2").and_then(|v| v.as_object()) {
            for (k, v) in stats_v2 {
                merged.entry(k.clone()).or_insert_with(|| v.clone());
            }
        }
        variants.push(merged);
    }
    if let Some(user_info) = row.get("user_info").and_then(|v| v.as_object()) {
        let mut merged = row.clone();
        for (k, v) in user_info {
            merged.insert(k.clone(), v.clone());
        }
        variants.push(merged);
    }
    if variants.is_empty() {
        return vec![row.clone()];
    }
    let outer_id = text(row, id_keys);
    let mut filtered: Vec<Map<String, Value>> = variants
        .into_iter()
        .filter(|variant| match (&outer_id, text(variant, id_keys)) {
            (Some(oid), Some(cid)) => oid == &cid,
            _ => true,
        })
        .collect();
    filtered.push(row.clone());
    filtered
}

fn candidate_rows(
    row: &Map<String, Value>,
    id_keys: &[&str],
    platform: Platform,
    depth: usize,
) -> Vec<Map<String, Value>> {
    if depth > 8 {
        return vec![row.clone()];
    }
    if platform == Platform::TikTok {
        return tiktok_candidate_rows(row, id_keys);
    }
    if platform != Platform::Douyin {
        return vec![row.clone()];
    }
    let id = text(row, id_keys);
    let children: Vec<&Map<String, Value>> = ["user_info", "user"]
        .iter()
        .filter_map(|k| row.get(*k).and_then(|v| v.as_object()))
        .collect();
    if children.len() != 1 {
        return vec![row.clone()];
    }
    let child = children[0];
    let mut nested = Vec::new();
    for variant in candidate_rows(child, id_keys, platform, depth + 1) {
        if let (Some(ref outer_id), Some(child_id)) = (&id, text(&variant, id_keys)) {
            if outer_id != &child_id {
                continue;
            }
        }
        let mut merged = row.clone();
        for (k, v) in variant {
            merged.insert(k, v);
        }
        nested.push(merged);
    }
    nested.push(row.clone());
    nested
}

pub fn parse_account_candidates(platform: Platform, payload: &Value) -> Vec<GatewayCandidate> {
    if platform == Platform::WeChatChannels {
        return wechat_candidates(payload);
    }
    let id_keys: &[&str] = match platform {
        Platform::Bilibili => &["mid"],
        Platform::Douyin => &["sec_uid", "sec_user_id"],
        Platform::TikTok => &["sec_uid", "sec_user_id", "secUid"],
        Platform::Xiaohongshu => &["user_id", "userid", "id"],
        Platform::YouTube => &["channel_id"],
        Platform::WeChatChannels | Platform::X | Platform::Instagram => &[],
    };
    let name_keys = [
        "nickname",
        "nickName",
        "nick_name",
        "uname",
        "name",
        "title",
    ];
    let handle_keys = [
        "handle",
        "unique_id",
        "uniqueId",
        "short_id",
        "red_id",
        "redid",
    ];
    let follower_keys = [
        "followerCount",
        "follower_count",
        "fans",
        "fans_count",
        "fansCount",
        "fans_cnt",
        "fans_num",
        "follower",
        "subscriber_count",
    ];

    let mut candidates: Vec<GatewayCandidate> = Vec::new();
    let mut index_by_id = std::collections::HashMap::<String, usize>::new();

    for row in rows_recursive(payload) {
        for item in candidate_rows(&row, id_keys, platform, 0) {
            let bilibili_param = if platform == Platform::Bilibili
                && (item.get("goto").and_then(|v| v.as_str()) == Some("author")
                    || item.get("type").and_then(|v| v.as_str()) == Some("bili_user"))
            {
                text(&item, &["param"])
            } else {
                None
            };
            let douyin_user_id = if platform == Platform::Douyin {
                text(&item, &["user_id"]).filter(|s| s.starts_with("MS4w"))
            } else {
                None
            };
            let Some(id) = text(&item, id_keys)
                .or(bilibili_param)
                .or(douyin_user_id)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let Some(name) = text(&item, &name_keys)
                .map(|s| strip_markup(&s))
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let handle = handle_keys
                .iter()
                .filter_map(|k| text(&item, &[k]))
                .map(|h| h.trim().to_string())
                .find(|h| !h.is_empty() && h != "0")
                .unwrap_or_else(|| id.clone());
            let avatar_url = extract_avatar(&item).map(|u| u.to_string());
            let follower_count = follower_keys
                .iter()
                .filter_map(|k| work_count(item.get(*k)))
                .next();

            if let Some(&idx) = index_by_id.get(&id) {
                let earlier = &mut candidates[idx];
                if earlier.handle == earlier.id && handle != earlier.id {
                    earlier.handle = handle;
                }
                if earlier.avatar_url.is_none() {
                    earlier.avatar_url = avatar_url;
                }
                if earlier.followers.is_none() {
                    earlier.followers = follower_count;
                }
            } else {
                index_by_id.insert(id.clone(), candidates.len());
                candidates.push(GatewayCandidate {
                    id,
                    name,
                    handle,
                    avatar_url,
                    followers: follower_count,
                    profile_url: None,
                });
            }
        }
    }
    candidates
}

pub fn parse_followers(platform: Platform, payload: &Value) -> Result<i64, GatewayError> {
    let keys: &[&str] = match platform {
        Platform::YouTube => &["subscriber_count"],
        Platform::Bilibili => &["follower"],
        Platform::Douyin => &["follower_count"],
        Platform::TikTok => &["followerCount", "follower_count", "fans"],
        Platform::Xiaohongshu => &["fans", "fans_count", "fansCount", "fans_num"],
        Platform::WeChatChannels => &["fans_count", "fansCount", "follower_count", "fans"],
        Platform::X | Platform::Instagram => {
            return Err(GatewayError::UnsupportedPlatform(platform))
        }
    };

    let mut saw_zero = false;
    for item in rows_recursive(payload) {
        for key in keys {
            let Some(mut raw) = text_val(item.get(*key)) else {
                continue;
            };
            for suffix in ["位订阅者", "位訂閱者", " subscribers", " subscriber"] {
                if raw.ends_with(suffix) {
                    raw.truncate(raw.len() - suffix.len());
                    break;
                }
            }
            raw = raw.trim().replace(',', "");
            let parsed = parse_scaled_nonneg_int(&raw);
            if let Some(count) = parsed {
                if platform == Platform::WeChatChannels && count == 0 {
                    saw_zero = true;
                    continue;
                }
                return Ok(count);
            }
        }
    }

    if platform == Platform::WeChatChannels && saw_zero {
        return Err(GatewayError::WeChatFollowersHidden);
    }
    Err(GatewayError::Message(
        "接口未返回可用的粉丝数，已保留原数据。".to_string(),
    ))
}

fn parse_scaled_nonneg_int(raw: &str) -> Option<i64> {
    if raw.is_empty() {
        return None;
    }
    if let Ok(count) = raw.parse::<i64>() {
        return (count >= 0).then_some(count);
    }
    let last = raw.chars().last()?;
    let multiplier = match last {
        'K' | 'k' => 1_000.0,
        'M' | 'm' => 1_000_000.0,
        '万' | '萬' => 10_000.0,
        '亿' | '億' => 100_000_000.0,
        _ => return None,
    };
    let num_part = raw[..raw.len() - last.len_utf8()].trim();
    let amount: f64 = num_part.parse().ok()?;
    if !amount.is_finite() || amount < 0.0 {
        return None;
    }
    let scaled = (amount * multiplier).round();
    if scaled >= (i64::MAX as f64) {
        return None;
    }
    Some(scaled as i64)
}

pub fn work_count(value: Option<&Value>) -> Option<i64> {
    let val = value?;
    if val.is_boolean() || val.is_null() {
        return None;
    }
    let mut raw = text_val(Some(val))?.trim().to_string();
    for suffix in ["次观看", "次觀看", " views", " view"] {
        if raw.ends_with(suffix) {
            raw.truncate(raw.len() - suffix.len());
            break;
        }
    }
    raw = raw.replace(',', "").trim().to_string();
    parse_scaled_nonneg_int(&raw).map(MetricCeiling::clamp)
}

pub fn work_date(
    value: Option<&Value>,
    allow_epoch: bool,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let val = value?;
    if val.is_boolean() || val.is_null() {
        return None;
    }
    if let Some(obj) = val.as_object() {
        if let Some(simple) = obj.get("simpleText") {
            return work_date(Some(simple), allow_epoch, now);
        }
    }
    let raw = text_val(Some(val))?.trim().to_string();
    if raw.is_empty() {
        return None;
    }

    // 8-digit upload_date (`20261120`) is yyyyMMdd, never epoch seconds.
    if raw.len() == 8 && raw.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(year) = raw[..4].parse::<i32>() {
            if (1990..=2100).contains(&year) {
                if let Ok(nd) = NaiveDate::parse_from_str(&raw, "%Y%m%d") {
                    if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
                        return Local
                            .from_local_datetime(&ndt)
                            .earliest()
                            .map(|dt| dt.with_timezone(&Utc))
                            .or_else(|| Some(Utc.from_utc_datetime(&ndt)));
                    }
                }
                return None;
            }
        }
    }

    if allow_epoch {
        if let Ok(epoch) = raw.parse::<f64>() {
            if epoch.is_finite() && epoch > 0.0 {
                let secs = if epoch >= 100_000_000_000.0 {
                    epoch / 1000.0
                } else {
                    epoch
                };
                if secs <= 4_102_444_800.0 {
                    let whole = secs.trunc() as i64;
                    let nanos = ((secs.fract()) * 1_000_000_000.0).round() as u32;
                    if let Some(dt) = DateTime::<Utc>::from_timestamp(whole, nanos.min(999_999_999))
                    {
                        return Some(dt);
                    }
                }
            }
        }
    }

    if let Ok(dt) = DateTime::parse_from_rfc3339(&raw) {
        return Some(dt.with_timezone(&Utc));
    }

    for fmt in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
        "%Y/%m/%d",
        "%Y%m%d",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(&raw, fmt) {
            return Local
                .from_local_datetime(&ndt)
                .earliest()
                .map(|dt| dt.with_timezone(&Utc))
                .or_else(|| Some(Utc.from_utc_datetime(&ndt)));
        }
        if let Ok(nd) = NaiveDate::parse_from_str(&raw, fmt) {
            if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
                return Local
                    .from_local_datetime(&ndt)
                    .earliest()
                    .map(|dt| dt.with_timezone(&Utc))
                    .or_else(|| Some(Utc.from_utc_datetime(&ndt)));
            }
        }
    }

    if let Ok(nd) = NaiveDate::parse_from_str(&raw, "%b %d, %Y") {
        if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
            return Some(Utc.from_utc_datetime(&ndt));
        }
    }

    relative_date(&raw, now)
}

pub fn relative_date(raw: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("昨天") || lower.contains("yesterday") {
        return Some(now - Duration::days(1));
    }
    if lower.contains("今天")
        || lower.contains("刚刚")
        || lower.contains("just now")
        || lower == "today"
    {
        return Some(now);
    }
    static DIGITS_RE: OnceLock<Regex> = OnceLock::new();
    let re = DIGITS_RE.get_or_init(|| Regex::new(r"\d+").unwrap());
    let amount: i64 = re.find(&lower)?.as_str().parse().ok()?;
    if !(lower.contains('前') || lower.contains("ago")) {
        return None;
    }
    let delta = if ["分钟", "minute"].iter().any(|u| lower.contains(u)) {
        Duration::try_minutes(amount)?
    } else if ["小时", "hour"].iter().any(|u| lower.contains(u)) {
        Duration::try_hours(amount)?
    } else if ["天", "day"].iter().any(|u| lower.contains(u)) {
        Duration::try_days(amount)?
    } else if ["周", "星期", "week"].iter().any(|u| lower.contains(u)) {
        Duration::try_days(amount.checked_mul(7)?)?
    } else if ["个月", "月", "month"].iter().any(|u| lower.contains(u)) {
        Duration::try_days(amount.checked_mul(30)?)?
    } else if ["年", "year"].iter().any(|u| lower.contains(u)) {
        Duration::try_days(amount.checked_mul(365)?)?
    } else {
        return None;
    };
    now.checked_sub_signed(delta)
}

fn rich_text(row: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        let Some(obj) = row.get(*key).and_then(|v| v.as_object()) else {
            continue;
        };
        if let Some(simple) = obj.get("simpleText").and_then(|v| v.as_str()) {
            if !simple.is_empty() {
                return Some(simple.to_string());
            }
        }
        if let Some(runs) = obj.get("runs").and_then(|v| v.as_array()) {
            let joined: String = runs
                .iter()
                .filter_map(|r| r.get("text").and_then(|v| v.as_str()))
                .collect();
            if !joined.is_empty() {
                return Some(joined);
            }
        }
    }
    None
}

fn wechat_work_items(payload: &Value) -> Vec<Map<String, Value>> {
    let all = rows_recursive(payload);
    let mut video_lists = Vec::new();
    for row in &all {
        if let Some(arr) = row.get("videos").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(obj) = item.as_object() {
                    video_lists.push(obj.clone());
                }
            }
        }
    }
    if !video_lists.is_empty() {
        return video_lists;
    }
    let mut object_lists = Vec::new();
    for row in &all {
        if let Some(arr) = row.get("object").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(obj) = item.as_object() {
                    object_lists.push(obj.clone());
                }
            }
        }
    }
    if !object_lists.is_empty() {
        return object_lists;
    }
    all
}

fn wechat_flattened_work(item: &Map<String, Value>) -> Map<String, Value> {
    let Some(desc) = item.get("objectDesc").and_then(|v| v.as_object()) else {
        return item.clone();
    };
    let mut merged = item.clone();
    if !merged.contains_key("title") && !merged.contains_key("desc") {
        if let Some(t) = desc.get("description") {
            merged.insert("desc".to_string(), t.clone());
        }
    }
    if !merged.contains_key("media") {
        if let Some(media) = desc.get("media") {
            merged.insert("media".to_string(), media.clone());
        }
    }
    merged
}

fn tiktok_work_share_url(
    content: &Map<String, Value>,
    item: &Map<String, Value>,
    id: &str,
) -> Option<String> {
    let author = content
        .get("author")
        .and_then(|v| v.as_object())
        .or_else(|| item.get("author").and_then(|v| v.as_object()))?;
    let handle = text(author, &["unique_id", "uniqueId"])?.trim().to_string();
    if handle.is_empty() {
        return None;
    }
    let clean = handle.strip_prefix('@').unwrap_or(&handle);
    Some(format!("https://www.tiktok.com/@{clean}/video/{id}"))
}

fn work_cover(row: &Map<String, Value>, platform: Platform) -> Option<Url> {
    match platform {
        Platform::WeChatChannels => wechat_work_cover(row),
        Platform::Bilibili => [row.get("pic"), row.get("cover")]
            .into_iter()
            .find_map(|v| image_from_work_value(v, false)),
        Platform::Douyin | Platform::TikTok => tiktok_work_cover(row),
        Platform::Xiaohongshu => [
            row.get("cover"),
            row.get("cover_url"),
            row.get("cover_info"),
            row.get("images_list"),
            row.get("images"),
            row.get("image_list"),
        ]
        .into_iter()
        .find_map(|v| image_from_work_value(v, false)),
        Platform::YouTube => [row.get("thumbnail"), row.get("thumbnails")]
            .into_iter()
            .find_map(|v| image_from_work_value(v, false)),
        Platform::X | Platform::Instagram => None,
    }
}

pub fn parse_works(platform: Platform, payload: &Value, now: DateTime<Utc>) -> Vec<GatewayWork> {
    let (id_keys, title_keys, date_keys): (&[&str], &[&str], &[&str]) = match platform {
        Platform::Bilibili => (&["bvid"], &["title"], &["created", "pubdate", "ctime"]),
        Platform::Douyin | Platform::TikTok => {
            (&["aweme_id"], &["desc", "title"], &["create_time"])
        }
        Platform::Xiaohongshu => (
            &["note_id", "noteId"],
            &["display_title", "displayTitle", "title", "desc"],
            &["time", "create_time", "createTime"],
        ),
        Platform::WeChatChannels => (
            &["id", "object_id", "objectId"],
            &["title", "desc", "description", "short_title"],
            &["create_time", "createtime", "createTime"],
        ),
        Platform::YouTube => (
            &["video_id", "videoId"],
            &["title", "headline"],
            &[
                "published_at",
                "published_time",
                "publishedTimeText",
                "published_time_text",
                "publish_time",
                "upload_date",
                "date",
            ],
        ),
        Platform::X | Platform::Instagram => return Vec::new(),
    };

    let payload_rows = rows_recursive(payload);
    let mut note_lists: Vec<Map<String, Value>> = Vec::new();
    if platform == Platform::Xiaohongshu {
        for r in &payload_rows {
            if let Some(arr) = r.get("notes").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(obj) = item.as_object() {
                        note_lists.push(obj.clone());
                    }
                }
            }
        }
    }

    let items: Vec<Map<String, Value>> = if platform == Platform::WeChatChannels {
        wechat_work_items(payload)
    } else if !note_lists.is_empty() {
        note_lists
    } else {
        payload_rows
    };

    let mut seen = HashSet::new();
    let mut works = Vec::new();

    for item in items {
        let content: Map<String, Value> = match platform {
            Platform::Xiaohongshu => item
                .get("note_card")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_else(|| item.clone()),
            Platform::WeChatChannels => wechat_flattened_work(&item),
            _ => item.clone(),
        };

        let fallback_note_id = if platform == Platform::Xiaohongshu {
            text(&item, &["note_id", "id"])
        } else {
            None
        };

        let Some(id) = text(&content, id_keys)
            .or(fallback_note_id)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let Some(title) = text(&content, title_keys)
            .or_else(|| rich_text(&content, title_keys))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        if !seen.insert(id.clone()) {
            continue;
        }

        let mut sources: Vec<&Map<String, Value>> = ["statistics", "stat", "interact_info"]
            .iter()
            .filter_map(|k| content.get(*k).and_then(|v| v.as_object()))
            .collect();
        sources.push(&content);

        let count_field = |keys: &[&str]| -> Option<i64> {
            sources
                .iter()
                .find_map(|src| keys.iter().find_map(|k| work_count(src.get(*k))))
        };

        let url = [&content, &item]
            .iter()
            .find_map(|src| {
                text(src, &["url", "share_url", "note_url", "short_link"]).or_else(|| {
                    src.get("share_info")
                        .and_then(|v| v.as_object())
                        .and_then(|si| text(si, &["share_url"]))
                })
            })
            .or_else(|| {
                if platform == Platform::TikTok {
                    tiktok_work_share_url(&content, &item, &id)
                } else {
                    None
                }
            })
            .or_else(|| {
                if platform == Platform::YouTube
                    && text(&content, &["type"])
                        .map(|t| t.eq_ignore_ascii_case("SHORTS"))
                        .unwrap_or(false)
                {
                    Some(format!("https://www.youtube.com/shorts/{id}"))
                } else {
                    None
                }
            });

        let published_at = date_keys
            .iter()
            .chain(["publishedAt"].iter())
            .find_map(|k| work_date(content.get(*k), true, now));

        let cover_url = work_cover(&content, platform)
            .or_else(|| work_cover(&item, platform))
            .map(|u| u.to_string());

        works.push(GatewayWork {
            id,
            title,
            url,
            published_at,
            views: count_field(&[
                "view_count",
                "play_count",
                "play",
                "view",
                "short_view_count",
                "number_of_views",
                "read_count",
                "readCount",
            ]),
            likes: count_field(&[
                "digg_count",
                "liked_count",
                "like_count",
                "likeCount",
                "like",
                "likes",
            ]),
            comments: count_field(&[
                "comment_count",
                "commentCount",
                "comments_count",
                "comment",
                "reply",
                "comments",
            ]),
            shares: count_field(&[
                "share_count",
                "shared_count",
                "shareCount",
                "sharedCount",
                "share",
                "shares",
                "forward_count",
                "forwardCount",
            ]),
            collects: count_field(&[
                "collect_count",
                "collected_count",
                "collectCount",
                "collectedCount",
                "favorite",
                "favorite_count",
                "favorites",
                "saves",
                "fav_count",
                "favCount",
            ]),
            cover_url,
        });
    }

    works
}

pub fn parse_next_works_cursor(platform: Platform, payload: &Value) -> Option<WorksCursor> {
    let all = rows_recursive(payload);
    let mut map = std::collections::BTreeMap::new();
    match platform {
        Platform::Bilibili => {
            let info = all.iter().find(|r| {
                r.contains_key("pn") && r.contains_key("ps") && r.contains_key("count")
            })?;
            let pn = non_bool_i64(info.get("pn"))?;
            let ps = non_bool_i64(info.get("ps"))?;
            let count = non_bool_i64(info.get("count"))?;
            // `pn`, `ps` and `count` come straight from the upstream body. A malformed or
            // hostile page can carry values near i64::MAX, and both `pn * ps` and `pn + 1`
            // would then overflow: a debug build panics on the multiply, and a release
            // build wraps to a negative product that satisfies `< count`, handing back a
            // bogus cursor and re-requesting the same page forever.
            let seen = pn.checked_mul(ps)?;
            if ps > 0 && seen < count {
                let next_pn = pn.checked_add(1)?;
                map.insert("pn".to_string(), next_pn.to_string());
                return Some(WorksCursor(map));
            }
            None
        }
        Platform::Douyin | Platform::TikTok => {
            let holder = all.iter().find(|r| r.contains_key("max_cursor"))?;
            if !truthy(holder.get("has_more")) {
                return None;
            }
            let cursor = text(holder, &["max_cursor"])?;
            if cursor == "0" || cursor.is_empty() {
                return None;
            }
            map.insert("max_cursor".to_string(), cursor);
            Some(WorksCursor(map))
        }
        Platform::Xiaohongshu => {
            let holder = all
                .iter()
                .find(|r| r.get("notes").is_some_and(|v| v.is_array()))?;
            if !truthy(holder.get("has_more")) {
                return None;
            }
            let last = holder.get("notes")?.as_array()?.last()?.as_object()?;
            let cursor = text(last, &["cursor"])?;
            if cursor.is_empty() {
                return None;
            }
            map.insert("cursor".to_string(), cursor);
            Some(WorksCursor(map))
        }
        Platform::YouTube => {
            let keys = [
                "continuation_token",
                "continuationToken",
                "continuation",
                "next_token",
                "nextToken",
                "next_page_token",
            ];
            let token = all
                .iter()
                .find_map(|r| text(r, &keys).filter(|s| !s.is_empty()))?;
            map.insert("continuation_token".to_string(), token);
            Some(WorksCursor(map))
        }
        Platform::WeChatChannels => {
            for holder in &all {
                let has_more = truthy(holder.get("up_continue"))
                    || truthy(holder.get("upContinueFlag"))
                    || truthy(holder.get("has_more"));
                if !has_more {
                    continue;
                }
                if let Some(cursor) =
                    text(holder, &["last_buffer", "lastBuffer"]).filter(|s| !s.is_empty())
                {
                    map.insert("last_buffer".to_string(), cursor);
                    return Some(WorksCursor(map));
                }
            }
            None
        }
        Platform::X | Platform::Instagram => None,
    }
}

pub fn has_tikhub_inner_error(platform: Option<Platform>, row: &Map<String, Value>) -> bool {
    if row.get("success").and_then(|v| v.as_bool()) == Some(false) {
        return true;
    }
    if let Some(fd) = row.get("filter_detail") {
        if let Some(obj) = fd.as_object() {
            if !obj.is_empty() {
                return true;
            }
        } else if let Some(s) = fd.as_str() {
            if !s.trim().is_empty() {
                return true;
            }
        }
    }
    if let Some(code) = non_bool_i64(row.get("code")) {
        if code != 0 && code != 200 {
            return true;
        }
    }
    if platform == Some(Platform::TikTok) {
        let sc =
            non_bool_i64(row.get("statusCode")).or_else(|| non_bool_i64(row.get("status_code")));
        if let Some(code) = sc {
            if code != 0 && code != 200 {
                return true;
            }
        }
    } else if let Some(sc) = non_bool_i64(row.get("status_code")) {
        if sc != 0 && sc != 200 {
            return true;
        }
    }
    if let Some(base) = row.get("baseResponse").and_then(|v| v.as_object()) {
        if let Some(ret) = non_bool_i64(base.get("ret")) {
            if ret != 0 {
                return true;
            }
        }
    }
    false
}

pub fn parse_work_detail(
    platform: Platform,
    source_url: &str,
    root: &Value,
    source: GatewaySource,
    now: DateTime<Utc>,
) -> Result<GatewayWorkDetail, GatewayError> {
    let unavailable = || {
        GatewayError::Message(format!(
            "{} 未返回可读的作品详情。作品可能已删除、受限，或平台暂未提供数据。",
            source.display_name()
        ))
    };
    let root_obj = root.as_object().ok_or_else(unavailable)?;
    if root_obj.is_empty() || has_tikhub_inner_error(Some(platform), root_obj) {
        return Err(unavailable());
    }

    let item: Map<String, Value>;
    let author: Option<String>;
    let author_id: Option<String>;
    let author_handle: Option<String>;
    let author_avatar_url: Option<String>;
    let cover_url: Option<String>;
    let video_stream_urls: Vec<String>;
    let time_val: Option<&Value>;
    let mut extra_description: Option<String> = None;
    let metrics: WorkDetailMetrics;

    match platform {
        Platform::Douyin | Platform::TikTok => {
            let picked = root_obj
                .get("aweme_detail")
                .or_else(|| root_obj.get("aweme_info"))
                .or_else(|| root_obj.get("item"))
                .or_else(|| root_obj.get("aweme_details").and_then(|v| v.get(0)))
                .or_else(|| root_obj.get("aweme_list").and_then(|v| v.get(0)))
                .or_else(|| root_obj.get("item_list").and_then(|v| v.get(0)))
                .and_then(|v| v.as_object())
                .unwrap_or(root_obj);
            if picked.get("aweme_id").is_none() && picked.get("item_id").is_none() {
                return Err(unavailable());
            }
            item = picked.clone();
            let author_row = picked.get("author").and_then(|v| v.as_object());
            author = author_row
                .and_then(|a| text(a, &["nickname"]))
                .or_else(|| text(picked, &["author"]));
            author_id = author_row.and_then(|a| text(a, &["sec_uid", "sec_user_id"]));
            author_handle =
                author_row.and_then(|a| text(a, &["unique_id", "uniqueId", "short_id"]));
            author_avatar_url = author_row.and_then(extract_avatar).map(|u| u.to_string());
            let video = picked.get("video").and_then(|v| v.as_object());
            cover_url = video
                .and_then(|v| {
                    image_from_work_value(v.get("cover"), false)
                        .or_else(|| image_from_work_value(v.get("origin_cover"), false))
                })
                .map(|u| u.to_string());
            let picked_val = Value::Object(picked.clone());
            video_stream_urls = extract_video_stream_urls(platform, &picked_val)
                .into_iter()
                .map(|u| u.to_string())
                .collect();
            time_val = picked.get("create_time");
            let stats = picked.get("statistics").and_then(|v| v.as_object());
            metrics = WorkDetailMetrics {
                views: stats.and_then(|s| work_count(s.get("play_count"))),
                likes: stats.and_then(|s| work_count(s.get("digg_count"))),
                comments: stats.and_then(|s| work_count(s.get("comment_count"))),
                shares: stats.and_then(|s| work_count(s.get("share_count"))),
                collects: stats.and_then(|s| work_count(s.get("collect_count"))),
                coins: None,
                danmaku: None,
            };
        }
        Platform::Xiaohongshu => {
            let payload_val = root_obj
                .get("data")
                .and_then(|d| {
                    if let Some(arr) = d.as_array() {
                        arr.first()
                    } else if d.is_object() {
                        Some(d)
                    } else {
                        None
                    }
                })
                .unwrap_or(root);
            let payload_obj = payload_val.as_object().ok_or_else(unavailable)?;
            if has_tikhub_inner_error(Some(platform), payload_obj) {
                return Err(unavailable());
            }
            let picked = payload_obj
                .get("note_list")
                .and_then(|v| v.get(0))
                .or_else(|| payload_obj.get("note"))
                .and_then(|v| v.as_object())
                .unwrap_or(payload_obj);
            if picked.get("id").is_none() && picked.get("note_id").is_none() {
                return Err(unavailable());
            }
            item = picked.clone();
            let user_row = picked.get("user").and_then(|v| v.as_object());
            author = user_row.and_then(|u| text(u, &["nickname"]));
            author_id = user_row.and_then(|u| text(u, &["user_id", "userid", "id"]));
            author_handle = user_row.and_then(|u| text(u, &["red_id", "redid"]));
            author_avatar_url = user_row.and_then(extract_avatar).map(|u| u.to_string());
            cover_url = image_from_work_value(picked.get("cover"), false)
                .or_else(|| image_from_work_value(picked.get("images_list"), false))
                .or_else(|| image_from_work_value(picked.get("image_list"), false))
                .map(|u| u.to_string());
            video_stream_urls = extract_video_stream_urls(platform, root)
                .into_iter()
                .map(|u| u.to_string())
                .collect();
            time_val = picked.get("time").or_else(|| picked.get("publish_time"));
            let stats = picked
                .get("interact_info")
                .and_then(|v| v.as_object())
                .unwrap_or(picked);
            metrics = WorkDetailMetrics {
                views: work_count(picked.get("view_count")),
                likes: work_count(stats.get("liked_count")),
                comments: work_count(
                    stats
                        .get("comments_count")
                        .or_else(|| stats.get("comment_count")),
                ),
                shares: work_count(
                    stats
                        .get("shared_count")
                        .or_else(|| stats.get("share_count")),
                ),
                collects: work_count(stats.get("collected_count")),
                coins: None,
                danmaku: None,
            };
        }
        Platform::Bilibili => {
            let payload_obj = root_obj
                .get("data")
                .and_then(|v| v.as_object())
                .unwrap_or(root_obj);
            if has_tikhub_inner_error(Some(platform), payload_obj) {
                return Err(unavailable());
            }
            let picked = payload_obj
                .get("View")
                .or_else(|| payload_obj.get("view"))
                .or_else(|| payload_obj.get("video_info"))
                .and_then(|v| v.as_object())
                .unwrap_or(payload_obj);
            if picked.get("bvid").is_none() && picked.get("aid").is_none() {
                return Err(unavailable());
            }
            item = picked.clone();
            let owner_row = picked.get("owner").and_then(|v| v.as_object());
            author = owner_row.and_then(|o| text(o, &["name"]));
            author_id = owner_row.and_then(|o| text(o, &["mid"]));
            author_handle = author_id.clone();
            author_avatar_url = owner_row.and_then(extract_avatar).map(|u| u.to_string());
            cover_url = image_from_work_value(picked.get("pic"), false)
                .or_else(|| image_from_work_value(picked.get("cover"), false))
                .map(|u| u.to_string());
            video_stream_urls = Vec::new();
            time_val = picked.get("pubdate");
            let stats = picked.get("stat").and_then(|v| v.as_object());
            metrics = WorkDetailMetrics {
                views: stats.and_then(|s| work_count(s.get("view"))),
                likes: stats.and_then(|s| work_count(s.get("like"))),
                comments: stats.and_then(|s| work_count(s.get("reply"))),
                shares: stats.and_then(|s| work_count(s.get("share"))),
                collects: stats.and_then(|s| work_count(s.get("favorite"))),
                coins: stats.and_then(|s| work_count(s.get("coin"))),
                danmaku: stats.and_then(|s| work_count(s.get("danmaku"))),
            };
        }
        Platform::WeChatChannels => {
            if root_obj.get("id").is_none()
                && root_obj.get("object_id").is_none()
                && root_obj.get("objectId").is_none()
            {
                return Err(unavailable());
            }
            item = root_obj.clone();
            let contact_row = root_obj.get("contact").and_then(|v| v.as_object());
            let object_desc = root_obj.get("objectDesc").and_then(|v| v.as_object());
            author = text(root_obj, &["nickname"])
                .or_else(|| contact_row.and_then(|c| text(c, &["nickname"])));
            author_id = text(root_obj, &["username"])
                .or_else(|| contact_row.and_then(|c| text(c, &["username"])));
            author_handle = author_id.clone();
            author_avatar_url = extract_avatar(root_obj)
                .or_else(|| contact_row.and_then(extract_avatar))
                .map(|u| u.to_string());
            cover_url = wechat_work_cover(root_obj).map(|u| u.to_string());
            video_stream_urls = extract_video_stream_urls(platform, root)
                .into_iter()
                .map(|u| u.to_string())
                .collect();
            extra_description = object_desc.and_then(|d| text(d, &["description"]));
            time_val = root_obj
                .get("create_time")
                .or_else(|| root_obj.get("createtime"))
                .or_else(|| object_desc.and_then(|d| d.get("createTime")));
            metrics = WorkDetailMetrics {
                views: work_count(root_obj.get("read_count")),
                likes: work_count(root_obj.get("like_count")),
                comments: work_count(root_obj.get("comment_count")),
                shares: work_count(root_obj.get("forward_count")),
                collects: work_count(root_obj.get("fav_count")),
                coins: None,
                danmaku: None,
            };
        }
        Platform::YouTube => {
            let cid = text(root_obj, &["channel_id", "channelId"]);
            if cid.is_none()
                && root_obj.get("video_id").is_none()
                && root_obj.get("title").is_none()
            {
                return Err(unavailable());
            }
            item = root_obj.clone();
            author = text(
                root_obj,
                &["channel_name", "author", "channel_title", "name"],
            );
            author_id = cid;
            author_handle = text(root_obj, &["channel_handle", "handle"]);
            author_avatar_url = extract_avatar(root_obj).map(|u| u.to_string());
            cover_url = image_from_work_value(
                root_obj
                    .get("thumbnails")
                    .or_else(|| root_obj.get("thumbnail")),
                false,
            )
            .map(|u| u.to_string());
            video_stream_urls = Vec::new();
            time_val = root_obj
                .get("publish_date")
                .or_else(|| root_obj.get("published_at"))
                .or_else(|| root_obj.get("upload_date"));
            metrics = WorkDetailMetrics {
                views: work_count(
                    root_obj
                        .get("view_count")
                        .or_else(|| root_obj.get("number_of_views")),
                ),
                likes: work_count(root_obj.get("like_count")),
                comments: work_count(root_obj.get("comment_count")),
                shares: None,
                collects: None,
                coins: None,
                danmaku: None,
            };
        }
        Platform::X | Platform::Instagram => {
            return Err(GatewayError::UnsupportedPlatform(platform));
        }
    }

    if has_tikhub_inner_error(Some(platform), &item) {
        return Err(unavailable());
    }
    let description = text(&item, &["desc", "description"]).or(extra_description);
    let first_desc_line = description
        .as_deref()
        .and_then(|d| d.lines().next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let raw_title = text(&item, &["title", "short_title", "preview_title"])
        .or(first_desc_line)
        .or_else(|| {
            author
                .as_ref()
                .map(|a| format!("{a}的{}作品", platform.as_str()))
        })
        .ok_or_else(unavailable)?;
    let title: String = raw_title.chars().take(160).collect();

    let published_at = work_date(time_val, true, now);
    let no_watermark_video_url = video_stream_urls.first().cloned();

    Ok(GatewayWorkDetail {
        platform,
        source_url: source_url.to_string(),
        title,
        author,
        author_id,
        author_handle,
        author_avatar_url,
        description,
        published_at,
        cover_url,
        no_watermark_video_url,
        video_stream_urls,
        metrics,
        source,
    })
}

pub fn redact_sensitive(message: &str, secrets: &[&str]) -> String {
    let mut terms: Vec<String> = Vec::new();
    for s in secrets {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            continue;
        }
        terms.push(trimmed.to_string());
        let encoded: String = url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect();
        if encoded != trimmed {
            terms.push(encoded);
        }
    }
    terms.sort_by_key(|b| std::cmp::Reverse(b.len()));
    terms.dedup();

    let mut out = message.to_string();
    for term in terms {
        let escaped = regex::escape(&term);
        let Ok(re) = Regex::new(&format!("(?i){escaped}")) else {
            continue;
        };
        if term.len() <= 4 && term.is_ascii() {
            let mut replaced = String::with_capacity(out.len());
            let mut last = 0usize;
            for m in re.find_iter(&out) {
                let prev_word = m.start() > 0
                    && out[..m.start()]
                        .chars()
                        .next_back()
                        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
                let next_word = m.end() < out.len()
                    && out[m.end()..]
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
                replaced.push_str(&out[last..m.start()]);
                if !prev_word && !next_word {
                    replaced.push_str("[已省略]");
                } else {
                    replaced.push_str(m.as_str());
                }
                last = m.end();
            }
            replaced.push_str(&out[last..]);
            out = replaced;
        } else {
            out = re.replace_all(&out, "[已省略]").into_owned();
        }
    }

    static URL_RE: OnceLock<Regex> = OnceLock::new();
    let url_re = URL_RE.get_or_init(|| Regex::new(r#"(?i)https?://[^\s<>\"'，。；]+"#).unwrap());
    out = url_re.replace_all(&out, "[链接已省略]").into_owned();

    static CRED_RE: OnceLock<Regex> = OnceLock::new();
    let cred_re = CRED_RE.get_or_init(|| {
        Regex::new(
            r#"(?i)\b(?:bearer[:\s]+|(?:(?:api[_ -]?)?key|access[_ -]?token|token|authorization|cookie|secret)[\"']?\s*[:=]\s*[\"']?)[^\s,;\"'&}\]]+|\b(?:monid_(?:live|test)|tikhub)_[A-Za-z0-9._-]+"#,
        )
        .unwrap()
    });
    out = cred_re.replace_all(&out, "[凭据已省略]").into_owned();

    let cleaned: String = out
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(240)
        .collect();
    cleaned
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preserve_large_json_integers_handles_unterminated_escapes_without_panicking() {
        for malformed in [r#""abc\"#, r#""\"#, r#"{"a":"x\"#, r#""\u00"#] {
            let res = preserve_large_json_integers(malformed);
            assert!(res.is_err(), "expected Err for malformed input {malformed}");
        }

        let ok = preserve_large_json_integers(r#"{"id":18446744073709551616}"#).unwrap();
        assert_eq!(ok["id"], Value::String("18446744073709551616".to_string()));
    }

    #[test]
    fn parse_next_works_cursor_rejects_overflowing_bilibili_page_numbers() {
        // `pn`, `ps` and `count` are read from the upstream body without any bounds, so a
        // broken or hostile page can carry values near i64::MAX. Before the checked
        // arithmetic this either panicked (debug: multiply overflow) or wrapped into a
        // negative product that compared `< count`, producing a cursor that asked for the
        // same page forever.
        let huge = json!({
            "data": {
                "list": { "vlist": [] },
                "page": { "pn": i64::MAX / 2, "ps": 4, "count": 1000 }
            }
        });
        assert_eq!(parse_next_works_cursor(Platform::Bilibili, &huge), None);

        let last_page = json!({
            "data": {
                "list": { "vlist": [] },
                "page": { "pn": i64::MAX, "ps": 1, "count": i64::MAX }
            }
        });
        assert_eq!(
            parse_next_works_cursor(Platform::Bilibili, &last_page),
            None
        );

        // A normal page still advances.
        let normal = json!({
            "data": {
                "list": { "vlist": [] },
                "page": { "pn": 2, "ps": 50, "count": 400 }
            }
        });
        let cursor = parse_next_works_cursor(Platform::Bilibili, &normal)
            .expect("normal page must advance the cursor");
        assert_eq!(cursor.0.get("pn").map(String::as_str), Some("3"));
    }

    #[test]
    fn redact_sensitive_scrubs_bearer_prefixes_and_query_keys() {
        let monid_tok = ["monid", "live", "FAKE_KEY_12345"].join("_");
        let tikhub_tok = ["tikhub", "FAKE_KEY_67890"].join("_");
        let sample_monid = format!("Bad token {monid_tok} in header");
        let sample_tikhub = format!("Bad token {tikhub_tok} in body");
        let samples = [
            "Invalid Bearer some_random_bearer_token_999",
            sample_monid.as_str(),
            sample_tikhub.as_str(),
            "Failed /v1/run?api_key=abc123&token=def456&key=ghi789",
        ];
        for s in samples {
            let out = redact_sensitive(s, &[]);
            assert!(!out.contains("some_random_bearer_token_999"), "{out}");
            assert!(!out.contains(&monid_tok), "{out}");
            assert!(!out.contains(&tikhub_tok), "{out}");
            assert!(!out.contains("abc123"), "{out}");
            assert!(!out.contains("def456"), "{out}");
            assert!(!out.contains("ghi789"), "{out}");
        }
    }
}
