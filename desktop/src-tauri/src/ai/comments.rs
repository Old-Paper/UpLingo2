use super::AiError;
use chrono::{DateTime, TimeZone, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const MAX_COMMENT_FILE_BYTES: u64 = 16 * 1024 * 1024;

pub const PRAISE_WORDS: [&str; 27] = [
    "喜欢",
    "好看",
    "很好",
    "真好",
    "太棒",
    "很棒",
    "厉害",
    "牛",
    "学到",
    "有用",
    "干货",
    "支持",
    "感谢",
    "谢谢",
    "讲得好",
    "讲得清楚",
    "清楚",
    "爱了",
    "赞",
    "优秀",
    "精彩",
    "有意思",
    "有趣",
    "收藏了",
    "涨知识",
    "催更",
    "期待",
];

pub const COMPLAINT_WORDS: [&str; 21] = [
    "无聊",
    "啰嗦",
    "太长",
    "听不懂",
    "看不懂",
    "广告",
    "标题党",
    "失望",
    "没用",
    "拖沓",
    "声音小",
    "太快",
    "太慢",
    "尬",
    "难看",
    "差评",
    "取关",
    "割韭菜",
    "不对",
    "错了",
    "误导",
];

pub const QUESTION_MARKERS: [&str; 15] = [
    "？", "?", "怎么", "为什么", "如何", "哪里", "哪个", "哪些", "多少", "能不能", "可以吗",
    "有没有", "是不是", "求", "请问",
];

pub const STOPWORDS: [&str; 48] = [
    "这个", "那个", "就是", "什么", "我们", "你们", "他们", "自己", "一个", "没有", "可以",
    "不是", "还是", "真的", "感觉", "觉得", "知道", "现在", "时候", "已经", "因为", "所以",
    "但是", "如果", "这样", "那么", "怎么", "为什么", "如何", "视频", "up", "UP", "博主",
    "这么", "这种", "一下", "一样", "还有", "然后", "其实", "应该", "以后", "之前", "哈哈",
    "哈哈哈", "回复", "评论", "大家",
];

const CJK_PARTICLES: [char; 12] = [
    '的', '了', '着', '过', '吗', '呢', '吧', '啊', '呀', '哦', '嘛', '啦',
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkComment {
    pub id: String,
    pub author: String,
    pub text: String,
    #[serde(default, deserialize_with = "deserialize_opt_datetime")]
    pub time: Option<DateTime<Utc>>,
    #[serde(default)]
    pub time_approximate: Option<bool>,
    #[serde(default)]
    pub time_text: Option<String>,
    #[serde(default)]
    pub likes: Option<i64>,
    #[serde(default)]
    pub ip: Option<String>,
    #[serde(default)]
    pub reply_total: Option<i64>,
    #[serde(default)]
    pub replies: Option<Vec<WorkComment>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkCommentFile {
    pub platform: String,
    pub account_id: String,
    pub work_id: String,
    #[serde(deserialize_with = "deserialize_datetime")]
    pub fetched_at: DateTime<Utc>,
    #[serde(default)]
    pub total: Option<i64>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub closed: Option<bool>,
    #[serde(default)]
    pub comments: Vec<WorkComment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_insight: Option<crate::ai::comment_insights_ai::AiCommentInsight>,
}

fn parse_flexible_utc(val: &Value) -> Option<DateTime<Utc>> {
    if let Some(s) = val.as_str() {
        if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
            return Some(dt.with_timezone(&Utc));
        }
    } else if let Some(secs) = val.as_f64() {
        if secs.is_finite() {
            let whole = secs.trunc() as i64;
            let nanos = ((secs.fract() * 1_000_000_000.0).round() as i64)
                .clamp(0, 999_999_999) as u32;
            return Utc.timestamp_opt(whole, nanos).single();
        }
    }
    None
}

fn deserialize_datetime<'de, D>(deserializer: D) -> Result<DateTime<Utc>, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Value::deserialize(deserializer)?;
    parse_flexible_utc(&val).ok_or_else(|| serde::de::Error::custom("invalid datetime"))
}

fn deserialize_opt_datetime<'de, D>(deserializer: D) -> Result<Option<DateTime<Utc>>, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(v) => Ok(parse_flexible_utc(&v)),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentQuestion {
    pub text: String,
    pub likes: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeywordCount {
    pub word: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCommentInsights {
    pub total: usize,
    pub questions: Vec<CommentQuestion>,
    pub question_count: usize,
    pub keywords: Vec<KeywordCount>,
    pub praise: usize,
    pub complaints: usize,
    pub summary: String,
}

pub fn safe_name(text: &str) -> String {
    let mapped: String = text
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') {
                c
            } else {
                '_'
            }
        })
        .take(120)
        .collect();
    if mapped.is_empty() {
        return "_".to_string();
    }
    if mapped.chars().all(|c| c == '.') {
        return "_".repeat(mapped.len());
    }
    mapped
}

