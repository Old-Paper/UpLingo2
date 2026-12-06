use super::benchmark_texts::{
    self, benchmark_text_filename, validate_existing_benchmark_texts_dir_safe,
};
use super::numeric::{
    format_iso_utc_millis, format_iso_utc_seconds, is_valid_civil_day, parse_flexible_date,
    ChineseNumberParser, MetricCeiling,
};
use super::{
    AccountCsvMapping, AccountRecord, AccountSnapshotRecord, AccountSnapshotStatus,
    BenchmarkAccount, BenchmarkVideo, BenchmarkVideoDownloadState, CachedFollowerWork,
    FollowerWork, PlatformBinding, PublishScheduleRecord, PublishScheduleStatus, StateError,
    WorkGrowthSample, WorkReviewNote, WorksListState, WorkspaceState, WorkspaceStore,
    BENCHMARK_PLATFORMS,
};
use chrono::{DateTime, Local, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const FOLLOWER_WORKS_KEPT: usize = 500;
pub const BENCHMARK_ACCOUNT_LIMIT: usize = 20;
pub const BENCHMARK_SNAPSHOTS_KEPT: usize = 180;
pub const BENCHMARK_WORKS_KEPT: usize = 30;
pub const BENCHMARK_VIDEO_LIMIT: usize = 200;
pub const WORK_HISTORY_WINDOW_SECS: i64 = 30 * 86_400;
pub const WORK_HISTORY_MERGE_SECS: i64 = 3 * 3_600;
pub const WORK_HISTORY_MAX_SAMPLES: usize = 45;
pub const WORK_HISTORY_KEEP_FOR_SECS: i64 = 120 * 86_400;
pub const MAX_LOCAL_BENCHMARK_VIDEO_BYTES: u64 = 500 * 1024 * 1024;

type WorkHistoryInput = (String, Option<DateTime<Utc>>, BTreeMap<String, i64>);
type ParsedCsvMetrics = (String, i64, Option<i64>, Option<i64>, Option<i64>);

pub fn normalize_platform_name(raw: &str) -> String {
    let trimmed = raw.trim();
    match trimmed {
        "B站" | "b站" => "B站".into(),
        "小红书" => "小红书".into(),
        "抖音" => "抖音".into(),
        "视频号" => "视频号".into(),
        "YouTube" => "YouTube".into(),
        "TikTok" => "TikTok".into(),
        "X" => "X".into(),
        "Instagram" => "Instagram".into(),
        _ => match trimmed.to_ascii_lowercase().as_str() {
            "bilibili" => "B站".into(),
            "xiaohongshu" | "xhs" => "小红书".into(),
            "douyin" => "抖音".into(),
            "wechatchannels" | "wechat_channels" | "wechat" | "channels" | "shipinhao" => {
                "视频号".into()
            }
            "youtube" | "yt" => "YouTube".into(),
            "tiktok" => "TikTok".into(),
            "x" | "twitter" => "X".into(),
            "instagram" | "ig" => "Instagram".into(),
            _ => trimmed.to_string(),
        },
    }
}

pub fn is_platform_without_public_plays(platform: &str) -> bool {
    matches!(
        normalize_platform_name(platform).as_str(),
        "抖音" | "小红书" | "视频号"
    )
}

pub fn local_civil_day(now: DateTime<Utc>) -> String {
    now.with_timezone(&Local).format("%Y-%m-%d").to_string()
}

pub fn parse_snapshot_time(iso: &str) -> Option<DateTime<Utc>> {
    let trimmed = iso.trim();
    if trimmed.is_empty() {
        return None;
    }
    DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

fn format_audit_note(snap: &AccountSnapshotRecord) -> String {
    let time_label = if let Some(dt) = parse_snapshot_time(&snap.captured_at) {
        dt.with_timezone(&Local).format("%m-%d %H:%M").to_string()
    } else {
        snap.date.clone()
    };
    let mut parts = vec![format!("粉丝={}", snap.followers)];
    if let Some(v) = snap.views {
        parts.push(format!("播放={v}"));
    }
    if let Some(l) = snap.likes {
        parts.push(format!("获赞={l}"));
    }
    if let Some(w) = snap.works {
        parts.push(format!("作品={w}"));
    }
    parts.push(format!("来源={}", snap.source));
    format!("覆盖前({time_label}): {}", parts.join(", "))
}

#[derive(Debug, Clone)]
pub struct DeletedAccountTombstone {
    pub undo_id: String,
    pub account_id: String,
    pub display_name: String,
    pub state_id: String,
    pub array_rows: BTreeMap<String, Vec<(usize, Value)>>,
    pub map_entries: BTreeMap<String, BTreeMap<String, Value>>,
    pub avatar_file: Option<(PathBuf, Vec<u8>)>,
}

#[derive(Debug, Clone)]
pub struct RemovedBenchmarkAccountTombstone {
    pub id: String,
    pub state_id: String,
    pub account_raw: Value,
    pub snapshots_raw: Option<Value>,
    pub works_raw: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct DeletedBenchmarkVideoTombstone {
    pub id: String,
    pub state_id: String,
    pub video_raw: Value,
    pub safe_files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishScheduleRollbackItem {
    pub id: String,
    pub scheduled_day: String,
    pub status: String,
    pub triage_state: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PrioritizePublishScheduleOutcome {
    pub prioritized: PublishScheduleRecord,
    pub created_id: Option<String>,
    pub shifted_count: usize,
    pub rollback: Vec<PublishScheduleRollbackItem>,
}

#[derive(Debug, Clone, Default)]
pub struct PublishScheduleCreateExtras<'a> {
    pub origin_type: Option<&'a str>,
    pub benchmark_clip_range: Option<[f64; 2]>,
    pub hook_archetype: Option<&'a str>,
    pub platform_variants: Option<BTreeMap<String, String>>,
    pub triage_state: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct PrioritizePublishCreateInput<'a> {
    pub title: &'a str,
    pub brand: &'a str,
    pub platforms: Vec<String>,
    pub notes: Option<&'a str>,
    pub benchmark_video_id: Option<&'a str>,
    pub extras: PublishScheduleCreateExtras<'a>,
}

#[derive(Debug, Clone, Default)]
pub struct PublishScheduleUpdateExtras<'a> {
    pub origin_type: Option<Option<&'a str>>,
    pub benchmark_clip_range: Option<Option<[f64; 2]>>,
    pub hook_archetype: Option<Option<&'a str>>,
    pub platform_variants: Option<Option<BTreeMap<String, String>>>,
    pub triage_state: Option<Option<&'a str>>,
}

fn clean_opt_str(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn clean_clip_range(raw: Option<[f64; 2]>) -> Option<[f64; 2]> {
    raw.filter(|[s, e]| s.is_finite() && e.is_finite() && *s >= 0.0 && *e >= *s)
}

fn clean_platform_variants(
    raw: Option<BTreeMap<String, String>>,
) -> Option<BTreeMap<String, String>> {
    let raw = raw?;
    let mut out = BTreeMap::new();
    for (k, v) in raw {
        let plat = normalize_platform_name(&k);
        let val = v.trim();
        if !plat.is_empty() && !val.is_empty() {
            out.insert(plat, val.to_string());
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn resolved_schedule_title_for_platform<'a>(
    schedule: &'a PublishScheduleRecord,
    plat_norm: &str,
) -> &'a str {
    schedule
        .platform_variants
        .as_ref()
        .and_then(|variants| {
            variants.iter().find_map(|(k, v)| {
                (normalize_platform_name(k) == plat_norm)
                    .then(|| v.trim())
                    .filter(|s| !s.is_empty())
            })
        })
        .unwrap_or(schedule.title.as_str())
}

#[derive(Debug, Clone)]
pub struct RecordSnapshotParams {
    pub account_id: String,
    pub date: String,
    pub followers: i64,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub works: Option<i64>,
    pub source: String,
    pub captured_at: Option<String>,
    pub status_override: Option<AccountSnapshotStatus>,
    pub submitted_by: Option<String>,
    pub submitted_at: Option<String>,
    pub replace_snapshot_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordSnapshotOutcome {
    pub snapshot: Option<AccountSnapshotRecord>,
    pub kept_existing: bool,
    pub conflict_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingSnapshotView {
    pub snapshot: AccountSnapshotRecord,
    pub newer_active_conflict: Option<AccountSnapshotRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInboxScanReport {
    pub imported_count: usize,
    pub rejected_files: Vec<String>,
    pub processed_files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelimitedRow {
    pub line_number: usize,
    pub fields: Vec<String>,
    pub raw: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelimitedTable {
    pub headers: Vec<String>,
    pub rows: Vec<DelimitedRow>,
}

impl DelimitedTable {
    pub fn parse(raw_text: &str, separator: Option<char>) -> Result<Self, String> {
        let mut text = raw_text.to_string();
        if text.starts_with('\u{FEFF}') {
            text.remove(0);
        }
        // Normalize CRLF and bare CR to LF so line tracking and quotes behave identically on all OSes.
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let first_line = normalized
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("");
        let delimiter = separator.unwrap_or_else(|| {
            if !first_line.contains(',') && first_line.contains('\t') {
                '\t'
            } else {
                ','
            }
        });

        let mut parsed_records: Vec<DelimitedRow> = Vec::new();
        let chars: Vec<(usize, char)> = normalized.char_indices().collect();
        let mut idx = 0usize;
        let mut record_start_byte = 0usize;
        let mut current_fields: Vec<String> = Vec::new();
        let mut current_cell = String::new();
        let mut in_quotes = false;
        let mut line_num = 1usize;
        let mut record_start_line = 1usize;

        while idx < chars.len() {
            let (byte_pos, ch) = chars[idx];
            if in_quotes {
                if ch == '"' {
                    if idx + 1 < chars.len() && chars[idx + 1].1 == '"' {
                        current_cell.push('"');
                        idx += 2;
                        continue;
                    }
                    in_quotes = false;
                } else {
                    if ch == '\n' {
                        line_num += 1;
                    }
                    current_cell.push(ch);
                }
            } else if ch == '"' {
                in_quotes = true;
            } else if ch == delimiter {
                current_fields.push(current_cell.trim().to_string());
                current_cell.clear();
            } else if ch == '\n' {
                current_fields.push(current_cell.trim().to_string());
                current_cell.clear();
                if current_fields.iter().any(|f| !f.is_empty()) {
                    parsed_records.push(DelimitedRow {
                        line_number: record_start_line,
                        fields: std::mem::take(&mut current_fields),
                        raw: normalized[record_start_byte..byte_pos].to_string(),
                    });
                } else {
                    current_fields.clear();
                }
                line_num += 1;
                record_start_line = line_num;
                record_start_byte = byte_pos + ch.len_utf8();
            } else {
                current_cell.push(ch);
            }
            idx += 1;
        }

        if in_quotes {
            return Err(format!(
                "第{record_start_line}行有未闭合的双引号，请修正后重新选文件。"
            ));
        }

        if !current_cell.is_empty() || !current_fields.is_empty() {
            current_fields.push(current_cell.trim().to_string());
            if current_fields.iter().any(|f| !f.is_empty()) {
                parsed_records.push(DelimitedRow {
                    line_number: record_start_line,
                    fields: current_fields,
                    raw: normalized[record_start_byte..].to_string(),
                });
            }
        }

        let Some(first) = parsed_records.first() else {
            return Ok(Self {
                headers: Vec::new(),
                rows: Vec::new(),
            });
        };
        let headers: Vec<String> = first.fields.iter().map(|h| h.trim().to_string()).collect();
        let rows = parsed_records.into_iter().skip(1).collect();
        Ok(Self { headers, rows })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreviewRow {
    pub line_number: usize,
    pub date: String,
    pub followers: i64,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub works: Option<i64>,
    pub will_overwrite: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvInvalidRow {
    pub line_number: usize,
    pub reason: String,
    pub raw_summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvImportPreview {
    pub headers: Vec<String>,
    pub valid_rows: Vec<CsvPreviewRow>,
    pub invalid_rows: Vec<CsvInvalidRow>,
    pub will_insert_count: usize,
    pub will_overwrite_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewStepStatus {
    Todo,
    Partial,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkReviewChecklist {
    pub step1_compare: ReviewStepStatus,
    pub step2_watch: ReviewStepStatus,
    pub step3_notes: ReviewStepStatus,
}

pub fn compute_review_checklist(root_dir: &Path, note: Option<&WorkReviewNote>) -> WorkReviewChecklist {
    let has_local_video = note
        .and_then(|n| n.local_video_path.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some_and(|raw| {
            let p = Path::new(raw);
            let resolved = if p.is_absolute() {
                p.to_path_buf()
            } else {
                root_dir.join(p)
            };
            resolved.is_file()
        });

    let non_empty_notes = note.map_or(0, |n| {
        let mut c = 0;
        if !n.shortcomings.trim().is_empty() {
            c += 1;
        }
        if !n.improvements.trim().is_empty() {
            c += 1;
        }
        c
    });

    let step3_notes = match non_empty_notes {
        0 => ReviewStepStatus::Todo,
        1 => ReviewStepStatus::Partial,
        _ => ReviewStepStatus::Done,
    };

    WorkReviewChecklist {
        step1_compare: ReviewStepStatus::Done,
        step2_watch: if has_local_video {
            ReviewStepStatus::Done
        } else {
            ReviewStepStatus::Todo
        },
        step3_notes,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedWorkView {
    pub id: String,
    pub work_id: String,
    pub account_id: String,
    pub brand: String,
    pub platform: String,
    pub title: String,
    pub url: Option<String>,
    pub published_at: Option<String>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarScheduleEntry {
    pub day: String,
    pub account_id: Option<String>,
    pub brand: String,
    pub platform: String,
    pub title: String,
    pub state: String,
    pub schedule_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconciledSchedulesResult {
    pub reconciled: BTreeMap<String, BTreeMap<String, PublishedWorkView>>,
    pub calendar_entries: Vec<CalendarScheduleEntry>,
}

impl WorkspaceState {
    pub fn find_account(&self, id: &str) -> Option<AccountRecord> {
        self.accounts().into_iter().find(|a| a.id == id)
    }

    /// Removes historical `api:TikHub` placeholder `followers == 0` snapshots written for WeChat Channels
    /// accounts before public-profile zero counts were rejected, preserving manual & browser-captured counts.
    pub fn prune_wechat_placeholder_zero_snapshots(&mut self) -> usize {
        let wechat_ids: HashSet<String> = self
            .accounts()
            .into_iter()
            .filter(|a| normalize_platform_name(&a.platform) == "视频号")
            .map(|a| a.id)
            .collect();
        if wechat_ids.is_empty() {
            return 0;
        }
        let rows = self
            .raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let before_count = rows.len();
        let kept: Vec<Value> = rows
            .into_iter()
            .filter(|val| {
                let Some(rec) = AccountSnapshotRecord::from_value(val) else {
                    return true;
                };
                !(wechat_ids.contains(&rec.account_id)
                    && rec.source == "api:TikHub"
                    && rec.followers == 0)
            })
            .collect();
        let removed = before_count.saturating_sub(kept.len());
        if removed > 0 {
            self.set_account_snapshots_raw(kept);
        }
        removed
    }

    pub fn status_guarding_zero(
        &self,
        status: AccountSnapshotStatus,
        followers: i64,
        account_id: &str,
        source: &str,
        date: &str,
    ) -> AccountSnapshotStatus {
        if status != AccountSnapshotStatus::Active || followers != 0 || source == "manual" {
            return status;
        }
        let had_followers = self.account_snapshots().into_iter().any(|row| {
            row.account_id == account_id
                && row.status == AccountSnapshotStatus::Active
                && row.followers > 0
                && row.date.as_str() <= date
        });
        if had_followers {
            AccountSnapshotStatus::Pending
        } else {
            status
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn browser_capture_keeps(
        &self,
        source: &str,
        account_id: &str,
        date: &str,
        followers: i64,
        captured_at: &str,
        status: &mut AccountSnapshotStatus,
        today: &str,
    ) -> Option<AccountSnapshotRecord> {
        if !source.starts_with("browser:") || *status != AccountSnapshotStatus::Active {
            return None;
        }
        let live = self.account_snapshots().into_iter().find(|r| {
            r.account_id == account_id
                && r.date == date
                && r.status == AccountSnapshotStatus::Active
        })?;

        if live.source == "manual" {
            if live.followers == followers {
                return Some(live);
            }
            *status = AccountSnapshotStatus::Pending;
            return None;
        }

        let is_youtube = self
            .find_account(account_id)
            .is_some_and(|a| normalize_platform_name(&a.platform) == "YouTube");
        let rounded_public_count = live.source == "api:TikHub" && is_youtube;
        if date < today && !rounded_public_count {
            return Some(live);
        }

        if let (Some(live_at), Some(in_at)) = (
            parse_snapshot_time(&live.captured_at),
            parse_snapshot_time(captured_at),
        ) {
            if live_at > in_at {
                return Some(live);
            }
        }
        None
    }

    pub fn newer_active(&self, pending: &AccountSnapshotRecord) -> Option<AccountSnapshotRecord> {
        let live = self.account_snapshots().into_iter().find(|r| {
            r.account_id == pending.account_id
                && r.date == pending.date
                && r.status == AccountSnapshotStatus::Active
        })?;
        let live_at = parse_snapshot_time(&live.captured_at)?;
        let pending_at = parse_snapshot_time(&pending.captured_at)?;
        if live_at > pending_at {
            Some(live)
        } else {
            None
        }
    }

    fn set_account_snapshots_raw(&mut self, rows: Vec<Value>) {
        self.raw
            .insert("accountSnapshots".into(), Value::Array(rows));
    }

    fn drop_pending_duplicate_raw(
        rows: &mut Vec<Value>,
        account_id: &str,
        date: &str,
        source: &str,
    ) {
        rows.retain(|val| {
            let Some(rec) = AccountSnapshotRecord::from_value(val) else {
                return true;
            };
            !(rec.status == AccountSnapshotStatus::Pending
                && rec.account_id == account_id
                && rec.date == date
                && rec.source == source)
        });
    }

    fn upsert_active_snapshot_raw(
        rows: &mut Vec<Value>,
        mut incoming: AccountSnapshotRecord,
    ) -> AccountSnapshotRecord {
        incoming.status = AccountSnapshotStatus::Active;
        let existing_idx = rows.iter().position(|val| {
            AccountSnapshotRecord::from_value(val).is_some_and(|rec| {
                rec.account_id == incoming.account_id
                    && rec.date == incoming.date
                    && rec.status == AccountSnapshotStatus::Active
            })
        });

        if let Some(pos) = existing_idx {
            let existing_map = rows[pos].as_object().cloned();
            if let Some(prev) = AccountSnapshotRecord::from_value(&rows[pos]) {
                let audit = format_audit_note(&prev);
                let mut notes = Vec::new();
                if !prev.previous_values_note.trim().is_empty() {
                    notes.push(prev.previous_values_note.trim().to_string());
                }
                if !incoming.previous_values_note.trim().is_empty() {
                    notes.push(incoming.previous_values_note.trim().to_string());
                }
                notes.push(audit);
                incoming.previous_values_note = notes.join("; ");

                let replaces_all = incoming.source == "manual";
                if !replaces_all {
                    if incoming.views.is_none() {
                        incoming.views = prev.views;
                    }
                    if incoming.likes.is_none() {
                        incoming.likes = prev.likes;
                    }
                    if incoming.works.is_none() {
                        incoming.works = prev.works;
                    }
                }
            }
            rows[pos] = incoming.to_value_preserving(existing_map.as_ref());
        } else {
            rows.push(incoming.to_value_preserving(None));
        }

        incoming
    }

    pub fn set_follower_attempt_day(&mut self, account_id: &str, day: &str) {
        let mut map = self
            .raw
            .get("followerAttemptDays")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        map.insert(account_id.to_string(), Value::String(day.to_string()));
        self.raw
            .insert("followerAttemptDays".into(), Value::Object(map));
    }

    pub fn set_works_fetched_day(&mut self, account_id: &str, day: &str) {
        let mut map = self
            .raw
            .get("worksFetchedDays")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        map.insert(account_id.to_string(), Value::String(day.to_string()));
        self.raw
            .insert("worksFetchedDays".into(), Value::Object(map));
    }

    fn clear_works_fetched_day(&mut self, account_id: &str) -> bool {
        let Some(mut map) = self
            .raw
            .get("worksFetchedDays")
            .and_then(|v| v.as_object())
            .cloned()
        else {
            return false;
        };
        let removed = map.remove(account_id).is_some();
        if removed {
            self.raw
                .insert("worksFetchedDays".into(), Value::Object(map));
        }
        removed
    }

    #[allow(clippy::too_many_arguments)]
    pub fn merge_follower_works(
        &mut self,
        account_id: &str,
        platform: &str,
        binding: &str,
        list_key_suffix: Option<&str>,
        works: Vec<FollowerWork>,
        list_state: WorksListState,
        observed_at: DateTime<Utc>,
    ) -> usize {
        let owner_tag = format!("{}:{binding}", normalize_platform_name(platform));
        let mut owners = self
            .raw
            .get("followerWorksOwners")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let owner_matches = owners
            .get(account_id)
            .and_then(|v| v.as_str())
            .is_some_and(|s| s == owner_tag);
        owners.insert(account_id.to_string(), Value::String(owner_tag));
        self.raw
            .insert("followerWorksOwners".into(), Value::Object(owners));

        let existing_cached = if owner_matches {
            self.follower_works(account_id)
        } else {
            Vec::new()
        };

        let existing_raw_map: HashMap<String, Map<String, Value>> = if owner_matches {
            self.raw
                .get("followerWorks")
                .and_then(|v| v.as_object())
                .and_then(|obj| obj.get(account_id))
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            let obj = v.as_object()?;
                            let id = obj.get("id")?.as_str()?.to_string();
                            Some((id, obj.clone()))
                        })
                        .collect()
                })
                .unwrap_or_default()
        } else {
            HashMap::new()
        };

        let mut by_id: HashMap<String, CachedFollowerWork> = existing_cached
            .into_iter()
            .map(|c| (c.work.id.clone(), c))
            .collect();

        let hide_zero_plays = is_platform_without_public_plays(platform);
        let mut history_inputs: Vec<WorkHistoryInput> = Vec::new();

        for (idx, mut incoming) in works.into_iter().enumerate() {
            if hide_zero_plays && incoming.views == Some(0) {
                incoming.views = None;
            }
            let mut prev_vals = BTreeMap::new();
            if let Some(old) = by_id.get(&incoming.id) {
                if let Some(v) = old.work.views {
                    prev_vals.insert("views".to_string(), v);
                }
                if let Some(v) = old.work.likes {
                    prev_vals.insert("likes".to_string(), v);
                }
                if let Some(v) = old.work.comments {
                    prev_vals.insert("comments".to_string(), v);
                }
                if let Some(v) = old.work.shares {
                    prev_vals.insert("shares".to_string(), v);
                }
                if let Some(v) = old.work.collects {
                    prev_vals.insert("collects".to_string(), v);
                }
                if incoming.published_at.is_none() {
                    incoming.published_at = old.work.published_at;
                }
                if incoming.url.is_none() {
                    incoming.url = old.work.url.clone();
                }
                if incoming.views.is_none() {
                    incoming.views = old.work.views;
                }
                if incoming.likes.is_none() {
                    incoming.likes = old.work.likes;
                }
                if incoming.comments.is_none() {
                    incoming.comments = old.work.comments;
                }
                if incoming.shares.is_none() {
                    incoming.shares = old.work.shares;
                }
                if incoming.collects.is_none() {
                    incoming.collects = old.work.collects;
                }
            }

            let mut hist_vals = BTreeMap::new();
            if let Some(v) = incoming.views {
                if !(hide_zero_plays && v == 0) {
                    hist_vals.insert("views".to_string(), v);
                }
            }
            if let Some(v) = incoming.likes {
                hist_vals.insert("likes".to_string(), v);
            }
            if let Some(v) = incoming.comments {
                hist_vals.insert("comments".to_string(), v);
            }
            if let Some(v) = incoming.shares {
                hist_vals.insert("shares".to_string(), v);
            }
            if let Some(v) = incoming.collects {
                hist_vals.insert("saves".to_string(), v);
            }
            history_inputs.push((incoming.id.clone(), incoming.published_at, hist_vals));

            let cached = CachedFollowerWork {
                work: incoming.clone(),
                fetched_at: Some(observed_at),
                previous_values: if prev_vals.is_empty() {
                    None
                } else {
                    Some(prev_vals)
                },
                page_index: Some(idx as i64),
            };
            by_id.insert(incoming.id, cached);
        }

        let mut merged: Vec<CachedFollowerWork> = by_id.into_values().collect();
        merged.sort_by(|a, b| {
            b.work
                .published_at
                .cmp(&a.work.published_at)
                .then_with(|| a.page_index.cmp(&b.page_index))
                .then_with(|| a.work.id.cmp(&b.work.id))
        });
        merged.truncate(FOLLOWER_WORKS_KEPT);
        let kept_count = merged.len();

        let serialized: Vec<Value> = merged
            .iter()
            .map(|c| c.to_value_preserving(existing_raw_map.get(&c.work.id)))
            .collect();
        let mut fw_map = self
            .raw
            .get("followerWorks")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        fw_map.insert(account_id.to_string(), Value::Array(serialized));
        self.raw.insert("followerWorks".into(), Value::Object(fw_map));

        // Update followerWorksLists
        let list_key = match list_key_suffix {
            Some(sfx) if !sfx.is_empty() => format!("{account_id}{sfx}"),
            _ => account_id.to_string(),
        };
        let mut lists_map = self
            .raw
            .get("followerWorksLists")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let mut state_obj = Map::new();
        state_obj.insert("binding".into(), Value::String(list_state.binding));
        state_obj.insert(
            "seen".into(),
            Value::Array(list_state.seen.into_iter().map(Value::String).collect()),
        );
        state_obj.insert("complete".into(), Value::Bool(list_state.complete));
        if let Some(resume) = list_state.resume {
            let mut rm = Map::new();
            for (k, v) in resume {
                rm.insert(k, Value::String(v));
            }
            state_obj.insert("resume".into(), Value::Object(rm));
        }
        if let Some(retry_after) = list_state.retry_after {
            state_obj.insert(
                "retryAfter".into(),
                Value::String(format_iso_utc_seconds(retry_after)),
            );
        }
        lists_map.insert(list_key, Value::Object(state_obj));
        self.raw
            .insert("followerWorksLists".into(), Value::Object(lists_map));

        // Update followerWorkHistory
        self.append_work_growth_history(account_id, &history_inputs, observed_at, owner_matches);

        kept_count
    }

    fn append_work_growth_history(
        &mut self,
        account_id: &str,
        works: &[WorkHistoryInput],
        observed_at: DateTime<Utc>,
        preserve_existing: bool,
    ) {
        let mut all_hist = self
            .raw
            .get("followerWorkHistory")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();

        let existing_account = if preserve_existing {
            all_hist
                .get(account_id)
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default()
        } else {
            Map::new()
        };

        let mut next_account = Map::new();
        for (work_id, rows_val) in existing_account {
            let Some(arr) = rows_val.as_array() else {
                continue;
            };
            let samples: Vec<WorkGrowthSample> =
                arr.iter().filter_map(WorkGrowthSample::from_value).collect();
            if let Some(last) = samples.last() {
                if observed_at.signed_duration_since(last.at).num_seconds()
                    <= WORK_HISTORY_KEEP_FOR_SECS
                {
                    next_account.insert(work_id, Value::Array(arr.clone()));
                }
            }
        }

        for (work_id, published_opt, values) in works {
            let Some(published) = published_opt else {
                continue;
            };
            if values.is_empty() {
                continue;
            }
            let age = observed_at.signed_duration_since(*published).num_seconds();
            if !(0..=WORK_HISTORY_WINDOW_SECS).contains(&age) {
                continue;
            }
            let merge_secs = if age < 2 * 3_600 {
                10 * 60
            } else if age < 24 * 3_600 {
                90 * 60
            } else {
                WORK_HISTORY_MERGE_SECS
            };
            let mut samples: Vec<WorkGrowthSample> = next_account
                .get(work_id)
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(WorkGrowthSample::from_value)
                        .filter(|s| s.at < observed_at)
                        .collect()
                })
                .unwrap_or_default();

            if let Some(last) = samples.last() {
                if observed_at.signed_duration_since(last.at).num_seconds() < merge_secs {
                    samples.pop();
                }
            }
            samples.push(WorkGrowthSample {
                at: observed_at,
                values: values.clone(),
            });
            if samples.len() > WORK_HISTORY_MAX_SAMPLES {
                let start = samples.len() - WORK_HISTORY_MAX_SAMPLES;
                samples.drain(0..start);
            }
            let encoded: Vec<Value> = samples
                .into_iter()
                .map(|s| {
                    let mut m = Map::new();
                    m.insert("at".into(), Value::String(format_iso_utc_seconds(s.at)));
                    for (k, v) in s.values {
                        m.insert(k, json!(v));
                    }
                    Value::Object(m)
                })
                .collect();
            next_account.insert(work_id.clone(), Value::Array(encoded));
        }

        all_hist.insert(account_id.to_string(), Value::Object(next_account));
        self.raw
            .insert("followerWorkHistory".into(), Value::Object(all_hist));
    }

    pub fn all_published_works(&self) -> Vec<PublishedWorkView> {
        let bindings = self.platform_bindings();
        let owners = self.follower_works_owners();
        let mut out = Vec::new();

        for account in self.accounts() {
            let platform_norm = normalize_platform_name(&account.platform);
            let Some(binding) = bindings.get(&account.id) else {
                continue;
            };
            if normalize_platform_name(&binding.platform) != platform_norm {
                continue;
            }
            let expected_owner = format!("{platform_norm}:{}", binding.id);
            if owners.get(&account.id).map(String::as_str) != Some(expected_owner.as_str()) {
                continue;
            }
            let hide_zero_plays = is_platform_without_public_plays(&platform_norm);
            for cached in self.follower_works(&account.id) {
                let w = cached.work;
                let views = if hide_zero_plays && w.views == Some(0) {
                    None
                } else {
                    w.views
                };
                out.push(PublishedWorkView {
                    id: format!("{platform_norm}:{}", w.id),
                    work_id: w.id,
                    account_id: account.id.clone(),
                    brand: account.brand.clone(),
                    platform: platform_norm.clone(),
                    title: w.title,
                    url: w.url,
                    published_at: w.published_at.map(format_iso_utc_seconds),
                    views,
                    likes: w.likes,
                    comments: w.comments,
                    shares: w.shares,
                    collects: w.collects,
                });
            }
        }
        out
    }

    pub fn reconcile_publish_schedules(
        &self,
        works_override: Option<&[PublishedWorkView]>,
    ) -> ReconciledSchedulesResult {
        let mut schedules: Vec<PublishScheduleRecord> = self
            .publish_schedules()
            .into_iter()
            .filter(|s| !matches!(s.triage_state.as_deref(), Some("inbox" | "evergreen")))
            .collect();
        schedules.sort_by(|a, b| {
            a.scheduled_day
                .cmp(&b.scheduled_day)
                .then_with(|| a.updated_at.cmp(&b.updated_at))
                .then_with(|| a.id.cmp(&b.id))
        });

        let owned_works;
        let works = match works_override {
            Some(w) => w,
            None => {
                owned_works = self.all_published_works();
                &owned_works
            }
        };

        let candidates: Vec<&PublishedWorkView> =
            works.iter().filter(|w| w.published_at.is_some()).collect();

        // Pre-compute normalized platform, lowercase title, local civil day, and O(1) lookup indices.
        // Turning O(S * P * W) nested scans into O(W + S * P * works_within_±1_day).
        let mut work_days: Vec<Option<NaiveDate>> = Vec::with_capacity(candidates.len());
        let mut work_norm_plats: Vec<String> = Vec::with_capacity(candidates.len());
        let mut work_lower_titles: Vec<String> = Vec::with_capacity(candidates.len());
        let mut by_bp_day: HashMap<(&str, &str, NaiveDate), Vec<usize>> = HashMap::new();
        let mut by_link_id: HashMap<&str, Vec<usize>> = HashMap::new();

        for (idx, w) in candidates.iter().enumerate() {
            let local_day = w
                .published_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Local).date_naive());
            work_days.push(local_day);
            work_norm_plats.push(normalize_platform_name(&w.platform));
            work_lower_titles.push(w.title.trim().to_lowercase());
            by_link_id.entry(w.id.as_str()).or_default().push(idx);
            if w.work_id != w.id {
                by_link_id.entry(w.work_id.as_str()).or_default().push(idx);
            }
        }
        for (idx, w) in candidates.iter().enumerate() {
            if let Some(day) = work_days[idx] {
                by_bp_day
                    .entry((w.brand.as_str(), work_norm_plats[idx].as_str(), day))
                    .or_default()
                    .push(idx);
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

        let mut pairs: Vec<Pair<'_>> = Vec::new();
        let mut seen_candidate_idx: HashSet<usize> = HashSet::new();

        for schedule in &schedules {
            let Ok(sched_civil) = NaiveDate::parse_from_str(&schedule.scheduled_day, "%Y-%m-%d")
            else {
                continue;
            };
            let adjacent_days = [
                sched_civil.pred_opt(),
                Some(sched_civil),
                sched_civil.succ_opt(),
            ];
            let explicit_indices = schedule
                .linked_work_id
                .as_deref()
                .and_then(|link| by_link_id.get(link));

            let mut seen_plats: HashSet<String> = HashSet::new();
            for platform in &schedule.platforms {
                let plat_norm = normalize_platform_name(platform);
                if !seen_plats.insert(plat_norm.clone()) {
                    continue;
                }
                let clean_title =
                    resolved_schedule_title_for_platform(schedule, &plat_norm).trim().to_lowercase();
                seen_candidate_idx.clear();

                let mut consider_candidate = |idx: usize| {
                    if !seen_candidate_idx.insert(idx) {
                        return;
                    }
                    let work = candidates[idx];
                    if work.brand != schedule.brand || work_norm_plats[idx] != plat_norm {
                        return;
                    }
                    let is_explicit = schedule
                        .linked_work_id
                        .as_deref()
                        .is_some_and(|l| l == work.id || l == work.work_id);

                    let day_distance = if let Some(wd) = work_days[idx] {
                        (wd - sched_civil).num_days().abs()
                    } else {
                        i64::MAX
                    };

                    if !is_explicit && day_distance > 1 {
                        return;
                    }

                    let work_title = work_lower_titles[idx].as_str();
                    let title_score = if work_title == clean_title {
                        3
                    } else if !clean_title.is_empty()
                        && !work_title.is_empty()
                        && (work_title.contains(&clean_title) || clean_title.contains(work_title))
                    {
                        2
                    } else {
                        0
                    };
                    let explicit_score = if is_explicit { 10 } else { 0 };
                    let day_score = if day_distance == 0 { 1 } else { 0 };

                    pairs.push(Pair {
                        schedule_id: schedule.id.clone(),
                        platform: plat_norm.clone(),
                        work,
                        score: explicit_score + title_score + day_score,
                        day_distance,
                        schedule_day: schedule.scheduled_day.clone(),
                    });
                };

                for day in adjacent_days.into_iter().flatten() {
                    if let Some(bucket) =
                        by_bp_day.get(&(schedule.brand.as_str(), plat_norm.as_str(), day))
                    {
                        for &idx in bucket {
                            consider_candidate(idx);
                        }
                    }
                }
                if let Some(linked_bucket) = explicit_indices {
                    for &idx in linked_bucket {
                        consider_candidate(idx);
                    }
                }
            }
        }

        pairs.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.day_distance.cmp(&b.day_distance))
                .then_with(|| a.schedule_day.cmp(&b.schedule_day))
                .then_with(|| a.schedule_id.cmp(&b.schedule_id))
                .then_with(|| a.platform.cmp(&b.platform))
                .then_with(|| a.work.id.cmp(&b.work.id))
        });

        let mut consumed_works: HashSet<String> = HashSet::new();
        let mut reconciled: BTreeMap<String, BTreeMap<String, PublishedWorkView>> =
            BTreeMap::new();

        for pair in pairs {
            if consumed_works.contains(&pair.work.id) {
                continue;
            }
            let slot_taken = reconciled
                .get(&pair.schedule_id)
                .is_some_and(|m| m.contains_key(&pair.platform));
            if slot_taken {
                continue;
            }
            consumed_works.insert(pair.work.id.clone());
            reconciled
                .entry(pair.schedule_id)
                .or_default()
                .insert(pair.platform, pair.work.clone());
        }

        let mut accounts_by_bp: HashMap<(String, String), Vec<String>> = HashMap::new();
        for acct in self.accounts().into_iter().filter(|a| a.enabled) {
            accounts_by_bp
                .entry((acct.brand, normalize_platform_name(&acct.platform)))
                .or_default()
                .push(acct.id);
        }

        let mut calendar_entries = Vec::new();
        for schedule in &schedules {
            let matched_plats = reconciled.get(&schedule.id);
            let mut emitted_plats: HashSet<String> = HashSet::new();
            for platform in &schedule.platforms {
                let plat_norm = normalize_platform_name(platform);
                if !emitted_plats.insert(plat_norm.clone()) {
                    continue;
                }
                if matched_plats.is_some_and(|m| m.contains_key(&plat_norm)) {
                    continue;
                }
                let key = (schedule.brand.clone(), plat_norm.clone());
                let account_id = accounts_by_bp
                    .get(&key)
                    .filter(|v| v.len() == 1)
                    .and_then(|v| v.first().cloned());
                let display_title =
                    resolved_schedule_title_for_platform(schedule, &plat_norm).to_string();
                calendar_entries.push(CalendarScheduleEntry {
                    day: schedule.scheduled_day.clone(),
                    account_id,
                    brand: schedule.brand.clone(),
                    platform: plat_norm,
                    title: display_title,
                    state: "scheduled".into(),
                    schedule_id: schedule.id.clone(),
                });
            }
        }

        ReconciledSchedulesResult {
            reconciled,
            calendar_entries,
        }
    }
}

fn validate_optional_http_url(raw: Option<&str>) -> Result<String, StateError> {
    let trimmed = raw.unwrap_or("").trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(StateError::Io(
            "主页链接仅支持 http:// 或 https:// 协议。".into(),
        ));
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| {
        StateError::Io("主页链接格式无效，仅支持有效的 http:// 或 https:// 地址。".into())
    })?;
    let scheme = parsed.scheme();
    let has_valid_host = parsed
        .host_str()
        .is_some_and(|h| !h.trim().is_empty());
    if (scheme != "http" && scheme != "https") || !has_valid_host {
        return Err(StateError::Io(
            "主页链接必须包含有效的 http:// 或 https:// 主机名。".into(),
        ));
    }
    Ok(trimmed.to_string())
}

impl WorkspaceStore {
    pub fn create_account(
        &mut self,
        brand: &str,
        platform: &str,
        display_name: &str,
        url: Option<&str>,
        notes: Option<&str>,
        follower_binding_id: Option<&str>,
    ) -> Result<AccountRecord, StateError> {
        let clean_brand = brand.trim();
        let clean_platform = normalize_platform_name(platform);
        let clean_display = display_name.trim();
        if clean_brand.is_empty() {
            return Err(StateError::Io("品牌不能为空".into()));
        }
        if clean_platform.is_empty() {
            return Err(StateError::Io("平台不能为空".into()));
        }
        if clean_display.is_empty() {
            return Err(StateError::Io("显示名不能为空".into()));
        }

        let clean_url = validate_optional_http_url(url)?;

        let id = format!("acct_{}", Uuid::new_v4().hyphenated());
        let record = AccountRecord {
            id: id.clone(),
            brand: clean_brand.to_string(),
            platform: clean_platform.clone(),
            display_name: clean_display.to_string(),
            url: clean_url,
            enabled: true,
            notes: notes.unwrap_or("").trim().to_string(),
        };

        let before = self.state.clone();
        self.state.upsert_account(&record);
        if let Some(binding_id) = follower_binding_id.map(str::trim).filter(|s| !s.is_empty()) {
            let mut bindings = self
                .state
                .raw
                .get("platformBindings")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let pb = PlatformBinding {
                id: binding_id.to_string(),
                platform: clean_platform,
            };
            bindings.insert(id, pb.to_value_preserving(None));
            self.state
                .raw
                .insert("platformBindings".into(), Value::Object(bindings));
        }

        if let Err(err) = self.persist("create_account") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(record)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_account(
        &mut self,
        id: &str,
        brand: Option<&str>,
        platform: Option<&str>,
        display_name: Option<&str>,
        url: Option<&str>,
        notes: Option<&str>,
        enabled: Option<bool>,
    ) -> Result<AccountRecord, StateError> {
        let Some(mut acct) = self.state.find_account(id) else {
            return Err(StateError::Io("找不到这个账号。".into()));
        };
        let original_platform = acct.platform.clone();
        if let Some(b) = brand {
            let clean = b.trim();
            if clean.is_empty() {
                return Err(StateError::Io("品牌不能为空".into()));
            }
            acct.brand = clean.to_string();
        }
        if let Some(p) = platform {
            let clean = normalize_platform_name(p);
            if clean.is_empty() {
                return Err(StateError::Io("平台不能为空".into()));
            }
            acct.platform = clean;
        }
        if let Some(d) = display_name {
            let clean = d.trim();
            if clean.is_empty() {
                return Err(StateError::Io("显示名不能为空".into()));
            }
            acct.display_name = clean.to_string();
        }
        if let Some(u) = url {
            acct.url = validate_optional_http_url(Some(u))?;
        }
        if let Some(n) = notes {
            acct.notes = n.trim().to_string();
        }
        if let Some(e) = enabled {
            acct.enabled = e;
        }

        let before = self.state.clone();
        self.state.upsert_account(&acct);
        if acct.platform != original_platform {
            self.state_mut().clear_works_fetched_day(id);
        }
        if let Err(err) = self.persist("update_account") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(acct)
    }

    pub fn set_account_enabled(
        &mut self,
        id: &str,
        enabled: bool,
    ) -> Result<AccountRecord, StateError> {
        self.update_account(id, None, None, None, None, None, Some(enabled))
    }

    pub fn rename_brand(&mut self, from: &str, to: &str) -> Result<Vec<AccountRecord>, StateError> {
        let clean_from = from.trim();
        let clean_to = to.trim();
        if clean_from.is_empty() || clean_to.is_empty() || clean_from == clean_to {
            return Err(StateError::Io("品牌名无效或未变更。".into()));
        }

        let existing = self.state.accounts();
        if !existing.iter().any(|a| a.brand == clean_from) {
            return Err(StateError::Io("找不到需要重命名的品牌。".into()));
        }
        if existing.iter().any(|a| a.brand == clean_to) {
            return Err(StateError::Io("目标品牌名称已存在。".into()));
        }

        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("accounts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        for item in &mut arr {
            if let Some(obj) = item.as_object_mut() {
                if obj.get("brand").and_then(|v| v.as_str()) == Some(clean_from) {
                    obj.insert("brand".into(), Value::String(clean_to.to_string()));
                }
            }
        }
        self.state.raw.insert("accounts".into(), Value::Array(arr));

        if let Err(err) = self.persist("rename_brand") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(self.state.accounts())
    }

    pub fn delete_account_for_undo(
        &mut self,
        id: &str,
    ) -> Result<DeletedAccountTombstone, StateError> {
        let Some(target) = self.state.find_account(id) else {
            return Err(StateError::Io("找不到这个账号。".into()));
        };

        let before = self.state.clone();
        let state_id = self.snapshot().state_id.clone();

        let mut removed_release_ids: HashSet<String> = HashSet::new();
        if let Some(releases) = self.state.raw.get("releases").and_then(|v| v.as_array()) {
            for r in releases {
                if r.get("accountId").and_then(|v| v.as_str()) == Some(id) {
                    if let Some(rid) = r.get("id").and_then(|v| v.as_str()) {
                        removed_release_ids.insert(rid.to_string());
                    }
                }
            }
        }

        let mut array_rows: BTreeMap<String, Vec<(usize, Value)>> = BTreeMap::new();
        let keys: Vec<String> = self.state.raw.keys().cloned().collect();
        for key in keys {
            let Some(arr) = self.state.raw.get(&key).and_then(|v| v.as_array()).cloned() else {
                continue;
            };
            let mut kept = Vec::with_capacity(arr.len());
            let mut removed = Vec::new();
            for (idx, row) in arr.into_iter().enumerate() {
                let matches = if key == "accounts" {
                    row.get("id").and_then(|v| v.as_str()) == Some(id)
                } else if key == "metricSnapshots" {
                    row.get("accountId").and_then(|v| v.as_str()) == Some(id)
                        || row
                            .get("releaseId")
                            .and_then(|v| v.as_str())
                            .is_some_and(|rid| removed_release_ids.contains(rid))
                } else {
                    row.get("accountId").and_then(|v| v.as_str()) == Some(id)
                };
                if matches {
                    removed.push((idx, row));
                } else {
                    kept.push(row);
                }
            }
            if !removed.is_empty() {
                array_rows.insert(key.clone(), removed);
                self.state.raw.insert(key, Value::Array(kept));
            }
        }

        let mut map_entries: BTreeMap<String, BTreeMap<String, Value>> = BTreeMap::new();
        let prefix = format!("{id}#");
        for map_key in [
            "followerWorks",
            "followerWorksOwners",
            "followerWorksLists",
            "followerAttemptDays",
            "worksFetchedDays",
            "platformBindings",
            "followerWorkHistory",
        ] {
            let Some(mut map) = self
                .state
                .raw
                .get(map_key)
                .and_then(|v| v.as_object())
                .cloned()
            else {
                continue;
            };
            let mut removed = BTreeMap::new();
            if let Some(v) = map.remove(id) {
                removed.insert(id.to_string(), v);
            }
            if map_key == "followerWorksLists" {
                let extra_keys: Vec<String> = map
                    .keys()
                    .filter(|k| k.starts_with(&prefix))
                    .cloned()
                    .collect();
                for ek in extra_keys {
                    if let Some(v) = map.remove(&ek) {
                        removed.insert(ek, v);
                    }
                }
            }
            if !removed.is_empty() {
                map_entries.insert(map_key.to_string(), removed);
                self.state
                    .raw
                    .insert(map_key.to_string(), Value::Object(map));
            }
        }

        // Capture & remove cached avatar if present
        let avatar_cache = crate::media::RemoteImageCache::new(&self.paths.root_dir);
        let avatar_key = crate::media::RemoteImageCache::file_key(id);
        let avatar_file = avatar_cache
            .file(crate::media::ImageFolder::Avatars, &avatar_key)
            .and_then(|p| {
                let bytes = std::fs::read(&p).ok()?;
                Some((p, bytes))
            });

        if let Some((ref p, _)) = avatar_file {
            let _ = std::fs::remove_file(p);
        }

        if let Err(err) = self.persist("delete_account") {
            *self.state_mut() = before;
            if let Some((ref p, ref bytes)) = avatar_file {
                let _ = std::fs::write(p, bytes);
            }
            return Err(err);
        }

        Ok(DeletedAccountTombstone {
            undo_id: format!("undo_{}", Uuid::new_v4().simple()),
            account_id: id.to_string(),
            display_name: target.display_name,
            state_id,
            array_rows,
            map_entries,
            avatar_file,
        })
    }

    pub fn restore_deleted_account(
        &mut self,
        tombstone: &DeletedAccountTombstone,
    ) -> Result<AccountRecord, StateError> {
        if self.snapshot().state_id != tombstone.state_id {
            return Err(StateError::Io("工作台已切换或重置，无法撤销删除账号。".into()));
        }

        // Check no restored row IDs or map keys are already occupied.
        for (array_key, removed_items) in &tombstone.array_rows {
            if let Some(existing_arr) = self.state.raw.get(array_key).and_then(|v| v.as_array()) {
                let existing_ids: HashSet<&str> = existing_arr
                    .iter()
                    .filter_map(|v| v.get("id").and_then(|x| x.as_str()))
                    .collect();
                for (_, row) in removed_items {
                    if let Some(rid) = row.get("id").and_then(|x| x.as_str()) {
                        if existing_ids.contains(rid) {
                            return Err(StateError::Io(
                                "无法恢复：对应账号或记录编号已被占用。".into(),
                            ));
                        }
                    }
                }
            }
        }
        for (map_key, removed_map) in &tombstone.map_entries {
            if let Some(existing_map) = self.state.raw.get(map_key).and_then(|v| v.as_object()) {
                for k in removed_map.keys() {
                    if existing_map.contains_key(k) {
                        return Err(StateError::Io(
                            "无法恢复：账号关联映射键已被占用。".into(),
                        ));
                    }
                }
            }
        }

        let before = self.state.clone();

        for (array_key, removed_items) in &tombstone.array_rows {
            let mut arr = self
                .state
                .raw
                .get(array_key)
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for (orig_idx, row) in removed_items {
                let insert_at = (*orig_idx).min(arr.len());
                arr.insert(insert_at, row.clone());
            }
            self.state.raw.insert(array_key.clone(), Value::Array(arr));
        }

        for (map_key, removed_map) in &tombstone.map_entries {
            let mut map = self
                .state
                .raw
                .get(map_key)
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            for (k, v) in removed_map {
                map.insert(k.clone(), v.clone());
            }
            self.state.raw.insert(map_key.clone(), Value::Object(map));
        }

        if let Err(err) = self.persist("restore_deleted_account") {
            *self.state_mut() = before;
            return Err(err);
        }

        if let Some((ref p, ref bytes)) = tombstone.avatar_file {
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(p, bytes);
        }

        self.state
            .find_account(&tombstone.account_id)
            .ok_or_else(|| StateError::Io("恢复后未找到账号记录。".into()))
    }

    pub fn bind_account(
        &mut self,
        id: &str,
        platform: &str,
        remote_id: &str,
        display_name: Option<&str>,
        url: Option<&str>,
    ) -> Result<AccountRecord, StateError> {
        let Some(mut acct) = self.state.find_account(id) else {
            return Err(StateError::Io("找不到这个账号。".into()));
        };
        let clean_remote = remote_id.trim();
        if clean_remote.is_empty() {
            return Err(StateError::Io("绑定账号 ID 不能为空。".into()));
        }
        let clean_platform = normalize_platform_name(platform);
        if clean_platform.is_empty() {
            return Err(StateError::Io("平台不能为空。".into()));
        }

        acct.platform = clean_platform.clone();
        if let Some(dn) = display_name.map(str::trim).filter(|s| !s.is_empty()) {
            acct.display_name = dn.to_string();
        }
        if let Some(u) = url.map(str::trim).filter(|s| !s.is_empty()) {
            acct.url = validate_optional_http_url(Some(u))?;
        }

        let before = self.state.clone();
        self.state.upsert_account(&acct);
        let mut bindings = self
            .state
            .raw
            .get("platformBindings")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let existing_binding = bindings.get(id).and_then(|v| v.as_object()).cloned();
        let pb = PlatformBinding {
            id: clean_remote.to_string(),
            platform: clean_platform,
        };
        bindings.insert(id.to_string(), pb.to_value_preserving(existing_binding.as_ref()));
        self.state
            .raw
            .insert("platformBindings".into(), Value::Object(bindings));
        self.state_mut().clear_works_fetched_day(id);

        if let Err(err) = self.persist("bind_account") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(acct)
    }

    pub fn unbind_account(&mut self, id: &str) -> Result<bool, StateError> {
        if self.state.find_account(id).is_none() {
            return Err(StateError::Io("找不到这个账号。".into()));
        }
        let mut bindings = self
            .state
            .raw
            .get("platformBindings")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let before = self.state.clone();
        let removed_binding = bindings.remove(id).is_some();
        let removed_works = self.state_mut().clear_works_fetched_day(id);
        if !removed_binding && !removed_works {
            return Ok(false);
        }
        if removed_binding {
            self.state
                .raw
                .insert("platformBindings".into(), Value::Object(bindings));
        }
        if let Err(err) = self.persist("unbind_account") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(removed_binding)
    }

    pub fn prune_wechat_placeholder_zero_snapshots(&mut self) -> Result<usize, StateError> {
        let before = self.state.clone();
        let removed = self.state.prune_wechat_placeholder_zero_snapshots();
        if removed == 0 {
            return Ok(0);
        }
        if let Err(err) = self.persist("prune_wechat_placeholder_zero") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(removed)
    }

    pub fn record_account_snapshot(
        &mut self,
        params: RecordSnapshotParams,
        now: DateTime<Utc>,
    ) -> Result<RecordSnapshotOutcome, StateError> {
        if self.state.find_account(&params.account_id).is_none() {
            return Err(StateError::Io("找不到这个账号。".into()));
        }
        let replace_snapshot_id = params
            .replace_snapshot_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(old_id) = replace_snapshot_id {
            let exists_for_account = self
                .state
                .raw
                .get("accountSnapshots")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(AccountSnapshotRecord::from_value)
                .any(|row| {
                    row.id == old_id
                        && row.account_id == params.account_id
                        && row.status == AccountSnapshotStatus::Active
                });
            if !exists_for_account {
                return Err(StateError::Validation(
                    "要替换的旧快照不存在或不属于当前账号。".into(),
                ));
            }
        }
        let clean_date = ChineseNumberParser::normalize_date(&params.date).map_err(StateError::Io)?;
        let followers = MetricCeiling::clamp(params.followers);
        let views = MetricCeiling::clamp_opt(params.views);
        let likes = MetricCeiling::clamp_opt(params.likes);
        let works = MetricCeiling::clamp_opt(params.works);
        let source = if params.source.trim().is_empty() {
            "manual".to_string()
        } else {
            params.source.trim().to_string()
        };
        let captured_at = params
            .captured_at
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format_iso_utc_millis(now));

        let mut target_status = match params.status_override {
            Some(s) => s,
            None => {
                if source.starts_with("agent:") {
                    AccountSnapshotStatus::Pending
                } else {
                    AccountSnapshotStatus::Active
                }
            }
        };

        target_status = self.state.status_guarding_zero(
            target_status,
            followers,
            &params.account_id,
            &source,
            &clean_date,
        );

        let today = local_civil_day(now);
        if let Some(kept) = self.state.browser_capture_keeps(
            &source,
            &params.account_id,
            &clean_date,
            followers,
            &captured_at,
            &mut target_status,
            &today,
        ) {
            // dropSettledBrowserPending: if kept is manual, drop matching pending browser rows
            if kept.source == "manual" {
                let mut rows = self
                    .state
                    .raw
                    .get("accountSnapshots")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let before_len = rows.len();
                rows.retain(|val| {
                    let Some(r) = AccountSnapshotRecord::from_value(val) else {
                        return true;
                    };
                    !(r.status == AccountSnapshotStatus::Pending
                        && r.account_id == kept.account_id
                        && r.date == kept.date
                        && r.source.starts_with("browser:"))
                });
                if rows.len() != before_len {
                    let before = self.state.clone();
                    self.state.set_account_snapshots_raw(rows);
                    if let Err(err) = self.persist("drop_settled_browser_pending") {
                        *self.state_mut() = before;
                        return Err(err);
                    }
                }
            }
            return Ok(RecordSnapshotOutcome {
                snapshot: Some(kept),
                kept_existing: true,
                conflict_pending: false,
            });
        }

        let conflict_pending = target_status == AccountSnapshotStatus::Pending;
        let record = AccountSnapshotRecord {
            id: format!("acctsnap_{}", Uuid::new_v4().hyphenated()),
            account_id: params.account_id.clone(),
            date: clean_date.clone(),
            followers,
            views,
            likes,
            works,
            source: source.clone(),
            captured_at,
            status: target_status,
            submitted_by: params.submitted_by.unwrap_or_default(),
            submitted_at: params.submitted_at.unwrap_or_default(),
            decided_at: String::new(),
            previous_values_note: String::new(),
        };

        let before = self.state.clone();
        let mut rows = self
            .state
            .raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let saved = if target_status == AccountSnapshotStatus::Pending {
            WorkspaceState::drop_pending_duplicate_raw(&mut rows, &params.account_id, &clean_date, &source);
            rows.push(record.to_value_preserving(None));
            record
        } else {
            WorkspaceState::upsert_active_snapshot_raw(&mut rows, record)
        };

        if !conflict_pending {
            if let Some(old_id) = replace_snapshot_id {
                if saved.id != old_id {
                    rows.retain(|value| {
                        !(value.get("id").and_then(Value::as_str) == Some(old_id)
                            && value.get("accountId").and_then(Value::as_str)
                                == Some(params.account_id.as_str()))
                    });
                }
            }
        }

        self.state.set_account_snapshots_raw(rows);
        if let Err(err) = self.persist("record_account_snapshot") {
            *self.state_mut() = before;
            return Err(err);
        }

        Ok(RecordSnapshotOutcome {
            snapshot: Some(saved),
            kept_existing: false,
            conflict_pending,
        })
    }

    pub fn delete_account_snapshot(&mut self, id: &str) -> Result<bool, StateError> {
        let mut rows = self
            .state
            .raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let before_len = rows.len();
        rows.retain(|v| v.get("id").and_then(|x| x.as_str()) != Some(id));
        if rows.len() == before_len {
            return Ok(false);
        }
        let before = self.state.clone();
        self.state.set_account_snapshots_raw(rows);
        if let Err(err) = self.persist("delete_account_snapshot") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(true)
    }

    pub fn list_pending_snapshots(&self, account_id: Option<&str>) -> Vec<PendingSnapshotView> {
        let mut out: Vec<PendingSnapshotView> = self
            .state
            .account_snapshots()
            .into_iter()
            .filter(|r| {
                r.status == AccountSnapshotStatus::Pending
                    && account_id.is_none_or(|aid| r.account_id == aid)
            })
            .map(|snap| {
                let newer = self.state.newer_active(&snap);
                PendingSnapshotView {
                    snapshot: snap,
                    newer_active_conflict: newer,
                }
            })
            .collect();
        out.sort_by(|a, b| {
            a.snapshot
                .date
                .cmp(&b.snapshot.date)
                .then_with(|| a.snapshot.submitted_at.cmp(&b.snapshot.submitted_at))
                .then_with(|| a.snapshot.id.cmp(&b.snapshot.id))
        });
        out
    }

    pub fn approve_pending_snapshot(
        &mut self,
        id: &str,
        force: bool,
        now: DateTime<Utc>,
    ) -> Result<AccountSnapshotRecord, StateError> {
        let mut rows = self
            .state
            .raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let pos = rows
            .iter()
            .position(|val| val.get("id").and_then(|x| x.as_str()) == Some(id))
            .ok_or_else(|| StateError::Io("找不到待审快照。".into()))?;

        let mut pending = AccountSnapshotRecord::from_value(&rows[pos])
            .ok_or_else(|| StateError::Io("待审快照格式无效。".into()))?;
        if pending.status != AccountSnapshotStatus::Pending {
            return Err(StateError::Io("该快照已不是待审状态。".into()));
        }

        let now_iso = format_iso_utc_millis(now);
        pending.decided_at = now_iso;

        let before = self.state.clone();
        let result_record = if !force {
            if let Some(live) = self.state.newer_active(&pending) {
                pending.status = AccountSnapshotStatus::Rejected;
                let note = if live.followers == pending.followers {
                    format!("没有采用：这一天已有同样的数，而且更新（{}）", live.source)
                } else {
                    format!(
                        "没有采用：这一天已有更新的数据（{}，{}）",
                        live.followers, live.source
                    )
                };
                pending.previous_values_note = if pending.previous_values_note.is_empty() {
                    note
                } else {
                    format!("{}; {note}", pending.previous_values_note)
                };
                let existing_map = rows[pos].as_object().cloned();
                rows[pos] = pending.to_value_preserving(existing_map.as_ref());
                pending
            } else {
                rows.remove(pos);
                WorkspaceState::upsert_active_snapshot_raw(&mut rows, pending)
            }
        } else {
            rows.remove(pos);
            WorkspaceState::upsert_active_snapshot_raw(&mut rows, pending)
        };

        self.state.set_account_snapshots_raw(rows);
        if let Err(err) = self.persist("approve_agent_account_snapshot") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(result_record)
    }

    pub fn reject_pending_snapshot(
        &mut self,
        id: &str,
        reason: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<AccountSnapshotRecord, StateError> {
        let mut rows = self
            .state
            .raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let pos = rows
            .iter()
            .position(|val| val.get("id").and_then(|x| x.as_str()) == Some(id))
            .ok_or_else(|| StateError::Io("找不到待审快照。".into()))?;
        let mut pending = AccountSnapshotRecord::from_value(&rows[pos])
            .ok_or_else(|| StateError::Io("待审快照格式无效。".into()))?;
        if pending.status != AccountSnapshotStatus::Pending {
            return Err(StateError::Io("该快照已不是待审状态。".into()));
        }

        pending.status = AccountSnapshotStatus::Rejected;
        pending.decided_at = format_iso_utc_millis(now);
        if let Some(clean_reason) = reason.map(str::trim).filter(|s| !s.is_empty()) {
            let entry = format!("rejected: {clean_reason}");
            pending.previous_values_note = if pending.previous_values_note.is_empty() {
                entry
            } else {
                format!("{}; {entry}", pending.previous_values_note)
            };
        }

        let before = self.state.clone();
        let existing_map = rows[pos].as_object().cloned();
        rows[pos] = pending.to_value_preserving(existing_map.as_ref());
        self.state.set_account_snapshots_raw(rows);
        if let Err(err) = self.persist("reject_agent_account_snapshot") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(pending)
    }
}

/// Caller-supplied defaults applied on top of an agent snapshot payload.
pub struct SnapshotPayloadOptions<'a> {
    /// Account to use when an entry omits `accountId` / `account` (`--account` on the CLI).
    pub default_account_id: Option<&'a str>,
    /// Forces the source for every entry, overriding what the payload says (`--source` on the CLI).
    pub source_override: Option<&'a str>,
    /// The inbox only ever accepts `agent:` sources; the CLI also accepts `browser:`.
    pub require_agent_source: bool,
    /// Overrides the status that `record_account_snapshot` would otherwise infer from the source.
    pub status_override: Option<AccountSnapshotStatus>,
}

impl<'a> Default for SnapshotPayloadOptions<'a> {
    fn default() -> Self {
        Self {
            default_account_id: None,
            source_override: None,
            require_agent_source: true,
            status_override: Some(AccountSnapshotStatus::Pending),
        }
    }
}

/// Parses the documented agent payload shapes (batch object with `snapshots`, single object, or a
/// bare array) into validated snapshot params. Shared by the inbox scanner and `account import` so
/// both accept exactly the same JSON and report the same errors.
pub fn parse_snapshot_payload(
    state: &WorkspaceState,
    val: &Value,
    opts: &SnapshotPayloadOptions<'_>,
) -> Result<Vec<RecordSnapshotParams>, String> {
    let (top_source, top_submitted, items): (Option<&str>, Option<&str>, Vec<&Value>) = match val {
        Value::Array(arr) => (None, None, arr.iter().collect()),
        Value::Object(obj) => {
            match obj.get("snapshots").and_then(|v| v.as_array()) {
                Some(arr) => (
                    obj.get("source").and_then(|v| v.as_str()),
                    obj.get("submittedAt").and_then(|v| v.as_str()),
                    arr.iter().collect(),
                ),
                // A single-snapshot object is the documented "方式 B" shape.
                None => (None, None, vec![val]),
            }
        }
        _ => return Err("顶层必须为对象或数组".into()),
    };
    if items.is_empty() {
        return Err("没有可导入的快照条目".into());
    }

    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let obj = item
            .as_object()
            .ok_or_else(|| "快照条目必须为对象".to_string())?;
        let account_id = obj
            .get("accountId")
            .or_else(|| obj.get("account"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(opts.default_account_id)
            .ok_or_else(|| "缺少 accountId".to_string())?;
        if state.find_account(account_id).is_none() {
            return Err(format!("未知账号：{account_id}"));
        }
        let src = opts
            .source_override
            .or_else(|| {
                obj.get("source")
                    .and_then(|v| v.as_str())
                    .or(top_source)
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少 source".to_string())?;
        if opts.require_agent_source {
            if !src.starts_with("agent:") || src["agent:".len()..].trim().is_empty() {
                return Err(format!("source 必须以 agent: 开头：{src}"));
            }
        } else if !src.starts_with("agent:") && !src.starts_with("browser:") {
            return Err(format!("source 必须以 agent: 或 browser: 开头：{src}"));
        }
        let date_raw = obj
            .get("date")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "缺少 date".to_string())?;
        let date = ChineseNumberParser::normalize_date(date_raw)?;
        let followers = ChineseNumberParser::parse_json_int(obj.get("followers"), "粉丝数", true)?
            .ok_or_else(|| "缺少粉丝数".to_string())?;
        let views = ChineseNumberParser::parse_json_int(obj.get("views"), "播放", false)?;
        let likes = ChineseNumberParser::parse_json_int(obj.get("likes"), "点赞", false)?;
        let works = ChineseNumberParser::parse_json_int(obj.get("works"), "作品", false)?;
        let submitted_at = obj
            .get("submittedAt")
            .and_then(|v| v.as_str())
            .or(top_submitted)
            .map(ToString::to_string);
        let submitted_by = obj
            .get("submittedBy")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);
        let captured_at = obj
            .get("capturedAt")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);

        out.push(RecordSnapshotParams {
            account_id: account_id.to_string(),
            date,
            followers,
            views,
            likes,
            works,
            source: src.to_string(),
            captured_at,
            status_override: opts.status_override,
            submitted_by,
            submitted_at,
            replace_snapshot_id: None,
        });
    }
    Ok(out)
}

impl WorkspaceStore {
pub fn scan_agent_inbox(&mut self, now: DateTime<Utc>) -> Result<AgentInboxScanReport, StateError> {
        let inbox_dir = self.paths.root_dir.join("inbox").join("accounts");
        if !inbox_dir.exists() {
            return Ok(AgentInboxScanReport {
                imported_count: 0,
                rejected_files: Vec::new(),
                processed_files: Vec::new(),
            });
        }
        if std::fs::symlink_metadata(&inbox_dir)
            .map(|m| m.file_type().is_symlink() || !m.is_dir())
            .unwrap_or(true)
        {
            return Err(StateError::Io("inbox/accounts 不是有效目录。".into()));
        }

        let rejected_dir = self.paths.root_dir.join("inbox").join("rejected");
        let processed_dir = self.paths.root_dir.join("inbox").join("processed");
        std::fs::create_dir_all(&rejected_dir)
            .map_err(|e| StateError::Io(format!("无法创建 inbox/rejected：{e}")))?;
        std::fs::create_dir_all(&processed_dir)
            .map_err(|e| StateError::Io(format!("无法创建 inbox/processed：{e}")))?;

        let mut entries: Vec<PathBuf> = std::fs::read_dir(&inbox_dir)
            .map_err(|e| StateError::Io(format!("读取 inbox/accounts 失败：{e}")))?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| !n.starts_with('.') && !n.ends_with(".reason.txt"))
            })
            .collect();
        entries.sort();

        let mut imported_count = 0usize;
        let mut rejected_files = Vec::new();
        let mut processed_files = Vec::new();
        let stamp = now.format("%Y%m%d-%H%M%S").to_string();

        for path in entries {
            let fname = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("unknown")
                .to_string();
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.file_type().is_symlink() || !meta.is_file() {
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                let dst = rejected_dir.join(&fname);
                let _ = std::fs::rename(&path, &dst);
                let _ = std::fs::write(
                    rejected_dir.join(format!("{fname}.reason.txt")),
                    "仅支持 .json 文件",
                );
                rejected_files.push(fname);
                continue;
            }

            let parse_res: Result<Vec<RecordSnapshotParams>, String> = (|| {
                let bytes = std::fs::read(&path).map_err(|e| format!("读取失败：{e}"))?;
                let val: Value =
                    serde_json::from_slice(&bytes).map_err(|e| format!("JSON 解析失败：{e}"))?;
                parse_snapshot_payload(&self.state, &val, &SnapshotPayloadOptions::default())
            })();

            match parse_res {
                Ok(items) => {
                    for item in items {
                        self.record_account_snapshot(item, now)?;
                        imported_count += 1;
                    }
                    let dst = processed_dir.join(format!("{stamp}-{fname}"));
                    let _ = std::fs::rename(&path, dst);
                    processed_files.push(fname);
                }
                Err(reason) => {
                    let dst = rejected_dir.join(&fname);
                    let _ = std::fs::rename(&path, dst);
                    let _ = std::fs::write(
                        rejected_dir.join(format!("{fname}.reason.txt")),
                        reason,
                    );
                    rejected_files.push(fname);
                }
            }
        }

        Ok(AgentInboxScanReport {
            imported_count,
            rejected_files,
            processed_files,
        })
    }

    pub fn save_csv_mapping(
        &mut self,
        mapping: AccountCsvMapping,
    ) -> Result<AccountCsvMapping, StateError> {
        let clean = AccountCsvMapping {
            name: mapping.name.trim().to_string(),
            platform: normalize_platform_name(&mapping.platform),
            date_column: mapping.date_column.trim().to_string(),
            followers_column: mapping.followers_column.trim().to_string(),
            views_column: mapping.views_column.trim().to_string(),
            likes_column: mapping.likes_column.trim().to_string(),
            works_column: mapping.works_column.trim().to_string(),
        };
        if clean.name.is_empty()
            || clean.platform.is_empty()
            || clean.date_column.is_empty()
            || clean.followers_column.is_empty()
        {
            return Err(StateError::Io("CSV 映射模板名称、平台、日期列和粉丝列不能为空。".into()));
        }

        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("accountCsvMappings")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if let Some(pos) = arr.iter().position(|val| {
            AccountCsvMapping::from_value(val)
                .is_some_and(|m| m.name == clean.name && m.platform == clean.platform)
        }) {
            let existing = arr[pos].as_object();
            arr[pos] = clean.to_value_preserving(existing);
        } else {
            arr.push(clean.to_value_preserving(None));
        }

        self.state
            .raw
            .insert("accountCsvMappings".into(), Value::Array(arr));
        if let Err(err) = self.persist("save_csv_mapping") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(clean)
    }

    pub fn preview_csv_import(
        &self,
        csv_text: &str,
        account_id: &str,
        mapping: &AccountCsvMapping,
    ) -> Result<CsvImportPreview, StateError> {
        if self.state.find_account(account_id).is_none() {
            return Err(StateError::Io("找不到目标账号。".into()));
        }
        let table = DelimitedTable::parse(csv_text, None).map_err(StateError::Io)?;
        if table.headers.is_empty() {
            return Err(StateError::Io("CSV 文件为空或缺少表头。".into()));
        }

        let mut header_index: HashMap<&str, usize> = HashMap::new();
        for (idx, h) in table.headers.iter().enumerate() {
            if h.is_empty() {
                continue;
            }
            if header_index.insert(h.as_str(), idx).is_some() {
                return Err(StateError::Io(format!("CSV 表头存在重复列名：「{h}」")));
            }
        }

        let mut selected_cols: HashSet<String> = HashSet::new();
        let mut check_col = |col: &str, required: bool| -> Result<Option<usize>, StateError> {
            let clean = col.trim();
            if clean.is_empty() {
                if required {
                    return Err(StateError::Io("映射缺少必需列名。".into()));
                }
                return Ok(None);
            }
            if !selected_cols.insert(clean.to_string()) {
                return Err(StateError::Io(format!("不能把多个字段映射到同一列：「{clean}」")));
            }
            let idx = header_index
                .get(clean)
                .copied()
                .ok_or_else(|| StateError::Io(format!("CSV 中找不到列：「{clean}」")))?;
            Ok(Some(idx))
        };

        let date_idx = check_col(&mapping.date_column, true)?.expect("required");
        let followers_idx = check_col(&mapping.followers_column, true)?.expect("required");
        let views_idx = check_col(&mapping.views_column, false)?;
        let likes_idx = check_col(&mapping.likes_column, false)?;
        let works_idx = check_col(&mapping.works_column, false)?;

        let mut active_dates: HashSet<String> = self
            .state
            .account_snapshots()
            .into_iter()
            .filter(|s| s.account_id == account_id && s.status == AccountSnapshotStatus::Active)
            .map(|s| s.date)
            .collect();

        let mut valid_rows = Vec::new();
        let mut invalid_rows = Vec::new();
        let mut will_insert_count = 0usize;
        let mut will_overwrite_count = 0usize;

        for row in table.rows {
            let cell = |idx: usize| row.fields.get(idx).map(String::as_str).unwrap_or("");
            let parse_res: Result<ParsedCsvMetrics, String> = (|| {
                let date = ChineseNumberParser::normalize_date(cell(date_idx))?;
                let followers = ChineseNumberParser::parse_int(cell(followers_idx), "粉丝数")?;
                let views = match views_idx {
                    Some(i) => ChineseNumberParser::parse_optional_int(cell(i), "播放")?,
                    None => None,
                };
                let likes = match likes_idx {
                    Some(i) => ChineseNumberParser::parse_optional_int(cell(i), "获赞")?,
                    None => None,
                };
                let works = match works_idx {
                    Some(i) => ChineseNumberParser::parse_optional_int(cell(i), "作品")?,
                    None => None,
                };
                Ok((date, followers, views, likes, works))
            })();

            match parse_res {
                Ok((date, followers, views, likes, works)) => {
                    let will_overwrite = !active_dates.insert(date.clone());
                    if will_overwrite {
                        will_overwrite_count += 1;
                    } else {
                        will_insert_count += 1;
                    }
                    valid_rows.push(CsvPreviewRow {
                        line_number: row.line_number,
                        date,
                        followers,
                        views,
                        likes,
                        works,
                        will_overwrite,
                    });
                }
                Err(reason) => {
                    invalid_rows.push(CsvInvalidRow {
                        line_number: row.line_number,
                        reason,
                        raw_summary: row.raw.chars().take(120).collect(),
                    });
                }
            }
        }

        Ok(CsvImportPreview {
            headers: table.headers,
            valid_rows,
            invalid_rows,
            will_insert_count,
            will_overwrite_count,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn commit_csv_import(
        &mut self,
        csv_text: &str,
        account_id: &str,
        mapping: &AccountCsvMapping,
        file_name: &str,
        source_override: Option<&str>,
        status_override: Option<AccountSnapshotStatus>,
        now: DateTime<Utc>,
    ) -> Result<usize, StateError> {
        let preview = self.preview_csv_import(csv_text, account_id, mapping)?;
        if preview.valid_rows.is_empty() {
            return Err(StateError::Io("没有可导入的有效数据行。".into()));
        }

        let source = source_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("csv:{}:{}", mapping.platform.trim(), file_name.trim()));
        let default_status = status_override.unwrap_or_else(|| {
            if source.starts_with("agent:") {
                AccountSnapshotStatus::Pending
            } else {
                AccountSnapshotStatus::Active
            }
        });
        let captured_at = format_iso_utc_millis(now);
        let today = local_civil_day(now);

        let before = self.state.clone();
        let mut rows = self
            .state
            .raw
            .get("accountSnapshots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut imported = 0usize;
        let mut valid_sorted = preview.valid_rows;
        valid_sorted.sort_by_key(|r| r.line_number);

        for item in valid_sorted {
            let mut status = default_status;
            if self
                .state
                .browser_capture_keeps(
                    &source,
                    account_id,
                    &item.date,
                    item.followers,
                    &captured_at,
                    &mut status,
                    &today,
                )
                .is_some()
            {
                continue;
            }
            let record = AccountSnapshotRecord {
                id: format!("acctsnap_{}", Uuid::new_v4().hyphenated()),
                account_id: account_id.to_string(),
                date: item.date.clone(),
                followers: MetricCeiling::clamp(item.followers),
                views: MetricCeiling::clamp_opt(item.views),
                likes: MetricCeiling::clamp_opt(item.likes),
                works: MetricCeiling::clamp_opt(item.works),
                source: source.clone(),
                captured_at: captured_at.clone(),
                status,
                submitted_by: String::new(),
                submitted_at: String::new(),
                decided_at: String::new(),
                previous_values_note: String::new(),
            };
            if status == AccountSnapshotStatus::Pending {
                WorkspaceState::drop_pending_duplicate_raw(&mut rows, account_id, &item.date, &source);
                rows.push(record.to_value_preserving(None));
            } else {
                WorkspaceState::upsert_active_snapshot_raw(&mut rows, record);
            }
            // Keep self.state snapshots in sync for subsequent duplicate rows within the same CSV
            self.state.set_account_snapshots_raw(rows.clone());
            imported += 1;
        }

        if let Err(err) = self.persist("import_account_csv") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(imported)
    }

    pub fn save_work_review(
        &mut self,
        work_id: &str,
        local_video_path: Option<&str>,
        shortcomings: &str,
        improvements: &str,
        now: DateTime<Utc>,
    ) -> Result<Option<WorkReviewNote>, StateError> {
        let clean_id = work_id.trim();
        if clean_id.is_empty() {
            return Err(StateError::Io("作品编号不能为空。".into()));
        }
        let clean_path = local_video_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let clean_short = shortcomings.trim().to_string();
        let clean_imp = improvements.trim().to_string();

        let existing_reviews = self.state.work_reviews();
        let existing = existing_reviews.get(clean_id);

        if clean_path.is_none() && clean_short.is_empty() && clean_imp.is_empty() {
            if existing.is_none() {
                return Ok(None);
            }
            let before = self.state.clone();
            let mut map = self
                .state
                .raw
                .get("workReviews")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            map.remove(clean_id);
            self.state.raw.insert("workReviews".into(), Value::Object(map));
            if let Err(err) = self.persist("save_work_review") {
                *self.state_mut() = before;
                return Err(err);
            }
            return Ok(None);
        }

        if let Some(prev) = existing {
            if prev.local_video_path == clean_path
                && prev.shortcomings == clean_short
                && prev.improvements == clean_imp
            {
                return Ok(Some(prev.clone()));
            }
        }

        let note = WorkReviewNote {
            local_video_path: clean_path,
            shortcomings: clean_short,
            improvements: clean_imp,
            updated_at: Some(now),
        };

        let before = self.state.clone();
        let mut map = self
            .state
            .raw
            .get("workReviews")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let existing_raw = map.get(clean_id).and_then(|v| v.as_object()).cloned();
        map.insert(
            clean_id.to_string(),
            note.to_value_preserving(existing_raw.as_ref()),
        );
        self.state.raw.insert("workReviews".into(), Value::Object(map));

        if let Err(err) = self.persist("save_work_review") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(Some(note))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_publish_schedule(
        &mut self,
        title: &str,
        brand: &str,
        platforms: Vec<String>,
        scheduled_day: &str,
        status: Option<&str>,
        notes: Option<&str>,
        benchmark_video_id: Option<&str>,
        linked_work_id: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<PublishScheduleRecord, StateError> {
        self.create_publish_schedule_with_extras(
            title,
            brand,
            platforms,
            scheduled_day,
            status,
            notes,
            benchmark_video_id,
            linked_work_id,
            PublishScheduleCreateExtras::default(),
            now,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_publish_schedule_with_extras(
        &mut self,
        title: &str,
        brand: &str,
        platforms: Vec<String>,
        scheduled_day: &str,
        status: Option<&str>,
        notes: Option<&str>,
        benchmark_video_id: Option<&str>,
        linked_work_id: Option<&str>,
        extras: PublishScheduleCreateExtras<'_>,
        now: DateTime<Utc>,
    ) -> Result<PublishScheduleRecord, StateError> {
        let clean_title = title.trim();
        if clean_title.is_empty() {
            return Err(StateError::Io("请填写选题标题。".into()));
        }
        let clean_brand = brand.trim();
        if clean_brand.is_empty() {
            return Err(StateError::Io("请选择或填写品牌名称。".into()));
        }
        let mut seen = BTreeSet::new();
        let clean_platforms: Vec<String> = platforms
            .into_iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty() && seen.insert(p.clone()))
            .collect();
        if clean_platforms.is_empty() {
            return Err(StateError::Io("请至少选择一个发布平台。".into()));
        }
        let clean_day = scheduled_day.trim();
        if !is_valid_civil_day(clean_day) {
            return Err(StateError::Io(
                "预计发布日期无效，请使用 YYYY-MM-DD 格式。".into(),
            ));
        }

        let clean_status = status
            .map(PublishScheduleStatus::from_str_lossy)
            .unwrap_or(PublishScheduleStatus::Scheduled);
        let stamp = format_iso_utc_millis(now);
        let id = format!("sched_{}", &Uuid::new_v4().simple().to_string()[..12]);

        let record = PublishScheduleRecord {
            id,
            title: clean_title.to_string(),
            brand: clean_brand.to_string(),
            platforms: clean_platforms,
            scheduled_day: clean_day.to_string(),
            status: clean_status,
            notes: notes.unwrap_or("").trim().to_string(),
            benchmark_video_id: benchmark_video_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            linked_work_id: linked_work_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            origin_type: clean_opt_str(extras.origin_type),
            benchmark_clip_range: clean_clip_range(extras.benchmark_clip_range),
            hook_archetype: clean_opt_str(extras.hook_archetype),
            platform_variants: clean_platform_variants(extras.platform_variants),
            triage_state: clean_opt_str(extras.triage_state),
            created_at: stamp.clone(),
            updated_at: stamp,
        };

        let before = self.state.clone();
        self.state.upsert_publish_schedule(&record);
        if let Err(err) = self.persist("create_publish_schedule") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(record)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_publish_schedule(
        &mut self,
        id: &str,
        title: Option<&str>,
        brand: Option<&str>,
        platforms: Option<Vec<String>>,
        scheduled_day: Option<&str>,
        status: Option<&str>,
        notes: Option<&str>,
        benchmark_video_id: Option<Option<&str>>,
        linked_work_id: Option<Option<&str>>,
        now: DateTime<Utc>,
    ) -> Result<PublishScheduleRecord, StateError> {
        self.update_publish_schedule_with_extras(
            id,
            title,
            brand,
            platforms,
            scheduled_day,
            status,
            notes,
            benchmark_video_id,
            linked_work_id,
            PublishScheduleUpdateExtras::default(),
            now,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_publish_schedule_with_extras(
        &mut self,
        id: &str,
        title: Option<&str>,
        brand: Option<&str>,
        platforms: Option<Vec<String>>,
        scheduled_day: Option<&str>,
        status: Option<&str>,
        notes: Option<&str>,
        benchmark_video_id: Option<Option<&str>>,
        linked_work_id: Option<Option<&str>>,
        extras: PublishScheduleUpdateExtras<'_>,
        now: DateTime<Utc>,
    ) -> Result<PublishScheduleRecord, StateError> {
        let Some(mut rec) = self
            .state
            .publish_schedules()
            .into_iter()
            .find(|r| r.id == id)
        else {
            return Err(StateError::Io("找不到这条排期记录。".into()));
        };

        if let Some(t) = title {
            rec.title = t.trim().to_string();
        }
        if let Some(b) = brand {
            rec.brand = b.trim().to_string();
        }
        if let Some(plats) = platforms {
            let mut seen = BTreeSet::new();
            rec.platforms = plats
                .into_iter()
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty() && seen.insert(p.clone()))
                .collect();
        }
        if let Some(day) = scheduled_day {
            rec.scheduled_day = day.trim().to_string();
        }
        if let Some(st) = status {
            rec.status = PublishScheduleStatus::from_str_lossy(st);
        }
        if let Some(n) = notes {
            rec.notes = n.trim().to_string();
        }
        if let Some(bvid) = benchmark_video_id {
            rec.benchmark_video_id = bvid
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
        }
        if let Some(lwid) = linked_work_id {
            rec.linked_work_id = lwid
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
        }
        if let Some(orig) = extras.origin_type {
            rec.origin_type = clean_opt_str(orig);
        }
        if let Some(range) = extras.benchmark_clip_range {
            rec.benchmark_clip_range = clean_clip_range(range);
        }
        if let Some(arch) = extras.hook_archetype {
            rec.hook_archetype = clean_opt_str(arch);
        }
        if let Some(variants) = extras.platform_variants {
            rec.platform_variants = clean_platform_variants(variants);
        }
        if let Some(triage) = extras.triage_state {
            rec.triage_state = clean_opt_str(triage);
        }

        if rec.title.is_empty() {
            return Err(StateError::Io("请填写选题标题。".into()));
        }
        if rec.brand.is_empty() {
            return Err(StateError::Io("请选择或填写品牌名称。".into()));
        }
        if rec.platforms.is_empty() {
            return Err(StateError::Io("请至少选择一个发布平台。".into()));
        }
        if !is_valid_civil_day(&rec.scheduled_day) {
            return Err(StateError::Io(
                "预计发布日期无效，请使用 YYYY-MM-DD 格式。".into(),
            ));
        }

        rec.updated_at = format_iso_utc_millis(now);
        let before = self.state.clone();
        self.state.upsert_publish_schedule(&rec);
        if let Err(err) = self.persist("update_publish_schedule") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(rec)
    }

    pub fn delete_publish_schedule(&mut self, id: &str) -> Result<bool, StateError> {
        let mut arr = self
            .state
            .raw
            .get("publishSchedules")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let before_len = arr.len();
        arr.retain(|v| v.get("id").and_then(|x| x.as_str()) != Some(id));
        if arr.len() == before_len {
            return Err(StateError::Io("找不到这条排期记录。".into()));
        }
        let before = self.state.clone();
        self.state
            .raw
            .insert("publishSchedules".into(), Value::Array(arr));
        if let Err(err) = self.persist("delete_publish_schedule") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(true)
    }

    pub fn prioritize_publish_schedule(
        &mut self,
        schedule_id: Option<&str>,
        target_day: &str,
        create_params: Option<PrioritizePublishCreateInput<'_>>,
        now: DateTime<Utc>,
    ) -> Result<PrioritizePublishScheduleOutcome, StateError> {
        let clean_day = target_day.trim();
        if !is_valid_civil_day(clean_day) {
            return Err(StateError::Io(
                "预计发布日期无效，请使用 YYYY-MM-DD 格式。".into(),
            ));
        }
        let stamp = format_iso_utc_millis(now);
        let before = self.state.clone();
        let mut rollback: Vec<PublishScheduleRollbackItem> = Vec::new();
        let mut created_id: Option<String> = None;

        let target_record = if let Some(sid) = schedule_id.map(str::trim).filter(|s| !s.is_empty()) {
            let Some(mut rec) = self
                .state
                .publish_schedules()
                .into_iter()
                .find(|r| r.id == sid)
            else {
                return Err(StateError::Io("找不到这条待插队的排期记录。".into()));
            };
            rollback.push(PublishScheduleRollbackItem {
                id: rec.id.clone(),
                scheduled_day: rec.scheduled_day.clone(),
                status: rec.status.as_str().to_string(),
                triage_state: rec.triage_state.clone(),
            });
            rec.scheduled_day = clean_day.to_string();
            rec.status = PublishScheduleStatus::Scheduled;
            rec.triage_state = Some("scheduled".to_string());
            rec.updated_at = stamp.clone();
            rec
        } else if let Some(PrioritizePublishCreateInput {
            title,
            brand,
            platforms,
            notes,
            benchmark_video_id,
            extras,
        }) = create_params
        {
            let clean_title = title.trim();
            if clean_title.is_empty() {
                return Err(StateError::Io("请填写选题标题。".into()));
            }
            let clean_brand = brand.trim();
            if clean_brand.is_empty() {
                return Err(StateError::Io("请选择或填写品牌名称。".into()));
            }
            let mut seen = BTreeSet::new();
            let clean_platforms: Vec<String> = platforms
                .into_iter()
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty() && seen.insert(p.clone()))
                .collect();
            if clean_platforms.is_empty() {
                return Err(StateError::Io("请至少选择一个发布平台。".into()));
            }
            let id = format!("sched_{}", &Uuid::new_v4().simple().to_string()[..12]);
            created_id = Some(id.clone());
            PublishScheduleRecord {
                id,
                title: clean_title.to_string(),
                brand: clean_brand.to_string(),
                platforms: clean_platforms,
                scheduled_day: clean_day.to_string(),
                status: PublishScheduleStatus::Scheduled,
                notes: notes.unwrap_or("").trim().to_string(),
                benchmark_video_id: clean_opt_str(benchmark_video_id),
                linked_work_id: None,
                origin_type: clean_opt_str(extras.origin_type),
                benchmark_clip_range: clean_clip_range(extras.benchmark_clip_range),
                hook_archetype: clean_opt_str(extras.hook_archetype),
                platform_variants: clean_platform_variants(extras.platform_variants),
                triage_state: Some("scheduled".to_string()),
                created_at: stamp.clone(),
                updated_at: stamp.clone(),
            }
        } else {
            return Err(StateError::Io("请指定待插队排期或新建内容。".into()));
        };

        let target_brand = target_record.brand.trim().to_string();
        let mut to_shift: Vec<PublishScheduleRecord> = self
            .state
            .publish_schedules()
            .into_iter()
            .filter(|s| {
                s.id != target_record.id
                    && s.brand.trim() == target_brand
                    && s.status == PublishScheduleStatus::Scheduled
                    && !matches!(s.triage_state.as_deref(), Some("inbox" | "evergreen"))
                    && s.scheduled_day.as_str() >= clean_day
            })
            .collect();
        to_shift.sort_by(|a, b| b.scheduled_day.cmp(&a.scheduled_day));

        let shifted_count = to_shift.len();
        for mut item in to_shift {
            let Some(next_day) = NaiveDate::parse_from_str(&item.scheduled_day, "%Y-%m-%d")
                .ok()
                .and_then(|d| d.succ_opt())
                .map(|d| d.format("%Y-%m-%d").to_string())
            else {
                continue;
            };
            rollback.push(PublishScheduleRollbackItem {
                id: item.id.clone(),
                scheduled_day: item.scheduled_day.clone(),
                status: item.status.as_str().to_string(),
                triage_state: item.triage_state.clone(),
            });
            item.scheduled_day = next_day;
            item.updated_at = stamp.clone();
            self.state.upsert_publish_schedule(&item);
        }

        self.state.upsert_publish_schedule(&target_record);

        if let Err(err) = self.persist("prioritize_publish_schedule") {
            *self.state_mut() = before;
            return Err(err);
        }

        Ok(PrioritizePublishScheduleOutcome {
            prioritized: target_record,
            created_id,
            shifted_count,
            rollback,
        })
    }

    pub fn restore_publish_schedules_batch(
        &mut self,
        delete_id: Option<&str>,
        restore: &[PublishScheduleRollbackItem],
        now: DateTime<Utc>,
    ) -> Result<Vec<PublishScheduleRecord>, StateError> {
        let before = self.state.clone();
        let stamp = format_iso_utc_millis(now);

        if let Some(del_id) = delete_id.map(str::trim).filter(|s| !s.is_empty()) {
            let mut arr = self
                .state
                .raw
                .get("publishSchedules")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            arr.retain(|v| v.get("id").and_then(|x| x.as_str()) != Some(del_id));
            self.state
                .raw
                .insert("publishSchedules".into(), Value::Array(arr));
        }

        let mut restored_records = Vec::new();
        for item in restore {
            let Some(mut rec) = self
                .state
                .publish_schedules()
                .into_iter()
                .find(|r| r.id == item.id)
            else {
                continue;
            };
            if is_valid_civil_day(item.scheduled_day.trim()) {
                rec.scheduled_day = item.scheduled_day.trim().to_string();
            }
            rec.status = PublishScheduleStatus::from_str_lossy(&item.status);
            rec.triage_state = clean_opt_str(item.triage_state.as_deref());
            rec.updated_at = stamp.clone();
            self.state.upsert_publish_schedule(&rec);
            restored_records.push(rec);
        }

        if let Err(err) = self.persist("restore_publish_schedules_batch") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(restored_records)
    }

    pub fn add_benchmark_account(
        &mut self,
        platform: &str,
        binding: &str,
        name: &str,
        url: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<BenchmarkAccount, StateError> {
        let clean_platform = normalize_platform_name(platform);
        let clean_binding = binding.trim();
        if clean_platform.is_empty() || clean_binding.is_empty() {
            return Err(StateError::Io("对标账号平台和标识不能为空。".into()));
        }

        let existing = self.state.benchmark_accounts();
        if let Some(found) = existing
            .iter()
            .find(|a| a.platform == clean_platform && a.binding == clean_binding)
        {
            return Ok(found.clone());
        }
        if existing.len() >= BENCHMARK_ACCOUNT_LIMIT {
            return Err(StateError::Io(format!(
                "对标账号最多 {BENCHMARK_ACCOUNT_LIMIT} 个。"
            )));
        }

        let id = format!("bench_{}", &Uuid::new_v4().simple().to_string()[..12]);
        let clean_name = if name.trim().is_empty() {
            clean_binding.to_string()
        } else {
            name.trim().to_string()
        };
        let account = BenchmarkAccount {
            id,
            platform: clean_platform,
            binding: clean_binding.to_string(),
            name: clean_name,
            url: url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            added_at: DateTime::from_timestamp(now.timestamp(), 0).unwrap_or(now),
        };

        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("benchmarkAccounts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        arr.push(account.to_value_preserving(None));
        self.state
            .raw
            .insert("benchmarkAccounts".into(), Value::Array(arr));

        if let Err(err) = self.persist("benchmarks") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(account)
    }

    pub fn remove_benchmark_account(&mut self, id: &str) -> Result<bool, StateError> {
        Ok(self.remove_benchmark_account_with_tombstone(id)?.is_some())
    }

    pub fn remove_benchmark_account_with_tombstone(
        &mut self,
        id: &str,
    ) -> Result<Option<RemovedBenchmarkAccountTombstone>, StateError> {
        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("benchmarkAccounts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let Some(pos) = arr
            .iter()
            .position(|v| v.get("id").and_then(|x| x.as_str()) == Some(id))
        else {
            return Ok(None);
        };
        let account_raw = arr.remove(pos);
        self.state
            .raw
            .insert("benchmarkAccounts".into(), Value::Array(arr));

        let mut snapshots_raw = None;
        let mut works_raw = None;
        for key in ["benchmarkSnapshots", "benchmarkWorks"] {
            if let Some(mut map) = self
                .state
                .raw
                .get(key)
                .and_then(|v| v.as_object())
                .cloned()
            {
                let removed = map.remove(id);
                if key == "benchmarkSnapshots" {
                    snapshots_raw = removed;
                } else {
                    works_raw = removed;
                }
                self.state.raw.insert(key.into(), Value::Object(map));
            }
        }

        if let Err(err) = self.persist("benchmarks") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(Some(RemovedBenchmarkAccountTombstone {
            id: id.to_string(),
            state_id: self.snapshot().state_id.clone(),
            account_raw,
            snapshots_raw,
            works_raw,
        }))
    }

    pub fn restore_benchmark_account_tombstone(
        &mut self,
        tombstone: RemovedBenchmarkAccountTombstone,
    ) -> Result<bool, StateError> {
        if self.snapshot().state_id != tombstone.state_id {
            return Err(StateError::Validation(
                "工作区已切换或恢复备份，无法撤销先前的对标博主移除。".into(),
            ));
        }
        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("benchmarkAccounts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if arr
            .iter()
            .any(|v| v.get("id").and_then(|x| x.as_str()) == Some(tombstone.id.as_str()))
        {
            return Ok(false);
        }
        arr.push(tombstone.account_raw);
        self.state
            .raw
            .insert("benchmarkAccounts".into(), Value::Array(arr));

        if let Some(snaps) = tombstone.snapshots_raw {
            let mut map = self
                .state
                .raw
                .get("benchmarkSnapshots")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            map.insert(tombstone.id.clone(), snaps);
            self.state
                .raw
                .insert("benchmarkSnapshots".into(), Value::Object(map));
        }
        if let Some(works) = tombstone.works_raw {
            let mut map = self
                .state
                .raw
                .get("benchmarkWorks")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            map.insert(tombstone.id, works);
            self.state
                .raw
                .insert("benchmarkWorks".into(), Value::Object(map));
        }

        if let Err(err) = self.persist("benchmarks") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(true)
    }

    pub fn record_benchmark_refresh(
        &mut self,
        id: &str,
        followers: Option<i64>,
        name: Option<&str>,
        works: Option<Vec<FollowerWork>>,
        now: DateTime<Utc>,
    ) -> Result<(), StateError> {
        if !self.state.benchmark_accounts().iter().any(|a| a.id == id) {
            return Err(StateError::Io("找不到对标账号。".into()));
        }
        let before = self.state.clone();

        if let Some(clean_name) = name.map(str::trim).filter(|s| !s.is_empty()) {
            let mut arr = self
                .state
                .raw
                .get("benchmarkAccounts")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for item in &mut arr {
                if let Some(mut acct) = BenchmarkAccount::from_value(item) {
                    if acct.id == id {
                        acct.name = clean_name.to_string();
                        *item = acct.to_value_preserving(item.as_object());
                    }
                }
            }
            self.state
                .raw
                .insert("benchmarkAccounts".into(), Value::Array(arr));
        }

        if let Some(f) = followers {
            let day = local_civil_day(now);
            let mut map = self
                .state
                .raw
                .get("benchmarkSnapshots")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let mut rows: Vec<Value> = map
                .get(id)
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|v| v.get("day").and_then(|d| d.as_str()) != Some(day.as_str()))
                .collect();
            rows.push(json!({
                "day": day,
                "followers": MetricCeiling::clamp(f),
                "at": format_iso_utc_seconds(now),
            }));
            if rows.len() > BENCHMARK_SNAPSHOTS_KEPT {
                let start = rows.len() - BENCHMARK_SNAPSHOTS_KEPT;
                rows.drain(0..start);
            }
            map.insert(id.to_string(), Value::Array(rows));
            self.state
                .raw
                .insert("benchmarkSnapshots".into(), Value::Object(map));
        }

        if let Some(works_list) = works {
            let mut map = self
                .state
                .raw
                .get("benchmarkWorks")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let encoded_works: Vec<Value> = works_list
                .into_iter()
                .take(BENCHMARK_WORKS_KEPT)
                .enumerate()
                .map(|(idx, w)| {
                    CachedFollowerWork {
                        work: w,
                        fetched_at: Some(now),
                        previous_values: None,
                        page_index: Some(idx as i64),
                    }
                    .to_value_preserving(None)
                })
                .collect();
            map.insert(
                id.to_string(),
                json!({
                    "fetchedAt": format_iso_utc_seconds(now),
                    "works": encoded_works,
                }),
            );
            self.state
                .raw
                .insert("benchmarkWorks".into(), Value::Object(map));
        }

        if let Err(err) = self.persist("benchmarks") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_benchmark_video(
        &mut self,
        platform: &str,
        source_url: &str,
        canonical_id: Option<&str>,
        author: &str,
        title: &str,
        summary_text: &str,
        published_at: Option<DateTime<Utc>>,
        views: Option<i64>,
        likes: Option<i64>,
        comments: Option<i64>,
        shares: Option<i64>,
        collects: Option<i64>,
        source_benchmark_account_id: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<BenchmarkVideo, StateError> {
        let clean_platform = normalize_platform_name(platform);
        if !BENCHMARK_PLATFORMS.contains(&clean_platform.as_str()) {
            return Err(StateError::Io("不支持的对标视频平台。".into()));
        }
        let clean_url = source_url.trim();
        if clean_url.is_empty() {
            return Err(StateError::Io("对标视频链接不能为空。".into()));
        }
        let clean_canonical = canonical_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let existing_list = self.state.benchmark_videos();
        if let Some(mut existing) = existing_list.into_iter().find(|v| {
            v.source_url == clean_url
                || (v.platform == clean_platform
                    && clean_canonical.is_some()
                    && v.canonical_id == clean_canonical)
        }) {
            let mut changed = false;
            if existing.author.is_empty() && !author.trim().is_empty() {
                existing.author = author.trim().to_string();
                changed = true;
            }
            if existing.title.is_empty() && !title.trim().is_empty() {
                existing.title = title.trim().to_string();
                changed = true;
            }
            if existing.summary_text.is_empty() && !summary_text.trim().is_empty() {
                existing.summary_text = summary_text.trim().to_string();
                changed = true;
            }
            if existing.canonical_id.is_none() && clean_canonical.is_some() {
                existing.canonical_id = clean_canonical;
                changed = true;
            }
            if existing.published_at.is_none() && published_at.is_some() {
                existing.published_at = published_at;
                changed = true;
            }
            if existing.views.is_none() && views.is_some() {
                existing.views = views;
                changed = true;
            }
            if existing.likes.is_none() && likes.is_some() {
                existing.likes = likes;
                changed = true;
            }
            if existing.comments.is_none() && comments.is_some() {
                existing.comments = comments;
                changed = true;
            }
            if existing.shares.is_none() && shares.is_some() {
                existing.shares = shares;
                changed = true;
            }
            if existing.collects.is_none() && collects.is_some() {
                existing.collects = collects;
                changed = true;
            }
            if existing.source_benchmark_account_id.is_none() {
                if let Some(sbid) = source_benchmark_account_id
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    existing.source_benchmark_account_id = Some(sbid.to_string());
                    changed = true;
                }
            }
            if changed {
                existing.updated_at = now;
                let before = self.state.clone();
                self.state.upsert_benchmark_video(&existing);
                if let Err(err) = self.persist("benchmark_videos") {
                    *self.state_mut() = before;
                    return Err(err);
                }
            }
            return Ok(existing);
        }

        if self.state.benchmark_videos().len() >= BENCHMARK_VIDEO_LIMIT {
            return Err(StateError::Io(format!(
                "对标视频最多 {BENCHMARK_VIDEO_LIMIT} 条。"
            )));
        }

        let stamp = DateTime::from_timestamp(now.timestamp(), 0).unwrap_or(now);
        let id = format!("bvid_{}", &Uuid::new_v4().simple().to_string()[..12]);
        let video = BenchmarkVideo {
            id,
            platform: clean_platform,
            source_url: clean_url.to_string(),
            canonical_id: clean_canonical,
            author: author.trim().to_string(),
            title: title.trim().to_string(),
            summary_text: summary_text.trim().to_string(),
            published_at,
            views,
            likes,
            comments,
            shares,
            collects,
            duration_seconds: None,
            local_video_filename: None,
            cover_filename: None,
            file_size_bytes: None,
            download_state: BenchmarkVideoDownloadState::Pending,
            download_error: None,
            notes: String::new(),
            transcript: String::new(),
            ai_breakdown: String::new(),
            source_benchmark_account_id: source_benchmark_account_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            added_at: stamp,
            updated_at: stamp,
        };

        let before = self.state.clone();
        self.state.upsert_benchmark_video(&video);
        if let Err(err) = self.persist("benchmark_videos") {
            *self.state_mut() = before;
            return Err(err);
        }
        Ok(video)
    }

    pub fn hydrate_benchmark_video(&self, mut video: BenchmarkVideo) -> BenchmarkVideo {
        if video.transcript.is_empty() || video.ai_breakdown.is_empty() {
            if let Ok(Some(cold)) =
                benchmark_texts::read_benchmark_texts(&self.paths.root_dir, &video.id)
            {
                if video.transcript.is_empty() && !cold.transcript.is_empty() {
                    video.transcript = cold.transcript;
                }
                if video.ai_breakdown.is_empty() && !cold.ai_breakdown.is_empty() {
                    video.ai_breakdown = cold.ai_breakdown;
                }
            }
        }
        video
    }

    pub fn benchmark_videos_hydrated(&self) -> Vec<BenchmarkVideo> {
        self.state
            .benchmark_videos()
            .into_iter()
            .map(|v| self.hydrate_benchmark_video(v))
            .collect()
    }

    pub fn migrate_inline_benchmark_texts(&mut self) -> Result<usize, StateError> {
        if self.read_only {
            return Ok(0);
        }
        let videos = self.state.benchmark_videos();
        let before = self.state.clone();
        let mut migrated = 0usize;
        for mut vid in videos {
            if vid.transcript.is_empty() && vid.ai_breakdown.is_empty() {
                continue;
            }
            let existing = benchmark_texts::read_benchmark_texts(&self.paths.root_dir, &vid.id)
                .ok()
                .flatten()
                .unwrap_or_default();
            let merged_transcript = if vid.transcript.is_empty() {
                existing.transcript
            } else {
                vid.transcript.clone()
            };
            let merged_ai = if vid.ai_breakdown.is_empty() {
                existing.ai_breakdown
            } else {
                vid.ai_breakdown.clone()
            };
            benchmark_texts::write_benchmark_texts(
                &self.paths.root_dir,
                &vid.id,
                &merged_transcript,
                &merged_ai,
            )?;
            vid.transcript.clear();
            vid.ai_breakdown.clear();
            self.state.upsert_benchmark_video(&vid);
            migrated += 1;
        }
        if migrated > 0 {
            if let Err(err) = self.persist("migrate_benchmark_texts") {
                *self.state_mut() = before;
                return Err(err);
            }
        }
        Ok(migrated)
    }

    pub fn update_benchmark_video<F>(
        &mut self,
        id: &str,
        now: DateTime<Utc>,
        mutate: F,
    ) -> Result<BenchmarkVideo, StateError>
    where
        F: FnOnce(&mut BenchmarkVideo),
    {
        let Some(raw_video) = self
            .state
            .benchmark_videos()
            .into_iter()
            .find(|v| v.id == id)
        else {
            return Err(StateError::Io("找不到对标视频。".into()));
        };
        let mut video = self.hydrate_benchmark_video(raw_video);
        let prev_transcript = video.transcript.clone();
        let prev_ai_breakdown = video.ai_breakdown.clone();
        mutate(&mut video);
        if let Some(ref name) = video.local_video_filename {
            if !BenchmarkVideo::is_safe_filename(name) {
                return Err(StateError::Io("本地视频文件名不安全，未保存。".into()));
            }
        }
        if let Some(ref name) = video.cover_filename {
            if !BenchmarkVideo::is_safe_filename(name) {
                return Err(StateError::Io("封面文件名不安全，未保存。".into()));
            }
        }
        video.updated_at = now;
        let hydrated_result = video.clone();

        if video.transcript != prev_transcript || video.ai_breakdown != prev_ai_breakdown {
            benchmark_texts::write_benchmark_texts(
                &self.paths.root_dir,
                &video.id,
                &video.transcript,
                &video.ai_breakdown,
            )?;
        }
        video.transcript.clear();
        video.ai_breakdown.clear();

        let before = self.state.clone();
        self.state.upsert_benchmark_video(&video);
        if let Err(err) = self.persist("benchmark_videos") {
            *self.state_mut() = before;
            if hydrated_result.transcript != prev_transcript
                || hydrated_result.ai_breakdown != prev_ai_breakdown
            {
                let _ = benchmark_texts::write_benchmark_texts(
                    &self.paths.root_dir,
                    &video.id,
                    &prev_transcript,
                    &prev_ai_breakdown,
                );
            }
            return Err(err);
        }
        Ok(hydrated_result)
    }

    pub fn attach_local_benchmark_video(
        &mut self,
        id: &str,
        source_path: &Path,
        now: DateTime<Utc>,
    ) -> Result<BenchmarkVideo, StateError> {
        if !self.state.benchmark_videos().iter().any(|v| v.id == id) {
            return Err(StateError::Io("找不到对标视频。".into()));
        }
        let meta = std::fs::symlink_metadata(source_path)
            .map_err(|_| StateError::Io("请选择有效的本地视频文件。".into()))?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(StateError::Io("不支持符号链接或非常规文件。".into()));
        }
        let size = meta.len();
        let ext = source_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if size == 0
            || size > MAX_LOCAL_BENCHMARK_VIDEO_BYTES
            || !matches!(ext.as_str(), "mp4" | "mov" | "m4v" | "mkv" | "webm")
        {
            return Err(StateError::Io(
                "请选择非空的视频文件，格式支持 MP4、MOV、M4V、MKV、WebM，最大 500 MiB。".into(),
            ));
        }

        let dir = ensure_benchmark_videos_dir_safe(&self.paths.root_dir)?;

        let target_filename = format!("{id}.{ext}");
        let destination = dir.join(&target_filename);
        if let Ok(dest_meta) = std::fs::symlink_metadata(&destination) {
            if dest_meta.file_type().is_symlink() || !dest_meta.is_file() {
                return Err(StateError::Io("目标对标视频路径为符号链接或非常规文件，已拒绝。".into()));
            }
        }
        let tmp_path = dir.join(format!(".{id}-{}.part", Uuid::new_v4().simple()));

        {
            let mut src_file = std::fs::File::open(source_path)
                .map_err(|e| StateError::Io(format!("读取本地视频失败：{e}")))?;
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut dst_file = opts
                .open(&tmp_path)
                .map_err(|e| StateError::Io(format!("创建临时视频文件失败：{e}")))?;
            if let Err(e) = std::io::copy(&mut src_file, &mut dst_file)
                .and_then(|_| dst_file.sync_all())
            {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(StateError::Io(format!("复制本地视频失败：{e}")));
            }
        }

        let _ = super::persistence::set_file_0600(&tmp_path);

        if let Err(e) = super::persistence::rename_with_retry(&tmp_path, &destination) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(StateError::Io(format!("写入目标视频失败：{e}")));
        }
        let _ = super::persistence::set_file_0600(&destination);
        super::persistence::fsync_dir(&dir);

        let res = self.update_benchmark_video(id, now, |v| {
            v.local_video_filename = Some(target_filename.clone());
            v.file_size_bytes = Some(size as i64);
            v.download_state = BenchmarkVideoDownloadState::Ready;
            v.download_error = None;
        });

        match res {
            Ok(updated) => {
                // Cleanup old video extensions for this id
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        let fname = entry.file_name();
                        let Some(name_str) = fname.to_str() else {
                            continue;
                        };
                        if name_str == target_filename || !name_str.starts_with(&format!("{id}.")) {
                            continue;
                        }
                        if matches!(
                            p.extension()
                                .and_then(|e| e.to_str())
                                .map(|s| s.to_ascii_lowercase())
                                .as_deref(),
                            Some("mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi")
                        ) {
                            let _ = remove_regular_file_within_dir(&dir, name_str);
                        }
                    }
                }
                Ok(updated)
            }
            Err(err) => {
                let _ = remove_regular_file_within_dir(&dir, &target_filename);
                Err(err)
            }
        }
    }

    pub fn remove_benchmark_video_local_file(
        &mut self,
        id: &str,
        now: DateTime<Utc>,
    ) -> Result<BenchmarkVideo, StateError> {
        let Some(video) = self
            .state
            .benchmark_videos()
            .into_iter()
            .find(|v| v.id == id)
        else {
            return Err(StateError::Io("找不到对标视频。".into()));
        };
        let old_filename = video
            .local_video_filename
            .as_deref()
            .filter(|n| BenchmarkVideo::is_safe_filename(n))
            .map(ToString::to_string);

        let verified_dir = if let Some(ref fname) = old_filename {
            let dir_opt = validate_existing_benchmark_videos_dir_safe(&self.paths.root_dir)?;
            if let Some(ref canon_dir) = dir_opt {
                validate_regular_file_within_dir(canon_dir, fname)?;
            }
            dir_opt
        } else {
            None
        };

        let updated = self.update_benchmark_video(id, now, |v| {
            v.local_video_filename = None;
            v.file_size_bytes = None;
            v.download_state = BenchmarkVideoDownloadState::Pending;
            v.download_error = None;
        })?;

        if let (Some(canon_dir), Some(fname)) = (verified_dir, old_filename) {
            let _ = remove_regular_file_within_dir(&canon_dir, &fname);
        }
        Ok(updated)
    }

    pub fn delete_benchmark_video(
        &mut self,
        id: &str,
        delete_local_files: bool,
    ) -> Result<bool, StateError> {
        let _ = self.delete_benchmark_video_with_tombstone(id, delete_local_files)?;
        Ok(true)
    }

    pub fn delete_benchmark_video_with_tombstone(
        &mut self,
        id: &str,
        delete_local_files: bool,
    ) -> Result<DeletedBenchmarkVideoTombstone, StateError> {
        let Some(video) = self
            .state
            .benchmark_videos()
            .into_iter()
            .find(|v| v.id == id)
        else {
            return Err(StateError::Io("找不到对标视频。".into()));
        };

        let mut safe_files: Vec<String> = [video.local_video_filename, video.cover_filename]
            .into_iter()
            .flatten()
            .filter(|fname| BenchmarkVideo::is_safe_filename(fname))
            .collect();
        let text_file_ref = benchmark_text_filename(id).and_then(|tf| {
            let dir = validate_existing_benchmark_texts_dir_safe(&self.paths.root_dir)
                .ok()
                .flatten()?;
            let meta = std::fs::symlink_metadata(dir.join(&tf)).ok()?;
            if !meta.file_type().is_symlink() && meta.is_file() {
                Some(tf)
            } else {
                None
            }
        });

        let media_only_files = safe_files.clone();
        let verified_dir = if delete_local_files && !media_only_files.is_empty() {
            let dir_opt = validate_existing_benchmark_videos_dir_safe(&self.paths.root_dir)?;
            if let Some(ref canon_dir) = dir_opt {
                for fname in &media_only_files {
                    validate_regular_file_within_dir(canon_dir, fname)?;
                }
            }
            dir_opt
        } else {
            None
        };

        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("benchmarkVideos")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let Some(pos) = arr
            .iter()
            .position(|v| v.get("id").and_then(|x| x.as_str()) == Some(id))
        else {
            return Err(StateError::Io("找不到对标视频。".into()));
        };
        let video_raw = arr.remove(pos);
        self.state
            .raw
            .insert("benchmarkVideos".into(), Value::Array(arr));

        if let Err(err) = self.persist("benchmark_videos") {
            *self.state_mut() = before;
            return Err(err);
        }

        if let Some(canon_dir) = verified_dir {
            for fname in &media_only_files {
                let _ = remove_regular_file_within_dir(&canon_dir, fname);
            }
        }
        if delete_local_files {
            benchmark_texts::delete_benchmark_texts(&self.paths.root_dir, id);
        } else if let Some(tf) = text_file_ref {
            safe_files.push(format!("texts:{tf}"));
        }
        Ok(DeletedBenchmarkVideoTombstone {
            id: id.to_string(),
            state_id: self.snapshot().state_id.clone(),
            video_raw,
            safe_files: if delete_local_files {
                Vec::new()
            } else {
                safe_files
            },
        })
    }

    pub fn restore_benchmark_video_tombstone(
        &mut self,
        tombstone: DeletedBenchmarkVideoTombstone,
    ) -> Result<BenchmarkVideo, StateError> {
        if self.snapshot().state_id != tombstone.state_id {
            return Err(StateError::Validation(
                "工作区已切换或恢复备份，无法撤销先前的对标视频删除。".into(),
            ));
        }
        let before = self.state.clone();
        let mut arr = self
            .state
            .raw
            .get("benchmarkVideos")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if !arr
            .iter()
            .any(|v| v.get("id").and_then(|x| x.as_str()) == Some(tombstone.id.as_str()))
        {
            arr.push(tombstone.video_raw);
            self.state
                .raw
                .insert("benchmarkVideos".into(), Value::Array(arr));
            let Some(restored) = self
                .state
                .benchmark_videos()
                .into_iter()
                .find(|v| v.id == tombstone.id)
            else {
                *self.state_mut() = before;
                return Err(StateError::Io("反序列化对标视频撤销记录失败。".into()));
            };
            if let Err(err) = self.persist("benchmark_videos") {
                *self.state_mut() = before;
                return Err(err);
            }
            return Ok(restored);
        }
        self.state
            .benchmark_videos()
            .into_iter()
            .find(|v| v.id == tombstone.id)
            .ok_or_else(|| StateError::Io("对标视频记录异常。".into()))
    }

    pub fn cleanup_benchmark_video_files(&self, safe_files: &[String]) {
        if safe_files.is_empty() {
            return;
        }
        let video_dir_opt = validate_existing_benchmark_videos_dir_safe(&self.paths.root_dir)
            .ok()
            .flatten();
        let text_dir_opt = validate_existing_benchmark_texts_dir_safe(&self.paths.root_dir)
            .ok()
            .flatten();
        for fname in safe_files {
            if let Some(tf) = fname.strip_prefix("texts:") {
                if let Some(ref text_dir) = text_dir_opt {
                    if BenchmarkVideo::is_safe_filename(tf)
                        && validate_regular_file_within_dir(text_dir, tf).is_ok()
                    {
                        let _ = remove_regular_file_within_dir(text_dir, tf);
                    }
                }
            } else if let Some(ref video_dir) = video_dir_opt {
                if BenchmarkVideo::is_safe_filename(fname)
                    && validate_regular_file_within_dir(video_dir, fname).is_ok()
                {
                    let _ = remove_regular_file_within_dir(video_dir, fname);
                }
            }
        }
    }

    pub fn referenced_benchmark_video_files(&self) -> HashSet<String> {
        let mut referenced = HashSet::new();
        for video in self.state.benchmark_videos() {
            if let Some(fname) = video.local_video_filename {
                referenced.insert(fname);
            }
            if let Some(cover) = video.cover_filename {
                referenced.insert(cover);
            }
            if let Some(tf) = benchmark_text_filename(&video.id) {
                referenced.insert(format!("texts:{tf}"));
            }
        }
        referenced
    }

    pub fn cleanup_unreferenced_benchmark_video_files(&self, safe_files: &[String]) {
        if self.read_only || safe_files.is_empty() {
            return;
        }
        let referenced = self.referenced_benchmark_video_files();
        let unreferenced: Vec<String> = safe_files
            .iter()
            .filter(|fname| !referenced.contains(fname.as_str()))
            .cloned()
            .collect();
        self.cleanup_benchmark_video_files(&unreferenced);
    }

    pub fn cleanup_orphan_benchmark_video_files(&self) {
        if self.read_only {
            return;
        }
        let referenced = self.referenced_benchmark_video_files();
        if let Ok(Some(canon_dir)) = validate_existing_benchmark_videos_dir_safe(&self.paths.root_dir) {
            if let Ok(entries) = std::fs::read_dir(&canon_dir) {
                for entry in entries.flatten() {
                    let Some(fname) = entry.file_name().to_str().map(str::to_string) else {
                        continue;
                    };
                    if fname.starts_with(".staging-") || fname.starts_with('.') {
                        continue;
                    }
                    if !BenchmarkVideo::is_safe_filename(&fname) || referenced.contains(&fname) {
                        continue;
                    }
                    if validate_regular_file_within_dir(&canon_dir, &fname).is_ok() {
                        let _ = remove_regular_file_within_dir(&canon_dir, &fname);
                    }
                }
            }
        }
        if let Ok(Some(text_dir)) = validate_existing_benchmark_texts_dir_safe(&self.paths.root_dir) {
            if let Ok(entries) = std::fs::read_dir(&text_dir) {
                for entry in entries.flatten() {
                    let Some(fname) = entry.file_name().to_str().map(str::to_string) else {
                        continue;
                    };
                    if fname.starts_with('.') || !BenchmarkVideo::is_safe_filename(&fname) {
                        continue;
                    }
                    let key = format!("texts:{fname}");
                    if referenced.contains(&key) {
                        continue;
                    }
                    if validate_regular_file_within_dir(&text_dir, &fname).is_ok() {
                        let _ = remove_regular_file_within_dir(&text_dir, &fname);
                    }
                }
            }
        }
    }
}

fn ensure_dir_0700_non_symlink(dir: &Path, label: &str) -> Result<(), StateError> {
    match std::fs::symlink_metadata(dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(StateError::Io(format!(
                    "拒绝访问符号链接或非常规{label}目录。"
                )));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(dir)
                .map_err(|e| StateError::Io(format!("创建{label}目录失败：{e}")))?;
        }
        Err(err) => {
            return Err(StateError::Io(format!("检查{label}目录失败：{err}")));
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn ensure_benchmark_videos_dir_safe(root_dir: &Path) -> Result<PathBuf, StateError> {
    let canon_root = std::fs::canonicalize(root_dir)
        .map_err(|e| StateError::Io(format!("无法解析工作区根目录：{e}")))?;
    let benchmarks_dir = root_dir.join("benchmarks");
    ensure_dir_0700_non_symlink(&benchmarks_dir, "对标")?;
    let canon_bench = std::fs::canonicalize(&benchmarks_dir)
        .map_err(|e| StateError::Io(format!("无法解析对标目录：{e}")))?;
    if !canon_bench.starts_with(&canon_root) {
        return Err(StateError::Io("对标目录越界，已拒绝。".into()));
    }

    let videos_dir = benchmarks_dir.join("videos");
    ensure_dir_0700_non_symlink(&videos_dir, "对标视频")?;
    let canon_videos = std::fs::canonicalize(&videos_dir)
        .map_err(|e| StateError::Io(format!("无法解析对标视频目录：{e}")))?;
    if !canon_videos.starts_with(&canon_root) {
        return Err(StateError::Io("对标视频目录越界，已拒绝。".into()));
    }
    Ok(canon_videos)
}

fn validate_existing_benchmark_videos_dir_safe(
    root_dir: &Path,
) -> Result<Option<PathBuf>, StateError> {
    let canon_root = std::fs::canonicalize(root_dir)
        .map_err(|e| StateError::Io(format!("无法解析工作区根目录：{e}")))?;
    let benchmarks_dir = root_dir.join("benchmarks");
    match std::fs::symlink_metadata(&benchmarks_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(StateError::Io("拒绝访问符号链接或非常规对标目录。".into()));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(StateError::Io(format!("检查对标目录失败：{err}"))),
    }

    let videos_dir = benchmarks_dir.join("videos");
    match std::fs::symlink_metadata(&videos_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(StateError::Io(
                    "拒绝访问符号链接或非常规对标视频目录。".into(),
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(StateError::Io(format!("检查对标视频目录失败：{err}"))),
    }

    let canon_videos = std::fs::canonicalize(&videos_dir)
        .map_err(|e| StateError::Io(format!("无法解析对标视频目录：{e}")))?;
    if !canon_videos.starts_with(&canon_root) {
        return Err(StateError::Io("对标视频目录越界，已拒绝。".into()));
    }
    Ok(Some(canon_videos))
}

fn validate_regular_file_within_dir(
    canon_dir: &Path,
    filename: &str,
) -> Result<Option<PathBuf>, StateError> {
    let target = canon_dir.join(filename);
    let meta = match std::fs::symlink_metadata(&target) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(StateError::Io(format!("无法检查本地视频文件：{err}"))),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(StateError::Io("拒绝访问符号链接或非常规本地视频文件。".into()));
    }
    let canon_target = std::fs::canonicalize(&target)
        .map_err(|e| StateError::Io(format!("无法解析本地视频路径：{e}")))?;
    if !canon_target.starts_with(canon_dir) {
        return Err(StateError::Io("本地视频路径越界，已拒绝。".into()));
    }
    Ok(Some(canon_target))
}

fn remove_regular_file_within_dir(canon_dir: &Path, filename: &str) -> Result<(), StateError> {
    if let Some(canon_target) = validate_regular_file_within_dir(canon_dir, filename)? {
        std::fs::remove_file(&canon_target)
            .map_err(|e| StateError::Io(format!("删除本地视频文件失败：{e}")))?;
    }
    Ok(())
}

pub fn serialize_work_growth_sample(sample: &WorkGrowthSample) -> Value {
    let mut map = Map::new();
    map.insert(
        "at".into(),
        Value::String(format_iso_utc_seconds(sample.at)),
    );
    for (k, v) in &sample.values {
        map.insert(k.clone(), json!(v));
    }
    Value::Object(map)
}

#[allow(dead_code)]
fn _unused_parse_flexible_check(v: Option<&Value>) -> Option<DateTime<Utc>> {
    parse_flexible_date(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn delimited_table_parse_skips_leading_blank_lines_with_bom_and_crlf_for_tsv() {
        let raw = "\u{FEFF}\r\n  \r\n日期\t粉丝\t播放\r\n2026-11-25\t1.2万\t8万\r\n2026-11-26\t\"15,000\"\t\"90\n000\"\r\n";
        let table = DelimitedTable::parse(raw, None).expect("TSV with leading blank lines should parse");
        assert_eq!(table.headers, vec!["日期", "粉丝", "播放"]);
        assert_eq!(table.rows.len(), 2);
        assert_eq!(table.rows[0].fields, vec!["2026-11-25", "1.2万", "8万"]);
        assert_eq!(table.rows[1].fields, vec!["2026-11-26", "15,000", "90\n000"]);
    }

    #[test]
    fn delimited_table_parse_rejects_unclosed_quote() {
        let raw = "\n日期\t粉丝\n2026-11-26\t\"1000\n";
        let err = DelimitedTable::parse(raw, None).unwrap_err();
        assert!(err.contains("未闭合的双引号"), "unexpected err: {err}");
    }

    #[test]
    fn account_mutations_reject_non_http_urls_and_preserve_empty_or_http() {
        let dir = TempDir::new().unwrap();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();

        for bad_url in [
            "javascript:alert(1)",
            "JAVASCRIPT:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "vbscript:msgbox(1)",
            "https://",
        ] {
            let err = store
                .create_account("测试品牌", "B站", "恶意账号", Some(bad_url), None, None)
                .unwrap_err();
            assert!(
                err.to_string().contains("http://") || err.to_string().contains("https://"),
                "expected protocol rejection for {bad_url}, got: {err}"
            );
        }

        // Empty URL and valid HTTP(S) URLs remain allowed
        let acc_empty = store
            .create_account("测试品牌", "B站", "空链账号", Some("   "), None, None)
            .unwrap();
        assert_eq!(acc_empty.url, "");

        let acc_valid = store
            .create_account(
                "测试品牌",
                "YouTube",
                "HTTPS账号",
                Some("HTTPS://www.youtube.com/@demo"),
                None,
                None,
            )
            .unwrap();
        assert_eq!(acc_valid.url, "HTTPS://www.youtube.com/@demo");

        // update_account & bind_account also reject bad URLs
        let upd_err = store
            .update_account(
                &acc_empty.id,
                None,
                None,
                None,
                Some("javascript:void(0)"),
                None,
                None,
            )
            .unwrap_err();
        assert!(upd_err.to_string().contains("http://"));

        let bind_err = store
            .bind_account(
                &acc_empty.id,
                "B站",
                "123456",
                None,
                Some("file:///etc/passwd"),
            )
            .unwrap_err();
        assert!(bind_err.to_string().contains("http://"));
    }

    #[test]
    fn replacing_snapshot_from_another_account_is_rejected_without_mutation() {
        let dir = TempDir::new().unwrap();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
        let now = Utc::now();
        let first = store
            .create_account("品牌", "B站", "账号一", None, None, None)
            .unwrap();
        let second = store
            .create_account("品牌", "B站", "账号二", None, None, None)
            .unwrap();
        let first_snapshot = store
            .record_account_snapshot(
                RecordSnapshotParams {
                    account_id: first.id.clone(),
                    date: "2026-12-01".into(),
                    followers: 101,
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
        let second_snapshot = store
            .record_account_snapshot(
                RecordSnapshotParams {
                    account_id: second.id.clone(),
                    date: "2026-12-01".into(),
                    followers: 202,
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
        let before = store.state().account_snapshots();

        let err = store.record_account_snapshot(
            RecordSnapshotParams {
                account_id: first.id,
                date: "2026-12-02".into(),
                followers: 303,
                views: None,
                likes: None,
                works: None,
                source: "manual".into(),
                captured_at: None,
                status_override: Some(AccountSnapshotStatus::Active),
                submitted_by: None,
                submitted_at: None,
                replace_snapshot_id: Some(second_snapshot.id.clone()),
            },
            now,
        )
        .unwrap_err();
        assert!(matches!(err, StateError::Validation(_)));
        assert_eq!(store.state().account_snapshots(), before);
        assert!(store
            .state()
            .account_snapshots()
            .iter()
            .any(|row| row.id == first_snapshot.id && row.followers == 101));
        assert!(store
            .state()
            .account_snapshots()
            .iter()
            .any(|row| row.id == second_snapshot.id && row.followers == 202));
    }

    #[test]
    fn replacing_nonexistent_snapshot_is_rejected_without_inserting() {
        let dir = TempDir::new().unwrap();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
        let account = store
            .create_account("品牌", "B站", "账号", None, None, None)
            .unwrap();
        let before = store.state().account_snapshots();

        let err = store.record_account_snapshot(
            RecordSnapshotParams {
                account_id: account.id,
                date: "2026-12-01".into(),
                followers: 404,
                views: None,
                likes: None,
                works: None,
                source: "manual".into(),
                captured_at: None,
                status_override: Some(AccountSnapshotStatus::Active),
                submitted_by: None,
                submitted_at: None,
                replace_snapshot_id: Some("missing_snapshot".into()),
            },
            Utc::now(),
        )
        .unwrap_err();
        assert!(matches!(err, StateError::Validation(_)));
        assert_eq!(store.state().account_snapshots(), before);
    }

    #[test]
    fn benchmark_account_and_video_tombstone_roundtrip_preserves_ids_caches_and_files() {
        let dir = TempDir::new().unwrap();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
        let now = Utc::now();

        let bm_acc = store
            .add_benchmark_account("B站", "12345", "对标博主", Some("https://space.bilibili.com/12345"), now)
            .unwrap();
        let fw = FollowerWork {
            id: "w1".into(),
            title: "代表作".into(),
            url: None,
            published_at: Some(now),
            views: Some(50000),
            likes: Some(2000),
            comments: None,
            shares: None,
            collects: None,
        };
        store
            .record_benchmark_refresh(&bm_acc.id, Some(88000), None, Some(vec![fw]), now)
            .unwrap();

        let bm_tombstone = store
            .remove_benchmark_account_with_tombstone(&bm_acc.id)
            .unwrap()
            .expect("tombstone should exist");
        assert!(store.state().benchmark_accounts().is_empty());
        assert!(!store.state().benchmark_snapshots().contains_key(&bm_acc.id));
        assert!(!store.state().benchmark_works().contains_key(&bm_acc.id));

        assert!(store.restore_benchmark_account_tombstone(bm_tombstone).unwrap());
        assert_eq!(store.state().benchmark_accounts().len(), 1);
        assert_eq!(store.state().benchmark_accounts()[0].id, bm_acc.id);
        assert_eq!(
            store
                .state()
                .benchmark_snapshots()
                .get(&bm_acc.id)
                .map(|v| v.len()),
            Some(1)
        );
        assert_eq!(
            store
                .state()
                .benchmark_works()
                .get(&bm_acc.id)
                .map(|w| w.works.len()),
            Some(1)
        );

        // Video tombstone with local file preservation + deferred cleanup
        let vid = store
            .add_benchmark_video(
                "B站",
                "https://www.bilibili.com/video/BV1xx411c7mD",
                Some("BV1xx411c7mD"),
                "作者",
                "标题",
                "摘要",
                None,
                None,
                None,
                None,
                None,
                None,
                Some(&bm_acc.id),
                now,
            )
            .unwrap();
        let src_file = dir.path().join("sample.mp4");
        std::fs::write(&src_file, b"mp4bytes").unwrap();
        let attached = store
            .attach_local_benchmark_video(&vid.id, &src_file, now)
            .unwrap();
        let local_fname = attached.local_video_filename.clone().unwrap();

        let v_tombstone = store
            .delete_benchmark_video_with_tombstone(&vid.id, false)
            .unwrap();
        assert!(store.state().benchmark_videos().is_empty());
        let cached_path = dir.path().join("benchmarks").join("videos").join(&local_fname);
        assert!(cached_path.is_file());

        let restored_vid = store
            .restore_benchmark_video_tombstone(v_tombstone.clone())
            .unwrap();
        assert_eq!(restored_vid.id, vid.id);
        assert_eq!(restored_vid.local_video_filename.as_deref(), Some(local_fname.as_str()));
        assert_eq!(restored_vid.source_benchmark_account_id.as_deref(), Some(bm_acc.id.as_str()));

        store.cleanup_benchmark_video_files(&v_tombstone.safe_files);
        assert!(!cached_path.exists());
    }

    #[test]
    fn writable_open_cleans_orphan_benchmark_videos_while_preserving_referenced_staging_and_readonly() {
        let dir = TempDir::new().unwrap();
        let now = Utc::now();
        let kept_mp4_name;
        {
            let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
            let mut vid = store
                .add_benchmark_video(
                    "B站",
                    "https://www.bilibili.com/video/BV1xx411c7mD",
                    Some("BV1xx411c7mD"),
                    "作者",
                    "保留视频",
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
            let src_file = dir.path().join("kept.mp4");
            std::fs::write(&src_file, b"kept").unwrap();
            vid = store
                .attach_local_benchmark_video(&vid.id, &src_file, now)
                .unwrap();
            kept_mp4_name = vid.local_video_filename.clone().unwrap();
            store
                .update_benchmark_video(&vid.id, now, |v| {
                    v.cover_filename = Some("kept_cover.jpg".into());
                })
                .unwrap();
        }

        let videos_dir = dir.path().join("benchmarks").join("videos");
        let kept_cover = videos_dir.join("kept_cover.jpg");
        let staging_file = videos_dir.join(".staging-in-flight.mp4");
        let orphan_mp4 = videos_dir.join("orphan-crashed.mp4");
        std::fs::write(&kept_cover, b"jpg").unwrap();
        std::fs::write(&staging_file, b"partial").unwrap();
        std::fs::write(&orphan_mp4, b"orphan").unwrap();

        // Read-only open + calling cleanup directly must NEVER delete orphan files
        let ro_store = WorkspaceStore::open_read_only(dir.path(), true).unwrap();
        assert!(ro_store.read_only);
        ro_store.cleanup_orphan_benchmark_video_files();
        assert!(orphan_mp4.is_file());
        drop(ro_store);

        // Plain WorkspaceStore::open (e.g. headless CLI) preserves orphans until GUI startup explicitly cleans them
        let rw_store = WorkspaceStore::open(dir.path(), true).unwrap();
        assert!(!rw_store.read_only);
        assert!(orphan_mp4.is_file());
        rw_store.cleanup_orphan_benchmark_video_files();
        assert!(!orphan_mp4.exists());
        assert!(videos_dir.join(&kept_mp4_name).is_file());
        assert!(kept_cover.is_file());
        assert!(staging_file.is_file());
    }

    #[test]
    fn publish_schedule_extras_roundtrip_and_platform_variant_reconciliation() {
        let dir = TempDir::new().unwrap();
        let now = Utc::now();
        // [FORK-FIX]: `reconcile_publish_schedules` only matches works published within one
        // day of the scheduled day, so pin the schedule to today instead of a fixed date
        // that made this test pass only during a three-day window in December 2026.
        let today = now.with_timezone(&Local).date_naive().to_string();
        let account_id: String;
        let sched_id: String;
        {
            let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
            let acc = store
                .create_account(
                    "测试品牌",
                    "B站",
                    "测试号",
                    Some("https://space.bilibili.com/1"),
                    None,
                    Some("1"),
                )
                .unwrap();
            account_id = acc.id.clone();

            let mut variants = BTreeMap::new();
            variants.insert("B站".into(), "深度长标题：10分钟搞懂脚本结构".into());
            variants.insert("小红书".into(), "脚本怎么写不废片".into());

            let created = store
                .create_publish_schedule_with_extras(
                    "通用母稿标题",
                    "测试品牌",
                    vec!["B站".into(), "小红书".into()],
                    &today,
                    Some("已排期"),
                    None,
                    None,
                    None,
                    PublishScheduleCreateExtras {
                        origin_type: Some("benchmarkClip"),
                        benchmark_clip_range: Some([12.5, 28.0]),
                        hook_archetype: Some("反常识前置"),
                        platform_variants: Some(variants),
                        triage_state: Some("inbox"),
                    },
                    now,
                )
                .unwrap();
            sched_id = created.id.clone();
            assert_eq!(created.origin_type.as_deref(), Some("benchmarkClip"));
            assert_eq!(created.benchmark_clip_range, Some([12.5, 28.0]));
            assert_eq!(created.hook_archetype.as_deref(), Some("反常识前置"));
            assert_eq!(
                created
                    .platform_variants
                    .as_ref()
                    .and_then(|m| m.get("B站"))
                    .map(String::as_str),
                Some("深度长标题：10分钟搞懂脚本结构")
            );
            assert_eq!(created.triage_state.as_deref(), Some("inbox"));

            // Reconcile using the platform-specific variant title for B站
            let list_state = WorksListState {
                binding: "1".into(),
                seen: vec!["work_variant_1".into()],
                seen_count_hint: Some(1),
                complete: true,
                resume: None,
                retry_after: None,
            };
            store.state_mut().merge_follower_works(
                &account_id,
                "B站",
                "1",
                None,
                vec![FollowerWork {
                    id: "work_variant_1".into(),
                    title: "B站：深度长标题：10分钟搞懂脚本结构".into(),
                    url: None,
                    published_at: Some(now),
                    views: Some(2500),
                    likes: Some(120),
                    comments: Some(15),
                    shares: Some(8),
                    collects: Some(40),
                }],
                list_state,
                now,
            );
            // Reserve entries with triage_state = "inbox" MUST be excluded from calendar reconciliation
            let rec_inbox = store.state().reconcile_publish_schedules(None);
            assert!(
                !rec_inbox.reconciled.contains_key(&sched_id),
                "inbox reserve schedule must be excluded from reconcile_publish_schedules"
            );

            // Promote triage_state to "scheduled", then reconcile using the platform-specific variant title for B站
            store
                .update_publish_schedule_with_extras(
                    &sched_id,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    PublishScheduleUpdateExtras {
                        triage_state: Some(Some("scheduled")),
                        ..Default::default()
                    },
                    now,
                )
                .unwrap();
            let rec = store.state().reconcile_publish_schedules(None);
            let matched = rec
                .reconciled
                .get(&sched_id)
                .and_then(|m| m.get("B站"));
            assert_eq!(
                matched.map(|w| w.work_id.as_str()),
                Some("work_variant_1")
            );

            // Clear triage_state & origin_type using empty string sentinel
            let updated = store
                .update_publish_schedule_with_extras(
                    &sched_id,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    PublishScheduleUpdateExtras {
                        origin_type: Some(Some("")),
                        triage_state: Some(Some("")),
                        platform_variants: Some(Some(BTreeMap::new())),
                        ..Default::default()
                    },
                    now,
                )
                .unwrap();
            assert_eq!(updated.origin_type, None);
            assert_eq!(updated.triage_state, None);
            assert!(updated.platform_variants.as_ref().is_none_or(BTreeMap::is_empty));
            assert_eq!(updated.hook_archetype.as_deref(), Some("反常识前置"));
        }

        let reopened = WorkspaceStore::open(dir.path(), true).unwrap();
        let loaded = reopened
            .state()
            .publish_schedules()
            .into_iter()
            .find(|s| s.id == sched_id)
            .unwrap();
        assert_eq!(loaded.status, PublishScheduleStatus::Scheduled);
        assert_eq!(loaded.benchmark_clip_range, Some([12.5, 28.0]));
        assert_eq!(loaded.hook_archetype.as_deref(), Some("反常识前置"));
    }

    #[test]
    fn append_work_growth_history_respects_dynamic_golden_window_intervals() {
        let dir = TempDir::new().unwrap();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();
        let acc = store
            .create_account("品牌", "B站", "测试号", Some("https://space.bilibili.com/9"), None, Some("9"))
            .unwrap();

        let t_pub = Utc::now() - chrono::Duration::minutes(30);
        let t0 = t_pub + chrono::Duration::minutes(10);
        let t_5m = t0 + chrono::Duration::minutes(5);
        let t_16m = t0 + chrono::Duration::minutes(16);

        let make_work = |id: &str, pub_at: DateTime<Utc>, views: i64| FollowerWork {
            id: id.into(),
            title: id.into(),
            url: None,
            published_at: Some(pub_at),
            views: Some(views),
            likes: Some(10),
            comments: None,
            shares: None,
            collects: None,
        };

        let ls = |id: &str| WorksListState {
            binding: "9".into(),
            seen: vec![id.into()],
            seen_count_hint: Some(1),
            complete: true,
            resume: None,
            retry_after: None,
        };

        store.state_mut().merge_follower_works(
            &acc.id,
            "B站",
            "9",
            None,
            vec![make_work("w_hot", t_pub, 100)],
            ls("w_hot"),
            t0,
        );
        // Within 10m -> merges sample
        store.state_mut().merge_follower_works(
            &acc.id,
            "B站",
            "9",
            None,
            vec![make_work("w_hot", t_pub, 180)],
            ls("w_hot"),
            t_5m,
        );
        // Beyond 10m -> keeps separate sample
        store.state_mut().merge_follower_works(
            &acc.id,
            "B站",
            "9",
            None,
            vec![make_work("w_hot", t_pub, 420)],
            ls("w_hot"),
            t_16m,
        );

        let hot_samples = store
            .state()
            .raw
            .get("followerWorkHistory")
            .and_then(|v| v.get(&acc.id))
            .and_then(|v| v.get("w_hot"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        assert_eq!(hot_samples.len(), 2);

        // 2h..24h window merges within 90m (5400s) and splits beyond 90m
        let t_pub_old = Utc::now() - chrono::Duration::hours(6);
        let t_base = t_pub_old + chrono::Duration::hours(3);
        let t_60m = t_base + chrono::Duration::minutes(60);
        let t_160m = t_base + chrono::Duration::minutes(160);

        store.state_mut().merge_follower_works(
            &acc.id,
            "B站",
            "9",
            None,
            vec![make_work("w_mid", t_pub_old, 1000)],
            ls("w_mid"),
            t_base,
        );
        store.state_mut().merge_follower_works(
            &acc.id,
            "B站",
            "9",
            None,
            vec![make_work("w_mid", t_pub_old, 1300)],
            ls("w_mid"),
            t_60m,
        );
        store.state_mut().merge_follower_works(
            &acc.id,
            "B站",
            "9",
            None,
            vec![make_work("w_mid", t_pub_old, 1700)],
            ls("w_mid"),
            t_160m,
        );

        let mid_samples = store
            .state()
            .raw
            .get("followerWorkHistory")
            .and_then(|v| v.get(&acc.id))
            .and_then(|v| v.get("w_mid"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        assert_eq!(mid_samples.len(), 2);
    }

    #[test]
    fn prioritize_publish_schedule_and_restore_batch_is_atomic_and_preserves_scope() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = WorkspaceStore::open(dir.path(), true).unwrap();

        // Day 2026-12-03 has: BrandA Scheduled (shifts), BrandA Draft (stays), BrandB Scheduled (stays)
        let a_sched = store
            .create_publish_schedule_with_extras(
                "品牌A 原定档期",
                "品牌A",
                vec!["B站".into()],
                "2026-12-03",
                Some("已排期"),
                None,
                None,
                None,
                PublishScheduleCreateExtras {
                    triage_state: Some("scheduled"),
                    ..Default::default()
                },
                now,
            )
            .unwrap();
        let a_draft = store
            .create_publish_schedule_with_extras(
                "品牌A 待写稿不动",
                "品牌A",
                vec!["B站".into()],
                "2026-12-03",
                Some("待写稿"),
                None,
                None,
                None,
                PublishScheduleCreateExtras {
                    triage_state: Some("evergreen"),
                    ..Default::default()
                },
                now,
            )
            .unwrap();
        let b_sched = store
            .create_publish_schedule(
                "品牌B 跨品牌不动",
                "品牌B",
                vec!["B站".into()],
                "2026-12-03",
                Some("已排期"),
                None,
                None,
                None,
                now,
            )
            .unwrap();
        let inbox_hot = store
            .create_publish_schedule_with_extras(
                "热点快反插队",
                "品牌A",
                vec!["B站".into()],
                "2026-12-01",
                Some("待写稿"),
                None,
                None,
                None,
                PublishScheduleCreateExtras {
                    triage_state: Some("inbox"),
                    ..Default::default()
                },
                now,
            )
            .unwrap();

        let outcome = store
            .prioritize_publish_schedule(Some(&inbox_hot.id), "2026-12-03", None, now)
            .unwrap();
        assert_eq!(outcome.prioritized.scheduled_day, "2026-12-03");
        assert_eq!(outcome.prioritized.status, PublishScheduleStatus::Scheduled);
        assert_eq!(outcome.prioritized.triage_state.as_deref(), Some("scheduled"));
        assert_eq!(outcome.shifted_count, 1);

        let all = store.state().publish_schedules();
        assert_eq!(all.iter().find(|s| s.id == a_sched.id).unwrap().scheduled_day, "2026-12-04");
        assert_eq!(all.iter().find(|s| s.id == a_draft.id).unwrap().scheduled_day, "2026-12-03");
        assert_eq!(all.iter().find(|s| s.id == b_sched.id).unwrap().scheduled_day, "2026-12-03");

        store
            .restore_publish_schedules_batch(outcome.created_id.as_deref(), &outcome.rollback, now)
            .unwrap();
        let restored = store.state().publish_schedules();
        assert_eq!(restored.iter().find(|s| s.id == a_sched.id).unwrap().scheduled_day, "2026-12-03");
        let hot_back = restored.iter().find(|s| s.id == inbox_hot.id).unwrap();
        assert_eq!(hot_back.scheduled_day, "2026-12-01");
        assert_eq!(hot_back.status, PublishScheduleStatus::Drafting);
        assert_eq!(hot_back.triage_state.as_deref(), Some("inbox"));
    }

    #[test]
    fn benchmark_texts_cold_split_migration_hydration_and_tombstone_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let bv_id = {
            let mut seed_store = WorkspaceStore::open(dir.path(), true).unwrap();
            let mut bv = seed_store
                .add_benchmark_video(
                    "B站",
                    "https://www.bilibili.com/video/BV1coldtest",
                    Some("BV1coldtest"),
                    "拆解作者",
                    "长逐字稿视频",
                    "",
                    None,
                    Some(1000),
                    Some(80),
                    Some(10),
                    Some(2),
                    Some(5),
                    None,
                    now,
                )
                .unwrap();
            bv.transcript = "[00:12] 冷存储迁移验证文本".into();
            bv.ai_breakdown = "AI 五模块结构总结".into();
            seed_store.state_mut().upsert_benchmark_video(&bv);
            seed_store.persist("seed_legacy_inline").unwrap();
            bv.id
        };

        let mut store = WorkspaceStore::open(dir.path(), false).unwrap();
        assert_eq!(store.migrate_inline_benchmark_texts().unwrap(), 1);

        // state.json now holds empty inline transcript/aiBreakdown while cold file holds real copy
        let raw_bv = &store.state().benchmark_videos()[0];
        assert!(raw_bv.transcript.is_empty());
        assert!(raw_bv.ai_breakdown.is_empty());
        let hydrated = store.benchmark_videos_hydrated();
        assert_eq!(hydrated[0].transcript, "[00:12] 冷存储迁移验证文本");
        assert_eq!(hydrated[0].ai_breakdown, "AI 五模块结构总结");

        // Orphan cold text cleanup removes unreferenced files while keeping live cold text
        crate::state::benchmark_texts::write_benchmark_texts(dir.path(), "bv_orphan_99", "stale", "").unwrap();
        store.cleanup_orphan_benchmark_video_files();
        assert!(crate::state::benchmark_texts::read_benchmark_texts(dir.path(), &bv_id).unwrap().is_some());
        assert!(crate::state::benchmark_texts::read_benchmark_texts(dir.path(), "bv_orphan_99").unwrap().is_none());

        // Delete with delete_local_files=false keeps cold text in tombstone safe_files until undo restores
        let tomb = store.delete_benchmark_video_with_tombstone(&bv_id, false).unwrap();
        assert!(tomb.safe_files.iter().any(|f| f == &format!("texts:{bv_id}.json")));
        let restored = store.restore_benchmark_video_tombstone(tomb).unwrap();
        let hydrated_back = store.hydrate_benchmark_video(restored);
        assert_eq!(hydrated_back.transcript, "[00:12] 冷存储迁移验证文本");

        // Permanent delete (delete_local_files=true) removes cold text immediately
        let perm_tomb = store.delete_benchmark_video_with_tombstone(&bv_id, true).unwrap();
        assert!(perm_tomb.safe_files.is_empty());
        assert!(crate::state::benchmark_texts::read_benchmark_texts(dir.path(), &bv_id).unwrap().is_none());
    }
}
