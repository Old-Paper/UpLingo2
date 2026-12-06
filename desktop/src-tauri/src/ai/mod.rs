pub mod asr;
pub mod benchmark_study;
pub mod client;
pub mod comment_insights_ai;
pub mod comments;

pub use asr::transcribe_video_file;
pub use benchmark_study::{
    analyze_benchmark_structure, analyze_benchmark_structure_with_context,
    extract_opening_keyframe_strip,
};
pub use client::DeepSeekClient;
pub use comment_insights_ai::{
    parse_ai_comment_insight_response, sanitized_comment_payload, summarize_work_comments_ai,
    AiCommentInsight,
};
pub use comments::{
    comment_file_path, load_work_comments, ordered_comments, safe_name, save_work_comments,
    CommentQuestion, KeywordCount, LocalCommentInsights, WorkComment, WorkCommentFile,
};

use crate::credentials::CredentialError;
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Error)]
#[serde(tag = "code", content = "detail", rename_all = "camelCase")]
pub enum AiError {
    #[error("请先在设置中配置 AI API 密钥。({0})")]
    NotConfigured(String),
    #[error("输入无效：{0}")]
    InvalidInput(String),
    #[error("AI 服务返回 HTTP {status}：{detail}")]
    HttpStatus { status: u16, detail: String },
    #[error("AI 返回格式异常：{0}")]
    MalformedResponse(String),
    #[error("AI 内容审核未通过：{0}")]
    ContentFiltered(String),
    #[error("AI 输出被截断：{0}")]
    Truncated(String),
    #[error("无法连接 AI 服务：{0}")]
    Network(String),
    #[error("AI 请求超时：{0}")]
    Timeout(String),
    #[error("外部工具错误：{0}")]
    ExternalTool(String),
    #[error("已取消")]
    Cancelled,
    #[error("I/O 错误：{0}")]
    Io(String),
}

impl From<CredentialError> for AiError {
    fn from(err: CredentialError) -> Self {
        match err {
            CredentialError::MissingKey(_) => Self::NotConfigured("未配置 AI API 密钥".into()),
            other => Self::InvalidInput(other.to_string()),
        }
    }
}