pub fn comment_file_path(root: &Path, account_id: &str, work_id: &str) -> PathBuf {
    root.join("comments")
        .join(safe_name(account_id))
        .join(format!("{}.json", safe_name(work_id)))
}

fn check_no_symlink_components(
    root: &Path,
    account_id: &str,
    work_id: &str,
) -> Result<(PathBuf, PathBuf, PathBuf), AiError> {
    let comments_dir = root.join("comments");
    let account_dir = comments_dir.join(safe_name(account_id));
    let file_path = account_dir.join(format!("{}.json", safe_name(work_id)));

    for dir in [&comments_dir, &account_dir] {
        if let Ok(meta) = std::fs::symlink_metadata(dir) {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(AiError::InvalidInput(format!(
                    "拒绝访问非正常评论目录：{}",
                    dir.display()
                )));
            }
        }
    }
    if let Ok(meta) = std::fs::symlink_metadata(&file_path) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(AiError::InvalidInput(format!(
                "拒绝访问符号链接或非常规评论文件：{}",
                file_path.display()
            )));
        }
    }
    Ok((comments_dir, account_dir, file_path))
}

pub fn load_work_comments(
    root: &Path,
    account_id: &str,
    work_id: &str,
) -> Result<Option<WorkCommentFile>, AiError> {
    let (_comments_dir, _account_dir, file_path) =
        check_no_symlink_components(root, account_id, work_id)?;
    let meta = match std::fs::symlink_metadata(&file_path) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(AiError::Io(format!("读取评论文件信息失败：{err}"))),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(AiError::InvalidInput("评论路径不是有效文件。".into()));
    }
    if meta.len() > MAX_COMMENT_FILE_BYTES {
        return Err(AiError::InvalidInput("评论文件超过 16 MiB 上限。".into()));
    }
    let bytes =
        std::fs::read(&file_path).map_err(|err| AiError::Io(format!("读取评论失败：{err}")))?;
    let parsed = serde_json::from_slice::<WorkCommentFile>(&bytes)
        .map_err(|err| AiError::MalformedResponse(format!("评论文件 JSON 解析失败：{err}")))?;
    Ok(Some(parsed))
}

pub fn save_work_comments(root: &Path, file: &WorkCommentFile) -> Result<PathBuf, AiError> {
    let (comments_dir, account_dir, file_path) =
        check_no_symlink_components(root, &file.account_id, &file.work_id)?;

    ensure_dir_0700(&comments_dir)?;
    ensure_dir_0700(&account_dir)?;

    let bytes = serde_json::to_vec_pretty(file)
        .map_err(|err| AiError::Io(format!("序列化评论数据失败：{err}")))?;
    if bytes.len() as u64 > MAX_COMMENT_FILE_BYTES {
        return Err(AiError::InvalidInput("评论数据超过 16 MiB 上限。".into()));
    }

    crate::state::persistence::atomic_write_bytes(&file_path, ".comments-", &bytes)
        .map_err(|err| AiError::Io(format!("保存评论文件失败：{err}")))?;
    Ok(file_path)
}

