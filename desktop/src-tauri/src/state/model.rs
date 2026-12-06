use super::canonical::CanonicalJson;
use super::numeric::{
    format_iso_utc_millis, format_iso_utc_seconds, is_valid_civil_day, parse_flexible_date,
    MetricCeiling,
};
use super::StateError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Number, Value};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub const PROTOCOL_ID: &str = "media-workbench/core";
pub const SCHEMA_VERSION: u64 = 2;
pub const HASH_ALGORITHM: &str = "canonical-json-v1";

pub const SUPPORTED_ACCOUNT_PLATFORMS: [&str; 8] = [
    "B站",
    "小红书",
    "抖音",
    "视频号",
    "YouTube",
    "X",
    "Instagram",
    "TikTok",
];

pub const BENCHMARK_PLATFORMS: [&str; 6] =
    ["抖音", "B站", "小红书", "YouTube", "TikTok", "视频号"];

pub const REQUIRED_V2_ARRAYS: [&str; 9] = [
    "episodes",
    "releases",
    "accounts",
    "metricSnapshots",
    "assets",
    "draftVersions",
    "generationRuns",
    "proposals",
    "decisions",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreSnapshot {
    pub state_id: String,
    pub revision: u64,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlatformBinding {
    pub id: String,
    pub platform: String,
}

impl PlatformBinding {
    pub fn from_value(val: &Value) -> Option<Self> {
        let obj = val.as_object()?;
        let id = obj.get("id")?.as_str()?.to_string();
        let platform = obj
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        Some(Self { id, platform })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("platform".into(), Value::String(self.platform.clone()));
        Value::Object(map)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountRecord {
    pub id: String,
    pub brand: String,
    pub platform: String,
    pub display_name: String,
    pub url: String,
    pub enabled: bool,
    pub notes: String,
}

impl AccountRecord {
    pub fn from_value(val: &Value) -> Option<Self> {
        let dict = val.as_object()?;
        let id = dict
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("acct_{}", Uuid::new_v4().simple()));

        let raw_platform = dict
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("B站")
            .trim();
        let platform = if raw_platform.is_empty() {
            "B站".to_string()
        } else {
            raw_platform.to_string()
        };

        let raw_display = dict
            .get("displayName")
            .and_then(|v| v.as_str())
            .or_else(|| dict.get("handle").and_then(|v| v.as_str()))
            .or_else(|| dict.get("name").and_then(|v| v.as_str()))
            .unwrap_or(&id);
        let display_name = raw_display.trim().to_string();

        let brand = dict
            .get("brand")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                if display_name.is_empty() {
                    "未分组".to_string()
                } else {
                    display_name.clone()
                }
            });

        let url = dict
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let enabled = if let Some(flag) = dict.get("enabled").and_then(|v| v.as_bool()) {
            flag
        } else if let Some(status) = dict.get("status").and_then(|v| v.as_str()) {
            status != "disabled"
        } else {
            true
        };

        let notes = dict
            .get("notes")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        Some(Self {
            id,
            brand,
            platform,
            display_name,
            url,
            enabled,
            notes,
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("brand".into(), Value::String(self.brand.clone()));
        map.insert("platform".into(), Value::String(self.platform.clone()));
        map.insert(
            "displayName".into(),
            Value::String(self.display_name.clone()),
        );
        map.insert("handle".into(), Value::String(self.display_name.clone()));
        map.insert(
            "url".into(),
            if self.url.is_empty() {
                Value::Null
            } else {
                Value::String(self.url.clone())
            },
        );
        map.insert("enabled".into(), Value::Bool(self.enabled));
        map.insert(
            "status".into(),
            Value::String(if self.enabled { "active" } else { "disabled" }.into()),
        );
        map.insert("notes".into(), Value::String(self.notes.clone()));
        map.entry("ownerScope".to_string())
            .or_insert_with(|| Value::String("self".into()));
        map.entry("sourceKind".to_string())
            .or_insert_with(|| Value::String("manual".into()));
        map.entry("sourceRef".to_string())
            .or_insert_with(|| Value::String(format!("native:account:{}", self.id)));
        Value::Object(map)
    }

    pub fn matches_query(&self, query: &str) -> bool {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return true;
        }
        self.id.to_lowercase().contains(&needle)
            || self.brand.to_lowercase().contains(&needle)
            || self.platform.to_lowercase().contains(&needle)
            || self.display_name.to_lowercase().contains(&needle)
            || self.notes.to_lowercase().contains(&needle)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountSnapshotStatus {
    Active,
    Pending,
    Rejected,
}

impl AccountSnapshotStatus {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw {
            "pending" => Self::Pending,
            "rejected" => Self::Rejected,
            _ => Self::Active,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Pending => "pending",
            Self::Rejected => "rejected",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountSnapshotRecord {
    pub id: String,
    pub account_id: String,
    pub date: String,
    pub followers: i64,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub works: Option<i64>,
    pub source: String,
    pub captured_at: String,
    pub status: AccountSnapshotStatus,
    pub submitted_by: String,
    pub submitted_at: String,
    pub decided_at: String,
    pub previous_values_note: String,
}

impl AccountSnapshotRecord {
    pub fn from_value(val: &Value) -> Option<Self> {
        let dict = val.as_object()?;
        let account_id = dict
            .get("accountId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?
            .to_string();
        let date = dict
            .get("date")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?
            .to_string();
        let id = dict
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("acctsnap_{}", Uuid::new_v4().hyphenated()));
        let followers = MetricCeiling::clamp_json(dict.get("followers")).unwrap_or(0);
        let views = MetricCeiling::clamp_json(dict.get("views"));
        let likes = MetricCeiling::clamp_json(dict.get("likes"));
        let works = MetricCeiling::clamp_json(dict.get("works"));
        let source = dict
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or("manual")
            .to_string();
        let captured_at = dict
            .get("capturedAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let status = AccountSnapshotStatus::from_str_lossy(
            dict.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("active"),
        );
        let submitted_by = dict
            .get("submittedBy")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let submitted_at = dict
            .get("submittedAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let decided_at = dict
            .get("decidedAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let previous_values_note = dict
            .get("previousValuesNote")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        Some(Self {
            id,
            account_id,
            date,
            followers,
            views,
            likes,
            works,
            source,
            captured_at,
            status,
            submitted_by,
            submitted_at,
            decided_at,
            previous_values_note,
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("accountId".into(), Value::String(self.account_id.clone()));
        map.insert("date".into(), Value::String(self.date.clone()));
        map.insert("followers".into(), json!(self.followers));
        map.insert(
            "views".into(),
            self.views.map_or(Value::Null, |v| json!(v)),
        );
        map.insert(
            "likes".into(),
            self.likes.map_or(Value::Null, |v| json!(v)),
        );
        map.insert(
            "works".into(),
            self.works.map_or(Value::Null, |v| json!(v)),
        );
        map.insert("source".into(), Value::String(self.source.clone()));
        map.insert("capturedAt".into(), Value::String(self.captured_at.clone()));
        map.insert(
            "status".into(),
            Value::String(self.status.as_str().to_string()),
        );
        map.insert(
            "submittedBy".into(),
            Value::String(self.submitted_by.clone()),
        );
        map.insert(
            "submittedAt".into(),
            Value::String(self.submitted_at.clone()),
        );
        map.insert("decidedAt".into(), Value::String(self.decided_at.clone()));
        map.insert(
            "previousValuesNote".into(),
            Value::String(self.previous_values_note.clone()),
        );
        Value::Object(map)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountCsvMapping {
    pub name: String,
    pub platform: String,
    pub date_column: String,
    pub followers_column: String,
    pub views_column: String,
    pub likes_column: String,
    pub works_column: String,
}

impl AccountCsvMapping {
    pub fn from_value(val: &Value) -> Option<Self> {
        let dict = val.as_object()?;
        let name = dict
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?
            .to_string();
        let platform = dict
            .get("platform")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?
            .to_string();
        let date_column = dict
            .get("dateColumn")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?
            .to_string();
        let followers_column = dict
            .get("followersColumn")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())?
            .to_string();

        Some(Self {
            name,
            platform,
            date_column,
            followers_column,
            views_column: dict
                .get("viewsColumn")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            likes_column: dict
                .get("likesColumn")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            works_column: dict
                .get("worksColumn")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("name".into(), Value::String(self.name.clone()));
        map.insert("platform".into(), Value::String(self.platform.clone()));
        map.insert("dateColumn".into(), Value::String(self.date_column.clone()));
        map.insert(
            "followersColumn".into(),
            Value::String(self.followers_column.clone()),
        );
        map.insert(
            "viewsColumn".into(),
            Value::String(self.views_column.clone()),
        );
        map.insert(
            "likesColumn".into(),
            Value::String(self.likes_column.clone()),
        );
        map.insert(
            "worksColumn".into(),
            Value::String(self.works_column.clone()),
        );
        Value::Object(map)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FollowerWork {
    pub id: String,
    pub title: String,
    pub url: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CachedFollowerWork {
    pub work: FollowerWork,
    pub fetched_at: Option<DateTime<Utc>>,
    pub previous_values: Option<BTreeMap<String, i64>>,
    pub page_index: Option<i64>,
}

impl CachedFollowerWork {
    pub fn from_value(entry: &Value) -> Option<Self> {
        if let Some(row) = entry.as_object() {
            let id = row
                .get("id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())?
                .to_string();
            let raw_title = row.get("title").and_then(|v| v.as_str())?;
            let title = if row.get("fetchedAt").is_none() && row.get("pageIndex").is_none() {
                strip_legacy_title_suffix(raw_title)
            } else {
                raw_title.to_string()
            };
            let previous_values = row
                .get("previousValues")
                .and_then(|v| v.as_object())
                .map(|m| {
                    m.iter()
                        .filter_map(|(k, v)| v.as_i64().map(|n| (k.clone(), n)))
                        .collect()
                });

            Some(Self {
                work: FollowerWork {
                    id,
                    title,
                    url: row.get("url").and_then(|v| v.as_str()).map(ToString::to_string),
                    published_at: parse_flexible_date(row.get("publishedAt")),
                    views: row.get("views").and_then(|v| v.as_i64()),
                    likes: row.get("likes").and_then(|v| v.as_i64()),
                    comments: row.get("comments").and_then(|v| v.as_i64()),
                    shares: row.get("shares").and_then(|v| v.as_i64()),
                    collects: row
                        .get("collects")
                        .or_else(|| row.get("saves"))
                        .and_then(|v| v.as_i64()),
                },
                fetched_at: parse_flexible_date(row.get("fetchedAt")),
                previous_values,
                page_index: row.get("pageIndex").and_then(|v| v.as_i64()),
            })
        } else if let Some(pair) = entry.as_array() {
            if pair.len() == 2 {
                let id = pair[0].as_str().filter(|s| !s.is_empty())?.to_string();
                let raw_title = pair[1].as_str()?;
                Some(Self {
                    work: FollowerWork {
                        id,
                        title: strip_legacy_title_suffix(raw_title),
                        url: None,
                        published_at: None,
                        views: None,
                        likes: None,
                        comments: None,
                        shares: None,
                        collects: None,
                    },
                    fetched_at: None,
                    previous_values: None,
                    page_index: None,
                })
            } else {
                None
            }
        } else {
            None
        }
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.work.id.clone()));
        map.insert("title".into(), Value::String(self.work.title.clone()));
        set_or_omit_string(&mut map, "url", self.work.url.as_deref());
        set_or_omit_epoch(&mut map, "publishedAt", self.work.published_at);
        set_or_omit_epoch(&mut map, "fetchedAt", self.fetched_at);
        set_or_omit_i64(&mut map, "views", self.work.views);
        set_or_omit_i64(&mut map, "likes", self.work.likes);
        set_or_omit_i64(&mut map, "comments", self.work.comments);
        set_or_omit_i64(&mut map, "shares", self.work.shares);
        set_or_omit_i64(&mut map, "collects", self.work.collects);
        set_or_omit_i64(&mut map, "pageIndex", self.page_index);
        if let Some(prev) = &self.previous_values {
            let mut prev_map = Map::new();
            for (k, v) in prev {
                prev_map.insert(k.clone(), json!(v));
            }
            map.insert("previousValues".into(), Value::Object(prev_map));
        }
        Value::Object(map)
    }
}

fn strip_legacy_title_suffix(title: &str) -> String {
    if !title.contains(" · ") {
        return title.to_string();
    }
    let mut current = title;
    while let Some(pos) = current.rfind(" · ") {
        let suffix = &current[pos + " · ".len()..];
        if suffix.starts_with("播放 ")
            || suffix.starts_with("赞 ")
            || suffix.starts_with("评论 ")
        {
            current = &current[..pos];
        } else {
            break;
        }
    }
    current.to_string()
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorksListState {
    pub binding: String,
    pub seen: Vec<String>,
    pub seen_count_hint: Option<u64>,
    pub complete: bool,
    pub resume: Option<BTreeMap<String, String>>,
    pub retry_after: Option<DateTime<Utc>>,
}

impl WorksListState {
    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        let binding = row
            .get("binding")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let (seen, seen_count_hint) = match row.get("seen") {
            Some(Value::Array(arr)) => (
                arr.iter()
                    .filter_map(|v| v.as_str().map(ToString::to_string))
                    .collect(),
                None,
            ),
            Some(Value::Number(n)) => (Vec::new(), n.as_u64()),
            _ => (Vec::new(), row.get("count").and_then(|v| v.as_u64())),
        };
        let complete = row
            .get("complete")
            .and_then(|v| v.as_bool())
            .or_else(|| {
                row.get("hasMore")
                    .and_then(|v| v.as_bool())
                    .map(|more| !more)
            })
            .unwrap_or(false);
        let resume = row.get("resume").and_then(|v| v.as_object()).map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        });
        let retry_after = parse_flexible_date(row.get("retryAfter"));

        Some(Self {
            binding,
            seen,
            seen_count_hint,
            complete,
            resume,
            retry_after,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkGrowthSample {
    pub at: DateTime<Utc>,
    pub values: BTreeMap<String, i64>,
}

impl WorkGrowthSample {
    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        let at = parse_flexible_date(row.get("at"))?;
        let mut values = BTreeMap::new();
        for (k, v) in row {
            if k == "at" {
                continue;
            }
            if let Some(n) = v.as_i64() {
                values.insert(k.clone(), n);
            }
        }
        Some(Self { at, values })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WorkReviewNote {
    pub local_video_path: Option<String>,
    pub shortcomings: String,
    pub improvements: String,
    pub updated_at: Option<DateTime<Utc>>,
}

impl WorkReviewNote {
    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        Some(Self {
            local_video_path: row
                .get("localVideoPath")
                .and_then(|v| v.as_str())
                .map(ToString::to_string),
            shortcomings: row
                .get("shortcomings")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            improvements: row
                .get("improvements")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            updated_at: parse_flexible_date(row.get("updatedAt")),
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert(
            "shortcomings".into(),
            Value::String(self.shortcomings.clone()),
        );
        map.insert(
            "improvements".into(),
            Value::String(self.improvements.clone()),
        );
        if let Some(updated_at) = self.updated_at {
            map.insert(
                "updatedAt".into(),
                Value::String(format_iso_utc_millis(updated_at)),
            );
        }
        set_or_omit_string(&mut map, "localVideoPath", self.local_video_path.as_deref());
        Value::Object(map)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PublishScheduleStatus {
    Drafting,
    Producing,
    Scheduled,
}

impl PublishScheduleStatus {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim() {
            "待写稿" => Self::Drafting,
            "制作中" => Self::Producing,
            "已排期" => Self::Scheduled,
            _ => Self::Scheduled,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Drafting => "待写稿",
            Self::Producing => "制作中",
            Self::Scheduled => "已排期",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PublishScheduleRecord {
    pub id: String,
    pub title: String,
    pub brand: String,
    pub platforms: Vec<String>,
    pub scheduled_day: String,
    pub status: PublishScheduleStatus,
    pub notes: String,
    pub benchmark_video_id: Option<String>,
    pub linked_work_id: Option<String>,
    pub origin_type: Option<String>,
    pub benchmark_clip_range: Option<[f64; 2]>,
    pub hook_archetype: Option<String>,
    pub platform_variants: Option<BTreeMap<String, String>>,
    pub triage_state: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl PublishScheduleRecord {
    pub fn from_value(val: &Value) -> Option<Self> {
        let dict = val.as_object()?;
        let id = dict.get("id")?.as_str()?.trim();
        let title = dict.get("title")?.as_str()?.trim();
        let brand = dict.get("brand")?.as_str()?.trim();
        let raw_day = dict.get("scheduledDay")?.as_str()?.trim();
        if id.is_empty() || title.is_empty() || brand.is_empty() || !is_valid_civil_day(raw_day) {
            return None;
        }
        let mut seen = BTreeSet::new();
        let platforms: Vec<String> = dict
            .get("platforms")
            .and_then(|v| v.as_array())?
            .iter()
            .filter_map(|v| v.as_str().map(str::trim))
            .filter(|s| !s.is_empty() && seen.insert((*s).to_string()))
            .map(ToString::to_string)
            .collect();
        if platforms.is_empty() {
            return None;
        }
        let status = PublishScheduleStatus::from_str_lossy(
            dict.get("status").and_then(|v| v.as_str()).unwrap_or(""),
        );
        let notes = dict
            .get("notes")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let benchmark_video_id = dict
            .get("benchmarkVideoID")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let linked_work_id = dict
            .get("linkedWorkID")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let origin_type = dict
            .get("originType")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let benchmark_clip_range = dict
            .get("benchmarkClipRange")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                if arr.len() != 2 {
                    return None;
                }
                let start = arr[0].as_f64()?;
                let end = arr[1].as_f64()?;
                if start.is_finite() && end.is_finite() && start >= 0.0 && end >= start {
                    Some([start, end])
                } else {
                    None
                }
            });
        let hook_archetype = dict
            .get("hookArchetype")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let platform_variants = dict
            .get("platformVariants")
            .and_then(|v| v.as_object())
            .and_then(|obj| {
                let mut out = BTreeMap::new();
                for (k, v) in obj {
                    let key = k.trim();
                    let val = v.as_str().map(str::trim).unwrap_or("");
                    if !key.is_empty() && !val.is_empty() {
                        out.insert(key.to_string(), val.to_string());
                    }
                }
                if out.is_empty() {
                    None
                } else {
                    Some(out)
                }
            });
        let triage_state = dict
            .get("triageState")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let created_at = dict
            .get("createdAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let updated_at = dict
            .get("updatedAt")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .map(ToString::to_string)
            .unwrap_or_else(|| created_at.clone());

        Some(Self {
            id: id.to_string(),
            title: title.to_string(),
            brand: brand.to_string(),
            platforms,
            scheduled_day: raw_day.to_string(),
            status,
            notes,
            benchmark_video_id,
            linked_work_id,
            origin_type,
            benchmark_clip_range,
            hook_archetype,
            platform_variants,
            triage_state,
            created_at,
            updated_at,
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("title".into(), Value::String(self.title.clone()));
        map.insert("brand".into(), Value::String(self.brand.clone()));
        map.insert(
            "platforms".into(),
            Value::Array(self.platforms.iter().cloned().map(Value::String).collect()),
        );
        map.insert(
            "scheduledDay".into(),
            Value::String(self.scheduled_day.clone()),
        );
        map.insert(
            "status".into(),
            Value::String(self.status.as_str().to_string()),
        );
        map.insert("notes".into(), Value::String(self.notes.clone()));
        map.insert("createdAt".into(), Value::String(self.created_at.clone()));
        map.insert("updatedAt".into(), Value::String(self.updated_at.clone()));
        set_optional_preserving_null(
            &mut map,
            "benchmarkVideoID",
            self.benchmark_video_id.as_deref(),
        );
        set_optional_preserving_null(&mut map, "linkedWorkID", self.linked_work_id.as_deref());
        set_optional_preserving_null(&mut map, "originType", self.origin_type.as_deref());
        set_optional_preserving_null(&mut map, "hookArchetype", self.hook_archetype.as_deref());
        set_optional_preserving_null(&mut map, "triageState", self.triage_state.as_deref());
        if let Some([start, end]) = self.benchmark_clip_range {
            if let (Some(a), Some(b)) = (
                serde_json::Number::from_f64(start),
                serde_json::Number::from_f64(end),
            ) {
                map.insert(
                    "benchmarkClipRange".into(),
                    Value::Array(vec![Value::Number(a), Value::Number(b)]),
                );
            }
        } else if !matches!(map.get("benchmarkClipRange"), Some(Value::Null)) {
            map.remove("benchmarkClipRange");
        }
        if let Some(ref variants) = self.platform_variants {
            let mut obj = Map::new();
            for (k, v) in variants {
                let clean_k = k.trim();
                let clean_v = v.trim();
                if !clean_k.is_empty() && !clean_v.is_empty() {
                    obj.insert(clean_k.to_string(), Value::String(clean_v.to_string()));
                }
            }
            if !obj.is_empty() {
                map.insert("platformVariants".into(), Value::Object(obj));
            } else if !matches!(map.get("platformVariants"), Some(Value::Null)) {
                map.remove("platformVariants");
            }
        } else if !matches!(map.get("platformVariants"), Some(Value::Null)) {
            map.remove("platformVariants");
        }
        Value::Object(map)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BenchmarkAccount {
    pub id: String,
    pub platform: String,
    pub binding: String,
    pub name: String,
    pub url: Option<String>,
    pub added_at: DateTime<Utc>,
}

impl BenchmarkAccount {
    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        let id = row.get("id")?.as_str()?.to_string();
        let platform = row.get("platform")?.as_str()?.to_string();
        let binding = row.get("binding")?.as_str()?;
        if binding.is_empty() {
            return None;
        }
        let name = row
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(binding)
            .to_string();
        let url = row.get("url").and_then(|v| v.as_str()).map(ToString::to_string);
        let added_at = parse_flexible_date(row.get("addedAt"))
            .unwrap_or_else(|| DateTime::<Utc>::from_timestamp(0, 0).expect("epoch"));
        Some(Self {
            id,
            platform,
            binding: binding.to_string(),
            name,
            url,
            added_at,
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("platform".into(), Value::String(self.platform.clone()));
        map.insert("binding".into(), Value::String(self.binding.clone()));
        map.insert("name".into(), Value::String(self.name.clone()));
        map.insert(
            "addedAt".into(),
            Value::String(format_iso_utc_seconds(self.added_at)),
        );
        set_optional_preserving_null(&mut map, "url", self.url.as_deref());
        Value::Object(map)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BenchmarkSnapshot {
    pub day: String,
    pub followers: i64,
    pub at: Option<DateTime<Utc>>,
}

impl BenchmarkSnapshot {
    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        let day = row.get("day")?.as_str()?.to_string();
        let followers = row.get("followers")?.as_i64()?;
        let at = parse_flexible_date(row.get("at"));
        Some(Self { day, followers, at })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BenchmarkWorksCache {
    pub fetched_at: Option<DateTime<Utc>>,
    pub works: Vec<CachedFollowerWork>,
}

impl BenchmarkWorksCache {
    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        let fetched_at = parse_flexible_date(row.get("fetchedAt"));
        let works = row
            .get("works")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(CachedFollowerWork::from_value)
                    .collect()
            })
            .unwrap_or_default();
        Some(Self { fetched_at, works })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BenchmarkVideoDownloadState {
    Pending,
    Downloading,
    Ready,
    Failed,
    Other(String),
}

impl BenchmarkVideoDownloadState {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw {
            "pending" => Self::Pending,
            "downloading" => Self::Downloading,
            "ready" => Self::Ready,
            "failed" => Self::Failed,
            other => Self::Other(other.to_string()),
        }
    }

    pub fn as_str(&self) -> &str {
        match self {
            Self::Pending => "pending",
            Self::Downloading => "downloading",
            Self::Ready => "ready",
            Self::Failed => "failed",
            Self::Other(s) => s.as_str(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BenchmarkVideo {
    pub id: String,
    pub platform: String,
    pub source_url: String,
    pub canonical_id: Option<String>,
    pub author: String,
    pub title: String,
    pub summary_text: String,
    pub published_at: Option<DateTime<Utc>>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub duration_seconds: Option<f64>,
    pub local_video_filename: Option<String>,
    pub cover_filename: Option<String>,
    pub file_size_bytes: Option<i64>,
    pub download_state: BenchmarkVideoDownloadState,
    pub download_error: Option<String>,
    pub notes: String,
    pub transcript: String,
    pub ai_breakdown: String,
    pub source_benchmark_account_id: Option<String>,
    pub added_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl BenchmarkVideo {
    pub fn is_safe_filename(name: &str) -> bool {
        !name.is_empty()
            && name.len() <= 128
            && !name.starts_with('.')
            && !name.contains('/')
            && !name.contains('\\')
            && !name.contains('\0')
            && !name.contains("..")
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    }

    pub fn is_valid_id(id: &str) -> bool {
        if let Some(suffix) = id.strip_prefix("bvid_") {
            suffix.len() == 12
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        } else {
            false
        }
    }

    pub fn from_value(val: &Value) -> Option<Self> {
        let row = val.as_object()?;
        let id = row.get("id")?.as_str()?;
        if !Self::is_valid_id(id) {
            return None;
        }
        let platform = row.get("platform")?.as_str()?;
        if !BENCHMARK_PLATFORMS.contains(&platform) {
            return None;
        }
        let source_url = row.get("sourceURL")?.as_str()?;
        if source_url.is_empty() {
            return None;
        }
        let added_at = parse_flexible_date(row.get("addedAt"))
            .unwrap_or_else(|| DateTime::<Utc>::from_timestamp(0, 0).expect("epoch"));
        let updated_at = parse_flexible_date(row.get("updatedAt")).unwrap_or(added_at);
        let download_state = BenchmarkVideoDownloadState::from_str_lossy(
            row.get("downloadState")
                .and_then(|v| v.as_str())
                .unwrap_or("pending"),
        );
        let local_video_filename = row
            .get("localVideoFilename")
            .and_then(|v| v.as_str())
            .filter(|s| Self::is_safe_filename(s))
            .map(ToString::to_string);
        let cover_filename = row
            .get("coverFilename")
            .and_then(|v| v.as_str())
            .filter(|s| Self::is_safe_filename(s))
            .map(ToString::to_string);

        Some(Self {
            id: id.to_string(),
            platform: platform.to_string(),
            source_url: source_url.to_string(),
            canonical_id: row
                .get("canonicalID")
                .and_then(|v| v.as_str())
                .map(ToString::to_string),
            author: row
                .get("author")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            title: row
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            summary_text: row
                .get("summaryText")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            published_at: parse_flexible_date(row.get("publishedAt")),
            views: row.get("views").and_then(|v| v.as_i64()),
            likes: row.get("likes").and_then(|v| v.as_i64()),
            comments: row.get("comments").and_then(|v| v.as_i64()),
            shares: row.get("shares").and_then(|v| v.as_i64()),
            collects: row.get("collects").and_then(|v| v.as_i64()),
            duration_seconds: row.get("durationSeconds").and_then(|v| v.as_f64()),
            local_video_filename,
            cover_filename,
            file_size_bytes: row.get("fileSizeBytes").and_then(|v| v.as_i64()),
            download_state,
            download_error: row
                .get("downloadError")
                .and_then(|v| v.as_str())
                .map(ToString::to_string),
            notes: row
                .get("notes")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            transcript: row
                .get("transcript")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            ai_breakdown: row
                .get("aiBreakdown")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            source_benchmark_account_id: row
                .get("sourceBenchmarkAccountID")
                .and_then(|v| v.as_str())
                .map(ToString::to_string),
            added_at,
            updated_at,
        })
    }

    pub fn to_value_preserving(&self, existing: Option<&Map<String, Value>>) -> Value {
        let mut map = existing.cloned().unwrap_or_default();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("platform".into(), Value::String(self.platform.clone()));
        map.insert("sourceURL".into(), Value::String(self.source_url.clone()));
        map.insert("author".into(), Value::String(self.author.clone()));
        map.insert("title".into(), Value::String(self.title.clone()));
        map.insert(
            "summaryText".into(),
            Value::String(self.summary_text.clone()),
        );
        map.insert(
            "downloadState".into(),
            Value::String(self.download_state.as_str().to_string()),
        );
        map.insert("notes".into(), Value::String(self.notes.clone()));
        map.insert("transcript".into(), Value::String(self.transcript.clone()));
        map.insert(
            "aiBreakdown".into(),
            Value::String(self.ai_breakdown.clone()),
        );
        map.insert(
            "addedAt".into(),
            Value::String(format_iso_utc_seconds(self.added_at)),
        );
        map.insert(
            "updatedAt".into(),
            Value::String(format_iso_utc_seconds(self.updated_at)),
        );

        set_optional_preserving_null(&mut map, "canonicalID", self.canonical_id.as_deref());
        let pub_str = self.published_at.map(format_iso_utc_seconds);
        set_optional_preserving_null(&mut map, "publishedAt", pub_str.as_deref());
        set_optional_i64_preserving_null(&mut map, "views", self.views);
        set_optional_i64_preserving_null(&mut map, "likes", self.likes);
        set_optional_i64_preserving_null(&mut map, "comments", self.comments);
        set_optional_i64_preserving_null(&mut map, "shares", self.shares);
        set_optional_i64_preserving_null(&mut map, "collects", self.collects);
        if let Some(dur) = self.duration_seconds {
            if let Some(num) = Number::from_f64(dur) {
                map.insert("durationSeconds".into(), Value::Number(num));
            }
        } else if matches!(map.get("durationSeconds"), Some(Value::Null)) {
            // keep explicit null
        } else {
            map.remove("durationSeconds");
        }
        set_optional_preserving_null(
            &mut map,
            "localVideoFilename",
            self.local_video_filename.as_deref(),
        );
        set_optional_preserving_null(&mut map, "coverFilename", self.cover_filename.as_deref());
        set_optional_i64_preserving_null(&mut map, "fileSizeBytes", self.file_size_bytes);
        set_optional_preserving_null(&mut map, "downloadError", self.download_error.as_deref());
        set_optional_preserving_null(
            &mut map,
            "sourceBenchmarkAccountID",
            self.source_benchmark_account_id.as_deref(),
        );
        Value::Object(map)
    }
}

/// Lossless `state.json` v2 document backed by `serde_json::Map<String, Value>`.
#[derive(Debug, Clone)]
pub struct WorkspaceState {
    pub raw: Map<String, Value>,
    pub snapshot: CoreSnapshot,
}

impl WorkspaceState {
    pub fn empty(default_source_ref: &str) -> Self {
        let mut raw = Map::new();
        raw.insert("version".into(), json!(1));
        raw.insert("sampleCleared".into(), json!(true));
        raw.insert("accountPresetsSeeded".into(), json!(true));
        raw.insert("items".into(), json!([]));
        raw.insert("metrics".into(), json!([]));
        raw.insert("accounts".into(), json!([]));
        raw.insert("accountSnapshots".into(), json!([]));
        raw.insert("accountCsvMappings".into(), json!([]));
        raw.insert("contentRecords".into(), json!([]));
        raw.insert("reviews".into(), json!([]));
        raw.insert("platformVariants".into(), json!([]));
        raw.insert("draftVersions".into(), json!([]));

        let mut state = Self {
            raw,
            snapshot: CoreSnapshot {
                state_id: String::new(),
                revision: 0,
                hash: String::new(),
            },
        };
        state.migrate_to_envelope();
        state.ensure_core_meta(None, true, default_source_ref);
        state
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StateError> {
        let map = decode_state_object(bytes)?;

        if let Some(proto) = map.get("protocol") {
            if proto.as_str() != Some(PROTOCOL_ID) {
                return Err(StateError::CorruptState(format!(
                    "unsupported protocol: {proto}"
                )));
            }
        }
        if let Some(ver) = map.get("schemaVersion") {
            let v = ver.as_u64().ok_or_else(|| {
                StateError::CorruptState(format!("invalid schemaVersion: {ver}"))
            })?;
            if v != 1 && v != SCHEMA_VERSION {
                return Err(StateError::CorruptState(format!(
                    "unsupported schemaVersion: {v}"
                )));
            }
        }

        let loaded_hash = CanonicalJson::state_hash(&map);
        let meta = map.get("coreMeta").and_then(|v| v.as_object());
        if let Some(stored_hash) = meta
            .and_then(|m| m.get("stateHash"))
            .and_then(|v| v.as_str())
        {
            if stored_hash != loaded_hash {
                return Err(StateError::CorruptState(
                    "stateHash verification failed".into(),
                ));
            }
        }

        let state_id = meta
            .and_then(|m| m.get("stateId"))
            .and_then(|v| v.as_str())
            .or_else(|| map.get("stateId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();
        let revision = meta
            .and_then(|m| m.get("revision"))
            .and_then(|v| v.as_u64())
            .or_else(|| map.get("revision").and_then(|v| v.as_u64()))
            .unwrap_or(0);

        Ok(Self {
            raw: map,
            snapshot: CoreSnapshot {
                state_id,
                revision,
                hash: loaded_hash,
            },
        })
    }

    pub fn validate_v2_envelope(&self) -> Result<(), StateError> {
        if self.raw.get("protocol").and_then(|v| v.as_str()) != Some(PROTOCOL_ID) {
            return Err(StateError::CorruptState(
                "protocol must be media-workbench/core".into(),
            ));
        }
        if self.raw.get("schemaVersion").and_then(|v| v.as_u64()) != Some(SCHEMA_VERSION) {
            return Err(StateError::CorruptState(
                "schemaVersion must be 2".into(),
            ));
        }
        if self.raw.get("hashAlgorithm").and_then(|v| v.as_str()) != Some(HASH_ALGORITHM) {
            return Err(StateError::CorruptState(
                "hashAlgorithm must be canonical-json-v1".into(),
            ));
        }
        if self
            .raw
            .get("stateId")
            .and_then(|v| v.as_str())
            .is_none_or(str::is_empty)
        {
            return Err(StateError::CorruptState("missing stateId".into()));
        }
        if self.raw.get("revision").and_then(|v| v.as_u64()).is_none() {
            return Err(StateError::CorruptState(
                "revision must be a non-negative integer".into(),
            ));
        }
        for key in REQUIRED_V2_ARRAYS {
            if !matches!(self.raw.get(key), Some(Value::Array(_))) {
                return Err(StateError::CorruptState(format!(
                    "missing required array \"{key}\""
                )));
            }
        }
        Ok(())
    }

    pub fn validated_stored_hash(map: &Map<String, Value>) -> Option<String> {
        let meta = map.get("coreMeta")?.as_object()?;
        let stored_hash = meta.get("stateHash")?.as_str()?;
        let computed = CanonicalJson::state_hash(map);
        if stored_hash == computed {
            Some(stored_hash.to_string())
        } else {
            None
        }
    }

    /// Migrates v1 or partial v2 state to envelope v2 without dropping existing rows.
    pub fn migrate_to_envelope(&mut self) -> bool {
        let version = self
            .raw
            .get("schemaVersion")
            .and_then(|v| v.as_u64())
            .unwrap_or(1);
        let has_envelope = version >= 2
            && self.raw.contains_key("episodes")
            && self.raw.contains_key("releases")
            && self.raw.contains_key("metricSnapshots");
        if has_envelope {
            return false;
        }

        let now = format_iso_utc_seconds(Utc::now());
        let rows = self
            .raw
            .get("items")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let old_metrics = self
            .raw
            .get("metrics")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let old_accounts = self
            .raw
            .get("accounts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let episodes: Vec<Value> = rows
            .iter()
            .filter_map(|v| v.as_object())
            .map(|item| {
                let id = item
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| Uuid::new_v4().hyphenated().to_string());
                let old_status = item
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("idea");
                let status = if old_status == "published" {
                    "ready"
                } else if ["idea", "outline", "draft", "ready", "archived"].contains(&old_status) {
                    old_status
                } else {
                    "idea"
                };
                json!({
                    "id": id,
                    "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                    "body": item.get("body").and_then(|v| v.as_str()).unwrap_or(""),
                    "kind": item.get("kind").and_then(|v| v.as_str()).unwrap_or("note"),
                    "status": status,
                    "tags": item.get("tags").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
                    "createdAt": item.get("createdAt").and_then(|v| v.as_str()).unwrap_or(&now),
                    "updatedAt": now,
                    "sourceRefs": [format!("legacy:item:{id}")],
                })
            })
            .collect();

        let mut releases = Vec::new();
        for item in rows.iter().filter_map(|v| v.as_object()) {
            let Some(episode_id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let platform = item.get("platform").and_then(|v| v.as_str());
            let scheduled_at = item.get("scheduledAt").and_then(|v| v.as_str());
            let published_at = item.get("publishedAt").and_then(|v| v.as_str());
            if platform.is_none() && scheduled_at.is_none() && published_at.is_none() {
                continue;
            }
            let plat_name = platform.unwrap_or("unassigned");
            let release_id = format!("release:{episode_id}:{plat_name}");
            let status = if published_at.is_some() {
                "published"
            } else if scheduled_at.is_some() {
                "planned"
            } else {
                "ready"
            };
            releases.push(json!({
                "id": release_id,
                "episodeId": episode_id,
                "accountId": Value::Null,
                "platform": plat_name,
                "status": status,
                "scheduledAt": scheduled_at.map_or(Value::Null, |s| Value::String(s.into())),
                "timezone": "UTC",
                "publishedAt": published_at.map_or(Value::Null, |s| Value::String(s.into())),
                "visibility": Value::Null,
                "sourceRef": format!("legacy:item:{episode_id}"),
                "observedAt": now,
                "capturedAt": now,
            }));
        }

        let accounts: Vec<Value> = old_accounts
            .iter()
            .filter_map(|v| v.as_object())
            .map(|account| {
                let id = account
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| Uuid::new_v4().hyphenated().to_string());
                let is_sample = account
                    .get("sample")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                json!({
                    "id": id,
                    "platform": account.get("platform").and_then(|v| v.as_str()).unwrap_or("unknown"),
                    "platformAccountId": account.get("platformAccountId").cloned().unwrap_or(Value::Null),
                    "handle": account.get("handle").and_then(|v| v.as_str()).unwrap_or(""),
                    "url": account.get("url").cloned().unwrap_or(Value::Null),
                    "ownerScope": "self",
                    "status": "active",
                    "sourceKind": if is_sample { "sample" } else { "legacy" },
                    "sourceRef": format!("legacy:account:{id}"),
                    "observedAt": now,
                    "capturedAt": now,
                    "timezone": "UTC",
                })
            })
            .collect();

        let metric_snapshots: Vec<Value> = old_metrics
            .iter()
            .filter_map(|v| v.as_object())
            .map(|metric| {
                let id = metric
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| Uuid::new_v4().hyphenated().to_string());
                let mut values = Map::new();
                for k in ["views", "likes", "comments", "shares", "saves"] {
                    values.insert(k.into(), metric.get(k).cloned().unwrap_or(Value::Null));
                }
                json!({
                    "id": id,
                    "episodeId": metric.get("itemId").cloned().unwrap_or(Value::Null),
                    "releaseId": Value::Null,
                    "accountId": Value::Null,
                    "platform": metric.get("platform").cloned().unwrap_or(Value::Null),
                    "values": Value::Object(values),
                    "metricKind": "cumulative",
                    "observedAt": metric.get("date").cloned().unwrap_or_else(|| Value::String(now.clone())),
                    "capturedAt": now,
                    "timezone": "UTC",
                    "sourceKind": "legacy",
                    "sourceRef": format!("legacy:metric:{id}"),
                    "rawHash": Value::Null,
                    "confidence": Value::Null,
                })
            })
            .collect();

        let mut draft_versions = Vec::new();
        for item in rows.iter().filter_map(|v| v.as_object()) {
            let Some(episode_id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(drafts) = item.get("drafts").and_then(|v| v.as_object()) else {
                continue;
            };
            for (format_key, val) in drafts {
                let Some(draft) = val.as_object() else {
                    continue;
                };
                let Some(text) = draft.get("text").and_then(|v| v.as_str()) else {
                    continue;
                };
                let at = draft
                    .get("at")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| Uuid::new_v4().hyphenated().to_string());
                draft_versions.push(json!({
                    "id": format!("draft:{episode_id}:{format_key}:{at}"),
                    "episodeId": episode_id,
                    "format": if format_key == "script" { "script" } else { "article" },
                    "text": text,
                    "actor": draft.get("by").and_then(|v| v.as_str()).unwrap_or("legacy"),
                    "generationRunId": Value::Null,
                    "createdAt": draft.get("at").and_then(|v| v.as_str()).unwrap_or(&now),
                    "sourceRef": format!("legacy:draft:{episode_id}:{format_key}"),
                }));
            }
        }

        let mut assets = Vec::new();
        for item in rows.iter().filter_map(|v| v.as_object()) {
            let Some(episode_id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(source) = item
                .get("media")
                .and_then(|v| v.as_object())
                .and_then(|m| m.get("src"))
                .and_then(|v| v.as_str())
            else {
                continue;
            };
            let rel = source.strip_prefix("media-desk/files/");
            assets.push(json!({
                "id": format!("asset:{episode_id}:source"),
                "episodeId": episode_id,
                "role": "source",
                "relativePath": rel.map_or(Value::Null, |p| Value::String(p.into())),
                "mediaType": Value::Null,
                "bytes": Value::Null,
                "sha256": Value::Null,
                "status": "referenced",
                "createdAt": item.get("createdAt").and_then(|v| v.as_str()).unwrap_or(&now),
                "sourceRef": source,
            }));
        }

        self.raw.insert("protocol".into(), json!(PROTOCOL_ID));
        self.raw
            .insert("schemaVersion".into(), json!(SCHEMA_VERSION));
        self.raw
            .insert("hashAlgorithm".into(), json!(HASH_ALGORITHM));

        if version < 2 {
            self.raw.insert("accounts".into(), Value::Array(accounts));
        } else if !self.raw.contains_key("accounts") {
            self.raw.insert("accounts".into(), json!([]));
        }

        let mut fill = |key: &str, value: Vec<Value>| {
            if version < 2 || !self.raw.contains_key(key) {
                self.raw.insert(key.into(), Value::Array(value));
            }
        };
        fill("episodes", episodes);
        fill("releases", releases);
        fill("metricSnapshots", metric_snapshots);
        fill("assets", assets);
        fill("draftVersions", draft_versions);
        fill("generationRuns", Vec::new());
        fill("proposals", Vec::new());
        fill("decisions", Vec::new());
        true
    }

    pub fn reconcile_episode_projection(&mut self) -> bool {
        let Some(rows) = self.raw.get("items").and_then(|v| v.as_array()).cloned() else {
            return false;
        };
        let mut episodes = self
            .raw
            .get("episodes")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let existing: BTreeSet<String> = episodes
            .iter()
            .filter_map(|v| {
                v.as_object()
                    .and_then(|m| m.get("id"))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
            })
            .collect();
        let now = format_iso_utc_seconds(Utc::now());
        let mut changed = false;
        for item in rows.iter().filter_map(|v| v.as_object()) {
            let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            if existing.contains(id) {
                continue;
            }
            episodes.push(json!({
                "id": id,
                "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "body": item.get("body").and_then(|v| v.as_str()).unwrap_or(""),
                "kind": item.get("kind").and_then(|v| v.as_str()).unwrap_or("note"),
                "status": item.get("status").and_then(|v| v.as_str()).unwrap_or("idea"),
                "tags": item.get("tags").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
                "createdAt": item.get("createdAt").and_then(|v| v.as_str()).unwrap_or(&now),
                "updatedAt": now,
                "sourceRefs": [format!("projection:item:{id}")],
            }));
            changed = true;
        }
        if changed {
            self.raw.insert("episodes".into(), Value::Array(episodes));
        }
        changed
    }

    pub fn ensure_core_meta(
        &mut self,
        known_hash: Option<&str>,
        calculate_hash: bool,
        default_source_ref: &str,
    ) -> bool {
        let mut changed = false;
        let mut meta = self
            .raw
            .get("coreMeta")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();

        if meta.get("protocol").and_then(|v| v.as_str()) != Some(PROTOCOL_ID) {
            meta.insert("protocol".into(), json!(PROTOCOL_ID));
            changed = true;
        }
        if meta.get("schemaVersion").and_then(|v| v.as_u64()) != Some(SCHEMA_VERSION) {
            meta.insert("schemaVersion".into(), json!(SCHEMA_VERSION));
            changed = true;
        }
        if meta.get("hashAlgorithm").and_then(|v| v.as_str()) != Some(HASH_ALGORITHM) {
            meta.insert("hashAlgorithm".into(), json!(HASH_ALGORITHM));
            changed = true;
        }
        if meta
            .get("stateId")
            .and_then(|v| v.as_str())
            .is_none_or(str::is_empty)
        {
            let existing_top = self
                .raw
                .get("stateId")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| Uuid::new_v4().hyphenated().to_string());
            meta.insert("stateId".into(), Value::String(existing_top));
            changed = true;
        }
        if meta.get("revision").and_then(|v| v.as_u64()).is_none() {
            let existing_rev = self
                .raw
                .get("revision")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            meta.insert("revision".into(), json!(existing_rev));
            changed = true;
        }
        if !meta.contains_key("source") {
            meta.insert(
                "source".into(),
                json!({"kind": "native-import", "ref": default_source_ref}),
            );
            changed = true;
        }

        let state_id = meta
            .get("stateId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let revision = meta.get("revision").and_then(|v| v.as_u64()).unwrap_or(0);

        self.raw.insert("protocol".into(), json!(PROTOCOL_ID));
        self.raw
            .insert("schemaVersion".into(), json!(SCHEMA_VERSION));
        self.raw
            .insert("hashAlgorithm".into(), json!(HASH_ALGORITHM));
        self.raw
            .insert("stateId".into(), Value::String(state_id.clone()));
        self.raw.insert("revision".into(), json!(revision));

        let computed_hash = known_hash
            .map(ToString::to_string)
            .or_else(|| calculate_hash.then(|| CanonicalJson::state_hash(&self.raw)));
        if let Some(ref hash) = computed_hash {
            if meta.get("stateHash").and_then(|v| v.as_str()) != Some(hash.as_str()) {
                meta.insert("stateHash".into(), Value::String(hash.clone()));
                changed = true;
            }
            self.snapshot = CoreSnapshot {
                state_id,
                revision,
                hash: hash.clone(),
            };
        }

        self.raw.insert("coreMeta".into(), Value::Object(meta));
        changed
    }

    pub fn accounts(&self) -> Vec<AccountRecord> {
        self.raw
            .get("accounts")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(AccountRecord::from_value).collect())
            .unwrap_or_default()
    }

    pub fn upsert_account(&mut self, account: &AccountRecord) {
        let mut arr = self
            .raw
            .get("accounts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if let Some(pos) = arr
            .iter()
            .position(|v| v.get("id").and_then(|x| x.as_str()) == Some(account.id.as_str()))
        {
            let existing = arr[pos].as_object();
            arr[pos] = account.to_value_preserving(existing);
        } else {
            arr.push(account.to_value_preserving(None));
        }
        self.raw.insert("accounts".into(), Value::Array(arr));
    }

    pub fn platform_bindings(&self) -> BTreeMap<String, PlatformBinding> {
        self.raw
            .get("platformBindings")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| PlatformBinding::from_value(v).map(|b| (k.clone(), b)))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn account_snapshots(&self) -> Vec<AccountSnapshotRecord> {
        self.raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(AccountSnapshotRecord::from_value)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn account_csv_mappings(&self) -> Vec<AccountCsvMapping> {
        self.raw
            .get("accountCsvMappings")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(AccountCsvMapping::from_value)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn follower_attempt_days(&self) -> BTreeMap<String, String> {
        self.raw
            .get("followerAttemptDays")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn works_fetched_days(&self) -> BTreeMap<String, String> {
        self.raw
            .get("worksFetchedDays")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn follower_works(&self, account_id: &str) -> Vec<CachedFollowerWork> {
        self.raw
            .get("followerWorks")
            .and_then(|v| v.as_object())
            .and_then(|obj| obj.get(account_id))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(CachedFollowerWork::from_value)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn follower_works_owners(&self) -> BTreeMap<String, String> {
        self.raw
            .get("followerWorksOwners")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn follower_works_lists(&self) -> BTreeMap<String, WorksListState> {
        self.raw
            .get("followerWorksLists")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| WorksListState::from_value(v).map(|s| (k.clone(), s)))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn follower_work_history(
        &self,
    ) -> BTreeMap<String, BTreeMap<String, Vec<WorkGrowthSample>>> {
        self.raw
            .get("followerWorkHistory")
            .and_then(|v| v.as_object())
            .map(|accounts_map| {
                accounts_map
                    .iter()
                    .filter_map(|(acc_id, works_val)| {
                        let works_obj = works_val.as_object()?;
                        let parsed_works = works_obj
                            .iter()
                            .filter_map(|(work_id, samples_val)| {
                                let arr = samples_val.as_array()?;
                                let samples: Vec<WorkGrowthSample> =
                                    arr.iter().filter_map(WorkGrowthSample::from_value).collect();
                                Some((work_id.clone(), samples))
                            })
                            .collect();
                        Some((acc_id.clone(), parsed_works))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn follower_review_notes(&self) -> Vec<Map<String, Value>> {
        self.raw
            .get("followerReviewNotes")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|v| v.as_object().cloned()).collect())
            .unwrap_or_default()
    }

    pub fn work_reviews(&self) -> BTreeMap<String, WorkReviewNote> {
        self.raw
            .get("workReviews")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| WorkReviewNote::from_value(v).map(|r| (k.clone(), r)))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn publish_schedules(&self) -> Vec<PublishScheduleRecord> {
        self.raw
            .get("publishSchedules")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(PublishScheduleRecord::from_value)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn upsert_publish_schedule(&mut self, record: &PublishScheduleRecord) {
        let mut arr = self
            .raw
            .get("publishSchedules")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if let Some(pos) = arr
            .iter()
            .position(|v| v.get("id").and_then(|x| x.as_str()) == Some(record.id.as_str()))
        {
            let existing = arr[pos].as_object();
            arr[pos] = record.to_value_preserving(existing);
        } else {
            arr.push(record.to_value_preserving(None));
        }
        self.raw
            .insert("publishSchedules".into(), Value::Array(arr));
    }

    pub fn benchmark_accounts(&self) -> Vec<BenchmarkAccount> {
        self.raw
            .get("benchmarkAccounts")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(BenchmarkAccount::from_value)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn benchmark_snapshots(&self) -> BTreeMap<String, Vec<BenchmarkSnapshot>> {
        self.raw
            .get("benchmarkSnapshots")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| {
                        let arr = v.as_array()?;
                        Some((
                            k.clone(),
                            arr.iter()
                                .filter_map(BenchmarkSnapshot::from_value)
                                .collect(),
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn benchmark_works(&self) -> BTreeMap<String, BenchmarkWorksCache> {
        self.raw
            .get("benchmarkWorks")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| {
                        BenchmarkWorksCache::from_value(v).map(|w| (k.clone(), w))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn benchmark_videos(&self) -> Vec<BenchmarkVideo> {
        self.raw
            .get("benchmarkVideos")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(BenchmarkVideo::from_value).collect())
            .unwrap_or_default()
    }

    pub fn upsert_benchmark_video(&mut self, video: &BenchmarkVideo) {
        let mut arr = self
            .raw
            .get("benchmarkVideos")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if let Some(pos) = arr
            .iter()
            .position(|v| v.get("id").and_then(|x| x.as_str()) == Some(video.id.as_str()))
        {
            let existing = arr[pos].as_object();
            arr[pos] = video.to_value_preserving(existing);
        } else {
            arr.push(video.to_value_preserving(None));
        }
        self.raw
            .insert("benchmarkVideos".into(), Value::Array(arr));
    }
}

pub(crate) fn decode_state_object(bytes: &[u8]) -> Result<Map<String, Value>, StateError> {
    let parsed: Value = serde_json::from_slice(bytes)
        .map_err(|err| StateError::CorruptState(format!("invalid JSON in state: {err}")))?;
    match parsed {
        Value::Object(map) => Ok(map),
        _ => Err(StateError::CorruptState("state JSON root must be an object".into())),
    }
}

fn set_or_omit_string(map: &mut Map<String, Value>, key: &str, value: Option<&str>) {
    match value {
        Some(s) => {
            map.insert(key.into(), Value::String(s.to_string()));
        }
        None => {
            map.remove(key);
        }
    }
}

fn set_or_omit_i64(map: &mut Map<String, Value>, key: &str, value: Option<i64>) {
    match value {
        Some(n) => {
            map.insert(key.into(), json!(n));
        }
        None => {
            map.remove(key);
        }
    }
}

fn set_or_omit_epoch(map: &mut Map<String, Value>, key: &str, value: Option<DateTime<Utc>>) {
    match value {
        Some(dt) => {
            let secs = dt.timestamp() as f64 + (dt.timestamp_subsec_nanos() as f64 / 1e9);
            if let Some(num) = Number::from_f64(secs) {
                map.insert(key.into(), Value::Number(num));
            }
        }
        None => {
            map.remove(key);
        }
    }
}

fn set_optional_preserving_null(map: &mut Map<String, Value>, key: &str, value: Option<&str>) {
    match value {
        Some(s) if !s.is_empty() => {
            map.insert(key.into(), Value::String(s.to_string()));
        }
        _ => {
            if matches!(map.get(key), Some(Value::Null)) {
                // Preserve explicit `null` if it was already `null`.
            } else {
                map.remove(key);
            }
        }
    }
}

fn set_optional_i64_preserving_null(map: &mut Map<String, Value>, key: &str, value: Option<i64>) {
    match value {
        Some(n) => {
            map.insert(key.into(), json!(n));
        }
        None => {
            if matches!(map.get(key), Some(Value::Null)) {
                // Preserve explicit `null`.
            } else {
                map.remove(key);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_state_does_not_seed_personal_presets() {
        let state = WorkspaceState::empty("isolated:init");
        state.validate_v2_envelope().unwrap();
        assert!(state.accounts().is_empty());
        assert_eq!(state.raw.get("accountPresetsSeeded"), Some(&json!(true)));
        let serialized = serde_json::to_string(&Value::Object(state.raw)).unwrap();
        assert!(!serialized.contains("墨点实验室"));
        assert!(!serialized.contains("莫扬"));
    }

    #[test]
    fn follower_works_parses_both_objects_and_legacy_tuples() {
        let raw = json!({
            "followerWorks": {
                "acc_1": [
                    {
                        "id": "w1",
                        "title": "Modern Title",
                        "publishedAt": 1_763_942_400_i64,
                        "views": 100,
                        "saves": 12
                    },
                    ["w2", "Legacy Title · 播放 500 · 赞 20"]
                ]
            }
        });
        let state = WorkspaceState {
            raw: raw.as_object().unwrap().clone(),
            snapshot: CoreSnapshot {
                state_id: "s".into(),
                revision: 0,
                hash: String::new(),
            },
        };
        let works = state.follower_works("acc_1");
        assert_eq!(works.len(), 2);
        assert_eq!(works[0].work.id, "w1");
        assert_eq!(works[0].work.collects, Some(12));
        assert_eq!(works[1].work.id, "w2");
        assert_eq!(works[1].work.title, "Legacy Title");
    }
}