fn ensure_dir_0700(dir: &Path) -> Result<(), AiError> {
    if let Ok(meta) = std::fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(AiError::InvalidInput(format!(
                "拒绝使用非目录或符号链接路径：{}",
                dir.display()
            )));
        }
    }
    std::fs::create_dir_all(dir)
        .map_err(|err| AiError::Io(format!("创建评论目录失败：{err}")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|err| AiError::Io(format!("设置评论目录权限失败：{err}")))?;
    }
    Ok(())
}

pub fn ordered_comments(comments: &[WorkComment]) -> Vec<WorkComment> {
    let mut out = comments.to_vec();
    out.sort_by(|a, b| {
        let la = a.likes.unwrap_or(0);
        let lb = b.likes.unwrap_or(0);
        lb.cmp(&la).then_with(|| b.time.cmp(&a.time))
    });
    out
}

pub fn is_question(text: &str) -> bool {
    QUESTION_MARKERS.iter().any(|m| text.contains(m))
}

fn is_cjk_ideograph(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2A6DF
            | 0x2A700..=0x2B73F
            | 0x2B740..=0x2B81F
            | 0x2B820..=0x2CEAF
    )
}

fn is_valid_token(word: &str, stopwords: &HashSet<&'static str>) -> bool {
    word.chars().count() >= 2
        && !stopwords.contains(word)
        && !word.chars().all(|c| c.is_numeric())
        && word.chars().any(|c| c.is_alphabetic())
}

fn extract_comment_tokens(text: &str, stopwords: &HashSet<&'static str>) -> HashSet<String> {
    let mut tokens = HashSet::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_ascii_alphanumeric() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_alphanumeric() {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            if is_valid_token(&word, stopwords) {
                tokens.insert(word);
            }
        } else if is_cjk_ideograph(ch) && !CJK_PARTICLES.contains(&ch) {
            let start = i;
            while i < chars.len() && is_cjk_ideograph(chars[i]) && !CJK_PARTICLES.contains(&chars[i])
            {
                i += 1;
            }
            let run = &chars[start..i];
            let run_len = run.len();
            if run_len >= 2 {
                let max_n = run_len.min(4);
                for n in 2..=max_n {
                    for win in run.windows(n) {
                        let gram: String = win.iter().collect();
                        if is_valid_token(&gram, stopwords) {
                            tokens.insert(gram);
                        }
                    }
                }
            }
        } else {
            i += 1;
        }
    }

    tokens
}

impl LocalCommentInsights {
    pub fn make(
        comments: &[WorkComment],
        keyword_limit: usize,
        question_limit: usize,
    ) -> Self {
        let stopwords: HashSet<&'static str> = STOPWORDS.iter().copied().collect();
        let mut all: Vec<&WorkComment> = Vec::new();
        for c in comments {
            all.push(c);
            if let Some(replies) = &c.replies {
                for r in replies {
                    all.push(r);
                }
            }
        }

        let mut counts: HashMap<String, usize> = HashMap::new();
        for comment in &all {
            let words = extract_comment_tokens(&comment.text, &stopwords);
            for word in words {
                *counts.entry(word).or_insert(0) += 1;
            }
        }

        let mut candidates: Vec<(String, usize)> =
            counts.into_iter().filter(|(_, c)| *c >= 2).collect();
        // `keyword_limit` arrives from the renderer, so it is not a trusted bound: a huge value
        // would make `Vec::with_capacity` abort with "capacity overflow". The kept list can never
        // be longer than the candidate list anyway.
        candidates.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.0.chars().count().cmp(&a.0.chars().count()))
                .then_with(|| a.0.cmp(&b.0))
        });

        // Suppress shorter CJK n-grams that are strict substrings of an equally frequent longer keyword.
        let mut kept: Vec<KeywordCount> = Vec::with_capacity(keyword_limit.min(candidates.len()));
        for (word, count) in &candidates {
            // Checked before pushing: `keyword_limit` is a caller-supplied bound, so a limit of 0
            // must yield no keywords instead of always emitting the first one.
            if kept.len() >= keyword_limit {
                break;
            }
            let is_cjk_sub = word.chars().all(is_cjk_ideograph)
                && candidates.iter().any(|(other, other_count)| {
                    other != word
                        && *other_count == *count
                        && other.chars().count() > word.chars().count()
                        && other.contains(word.as_str())
                });
            if is_cjk_sub {
                continue;
            }
            kept.push(KeywordCount {
                word: word.clone(),
                count: *count,
            });
        }

        let mut asking: Vec<&WorkComment> = all
            .iter()
            .copied()
            .filter(|c| is_question(&c.text))
            .collect();
        let question_count = asking.len();
        asking.sort_by_key(|a| std::cmp::Reverse(a.likes.unwrap_or(0)));
        let questions: Vec<CommentQuestion> = asking
            .into_iter()
            .take(question_limit)
            .map(|c| CommentQuestion {
                text: c.text.trim().to_string(),
                likes: c.likes.unwrap_or(0),
            })
            .collect();

        let praise = all
            .iter()
            .filter(|c| PRAISE_WORDS.iter().any(|w| c.text.contains(w)))
            .count();
        let complaints = all
            .iter()
            .filter(|c| COMPLAINT_WORDS.iter().any(|w| c.text.contains(w)))
            .count();

        let total = all.len();
        let mut parts = vec![format!("{total} 条评论里 {question_count} 条在提问")];
        if praise + complaints > 0 {
            parts.push(format!("夸的 {praise} 条、吐槽 {complaints} 条"));
        }
        let summary = parts.join(" · ");

        Self {
            total,
            questions,
            question_count,
            keywords: kept,
            praise,
            complaints,
            summary,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::comment_insights_ai::AiCommentInsight;

    #[test]
    fn work_comment_file_persists_ai_insight_and_reads_legacy_without_field() {
        let dir = tempfile::tempdir().unwrap();
        let legacy_json = r#"{
            "platform": "B站",
            "accountId": "acc-1",
            "workId": "w-1",
            "fetchedAt": "2026-11-20T10:00:00Z",
            "comments": [{"id": "c-1", "author": "读者A", "text": "讲得很清楚", "likes": 5}]
        }"#;
        let parsed_legacy: WorkCommentFile = serde_json::from_str(legacy_json).unwrap();
        assert!(parsed_legacy.ai_insight.is_none());

        let insight = AiCommentInsight {
            praise_points: vec!["节奏紧凑".into()],
            pain_points: vec!["案例略少".into()],
            topic_ideas: vec!["实操续集".into()],
            next_improvement: "开头直接给对照结果".into(),
            analyzed_comment_count: 1,
            generated_at: "2026-11-20T10:05:00Z".into(),
        };
        let mut with_ai = parsed_legacy;
        with_ai.ai_insight = Some(insight.clone());
        save_work_comments(dir.path(), &with_ai).unwrap();

        let reloaded = load_work_comments(dir.path(), "acc-1", "w-1")
            .unwrap()
            .expect("comment file should exist");
        assert_eq!(reloaded.ai_insight, Some(insight));
    }

    #[test]
    fn keyword_limit_from_renderer_cannot_overflow_capacity() {
        let comments: Vec<WorkComment> = (0..3)
            .map(|i| WorkComment {
                id: format!("c-{i}"),
                author: "读者".into(),
                text: "剪辑节奏很清楚，想要更多案例".into(),
                time: None,
                time_approximate: None,
                time_text: None,
                likes: Some(1),
                ip: None,
                reply_total: None,
                replies: None,
            })
            .collect();

        // A hostile `keywordLimit` used to reach `Vec::with_capacity(usize::MAX)` and abort.
        let insights = LocalCommentInsights::make(&comments, usize::MAX, usize::MAX);
        assert!(insights.keywords.len() <= comments.len() * 8);
        assert!(insights.questions.len() <= comments.len());

        let zero = LocalCommentInsights::make(&comments, 0, 0);
        assert!(zero.keywords.is_empty());
        assert!(zero.questions.is_empty());
    }
}
